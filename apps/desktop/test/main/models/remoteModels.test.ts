import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdapterEntry, Catalog, ModelEntry, TrainingHost } from '@shared/types'
import { run } from '@main/lib/run'

const sshExec = vi.hoisted(() => vi.fn())
const remoteAbsolute = vi.hoisted(() => vi.fn(async (_host: unknown, path: string) => path.replace(/^~/, '/home/u')))
const startRemoteDownload = vi.hoisted(() => vi.fn(async () => ({ id: 'task' })))
vi.mock('@main/services/ssh', () => ({
  posixQuote: (value: string) => `'${value.replace(/'/g, `'\\''`)}'`,
  remoteAbsolute,
  sshExec,
}))
vi.mock('@main/services/remoteDownloads', () => ({ startRemoteDownload }))

import {
  buildRemoteModelScanCommand,
  planRemoteCatalogAdapterFile,
  prepareRemoteDefaultModel,
  prepareRemoteModel,
  scanRemoteModels,
  verifyRemoteAdapterFiles,
} from '@main/services/remoteModels'

const host: TrainingHost = { id: 'gpu', name: 'GPU box', kind: 'ssh', host: 'h', user: 'u', trainerRoot: '~/t', status: 'ok' }
const ROOT = '/home/u/.mossstudio/models'
const snap = (repo: string, sha = 'a'.repeat(40)): string => `${ROOT}/hf/hub/models--${repo.replace('/', '--')}/snapshots/${sha}`

function model(patch: Partial<ModelEntry>): ModelEntry {
  return {
    id: 'm',
    name: 'm',
    provider: 'hf',
    repo: 'org/m',
    revision: 'main',
    role: 'dit',
    format: 'diffusers',
    precision: 'bf16',
    sizeBytes: 0,
    license: 'x',
    tags: [],
    installed: false,
    installedBytes: 0,
    ...patch,
  }
}
function adapter(patch: Partial<AdapterEntry>): AdapterEntry {
  return {
    id: 'a',
    name: 'a',
    provider: 'hf',
    repo: 'org/lora',
    revision: 'main',
    kind: 'lora',
    license: 'x',
    files: ['a.safetensors'],
    sizeBytes: 0,
    tags: [],
    installed: false,
    installedBytes: 0,
    ...patch,
  }
}
function catalog(models: ModelEntry[], adapters: AdapterEntry[] = []): Catalog {
  return { models, adapters, bundles: [], updatedAt: '', source: 'builtin' }
}
function remoteFiles(files: string[]): void {
  sshExec.mockResolvedValue({ code: 0, stdout: `${files.join('\n')}\n\n`, stderr: '', timedOut: false })
}

beforeEach(() => {
  sshExec.mockReset()
  remoteAbsolute.mockClear()
  startRemoteDownload.mockClear()
})

describe('scanRemoteModels', () => {
  it('runs one bounded Bash + find (-maxdepth) quoted scan over the resolved models root without swallowing errors', async () => {
    remoteFiles([])
    const result = await scanRemoteModels(host, catalog([]), "~/my models/it's")
    expect(remoteAbsolute).toHaveBeenCalledWith(host, "~/my models/it's", undefined)
    const [, command, timeout] = sshExec.mock.calls[0]!
    expect(command).toContain(`r='/home/u/my models/it'\\''s'`)
    expect(command).toContain('find -H "$r" -maxdepth 8')
    expect(command).toContain('if [ -f "$p" ] && [ -s "$p" ]; then printf "%s\\n" "$p"; fi')
    expect(command).toContain('rc=("${PIPESTATUS[@]}")')
    expect(command).not.toContain('f_rc=${PIPESTATUS[0]}; a_rc=${PIPESTATUS[1]}')
    expect(command).toContain('__MOSS_TRUNCATED__')
    expect(command).toContain('*/models--*/refs/*')
    expect(command).not.toContain('-xtype')
    expect(command).not.toContain('-printf')
    expect(command).not.toContain('2>/dev/null')
    expect(command).not.toContain('|| true')
    expect(timeout).toBe(120_000)
    expect(result).toEqual({ root: "/home/u/my models/it's", files: 0, models: [], adapters: [] })
  })

  it('prefers the explicit root, then the host root, then the default', async () => {
    remoteFiles([])
    await scanRemoteModels({ ...host, modelsRoot: '/data/models' }, catalog([]))
    expect(remoteAbsolute).toHaveBeenLastCalledWith(expect.anything(), '/data/models', undefined)
    await scanRemoteModels(host, catalog([]))
    expect(remoteAbsolute).toHaveBeenLastCalledWith(expect.anything(), '~/.mossstudio/models', undefined)
  })

  it('a diffusers DiT needs its config and every shard of one snapshot', async () => {
    const dit = model({ id: 'dit', repo: 'org/dit', subfolder: 'transformer', files: ['transformer/*'] })
    const s = snap('org/dit')
    remoteFiles([`${s}/transformer/config.json`, `${s}/transformer/m-00001-of-00002.safetensors`])
    expect((await scanRemoteModels(host, catalog([dit]))).models).toEqual([{ id: 'dit', installed: false, path: undefined }])
    remoteFiles([
      `${s}/transformer/config.json`,
      `${s}/transformer/m-00001-of-00002.safetensors`,
      `${s}/transformer/m-00002-of-00002.safetensors`,
    ])
    expect((await scanRemoteModels(host, catalog([dit]))).models).toEqual([{ id: 'dit', installed: true, path: s }])
    remoteFiles([`${s}/transformer/m.safetensors`])
    expect((await scanRemoteModels(host, catalog([dit]))).models[0]!.installed).toBe(false)
  })

  it('does not combine files from different snapshots and picks the complete one', async () => {
    const dit = model({ id: 'dit', repo: 'org/dit', subfolder: 'transformer', files: ['transformer/*'] })
    const old = snap('org/dit', 'b'.repeat(40))
    const fresh = snap('org/dit', 'c'.repeat(40))
    remoteFiles([`${old}/transformer/config.json`, `${fresh}/transformer/w.safetensors`])
    expect((await scanRemoteModels(host, catalog([dit]))).models[0]!.installed).toBe(false)
    remoteFiles([`${old}/transformer/config.json`, `${fresh}/transformer/config.json`, `${fresh}/transformer/w.safetensors`])
    expect((await scanRemoteModels(host, catalog([dit]))).models[0]!.path).toBe(fresh)
  })

  it('a text encoder needs a tokenizer config and tokenizer.json or vocab+merges', async () => {
    const te = model({
      id: 'te',
      repo: 'org/te',
      role: 'text_encoder',
      subfolder: 'text_encoder',
      files: ['text_encoder/*', 'tokenizer/*'],
    })
    const s = snap('org/te')
    const base = [`${s}/text_encoder/config.json`, `${s}/text_encoder/model.safetensors`, `${s}/tokenizer/tokenizer_config.json`]
    remoteFiles(base)
    expect((await scanRemoteModels(host, catalog([te]))).models[0]!.installed).toBe(false)
    remoteFiles([...base, `${s}/tokenizer/vocab.json`, `${s}/tokenizer/merges.txt`])
    expect((await scanRemoteModels(host, catalog([te]))).models[0]!.installed).toBe(true)
    remoteFiles([...base, `${s}/tokenizer/tokenizer.json`])
    expect((await scanRemoteModels(host, catalog([te]))).models[0]!.installed).toBe(true)
  })

  it('a ComfyUI single file only needs the listed file', async () => {
    const comfy = model({ id: 'c', repo: 'org/c', format: 'comfyui', files: ['diffusion_models/x.safetensors'] })
    const s = snap('org/c')
    remoteFiles([`${s}/diffusion_models/y.safetensors`])
    expect((await scanRemoteModels(host, catalog([comfy]))).models[0]!.installed).toBe(false)
    remoteFiles([`${s}/diffusion_models/x.safetensors`])
    expect((await scanRemoteModels(host, catalog([comfy]))).models[0]!.installed).toBe(true)
  })

  it('support and full models need their entry files', async () => {
    const support = model({ id: 's', repo: 'org/s', role: 'support', files: ['model_index.json'] })
    const full = model({ id: 'f', repo: 'org/f', role: 'full' })
    remoteFiles([`${snap('org/s')}/model_index.json`, `${snap('org/f')}/transformer/config.json`])
    expect((await scanRemoteModels(host, catalog([support, full]))).models.map((m) => m.installed)).toEqual([false, false])
    remoteFiles([
      `${snap('org/s')}/model_index.json`,
      `${snap('org/s')}/scheduler/scheduler_config.json`,
      `${snap('org/f')}/model_index.json`,
    ])
    expect((await scanRemoteModels(host, catalog([support, full]))).models.map((m) => m.installed)).toEqual([true, true])
  })

  it('ignores files of other repositories and files outside snapshots', async () => {
    const comfy = model({ id: 'c', repo: 'org/c', format: 'comfyui', files: ['x.safetensors'] })
    remoteFiles([`${snap('org/other')}/x.safetensors`, `${ROOT}/hf/hub/models--org--c/blobs/x.safetensors`])
    expect((await scanRemoteModels(host, catalog([comfy]))).models[0]!.installed).toBe(false)
  })

  it('locates adapters in an HF cache or a plain folder', async () => {
    const hfLora = adapter({ id: 'hf', repo: 'org/lora' })
    const plain = adapter({ id: 'plain', repo: 'me/plain', files: ['p.safetensors'] })
    const absent = adapter({ id: 'absent', repo: 'org/none' })
    remoteFiles([`${snap('org/lora')}/a.safetensors`, `${ROOT}/me/plain/p.safetensors`])
    const result = await scanRemoteModels(host, catalog([], [hfLora, plain, absent]))
    expect(result.adapters).toEqual([
      { id: 'hf', installed: true, path: snap('org/lora') },
      { id: 'plain', installed: true, path: `${ROOT}/me/plain` },
      { id: 'absent', installed: false, path: undefined },
    ])
    expect(result.files).toBe(2)
  })

  it('propagates SSH rejections, non-zero exit codes, timeouts, aborts, and truncated listings', async () => {
    sshExec.mockRejectedValueOnce(new Error('ssh: connect refused'))
    await expect(scanRemoteModels(host, catalog([]))).rejects.toThrow('connect refused')

    // Non-zero exit code with partial stdout must fail, never masquerade as partial/empty inventory.
    sshExec.mockResolvedValueOnce({
      code: 255,
      stdout: `${snap('org/lora')}/a.safetensors\n`,
      stderr: 'ssh: connect to host gpu port 22: Connection refused',
      timedOut: false,
    })
    await expect(scanRemoteModels(host, catalog([], [adapter({ id: 'a' })]))).rejects.toThrow('Connection refused')

    // Timed-out scan with partial stdout must fail loudly.
    sshExec.mockResolvedValueOnce({
      code: -1,
      stdout: `${snap('org/lora')}/a.safetensors\n`,
      stderr: '',
      timedOut: true,
    })
    await expect(scanRemoteModels(host, catalog([], [adapter({ id: 'a' })]))).rejects.toThrow('超时')

    // Truncated scan must not silently report missing models/adapters.
    sshExec.mockResolvedValueOnce({
      code: 0,
      stdout: `${snap('org/lora')}/a.safetensors\n__MOSS_TRUNCATED__\n`,
      stderr: '',
      timedOut: false,
    })
    await expect(scanRemoteModels(host, catalog([], [adapter({ id: 'a' })]))).rejects.toThrow('超过 20000 个')

    // Aborted scan reports cancellation.
    sshExec.mockResolvedValueOnce({ code: -1, stdout: '', stderr: '', timedOut: false, aborted: true })
    await expect(scanRemoteModels(host, catalog([]))).rejects.toMatchObject({ code: 'E_CANCELED' })

    // Underlying run() stdout truncation must fail loudly rather than returning a partial inventory.
    sshExec.mockResolvedValueOnce({
      code: 0,
      stdout: `${snap('org/lora')}/a.safetensors\n`,
      stderr: '',
      timedOut: false,
      stdoutTruncated: true,
    })
    await expect(scanRemoteModels(host, catalog([], [adapter({ id: 'a' })]))).rejects.toThrow('已截断')
  })
})

