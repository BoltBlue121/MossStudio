import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  bundledOmpCandidate,
  findOmpBinary,
  managedOmpCandidate,
  ompBinaryName,
  probeOmpBinary,
  resolveOmpLaunch,
} from '@main/mossBot/modelBridge'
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

function writeTestManifest(dir: string, binBuf: Buffer, licBuf: Buffer, platformKey = resolveOmpPlatformKey()): string {
  const manifestPath = join(dir, 'omp.json')
  writeFileSync(
    manifestPath,
    JSON.stringify({
      schemaVersion: 1,
      repo: 'can1357/oh-my-pi',
      version: 'v19.6.0',
      license: { asset: 'LICENSE', sha256: createHash('sha256').update(licBuf).digest('hex') },
      platforms: { [platformKey]: { asset: 'omp-bin', sha256: createHash('sha256').update(binBuf).digest('hex') } },
    }),
  )
  return manifestPath
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('omp manifest and resolution', () => {
  it('validates apps/desktop/resources/omp.json has 64-hex SHA-256 entries for all release platforms and LICENSE', () => {
    const manifest = loadOmpManifest(join(process.cwd(), 'resources', 'omp.json'))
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

  it('ships THIRD-PARTY-NOTICES.md at repo root with oh-my-pi MIT license and all copyright lines', () => {
    const notices = readFileSync(new URL('../../../../../THIRD-PARTY-NOTICES.md', import.meta.url), 'utf8')
    expect(notices).toContain('oh-my-pi')
    expect(notices).toContain('MIT License')
    expect(notices).toContain('Copyright (c) 2025 Mario Zechner')
    expect(notices).toContain('Copyright (c) 2025-2026 Can Bölük')
    expect(notices).toContain('Copyright (c) 2026 Stencil Labs, Inc.')
  })

  it('resolves omp launch strictly in priority order custom > managed (SHA-verified) > bundled > system', async () => {
    const root = makeTemp('omp-prio-')
    const bin = ompBinaryName()
    const payload = Buffer.from('verified-omp-stub')
    const lic = Buffer.from('MIT License')
    const manifestPath = writeTestManifest(root, payload, lic)
    const customPath = writeExec(join(root, 'custom', bin), 'custom-stub')
    const runtimeRoot = join(root, 'runtime')
    const managedPath = writeExec(join(runtimeRoot, 'omp-v19.6.0', bin), payload.toString())
    writeFileSync(join(runtimeRoot, 'omp-v19.6.0', 'LICENSE'), lic)
    const resourcesPath = join(root, 'resources')
    const bundledPath = writeExec(join(resourcesPath, 'tools', 'omp', bin), 'bundled-stub')
    const sysDir = join(root, 'sysbin')
    const sysPath = writeExec(join(sysDir, bin), 'sys-stub')
    const env = { PATH: sysDir, Path: sysDir, PATHEXT: '.EXE;.CMD' }
    const opts = { runtimeRoot, resourcesPath, manifestPath }

    expect(await resolveOmpLaunch(customPath, env, process.platform, opts)).toMatchObject({ source: 'custom', displayPath: customPath })
    expect(await resolveOmpLaunch(null, env, process.platform, opts)).toMatchObject({ source: 'managed', displayPath: managedPath })
    expect(findOmpBinary(null, env, process.platform, opts)).toBe(managedPath)

    // Tampered LICENSE rejects managed runtime even when its dir or a `..cache` sibling-prefix dir is on PATH.
    writeFileSync(join(runtimeRoot, 'omp-v19.6.0', 'LICENSE'), 'tampered')
    const dotDotDir = join(runtimeRoot, '..cache')
    writeExec(join(dotDotDir, bin), 'dotdot-stub')
    const joinedPath = [join(runtimeRoot, 'omp-v19.6.0'), dotDotDir, sysDir].join(delimiter)
    const poisonedEnv = {
      PATH: joinedPath,
      Path: joinedPath,
      PATHEXT: '.EXE;.CMD',
    }
    expect(await resolveOmpLaunch(null, poisonedEnv, process.platform, opts)).toMatchObject({ source: 'bundled', displayPath: bundledPath })
    expect(await resolveOmpLaunch(null, poisonedEnv, process.platform, { ...opts, resourcesPath: join(root, 'no-bundle') })).toMatchObject({
      source: 'system',
      displayPath: sysPath,
    })
    expect(bundledOmpCandidate(resourcesPath)).toBe(bundledPath)

    rmSync(runtimeRoot, { recursive: true, force: true })
    rmSync(resourcesPath, { recursive: true, force: true })
    expect(await resolveOmpLaunch(null, env, process.platform, opts)).toMatchObject({ source: 'system', displayPath: sysPath })
  })

  it('rejects untrusted basenames, arbitrary unverified omp-* dirs, directories, and symlinks', async () => {
    const root = makeTemp('omp-sec-')
    const bin = ompBinaryName()
    const badName = writeExec(join(root, 'evil.exe'))
    expect(await resolveOmpLaunch(badName, {}, process.platform)).toBeNull()
    expect(findOmpBinary(badName)).toBeNull()
    expect(await probeOmpBinary(badName)).toMatchObject({ found: false, source: null })

    const runtimeRoot = join(root, 'runtime')
    writeExec(join(runtimeRoot, 'omp-v18.0.0', bin))
    writeExec(join(runtimeRoot, 'omp-evil', bin))
    expect(managedOmpCandidate(runtimeRoot, process.platform, 'v19.6.0')).toBeNull()
    mkdirSync(join(runtimeRoot, 'omp-v19.6.0', bin), { recursive: true })
    expect(managedOmpCandidate(runtimeRoot, process.platform, 'v19.6.0')).toBeNull()

    const outside = writeExec(join(root, 'outside', bin))
    const bundledBase = join(root, 'resources')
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
})

describe('installManagedOmp', () => {
  it('downloads via verified GitHub hops, checks SHA-256 + LICENSE + probe, and cleans temp dirs', async () => {
    const root = makeTemp('omp-inst-')
    const runtimeRoot = join(root, 'runtime')
    const binPayload = Buffer.from('verified-omp-binary')
    const licPayload = Buffer.from('MIT License')
    const manifestPath = writeTestManifest(root, binPayload, licPayload, 'win32-x64')
    const seenUrls: string[] = []
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input)
      seenUrls.push(url)
      if (url === 'https://github.com/can1357/oh-my-pi/releases/download/v19.6.0/omp-bin') {
        return new Response(null, { status: 302, headers: { location: 'https://objects.githubusercontent.com/asset/omp-bin' } })
      }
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
      'https://github.com/can1357/oh-my-pi/releases/download/v19.6.0/omp-bin',
      'https://objects.githubusercontent.com/asset/omp-bin',
      'https://github.com/can1357/oh-my-pi/releases/download/v19.6.0/LICENSE',
    ])
    expect(phases).toContain('downloading')
    expect(phases).toContain('verifying')
    expect(readFileSync(join(runtimeRoot, 'omp-v19.6.0', 'omp.exe')).equals(binPayload)).toBe(true)
    expect(readFileSync(join(runtimeRoot, 'omp-v19.6.0', 'LICENSE')).equals(licPayload)).toBe(true)
    expect(readdirSync(runtimeRoot)).toEqual(['omp-v19.6.0'])
  })

  it('rejects untrusted redirect hosts, HTTP downgrades, and tampered SHA-256 without leaving temp files', async () => {
    const root = makeTemp('omp-bad-')
    const runtimeRoot = join(root, 'runtime')
    const manifestPath = writeTestManifest(root, Buffer.from('expected-binary'), Buffer.from('MIT'), 'win32-x64')
    for (const [label, fn] of [
      ['untrusted redirect', async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/omp' } })],
      [
        'http downgrade',
        async () => new Response(null, { status: 302, headers: { location: 'http://objects.githubusercontent.com/omp' } }),
      ],
      ['tampered body', async () => new Response(Buffer.from('tampered-binary'), { status: 200 })],
    ] as const) {
      const result = await installManagedOmp({
        fetchImpl: fn,
        manifestPath,
        runtimeRoot,
        platformKey: 'win32-x64',
        probeFile: async () => 'omp/19.6.0',
        onProgress: () => undefined,
        notifyRuntime: false,
      })
      expect(result.phase, label).toBe('error')
      expect(existsSync(join(runtimeRoot, 'omp-v19.6.0')), label).toBe(false)
      expect(readdirSync(runtimeRoot), label).toEqual([])
    }
  })

  it('re-downloads when existing LICENSE SHA-256 does not match manifest', async () => {
    const root = makeTemp('omp-reuse-')
    const runtimeRoot = join(root, 'runtime')
    const binPayload = Buffer.from('verified-omp-binary')
    const licPayload = Buffer.from('MIT License')
    const manifestPath = writeTestManifest(root, binPayload, licPayload, 'win32-x64')
    writeExec(join(runtimeRoot, 'omp-v19.6.0', 'omp.exe'), binPayload.toString())
    writeFileSync(join(runtimeRoot, 'omp-v19.6.0', 'LICENSE'), 'tampered-license')
    let fetched = 0
    const res = await installManagedOmp({
      fetchImpl: async (input) => {
        fetched += 1
        return new Response(String(input).endsWith('/LICENSE') ? licPayload : binPayload, { status: 200 })
      },
      manifestPath,
      runtimeRoot,
      platformKey: 'win32-x64',
      probeFile: async () => 'omp/19.6.0',
      onProgress: () => undefined,
      notifyRuntime: false,
    })
    expect(res.phase).toBe('done')
    expect(fetched).toBe(2)
    expect(readFileSync(join(runtimeRoot, 'omp-v19.6.0', 'LICENSE')).equals(licPayload)).toBe(true)
  })
})
