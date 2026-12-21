import { createHash } from 'node:crypto'
import { chmodSync, createReadStream, createWriteStream, existsSync, lstatSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { MossBotOmpInstallState } from '@shared/mossBot'
import { contentDir } from '../lib/content'
import { paths } from '../lib/paths'
import { ompBinaryName, probeOmpFile } from './modelBridge'
import { getMossBotRuntimeInfo } from './service'
import { pushMossBotEvent } from './stateStore'

const SHA256_RE = /^[a-f0-9]{64}$/
const SAFE_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/

type ManifestAsset = { asset: string; sha256: string }

export interface OmpManifest {
  schemaVersion: 1
  repo: string
  version: string
  license: ManifestAsset
  platforms: Record<string, ManifestAsset>
}

export interface InstallManagedOmpOptions {
  fetchImpl?: typeof fetch
  manifestPath?: string
  runtimeRoot?: string
  platformKey?: string
  probeFile?: (command: string) => Promise<string | null>
  onProgress?: (state: MossBotOmpInstallState) => void
  notifyRuntime?: boolean
}

let activeInstall: Promise<MossBotOmpInstallState> | null = null

function assertAsset(entry: unknown, label: string): ManifestAsset {
  const rec = entry as Partial<ManifestAsset> | undefined
  if (!rec || typeof rec.asset !== 'string' || !SAFE_SEGMENT_RE.test(rec.asset) || rec.asset.includes('..')) {
    throw new Error(`omp.json 中 ${label} 资源名称无效`)
  }
  if (typeof rec.sha256 !== 'string' || !SHA256_RE.test(rec.sha256)) {
    throw new Error(`omp.json 中 ${label} SHA-256 校验值无效`)
  }
  return { asset: rec.asset, sha256: rec.sha256 }
}

export function loadOmpManifest(overridePath?: string): OmpManifest {
  const dir = overridePath ? null : contentDir()
  const file = overridePath ?? (dir ? join(dir, 'omp.json') : null)
  if (!file || !existsSync(file)) throw new Error('未找到内置的 omp.json 清单文件')
  const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<OmpManifest>
  const okRepo = typeof raw.repo === 'string' && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(raw.repo)
  const okVer = typeof raw.version === 'string' && SAFE_SEGMENT_RE.test(raw.version)
  if (raw.schemaVersion !== 1 || !okRepo || !okVer || !raw.platforms || typeof raw.platforms !== 'object') {
    throw new Error('omp.json 清单格式无效')
  }
  const platforms: Record<string, ManifestAsset> = {}
  for (const [key, value] of Object.entries(raw.platforms)) platforms[key] = assertAsset(value, key)
  return { schemaVersion: 1, repo: raw.repo!, version: raw.version!, license: assertAsset(raw.license, 'license'), platforms }
}

export function resolveOmpPlatformKey(
  platform: NodeJS.Platform = process.platform,
  arch: NodeJS.Architecture = process.arch,
  glibcVersion?: string,
): string {
  if (arch !== 'x64' && arch !== 'arm64') throw new Error(`托管 omp 暂不支持架构 ${arch}`)
  if (platform === 'win32' || platform === 'darwin') return `${platform}-${arch}`
  if (platform === 'linux') {
    const glibc =
      glibcVersion ??
      (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header?.glibcVersionRuntime
    return glibc ? `linux-${arch}` : `linux-musl-${arch}`
  }
  throw new Error(`托管 omp 暂不支持系统 ${platform}`)
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk)
  return hash.digest('hex')
}

async function downloadVerified(
  fetchImpl: typeof fetch,
  url: string,
  dest: string,
  expectedSha256: string,
  report?: (bytes: number, totalBytes: number) => void,
): Promise<void> {
  if (!url.startsWith('https://github.com/')) throw new Error('拒绝从非 GitHub 官方地址下载 omp')
  const res = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(10 * 60_000) })
  if (!res.ok || !res.body) throw new Error(`下载 omp 失败：HTTP ${res.status}`)
  if (res.url && !res.url.startsWith('https://')) throw new Error('拒绝非 HTTPS 的下载重定向')
  const total = Math.max(0, Number(res.headers?.get('content-length')) || 0)
  const hash = createHash('sha256')
  let [bytes, lastEmit] = [0, 0]
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, cb) {
      hash.update(chunk)
      bytes += chunk.length
      if (report && Date.now() - lastEmit >= 200) [lastEmit] = [Date.now(), report(bytes, total)]
      cb(null, chunk)
    },
  })
  await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), meter, createWriteStream(dest))
  if (hash.digest('hex') !== expectedSha256) throw new Error('omp SHA-256 校验失败，已中止安装')
  report?.(bytes, total || bytes)
}