describe('prepareRemote*', () => {
  it('queues the default SFT model with a stable id', async () => {
    await prepareRemoteDefaultModel(host)
    expect(startRemoteDownload).toHaveBeenCalledWith(host, {
      id: 'default-sft',
      name: '默认 MOSS-Image SFT',
      repo: 'OpenMOSS-Team/MOSS-Image-SFT',
      revision: 'main',
      files: [],
      sizeBytes: 0,
    })
  })

  it('distinguishes models from adapters', async () => {
    await prepareRemoteModel(host, model({ id: 'm' }))
    expect(startRemoteDownload).toHaveBeenLastCalledWith(host, expect.objectContaining({ id: 'm' }), 'model')
    await prepareRemoteModel(host, adapter({ id: 'a' }))
    expect(startRemoteDownload).toHaveBeenLastCalledWith(host, expect.objectContaining({ id: 'a' }), 'adapter')
  })
})

describe('adapter detection', () => {
  it('needs every listed file, not just any file from the repo', async () => {
    const dmd = adapter({ id: 'dmd', repo: 'org/dmd', files: ['lora.safetensors', 'time_embedding.safetensors'] })
    remoteFiles([`${snap('org/dmd')}/lora.safetensors`])
    expect((await scanRemoteModels(host, catalog([], [dmd]))).adapters[0]).toEqual({ id: 'dmd', installed: false, path: undefined })
    remoteFiles([`${snap('org/dmd')}/lora.safetensors`, `${snap('org/dmd')}/time_embedding.safetensors`])
    expect((await scanRemoteModels(host, catalog([], [dmd]))).adapters[0]).toEqual({ id: 'dmd', installed: true, path: snap('org/dmd') })
  })

  it('does not count a different file in the same repo or a repo with a matching prefix', async () => {
    const lora = adapter({ id: 'l', repo: 'org/lora', files: ['a.safetensors'] })
    remoteFiles([`${snap('org/lora')}/README.json`, `${snap('org/lora')}/other.safetensors`, `${snap('org/lora-v2')}/a.safetensors`])
    expect((await scanRemoteModels(host, catalog([], [lora]))).adapters[0]!.installed).toBe(false)
  })

  it('resolves branch revisions through HF refs/*, enforces pinned SHAs, and flags unresolved multi-snapshot ambiguity', async () => {
    const shaOld = '1'.repeat(40)
    const shaLatest = 'f'.repeat(40)
    const loraMain = adapter({ id: 'destripe', repo: 'nynxz/MOSS-Image', revision: 'main', files: ['loras/w.safetensors'] })
    const refLine = `REF\t${ROOT}/hf/hub/models--nynxz--MOSS-Image/refs/main\t${shaLatest}`

    // With refs/main pointing at shaLatest, picks shaLatest even though shaOld sorts first lexicographically.
    remoteFiles([
      `${snap('nynxz/MOSS-Image', shaOld)}/loras/w.safetensors`,
      `${snap('nynxz/MOSS-Image', shaLatest)}/loras/w.safetensors`,
      refLine,
    ])
    expect((await scanRemoteModels(host, catalog([], [loraMain]))).adapters[0]).toEqual({
      id: 'destripe',
      installed: true,
      path: snap('nynxz/MOSS-Image', shaLatest),
    })

    // When refs/main points at an incomplete/missing snapshot, never silently falls back to an older snapshot.
    const refBroken = `REF\t${ROOT}/hf/hub/models--nynxz--MOSS-Image/refs/main\t${'9'.repeat(40)}`
    remoteFiles([`${snap('nynxz/MOSS-Image', shaOld)}/loras/w.safetensors`, refBroken])
    expect((await scanRemoteModels(host, catalog([], [loraMain]))).adapters[0]).toEqual({
      id: 'destripe',
      installed: false,
      path: undefined,
    })

    // Corrupt or empty refs/main must not be filtered out and silently fall back to an old snapshot.
    const refCorrupt = `REF\t${ROOT}/hf/hub/models--nynxz--MOSS-Image/refs/main\tnot-a-valid-sha`
    remoteFiles([`${snap('nynxz/MOSS-Image', shaOld)}/loras/w.safetensors`, refCorrupt])
    expect((await scanRemoteModels(host, catalog([], [loraMain]))).adapters[0]).toEqual({
      id: 'destripe',
      installed: false,
      path: undefined,
    })
    const refEmpty = `REF\t${ROOT}/hf/hub/models--nynxz--MOSS-Image/refs/main\t`
    remoteFiles([`${snap('nynxz/MOSS-Image', shaOld)}/loras/w.safetensors`, refEmpty])
    expect((await scanRemoteModels(host, catalog([], [loraMain]))).adapters[0]).toEqual({
      id: 'destripe',
      installed: false,
      path: undefined,
    })

    // A branch-named snapshot folder (`snapshots/main`) must not bypass a valid or corrupt `refs/main`.
    remoteFiles([
      `${snap('nynxz/MOSS-Image', 'main')}/loras/w.safetensors`,
      `${snap('nynxz/MOSS-Image', shaLatest)}/loras/w.safetensors`,
      refLine,
    ])
    expect((await scanRemoteModels(host, catalog([], [loraMain]))).adapters[0]).toEqual({
      id: 'destripe',
      installed: true,
      path: snap('nynxz/MOSS-Image', shaLatest),
    })
    remoteFiles([
      `${snap('nynxz/MOSS-Image', 'main')}/loras/w.safetensors`,
      `${snap('nynxz/MOSS-Image', shaOld)}/loras/w.safetensors`,
      refCorrupt,
    ])
    expect((await scanRemoteModels(host, catalog([], [loraMain]))).adapters[0]).toEqual({
      id: 'destripe',
      installed: false,
      path: undefined,
    })

    // Multiple complete snapshots without a matching ref are reported as ambiguous, never guessed alphabetically.
    remoteFiles([`${snap('nynxz/MOSS-Image', shaOld)}/loras/w.safetensors`, `${snap('nynxz/MOSS-Image', shaLatest)}/loras/w.safetensors`])
    const ambiguousInv = await scanRemoteModels(host, catalog([], [loraMain]))
    expect(ambiguousInv.adapters[0]).toEqual({ id: 'destripe', installed: false, path: undefined, ambiguous: true })
    expect(() => planRemoteCatalogAdapterFile(loraMain, ambiguousInv)).toThrow('多个')

    // A pinned commit SHA requires an exact match and never falls back to another snapshot or an unverified plain folder.
    const pinned = adapter({ id: 'pinned', repo: 'nynxz/MOSS-Image', revision: shaLatest, files: ['loras/w.safetensors'] })
    remoteFiles([`${snap('nynxz/MOSS-Image', shaOld)}/loras/w.safetensors`])
    expect((await scanRemoteModels(host, catalog([], [pinned]))).adapters[0]).toEqual({
      id: 'pinned',
      installed: false,
      path: undefined,
    })
    remoteFiles([`${ROOT}/nynxz/MOSS-Image/loras/w.safetensors`])
    expect((await scanRemoteModels(host, catalog([], [pinned]))).adapters[0]).toEqual({
      id: 'pinned',
      installed: false,
      path: undefined,
    })
    remoteFiles([`${snap('nynxz/MOSS-Image', shaOld)}/loras/w.safetensors`, `${snap('nynxz/MOSS-Image', shaLatest)}/loras/w.safetensors`])
    expect((await scanRemoteModels(host, catalog([], [pinned]))).adapters[0]).toEqual({
      id: 'pinned',
      installed: true,
      path: snap('nynxz/MOSS-Image', shaLatest),
    })
  })

  it('picks a deterministic snapshot and prefers an exact revision match', async () => {
    const lora = adapter({ id: 'l', repo: 'org/lora', revision: 'rev-target', files: ['loras/w.safetensors'] })
    remoteFiles([`${snap('org/lora', 'aaa')}/loras/w.safetensors`, `${snap('org/lora', 'rev-target')}/loras/w.safetensors`])
    expect((await scanRemoteModels(host, catalog([], [lora]))).adapters[0]).toEqual({
      id: 'l',
      installed: true,
      path: snap('org/lora', 'rev-target'),
    })
  })
})

