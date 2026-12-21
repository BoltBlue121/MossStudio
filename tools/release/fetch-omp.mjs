#!/usr/bin/env node
// Fetch and SHA-256 verify the pinned official MIT `omp` binary and LICENSE for packaging.
//   node tools/release/fetch-omp.mjs --platform <key> [--out dist/release/omp] [--local-omp <p>] [--local-license <p>]
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, createReadStream, createWriteStream, lstatSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { parseArgs } from 'node:util'
import { DESKTOP_DIR, DIST_DIR, hostPlatform, main, readJson } from './lib/cli.mjs'

const SHA256_RE = /^[a-f0-9]{64}$/
const SAFE_RE = /^[A-Za-z0-9_.-]+$/
const ALLOWED_HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'])

function assertEntry(entry, label) {
  if (!entry || !SAFE_RE.test(entry.asset) || entry.asset.includes('..') || !SHA256_RE.test(entry.sha256)) {
    throw new Error(`invalid ${label} entry in omp.json`)
  }
}

function assertAllowedUrl(raw) {
  const url = new URL(raw)
  if (url.protocol !== 'https:' || url.username || url.password || !ALLOWED_HOSTS.has(url.hostname)) {
    throw new Error(`refusing untrusted download URL: ${url.origin}`)
  }
  return url.toString()
}

async function fetchGithubAsset(initialUrl) {
  let url = assertAllowedUrl(initialUrl)
  for (let hop = 0; hop <= 5; hop++) {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10 * 60_000) })
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location')
      if (!loc) throw new Error(`redirect missing Location (${res.status})`)
      url = assertAllowedUrl(new URL(loc, url).toString())
      await res.body?.cancel().catch(() => undefined)
      continue
    }
    if (!res.ok || !res.body) throw new Error(`download failed (${url}): HTTP ${res.status}`)
    return res
  }
  throw new Error('too many redirects')
}

async function sha256File(filePath) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk)
  return hash.digest('hex')
}

function assertNoSymlinkAncestors(targetPath) {
  let cur = resolve(targetPath)
  for (;;) {
    if (lstatSync(cur, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`refusing symlinked path component: ${cur}`)
    const parent = dirname(cur)
    if (parent === cur) return
    cur = parent
  }
}

async function fetchToFile(url, dest, expectedSha256, localPath, executable) {
  assertNoSymlinkAncestors(dest)
  const st = lstatSync(dest, { throwIfNoEntry: false })
  if (st && !st.isFile()) throw new Error(`refusing non-regular cached file: ${dest}`)
  if (st && (await sha256File(dest)) === expectedSha256) {
    if (executable && process.platform !== 'win32') chmodSync(dest, 0o755)
    return false
  }
  const tmp = `${dest}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`
  let fh
  try {
    fh = await open(tmp, 'wx', executable && process.platform !== 'win32' ? 0o755 : 0o644)
    const hash = createHash('sha256')
    const meter = new Transform({ transform(chunk, _enc, cb) { hash.update(chunk); cb(null, chunk) } })
    const src = localPath ? resolve(localPath) : null
    if (src) {
      assertNoSymlinkAncestors(src)
      if (!lstatSync(src).isFile()) throw new Error(`refusing non-regular local source: ${src}`)
    }
    const stream = src ? createReadStream(src) : Readable.fromWeb((await fetchGithubAsset(url)).body)
    await pipeline(stream, meter, createWriteStream('', { fd: fh.fd, autoClose: false }))
    await fh.close()
    fh = undefined
    const actual = hash.digest('hex')
    if (actual !== expectedSha256) throw new Error(`SHA-256 mismatch for ${dest}: expected ${expectedSha256}, got ${actual}`)
    if (executable && process.platform !== 'win32') chmodSync(tmp, 0o755)
    renameSync(tmp, dest)
    return true
  } catch (error) {
    await fh?.close().catch(() => undefined)
    rmSync(tmp, { force: true })
    throw error
  }
}

main(async () => {
  const { values } = parseArgs({ options: { platform: { type: 'string', default: hostPlatform() }, out: { type: 'string', default: join(DIST_DIR, 'omp') }, 'local-omp': { type: 'string' }, 'local-license': { type: 'string' } } })
  const manifest = readJson(join(DESKTOP_DIR, 'resources', 'omp.json'))
  if (manifest?.schemaVersion !== 1 || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(manifest.repo) || !SAFE_RE.test(manifest.version)) throw new Error('invalid omp.json header')
  const entry = manifest.platforms?.[values.platform]
  assertEntry(manifest.license, 'license')
  assertEntry(entry, values.platform)
  const [outRoot, verDir] = [resolve(values.out), join(resolve(values.out), manifest.version)]
  const dir = join(verDir, values.platform)
  assertNoSymlinkAncestors(dir)
  mkdirSync(dir, { recursive: true })
  for (const seg of [outRoot, verDir, dir]) if (!lstatSync(seg).isDirectory()) throw new Error(`refusing symlinked cache dir: ${seg}`)
  const baseUrl = `https://github.com/${manifest.repo}/releases/download/${manifest.version}/`
  const binName = values.platform.startsWith('win32-') ? 'omp.exe' : 'omp'
  const a = await fetchToFile(`${baseUrl}${entry.asset}`, join(dir, binName), entry.sha256, values['local-omp'], true)
  const b = await fetchToFile(`${baseUrl}${manifest.license.asset}`, join(dir, 'LICENSE'), manifest.license.sha256, values['local-license'], false)
  console.log(`${a || b ? 'fetched' : 'cached'} omp ${manifest.version} (${values.platform}): ${dir}`)
})
