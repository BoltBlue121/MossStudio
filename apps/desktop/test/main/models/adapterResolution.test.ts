import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdapterEntry, Catalog, Settings, TrainingHost } from '@shared/types'

const resolveAdapterFile = vi.hoisted(() => vi.fn<(settings: Settings, id: string) => Promise<string | null>>())
const findAdapterName = vi.hoisted(() => vi.fn<(settings: Settings, id: string) => Promise<string>>())
const getCatalog = vi.hoisted(() => vi.fn<(settings: Settings) => Promise<Catalog>>())
const getTrainingHost = vi.hoisted(() => vi.fn<(settings: Settings, id: string) => TrainingHost | undefined>())
const scanRemoteModels = vi.hoisted(() => vi.fn())
const verifyRemoteAdapterFiles = vi.hoisted(() => vi.fn())
vi.mock('@main/services/models', () => ({ resolveAdapterFile, findAdapterName, getCatalog }))
vi.mock('@main/services/trainingHosts', () => ({ getTrainingHost }))
vi.mock('@main/services/remoteModels', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@main/services/remoteModels')>()
  return { ...actual, scanRemoteModels, verifyRemoteAdapterFiles }
})

import { AdapterResolutionError, resolveCanvasAdapters } from '@main/services/adapterResolution'

const settings = { modelsRoot: '/models' } as Settings
const sshHost: TrainingHost = {
  id: 'gpu-box',
  name: 'GPU Box',
  kind: 'ssh',
  host: 'gpu.lab',
  user: 'me',
  trainerRoot: '~/t',
  status: 'ok',
}
const catalogAdapter = (patch: Partial<AdapterEntry>): AdapterEntry => ({
  id: 'lora-destripe',
  name: 'Destripe LoRA',
  provider: 'hf',
  repo: 'org/destripe',
  revision: 'main',
  kind: 'lora',
  license: 'apache-2.0',
  files: ['loras/moss_sft_destripe_top64_bf16.safetensors'],
  sizeBytes: 100,
  tags: [],
  installed: false,
  installedBytes: 0,
  ...patch,
})
const remoteCatalog = (adapters: AdapterEntry[]): Catalog => ({
  models: [],
  bundles: [],
  adapters,
  updatedAt: '',
  source: 'builtin',
})

beforeEach(() => {
  resolveAdapterFile
    .mockReset()
    .mockImplementation(async (_s, id) => (id.startsWith('missing') ? null : `/models/adapters/${id}/w.safetensors`))
  findAdapterName.mockReset().mockImplementation(async (_s, id) => `Name of ${id}`)
  getCatalog
    .mockReset()
    .mockResolvedValue(
      remoteCatalog([
        catalogAdapter({}),
        catalogAdapter({ id: 'lora-style', name: 'Style LoRA', repo: 'org/style', files: ['pytorch_lora_weights.safetensors'] }),
        catalogAdapter({ id: 'dmd-8', name: 'DMD 8', kind: 'dmd', files: ['lora.safetensors', 'time_embedding.safetensors'] }),
        catalogAdapter({ id: 'lora-local', name: 'Local LoRA', provider: 'local', repo: '', files: ['local.safetensors'] }),
      ]),
    )
  getTrainingHost.mockReset().mockImplementation((_s, id) => (id === 'gpu-box' ? sshHost : undefined))
  scanRemoteModels.mockReset().mockResolvedValue({
    root: '/home/me/.mossstudio/models',
    files: 2,
    models: [],
    adapters: [
      { id: 'lora-destripe', installed: true, path: '/home/me/.mossstudio/models/hf/hub/models--org--destripe/snapshots/rev1' },
      { id: 'lora-style', installed: true, path: '/home/me/.mossstudio/models/hf/hub/models--org--style/snapshots/rev2' },
    ],
  })
  verifyRemoteAdapterFiles.mockReset().mockResolvedValue([])
})