async function runInstall(opts: InstallManagedOmpOptions): Promise<MossBotOmpInstallState> {
  let state: MossBotOmpInstallState = { phase: 'downloading', bytes: 0, totalBytes: 0, percent: 0 }
  const publish = (patch: Partial<MossBotOmpInstallState>): void => {
    state = { ...state, ...patch }
    if (opts.onProgress) opts.onProgress(state)
    else pushMossBotEvent({ kind: 'omp-install-progress', state })
  }
  const [fetchImpl, probeFile, runtimeRoot] = [
    opts.fetchImpl ?? globalThis.fetch,
    opts.probeFile ?? probeOmpFile,
    opts.runtimeRoot ?? paths.mossBotRuntime(),
  ]
  let work: string | undefined
  let backup: string | undefined
  try {
    const manifest = loadOmpManifest(opts.manifestPath)
    const platformKey = opts.platformKey ?? resolveOmpPlatformKey()
    const asset = manifest.platforms[platformKey]
    if (!asset) throw new Error(`omp.json 未提供适用于 ${platformKey} 的发布包`)
    const binName = ompBinaryName(platformKey.startsWith('win32-') ? 'win32' : platformKey.startsWith('darwin-') ? 'darwin' : 'linux')
    const destDir = join(runtimeRoot, `omp-${manifest.version}`)
    const destBin = join(destDir, binName)
    const reuse =
      lstatSync(destBin, { throwIfNoEntry: false })?.isFile() &&
      lstatSync(join(destDir, 'LICENSE'), { throwIfNoEntry: false })?.isFile() &&
      (await sha256File(destBin)) === asset.sha256 &&
      Boolean(await probeFile(destBin))
    if (!reuse) {
      publish({ phase: 'downloading', version: manifest.version, bytes: 0, totalBytes: 0, percent: 0 })
      await mkdir(runtimeRoot, { recursive: true })
      work = await mkdtemp(join(runtimeRoot, '.install-'))
      const stagedDir = join(work, 'pkg')
      await mkdir(stagedDir, { recursive: true })
      const stagedBin = join(stagedDir, binName)
      const baseUrl = `https://github.com/${manifest.repo}/releases/download/${manifest.version}/`
      await downloadVerified(fetchImpl, `${baseUrl}${asset.asset}`, stagedBin, asset.sha256, (bytes, totalBytes) => {
        publish({ phase: 'downloading', bytes, totalBytes, percent: totalBytes ? Math.min(99, Math.round((bytes / totalBytes) * 100)) : 0 })
      })
      publish({ phase: 'verifying', percent: 100 })
      await downloadVerified(fetchImpl, `${baseUrl}${manifest.license.asset}`, join(stagedDir, 'LICENSE'), manifest.license.sha256)
      if (!platformKey.startsWith('win32-')) chmodSync(stagedBin, 0o755)
      if (!(await probeFile(stagedBin))) throw new Error('下载的 omp 无法正常运行（--version 校验未通过）')
      if (existsSync(destDir)) {
        backup = `${destDir}.broken-${Date.now()}`
        await rename(destDir, backup)
      }
      await rename(stagedDir, destDir)
    }
    publish({ phase: 'done', version: manifest.version, percent: 100, path: destBin })
    if (opts.notifyRuntime !== false) pushMossBotEvent({ kind: 'runtime-updated', runtime: await getMossBotRuntimeInfo() })
  } catch (error) {
    publish({ phase: 'error', error: error instanceof Error ? error.message : String(error) })
  } finally {
    if (work) await rm(work, { recursive: true, force: true }).catch(() => undefined)
    if (backup) await rm(backup, { recursive: true, force: true }).catch(() => undefined)
  }
  return state
}

export function installManagedOmp(opts: InstallManagedOmpOptions = {}): Promise<MossBotOmpInstallState> {
  if (Object.keys(opts).length > 0) return runInstall(opts)
  return (activeInstall ??= runInstall({}).finally(() => {
    activeInstall = null
  }))
}
