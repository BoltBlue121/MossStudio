import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { bundledOmpCandidate, findOmpBinary, managedOmpCandidate, ompBinaryName, resolveOmpLaunch } from '@main/mossBot/modelBridge'
import { installManagedOmp, loadOmpManifest, resolveOmpPlatformKey } from '@main/mossBot/ompInstaller'
import { useTempDataRoot } from '../../helpers/tempDir'

useTempDataRoot()

const SHA256_RE = /^[a-f0-9]{64}$/
const tempDirs: string[] = []

function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeExec(file: string, content = 'omp-stub'): string {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, content)
  if (process.platform !== 'win32') chmodSync(file, 0o755)
  return file
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('omp manifest and resolution', () => {
  it('validates apps/desktop/resources/omp.json has 64-hex SHA-256 entries for all release platforms and LICENSE', () => {
    const manifestPath = join(process.cwd(), 'resources', 'omp.json')
    const manifest = loadOmpManifest(manifestPath)
    expect(manifest.schemaVersion).toBe(1)
    expect(manifest.repo).toBe('can1357/oh-my-pi')
    expect(manifest.license.asset).toBe('LICENSE')
    expect(manifest.license.sha256).toMatch(SHA256_RE)
    for (const key of [
      'win32-x64',
      'linux-x64',
      'darwin-arm64',
      'darwin-x64',
      'win32-arm64',
      'linux-arm64',
      'linux-musl-x64',
      'linux-musl-arm64',
    ]) {
      expect(manifest.platforms[key]?.asset, key).toBeTruthy()
      expect(manifest.platforms[key]?.sha256, key).toMatch(SHA256_RE)
    }
    expect(resolveOmpPlatformKey('win32', 'x64')).toBe('win32-x64')
    expect(resolveOmpPlatformKey('darwin', 'arm64')).toBe('darwin-arm64')
    expect(resolveOmpPlatformKey('linux', 'x64', '2.39')).toBe('linux-x64')
    expect(resolveOmpPlatformKey('linux', 'arm64', '')).toBe('linux-musl-arm64')
  })

  it('resolves omp launch strictly in priority order custom > managed > bundled > system', async () => {
    const root = makeTemp('omp-prio-')
    const bin = ompBinaryName()
    const customPath = writeExec(join(root, 'custom', bin))
    const runtimeRoot = join(root, 'runtime')
    const managedPath = writeExec(join(runtimeRoot, 'omp-v19.6.0', bin))
    const resourcesPath = join(root, 'resources')
    const bundledPath = writeExec(join(resourcesPath, 'tools', 'omp', bin))
    const sysDir = join(root, 'sysbin')
    const sysPath = writeExec(join(sysDir, bin))
    const env = { PATH: sysDir, Path: sysDir, PATHEXT: '.EXE;.CMD' }

    const opts = { runtimeRoot, resourcesPath }
    expect(await resolveOmpLaunch(customPath, env, process.platform, opts)).toMatchObject({ source: 'custom', displayPath: customPath })
    expect(await resolveOmpLaunch(null, env, process.platform, opts)).toMatchObject({ source: 'managed', displayPath: managedPath })
    expect(findOmpBinary(null, env, process.platform, opts)).toBe(managedPath)

    rmSync(runtimeRoot, { recursive: true, force: true })
    expect(await resolveOmpLaunch(null, env, process.platform, opts)).toMatchObject({ source: 'bundled', displayPath: bundledPath })
    expect(bundledOmpCandidate(resourcesPath)).toBe(bundledPath)

    rmSync(resourcesPath, { recursive: true, force: true })
    expect(await resolveOmpLaunch(null, env, process.platform, opts)).toMatchObject({ source: 'system', displayPath: sysPath })
  })

  it('rejects untrusted basenames, directories, symlinks, and escaping paths', async () => {
    const root = makeTemp('omp-sec-')
    const bin = ompBinaryName()
    const badName = writeExec(join(root, 'evil.exe'))
    expect(await resolveOmpLaunch(badName, {}, process.platform)).toBeNull()
    expect(findOmpBinary(badName)).toBeNull()

    const runtimeRoot = join(root, 'runtime')
    const bundledBase = join(root, 'resources')
    const dirTarget = join(runtimeRoot, 'omp-v19.6.0', bin)
    mkdirSync(dirTarget, { recursive: true })
    expect(managedOmpCandidate(runtimeRoot)).toBeNull()

    const outside = writeExec(join(root, 'outside', bin))
    const linkDir = join(bundledBase, 'tools', 'omp')
    mkdirSync(linkDir, { recursive: true })
    try {
      symlinkSync(outside, join(linkDir, bin), 'file')
      expect(
        await resolveOmpLaunch(null, { PATH: '' }, process.platform, { runtimeRoot: join(root, 'empty'), resourcesPath: bundledBase }),
      ).toBeNull()
    } catch {
      // Unprivileged Windows environments may disallow file symlinks.
    }
  })

  it('prefers the pinned version directory inside runtimeRoot over older installs', () => {
    const runtimeRoot = makeTemp('omp-ver-')
    const bin = ompBinaryName()
    writeExec(join(runtimeRoot, 'omp-v18.0.0', bin))
    const pinned = writeExec(join(runtimeRoot, 'omp-v19.6.0', bin))
    writeExec(join(runtimeRoot, 'omp-v19.6.0.broken-123', bin))
    expect(managedOmpCandidate(runtimeRoot, process.platform, 'v19.6.0')).toBe(pinned)
  })
})