describe('resolveCanvasAdapters', () => {
  it('returns nothing for empty or malformed input without touching the library', async () => {
    for (const input of [undefined, null, 'x', [], [{ id: '../escape' }, { id: '' }, 3]]) {
      expect(await resolveCanvasAdapters(settings, input)).toEqual([])
    }
    expect(resolveAdapterFile).not.toHaveBeenCalled()
  })

  it('resolves ids to weight files with normalised strengths, dropping duplicates', async () => {
    const result = await resolveCanvasAdapters(settings, [
      { id: 'style', strength: 0.856 },
      { id: 'style', strength: 2 },
      { id: 'detail', strength: 9 },
      { id: 'soft', strength: 'abc' },
    ])
    expect(result).toEqual([
      { path: '/models/adapters/style/w.safetensors', strength: 0.86 },
      { path: '/models/adapters/detail/w.safetensors', strength: 2 },
      { path: '/models/adapters/soft/w.safetensors', strength: 1 },
    ])
    expect(resolveAdapterFile).toHaveBeenCalledWith(settings, 'style')
  })

  it('skips a LoRA at strength 0: neither required nor sent, here or remotely', async () => {
    expect(
      await resolveCanvasAdapters(settings, [
        { id: 'missing-off', strength: 0 },
        { id: 'style', strength: 1 },
      ]),
    ).toEqual([{ path: '/models/adapters/style/w.safetensors', strength: 1 }])
    expect(await resolveCanvasAdapters(settings, [{ id: 'style', strength: 0 }], { hostId: 'gpu-box' })).toEqual([])
    expect(resolveAdapterFile).not.toHaveBeenCalledWith(settings, 'missing-off')
  })

  it('fails loudly, naming every missing adapter', async () => {
    const error = await resolveCanvasAdapters(settings, [{ id: 'missing-a' }, { id: 'ok' }, { id: 'missing-b' }]).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AdapterResolutionError)
    expect((error as Error).message).toContain('「Name of missing-a」「Name of missing-b」')
  })

  it('treats a resolver exception as missing and falls back to the id for the name', async () => {
    resolveAdapterFile.mockRejectedValue(new Error('disk gone'))
    findAdapterName.mockRejectedValue(new Error('index gone'))
    await expect(resolveCanvasAdapters(settings, [{ id: 'style' }])).rejects.toThrow('「style」')
  })

  it('resolves installed catalog LoRAs on an SSH host, preserving order and ignoring client paths', async () => {
    const result = await resolveCanvasAdapters(
      settings,
      [
        { id: 'lora-destripe', strength: 0.856, path: '/etc/passwd' },
        { id: 'lora-style', strength: 1.2 },
        { id: 'lora-local', strength: 0 },
      ],
      { hostId: 'gpu-box' },
    )
    expect(result).toEqual([
      {
        path: '/home/me/.mossstudio/models/hf/hub/models--org--destripe/snapshots/rev1/loras/moss_sft_destripe_top64_bf16.safetensors',
        strength: 0.86,
      },
      { path: '/home/me/.mossstudio/models/hf/hub/models--org--style/snapshots/rev2/pytorch_lora_weights.safetensors', strength: 1.2 },
    ])
    expect(resolveAdapterFile).not.toHaveBeenCalled()
    expect(verifyRemoteAdapterFiles).toHaveBeenCalledWith(
      sshHost,
      [
        '/home/me/.mossstudio/models/hf/hub/models--org--destripe/snapshots/rev1/loras/moss_sft_destripe_top64_bf16.safetensors',
        '/home/me/.mossstudio/models/hf/hub/models--org--style/snapshots/rev2/pytorch_lora_weights.safetensors',
      ],
      undefined,
    )
    // No adapters means nothing to scan remotely.
    scanRemoteModels.mockClear()
    expect(await resolveCanvasAdapters(settings, [], { hostId: 'gpu-box' })).toEqual([])
    expect(scanRemoteModels).not.toHaveBeenCalled()
  })

  it('refuses dmd, local-only, shared, unknown, missing or unreadable LoRAs on an SSH host', async () => {
    await expect(resolveCanvasAdapters(settings, [{ id: 'dmd-8', strength: 1 }], { hostId: 'gpu-box' })).rejects.toThrow('加速组件')
    await expect(resolveCanvasAdapters(settings, [{ id: 'lora-local', strength: 1 }], { hostId: 'gpu-box' })).rejects.toThrow(
      '仅在本机可用',
    )
    await expect(
      resolveCanvasAdapters(settings, [{ id: 'shared-0123456789abcdef01234567', strength: 1 }], { hostId: 'gpu-box' }),
    ).rejects.toThrow('仅在本机可用')
    await expect(resolveCanvasAdapters(settings, [{ id: 'not-in-catalog', strength: 1 }], { hostId: 'gpu-box' })).rejects.toThrow(
      '找不到模型库中的 LoRA',
    )
    expect(scanRemoteModels).not.toHaveBeenCalled()

    // Missing from remote inventory and unreadable remote file both report cleanly.
    scanRemoteModels.mockResolvedValueOnce({
      root: '/home/me/.mossstudio/models',
      files: 1,
      models: [],
      adapters: [{ id: 'lora-destripe', installed: true, path: '/home/me/.mossstudio/models/hf/hub/models--org--destripe/snapshots/rev1' }],
    })
    verifyRemoteAdapterFiles.mockResolvedValueOnce([0])
    const error = await resolveCanvasAdapters(
      settings,
      [
        { id: 'lora-destripe', strength: 1 },
        { id: 'lora-style', strength: 1 },
      ],
      { hostId: 'gpu-box' },
    ).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AdapterResolutionError)
    expect((error as Error).message).toContain('GPU Box')
    expect((error as Error).message).toContain('「Style LoRA」')
    expect((error as Error).message).toContain('「Destripe LoRA」')
  })

  it('strictly validates malformed, over-cap, out-of-range or unknown-host SSH LoRA inputs and propagates scan errors', async () => {
    await expect(resolveCanvasAdapters(settings, 'bad', { hostId: 'gpu-box' })).rejects.toThrow(AdapterResolutionError)
    await expect(resolveCanvasAdapters(settings, [{ id: '../escape', strength: 1 }], { hostId: 'gpu-box' })).rejects.toThrow(
      AdapterResolutionError,
    )
    await expect(resolveCanvasAdapters(settings, [{ id: 'lora-style', strength: 3 }], { hostId: 'gpu-box' })).rejects.toThrow(
      AdapterResolutionError,
    )
    // Empty/whitespace strength strings must be rejected, not coerced to 0, and malformed duplicates must fail too.
    await expect(resolveCanvasAdapters(settings, [{ id: 'lora-style', strength: '' }], { hostId: 'gpu-box' })).rejects.toThrow(
      AdapterResolutionError,
    )
    await expect(resolveCanvasAdapters(settings, [{ id: 'lora-style', strength: '   ' }], { hostId: 'gpu-box' })).rejects.toThrow(
      AdapterResolutionError,
    )
    await expect(
      resolveCanvasAdapters(
        settings,
        [
          { id: 'lora-style', strength: 1 },
          { id: 'lora-style', strength: 9 },
        ],
        { hostId: 'gpu-box' },
      ),
    ).rejects.toThrow(AdapterResolutionError)
    const onRemoteResolved = vi.fn()
    await resolveCanvasAdapters(settings, [{ id: 'lora-style', strength: 0.5 }], { hostId: 'gpu-box', onRemoteResolved })
    expect(onRemoteResolved).toHaveBeenCalledWith(
      expect.objectContaining({
        adapters: [{ id: 'lora-style', strength: 0.5 }],
        inventory: expect.objectContaining({ root: '/home/me/.mossstudio/models' }),
      }),
    )
    const tooMany = Array.from({ length: 17 }, (_, i) => ({ id: `lora-${i}`, strength: 1 }))
    await expect(resolveCanvasAdapters(settings, tooMany, { hostId: 'gpu-box' })).rejects.toThrow('最多叠加 16 个 LoRA')
    await expect(resolveCanvasAdapters(settings, [{ id: 'lora-style', strength: 1 }], { hostId: 'missing-host' })).rejects.toThrow(
      '远端引擎主机不存在',
    )
    scanRemoteModels.mockRejectedValueOnce(new Error('ssh: connection refused'))
    await expect(resolveCanvasAdapters(settings, [{ id: 'lora-style', strength: 1 }], { hostId: 'gpu-box' })).rejects.toThrow(
      'connection refused',
    )
  })
})