describe('planRemoteCatalogAdapterFile and verifyRemoteAdapterFiles', () => {
  it('plans a single nested safetensors weight and rejects dmd, local, ambiguous or unsafe entries', () => {
    const nested = adapter({ id: 'destripe', repo: 'org/destripe', files: ['loras/moss_destripe.safetensors', 'README.md'] })
    const inv = { adapters: [{ id: 'destripe', installed: true, path: snap('org/destripe') }] }
    expect(planRemoteCatalogAdapterFile(nested, inv)).toBe(`${snap('org/destripe')}/loras/moss_destripe.safetensors`)
    expect(planRemoteCatalogAdapterFile(nested, { adapters: [] })).toBeNull()
    expect(() => planRemoteCatalogAdapterFile(adapter({ id: 'dmd', kind: 'dmd' }), inv)).toThrow('加速组件')
    expect(() => planRemoteCatalogAdapterFile(adapter({ id: 'loc', provider: 'local' }), inv)).toThrow('仅在本机可用')
    expect(() => planRemoteCatalogAdapterFile(adapter({ id: 'destripe', files: ['a.safetensors', 'b.safetensors'] }), inv)).toThrow(
      '权重文件不明确',
    )
    expect(() => planRemoteCatalogAdapterFile(adapter({ id: 'destripe', files: ['../escape.safetensors'] }), inv)).toThrow('路径非法')
  })

  it('verifies planned files in one SSH round-trip and reports missing indices', async () => {
    sshExec.mockResolvedValueOnce({ code: 0, stdout: '1\n', stderr: '', timedOut: false })
    const missing = await verifyRemoteAdapterFiles(host, ['/m/a.safetensors', '/m/b.safetensors'])
    expect(missing).toEqual([1])
    expect(sshExec).toHaveBeenCalledTimes(1)
    expect(String(sshExec.mock.calls[0]![1])).toContain("test -f '/m/a.safetensors' -a -r '/m/a.safetensors' -a -s '/m/a.safetensors'")
    await expect(verifyRemoteAdapterFiles(host, ['relative.safetensors'])).rejects.toThrow('路径非法')
  })
})