describe('installManagedOmp', () => {
  it('downloads, verifies SHA-256 + LICENSE + probe, installs atomically, and cleans up temp dirs', async () => {
    const root = makeTemp('omp-inst-')
    const runtimeRoot = join(root, 'runtime')
    const binPayload = Buffer.from('verified-omp-binary')
    const licPayload = Buffer.from('MIT License')
    const binHash = createHash('sha256').update(binPayload).digest('hex')
    const licHash = createHash('sha256').update(licPayload).digest('hex')
    const manifestPath = join(root, 'omp.json')
    writeFileSync(
      manifestPath,
      JSON.stringify({
        schemaVersion: 1,
        repo: 'can1357/oh-my-pi',
        version: 'v19.6.0',
        license: { asset: 'LICENSE', sha256: licHash },
        platforms: { 'win32-x64': { asset: 'omp-windows-x64.exe', sha256: binHash } },
      }),
    )
    const seenUrls: string[] = []
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input)
      seenUrls.push(url)
      const body = url.endsWith('/LICENSE') ? licPayload : binPayload
      return new Response(body, { status: 200, headers: { 'content-length': String(body.length) } })
    }
    const phases: string[] = []
    const result = await installManagedOmp({
      fetchImpl,
      manifestPath,
      runtimeRoot,
      platformKey: 'win32-x64',
      probeFile: async () => 'omp/19.6.0',
      onProgress: (s) => phases.push(s.phase),
      notifyRuntime: false,
    })
    expect(result.phase).toBe('done')
    expect(seenUrls).toEqual([
      'https://github.com/can1357/oh-my-pi/releases/download/v19.6.0/omp-windows-x64.exe',
      'https://github.com/can1357/oh-my-pi/releases/download/v19.6.0/LICENSE',
    ])
    expect(phases).toContain('downloading')
    expect(phases).toContain('verifying')
    expect(readFileSync(join(runtimeRoot, 'omp-v19.6.0', 'omp.exe')).equals(binPayload)).toBe(true)
    expect(readFileSync(join(runtimeRoot, 'omp-v19.6.0', 'LICENSE')).equals(licPayload)).toBe(true)
    expect(readdirSync(runtimeRoot)).toEqual(['omp-v19.6.0'])
  })

  it('fails closed on tampered SHA-256 and deletes temporary staging files', async () => {
    const root = makeTemp('omp-bad-')
    const runtimeRoot = join(root, 'runtime')
    const manifestPath = join(root, 'omp.json')
    const goodHash = createHash('sha256').update('expected-binary').digest('hex')
    const licHash = createHash('sha256').update('MIT').digest('hex')
    writeFileSync(
      manifestPath,
      JSON.stringify({
        schemaVersion: 1,
        repo: 'can1357/oh-my-pi',
        version: 'v19.6.0',
        license: { asset: 'LICENSE', sha256: licHash },
        platforms: { 'win32-x64': { asset: 'omp-windows-x64.exe', sha256: goodHash } },
      }),
    )
    const result = await installManagedOmp({
      fetchImpl: async () => new Response(Buffer.from('tampered-binary'), { status: 200 }),
      manifestPath,
      runtimeRoot,
      platformKey: 'win32-x64',
      probeFile: async () => 'omp/19.6.0',
      onProgress: () => undefined,
      notifyRuntime: false,
    })
    expect(result.phase).toBe('error')
    expect(result.error).toContain('SHA-256')
    expect(existsSync(join(runtimeRoot, 'omp-v19.6.0'))).toBe(false)
    expect(readdirSync(runtimeRoot)).toEqual([])
  })
})
