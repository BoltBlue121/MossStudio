#!/usr/bin/env node
// Fetch and SHA-256 verify the pinned official MIT `omp` binary and LICENSE for packaging.
//   node tools/release/fetch-omp.mjs --platform <key> [--out dist/release/omp] [--local-omp <p>] [--local-license <p>]
import { createHash } from 'node:crypto'
import { chmodSync, createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { parseArgs } from 'node:util'
import { DESKTOP_DIR, DIST_DIR, hostPlatform, main, readJson } from './lib/cli.mjs'

const SHA256_RE = /^[a-f0-9]{64}$/
const SAFE_RE = /^[A-Za-z0-9_.-]+$/

function assertEntry(entry, label) {
  if (!entry || !SAFE_RE.test(entry.asset) || entry.asset.includes('..') || !SHA256_RE.test(entry.sha256)) {
    throw new Error(`invalid ${label} entry in omp.json`)
  }
}

async function sha256File(filePath) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk)
  return hash.digest('hex')
}

async function fetchToFile(url, dest, expectedSha256, localPath, executable) {
  if (existsSync(dest) && (await sha256File(dest)) === expectedSha256) {
    if (executable && process.platform !== 'win32') chmodSync(dest, 0o755)
    return false
  }
  const tmp = `${dest}.${process.pid}.tmp`
  try {
    const hash = createHash('sha256')
    const meter = new Transform({ transform(chunk, _enc, cb) { hash.update(chunk); cb(null, chunk) } })
    if (localPath) {
      await pipeline(createReadStream(resolve(localPath)), meter, createWriteStream(tmp))
    } else {
      if (!url.startsWith('https://github.com/')) throw new Error(`refusing non-GitHub URL: ${url}`)
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(10 * 60_000) })
      if (!res.ok || !res.body) throw new Error(`download failed (${url}): HTTP ${res.status}`)
      if (res.url && !res.url.startsWith('https://')) throw new Error(`refusing non-HTTPS redirect: ${res.url}`)
      await pipeline(Readable.fromWeb(res.body), meter, createWriteStream(tmp))
    }
    const actual = hash.digest('hex')
    if (actual !== expectedSha256) throw new Error(`SHA-256 mismatch for ${dest}: expected ${expectedSha256}, got ${actual}`)
    if (executable && process.platform !== 'win32') chmodSync(tmp, 0o755)
    renameSync(tmp, dest)
    return true
  } catch (error) {
    rmSync(tmp, { force: true })
    throw error
  }
}

main(async () => {
  const { values } = parseArgs({
    options: {
      platform: { type: 'string', default: hostPlatform() },
      out: { type: 'string', default: join(DIST_DIR, 'omp') },
      'local-omp': { type: 'string' },
      'local-license': { type: 'string' },
    },
  })
  const manifest = readJson(join(DESKTOP_DIR, 'resources', 'omp.json'))
  if (manifest?.schemaVersion !== 1 || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(manifest.repo) || !SAFE_RE.test(manifest.version)) {
    throw new Error('invalid omp.json manifest header')
  }
  const entry = manifest.platforms?.[values.platform]
  assertEntry(manifest.license, 'license')
  assertEntry(entry, values.platform)
  const dir = join(resolve(values.out), manifest.version, values.platform)
  mkdirSync(dir, { recursive: true })
  const baseUrl = `https://github.com/${manifest.repo}/releases/download/${manifest.version}/`
  const binName = values.platform.startsWith('win32-') ? 'omp.exe' : 'omp'
  const a = await fetchToFile(`${baseUrl}${entry.asset}`, join(dir, binName), entry.sha256, values['local-omp'], true)
  const b = await fetchToFile(`${baseUrl}${manifest.license.asset}`, join(dir, 'LICENSE'), manifest.license.sha256, values['local-license'], false)
  console.log(`${a || b ? 'fetched' : 'cached'} omp ${manifest.version} (${values.platform}): ${dir}`)
})