describe('deleteRemoteModels', () => {
  const sft = snap('OpenMOSS-Team/MOSS-Image-SFT')
  const dit = model({ id: 'dit', repo: 'OpenMOSS-Team/MOSS-Image-SFT', subfolder: 'transformer', files: ['transformer/*'] })
  const vae = model({ id: 'vae', role: 'vae', repo: 'OpenMOSS-Team/MOSS-Image-SFT', subfolder: 'vae', files: ['vae/*'] })
  const files = [
    `${sft}/transformer/config.json`,
    `${sft}/transformer/diffusion_pytorch_model.safetensors`,
    `${sft}/vae/config.json`,
    `${sft}/vae/diffusion_pytorch_model.safetensors`,
  ]

  it('deletes only the removed part of a shared snapshot', async () => {
    sshExec.mockResolvedValueOnce({ code: 0, stdout: files.join('\n'), stderr: '', timedOut: false })
    sshExec.mockResolvedValueOnce({ code: 0, stdout: '', stderr: '', timedOut: false })
    const { deleteRemoteModels } = await import('@main/services/remoteModels')
    const result = await deleteRemoteModels(host, catalog([dit, vae]), ['dit'])
    expect(result.removed).toEqual([`${sft}/transformer`])
    const script = String(sshExec.mock.calls[1]![1])
    expect(script).toContain(`rm -rf -- '${sft}/transformer'`)
    expect(script).not.toMatch(new RegExp(`rm -rf -- '${sft}'( |$)`))
    expect(script).not.toContain(`'${sft}/vae'`)
  })

  it('refuses when the entry is not on the host and reports a failed command', async () => {
    const { deleteRemoteModels } = await import('@main/services/remoteModels')
    sshExec.mockResolvedValueOnce({ code: 0, stdout: '', stderr: '', timedOut: false })
    await expect(deleteRemoteModels(host, catalog([dit, vae]), ['dit'])).rejects.toThrow('找不到要删除的文件')
    sshExec.mockResolvedValueOnce({ code: 0, stdout: files.join('\n'), stderr: '', timedOut: false })
    sshExec.mockResolvedValueOnce({ code: 1, stdout: '', stderr: 'Permission denied', timedOut: false })
    await expect(deleteRemoteModels(host, catalog([dit, vae]), ['dit'])).rejects.toThrow('Permission denied')
  })
})

