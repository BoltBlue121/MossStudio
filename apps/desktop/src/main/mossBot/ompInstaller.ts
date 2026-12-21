import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, createWriteStream, existsSync, lstatSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { MossBotOmpInstallState } from '@shared/mossBot'
import { isNetworkPath, pathLinksToNetwork } from '../lib/localPath'
import { paths } from '../lib/paths'
import { hasSymlinkUnder, loadOmpManifest, ompBinaryName, probeOmpFile, resolveOmpPlatformKey, sha256File } from './modelBridge'
import { getMossBotRuntimeInfo } from './service'
import { pushMossBotEvent } from './stateStore'

export { loadOmpManifest, resolveOmpPlatformKey }

const ALLOWED_HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'])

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

function assertAllowedUrl(raw: string): string {
  const url = new URL(raw)
  if (url.protocol !== 'https:' || url.username || url.password || !ALLOWED_HOSTS.has(url.hostname)) {
    throw new Error(`拒绝访问不受信任的下载地址：${url.origin}`)
  }
  return url.toString()
}

async function fetchGithubAsset(fetchImpl: typeof fetch, initialUrl: string): Promise<Response> {
  let url = assertAllowedUrl(initialUrl)
  for (let hop = 0; hop <= 5; hop++) {
    const res = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(10 * 60_000) })
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location')
      if (!loc) throw new Error(`下载重定向缺少 Location（HTTP ${res.status}）`)
      url = assertAllowedUrl(new URL(loc, url).toString())
      await res.body?.cancel().catch(() => undefined)
      continue
    }
    if (!res.ok || !res.body) throw new Error(`下载 omp 失败：HTTP ${res.status}`)
    return res
  }
  throw new Error('下载重定向次数过多')
}

async function downloadVerified(
  fetchImpl: typeof fetch,
  url: string,
  dest: string,
  expectedSha256: string,
  report?: (bytes: number, totalBytes: number) => void,
): Promise<void> {
  if (!url.startsWith('https://github.com/')) throw new Error('拒绝从非 GitHub 官方地址下载 omp')
  const res = await fetchGithubAsset(fetchImpl, url)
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
  await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), meter, createWriteStream(dest, { flags: 'wx' }))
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
  const [fetchImpl, probeFile] = [opts.fetchImpl ?? globalThis.fetch, opts.probeFile ?? probeOmpFile]
  const runtimeRoot = opts.runtimeRoot ?? paths.mossBotRuntime()
  const anchorDir = opts.runtimeRoot ? runtimeRoot : paths.root()
  let work: string | undefined
  let backup: string | undefined
  let promoted = false
  try {
    if (isNetworkPath(runtimeRoot) || (await pathLinksToNetwork(runtimeRoot)) || hasSymlinkUnder(anchorDir, runtimeRoot)) {
      throw new Error('拒绝在网络路径或符号链接目录下安装 omp')
    }
    const manifest = loadOmpManifest(opts.manifestPath)
    const platformKey = opts.platformKey ?? resolveOmpPlatformKey()
    const asset = manifest.platforms[platformKey]
    if (!asset) throw new Error(`omp.json 未提供适用于 ${platformKey} 的发布包`)
    const binName = ompBinaryName(platformKey.startsWith('win32-') ? 'win32' : platformKey.startsWith('darwin-') ? 'darwin' : 'linux')
    const destDir = join(runtimeRoot, `omp-${manifest.version}`)
    const [destBin, destLic] = [join(destDir, binName), join(destDir, 'LICENSE')]
    if (hasSymlinkUnder(anchorDir, destBin) || hasSymlinkUnder(anchorDir, destLic)) {
      throw new Error('拒绝覆盖符号链接指向的 omp 目录')
    }
    const reuse =
      lstatSync(destBin, { throwIfNoEntry: false })?.isFile() &&
      lstatSync(destLic, { throwIfNoEntry: false })?.isFile() &&
      (await sha256File(destBin)) === asset.sha256 &&
      (await sha256File(destLic)) === manifest.license.sha256 &&
      Boolean(await probeFile(destBin))
    if (!reuse) {
      publish({ phase: 'downloading', version: manifest.version, bytes: 0, totalBytes: 0, percent: 0 })
      await mkdir(runtimeRoot, { recursive: true })
      if (hasSymlinkUnder(anchorDir, runtimeRoot)) throw new Error('拒绝在符号链接目录下安装 omp')
      work = await mkdtemp(join(runtimeRoot, '.install-'))
      const stagedDir = join(work, 'pkg')
      await mkdir(stagedDir)
      const [stagedBin, stagedLic] = [join(stagedDir, binName), join(stagedDir, 'LICENSE')]
      const baseUrl = `https://github.com/${manifest.repo}/releases/download/${manifest.version}/`
      await downloadVerified(fetchImpl, `${baseUrl}${asset.asset}`, stagedBin, asset.sha256, (bytes, totalBytes) => {
        publish({ phase: 'downloading', bytes, totalBytes, percent: totalBytes ? Math.min(99, Math.round((bytes / totalBytes) * 100)) : 0 })
      })
      publish({ phase: 'verifying', percent: 100 })
      await downloadVerified(fetchImpl, `${baseUrl}${manifest.license.asset}`, stagedLic, manifest.license.sha256)
      if (!platformKey.startsWith('win32-')) chmodSync(stagedBin, 0o755)
      if (!(await probeFile(stagedBin))) throw new Error('下载的 omp 无法正常运行（--version 校验未通过）')
      if (existsSync(destDir)) {
        backup = `${destDir}.broken-${Date.now()}-${randomBytes(4).toString('hex')}`
        await rename(destDir, backup)
      }
      try {
        await rename(stagedDir, destDir)
        promoted = true
      } catch (error) {
        if (backup) {
          await rename(backup, destDir).catch(() => undefined)
          backup = undefined
        }
        throw error
      }
    }
    publish({ phase: 'done', version: manifest.version, percent: 100, path: destBin })
    if (opts.notifyRuntime !== false) pushMossBotEvent({ kind: 'runtime-updated', runtime: await getMossBotRuntimeInfo() })
  } catch (error) {
    publish({ phase: 'error', error: error instanceof Error ? error.message : String(error) })
  } finally {
    if (work) await rm(work, { recursive: true, force: true }).catch(() => undefined)
    if (backup && promoted) await rm(backup, { recursive: true, force: true }).catch(() => undefined)
  }
  return state
}

export function installManagedOmp(opts: InstallManagedOmpOptions = {}): Promise<MossBotOmpInstallState> {
  if (Object.keys(opts).length > 0) return runInstall(opts)
  return (activeInstall ??= runInstall({}).finally(() => {
    activeInstall = null
  }))
}