function findBash(): { bin: string; toPosix: (path: string) => string } | null {
  if (process.platform !== 'win32') return { bin: 'bash', toPosix: (path) => path }
  for (const candidate of [
    join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
    join(process.env['ProgramW6432'] ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
  ]) {
    if (existsSync(candidate)) {
      return {
        bin: candidate,
        toPosix: (path) => path.replace(/^([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}`).replace(/\\/g, '/'),
      }
    }
  }
  return null
}

describe('real Bash scan execution and run() stdout truncation', () => {
  it('executes buildRemoteModelScanCommand in real Bash across valid, empty/corrupt ref, missing, non-dir, and truncated trees', async () => {
    const bash = findBash()
    if (!bash) return
    const tempDir = mkdtempSync(join(tmpdir(), 'moss-remote-scan-'))
    const tempPosix = bash.toPosix(tempDir)
    try {
      const shaOld = '1'.repeat(40)
      const shaLatest = 'f'.repeat(40)
      const repoDir = join(tempDir, 'hf', 'hub', 'models--nynxz--MOSS-Image')
      const oldDir = join(repoDir, 'snapshots', shaOld, 'loras')
      const latestDir = join(repoDir, 'snapshots', shaLatest, 'loras')
      const refsDir = join(repoDir, 'refs')
      mkdirSync(oldDir, { recursive: true })
      mkdirSync(latestDir, { recursive: true })
      mkdirSync(refsDir, { recursive: true })
      writeFileSync(join(oldDir, 'w.safetensors'), 'old-weights')
      writeFileSync(join(latestDir, 'w.safetensors'), 'latest-weights')
      // Empty 0-byte weight must be ignored by -size +0c.
      writeFileSync(join(tempDir, 'empty.safetensors'), '')
      // HF hub writes refs/main without a trailing newline.
      writeFileSync(join(refsDir, 'main'), shaLatest)

      // When the platform allows symlinks, verify valid HF blob symlinks are kept while broken/empty symlinks at batch end do not fail find.
      let symlinksTested = false
      const blobsDir = join(repoDir, 'blobs')
      mkdirSync(blobsDir, { recursive: true })
      writeFileSync(join(blobsDir, 'blob-good'), 'linked-weights')
      try {
        symlinkSync(join(blobsDir, 'blob-good'), join(latestDir, 'linked.safetensors'))
        symlinkSync(join(tempDir, 'empty.safetensors'), join(tempDir, 'z_empty_link.safetensors'))
        symlinkSync(join(tempDir, 'does-not-exist.safetensors'), join(tempDir, 'z_broken_link.safetensors'))
        symlinksTested = true
      } catch {
        // Non-elevated Windows without Developer Mode cannot create symlinks; POSIX CI always exercises this branch.
      }

      remoteAbsolute.mockImplementation(async (_host: unknown, path: string) => bash.toPosix(path))
      sshExec.mockImplementation(async (_host: unknown, command: string, timeoutMs?: number) =>
        run(bash.bin, ['-c', command], { timeoutMs: timeoutMs ?? 30_000 }),
      )

      const loraMain = adapter({ id: 'destripe', repo: 'nynxz/MOSS-Image', revision: 'main', files: ['loras/w.safetensors'] })
      const inv = await scanRemoteModels(host, catalog([], [loraMain]), tempDir)
      expect(inv.adapters[0]).toEqual({
        id: 'destripe',
        installed: true,
        path: `${tempPosix}/hf/hub/models--nynxz--MOSS-Image/snapshots/${shaLatest}`,
      })
      expect(inv.files).toBe(symlinksTested ? 3 : 2)

      // Corrupt refs/main and empty refs/main must refuse to fall back to shaOld.
      rmSync(latestDir, { recursive: true, force: true })
      writeFileSync(join(refsDir, 'main'), 'not-a-sha\n')
      expect((await scanRemoteModels(host, catalog([], [loraMain]), tempDir)).adapters[0]).toEqual({
        id: 'destripe',
        installed: false,
        path: undefined,
      })
      writeFileSync(join(refsDir, 'main'), '')
      expect((await scanRemoteModels(host, catalog([], [loraMain]), tempDir)).adapters[0]).toEqual({
        id: 'destripe',
        installed: false,
        path: undefined,
      })

      // Missing modelsRoot exits 0 with an empty inventory.
      const missingInv = await scanRemoteModels(host, catalog([], [loraMain]), join(tempDir, 'no-such-dir'))
      expect(missingInv.files).toBe(0)
      expect(missingInv.adapters[0]!.installed).toBe(false)

      // Non-directory modelsRoot fails loudly with exit code 2.
      const notADir = join(tempDir, 'plain-file')
      writeFileSync(notADir, 'x')
      await expect(scanRemoteModels(host, catalog([], [loraMain]), notADir)).rejects.toThrow('不可读')

      // Truncation sentinel when file count exceeds maxFiles exits 0 with __MOSS_TRUNCATED__ marker.
      const truncDir = join(tempDir, 'trunc')
      mkdirSync(truncDir, { recursive: true })
      writeFileSync(join(truncDir, '1.safetensors'), 'a')
      writeFileSync(join(truncDir, '2.safetensors'), 'b')
      writeFileSync(join(truncDir, '3.safetensors'), 'c')
      const truncRun = await run(bash.bin, ['-c', buildRemoteModelScanCommand(bash.toPosix(truncDir), 2)], { timeoutMs: 15_000 })
      expect(truncRun.code).toBe(0)
      expect(truncRun.stdout).toContain('__MOSS_TRUNCATED__')
    } finally {
      remoteAbsolute.mockImplementation(async (_host: unknown, path: string) => path.replace(/^~/, '/home/u'))
      rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('flags stdoutTruncated when a child process exceeds run() stdout cap', async () => {
    const res = await run(process.execPath, ['-e', "process.stdout.write('a'.repeat(4_100_000))"], { timeoutMs: 15_000 })
    expect(res.code).toBe(0)
    expect(res.stdoutTruncated).toBe(true)
    expect(res.stdout.length).toBeLessThanOrEqual(4_000_000)
  })
})
