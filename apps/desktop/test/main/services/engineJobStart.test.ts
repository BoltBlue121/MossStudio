import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineFeatures } from '@shared/types'
import { cliEngineFeatures } from '@shared/cliEngine'
import { codedError, errorCode } from '@main/lib/codedError'
import { useTempDataRoot } from '@test/helpers/tempDir'

const connectWorkerHost = vi.hoisted(() => vi.fn())
const workerEngineFeatures = vi.hoisted(() => vi.fn())
const resolveRemoteWorkerAdapters = vi.hoisted(() => vi.fn())
const workerHost = { id: 'host-worker', kind: 'ssh', remoteBackend: 'worker-daemon' }
vi.mock('@main/services/workerHostManager', () => ({
  connectWorkerHost,
  workerEngineFeatures,
  isWorkerDaemonHost: (host: unknown) => host === workerHost,
  listActiveWorkerProfiles: () => [{ id: 'render', hostId: 'host-worker' }],
}))
vi.mock('@main/services/trainingHosts', () => ({
  getTrainingHost: (_settings: unknown, id: string) => (id === 'host-worker' ? workerHost : undefined),
}))
vi.mock('@main/services/remoteWorker', () => ({ resolveRemoteWorkerAdapters }))

const startEngineJob = vi.hoisted(() => vi.fn())
const cancelJob = vi.hoisted(() => vi.fn(async () => null))
const getEngineFeatures = vi.hoisted(() => vi.fn())
const resolveCanvasAdapters = vi.hoisted(() => vi.fn())
vi.mock('@main/services/supervisor', () => ({ startEngineJob, cancelJob }))
vi.mock('@main/services/engineFeatures', () => ({ getEngineFeatures }))
vi.mock('@main/services/adapterResolution', () => ({ resolveCanvasAdapters }))

const dataRoot = useTempDataRoot()
let start: typeof import('@main/services/engineJobStart')

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const features: EngineFeatures = {
  preview: true,
  imageInput: true,
  control: true,
  references: true,
  hires: true,
  samplers: true,
  lora: true,
  values: {},
}

function put(path: string): string {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, PNG)
  return path
}

beforeEach(async () => {
  vi.resetModules()
  connectWorkerHost.mockReset().mockResolvedValue({ id: 'render', hostId: workerHost.id })
  workerEngineFeatures.mockReset().mockResolvedValue({ ...features, values: { sampler: ['euler'], scheduler: ['moss'] } })
  resolveRemoteWorkerAdapters.mockReset()
  startEngineJob.mockReset().mockImplementation(async (input: unknown) => ({ id: 'job-1', input }))
  cancelJob.mockReset().mockResolvedValue(null)
  getEngineFeatures.mockReset().mockResolvedValue(features)
  resolveCanvasAdapters.mockReset().mockResolvedValue([{ path: '/m/lora.safetensors', strength: 1 }])
  mkdirSync(join(dataRoot(), 'outputs'), { recursive: true })
  start = await import('@main/services/engineJobStart')
})

const base = {
  prompt: 'a cat',
  width: 1024,
  height: 1024,
  steps: 20,
  cfg: 4,
  seed: 1,
  projectId: 'project-1',
  adapters: [{ id: 'lora', strength: 1 }],
}

describe('startRequestedEngineJob', () => {
  it('resolves worker adapters without invoking the local engine', async () => {
    const profile = { id: 'render', hostId: 'host-worker', kind: 'worker-daemon', label: 'Worker', baseUrl: 'http://127.0.0.1:1234' }
    connectWorkerHost.mockResolvedValue(profile)
    resolveRemoteWorkerAdapters.mockResolvedValue([{ path: 'style.safetensors', strength: 1 }])
    await start.startRequestedEngineJob({ ...base, hostId: 'host-worker', modelBinding: { bundleId: 'remote-worker:render' } })
    expect(connectWorkerHost).toHaveBeenCalledWith(workerHost)
    expect(resolveRemoteWorkerAdapters).toHaveBeenCalledWith(profile, base.adapters)
    expect(resolveCanvasAdapters).not.toHaveBeenCalled()
    expect(getEngineFeatures).not.toHaveBeenCalled()
    expect(startEngineJob).toHaveBeenCalledWith(expect.objectContaining({ adapters: [{ path: 'style.safetensors', strength: 1 }] }))
  })

  it.each([undefined, { bundleId: 'ordinary-local-model' }])('routes a worker host without a virtual model (%j)', async (modelBinding) => {
    const profile = { id: 'render', hostId: 'host-worker' }
    connectWorkerHost.mockResolvedValue(profile)
    resolveRemoteWorkerAdapters.mockResolvedValue([{ path: 'style.safetensors', strength: 1 }])
    await start.startRequestedEngineJob({ ...base, hostId: 'host-worker', deviceUuid: 'GPU-local', modelBinding })
    expect(connectWorkerHost).toHaveBeenCalledWith(workerHost)
    expect(resolveRemoteWorkerAdapters).toHaveBeenCalledWith(profile, base.adapters)
    expect(resolveCanvasAdapters).not.toHaveBeenCalled()
    expect(getEngineFeatures).not.toHaveBeenCalled()
    expect(startEngineJob).toHaveBeenCalledWith(
      expect.objectContaining({ hostId: 'host-worker', deviceUuid: undefined, adapters: [{ path: 'style.safetensors', strength: 1 }] }),
    )
  })

  it('resolves the legacy virtual model to its active host', async () => {
    connectWorkerHost.mockResolvedValue({ id: 'render', hostId: 'host-worker' })
    resolveRemoteWorkerAdapters.mockResolvedValue([])
    await start.startRequestedEngineJob({ ...base, modelBinding: { bundleId: 'remote-worker:render' } })
    expect(startEngineJob).toHaveBeenCalledWith(expect.objectContaining({ hostId: 'host-worker' }))
  })

  it.each([
    { initImage: { path: '/image.png', strength: 0.5 } },
    { initImage: { path: '/image.png', strength: 0.5 }, sampling: { sampler: 'euler' } },
    { init: { path: '/image.png' } },
    { mask: { path: '/mask.png' } },
    { control: { images: [{ path: '/depth.png' }] } },
    { references: { paths: ['/ref.png'] } },
    { visionReferences: { paths: ['/ref.png'] } },
    { styles: { links: [{ canvasId: 'style-1' }] } },
    { sampling: { sampler: 'euler', hires: { width: 2048, height: 2048 } } },
    { sampling: { sampler: 'euler', hires: null } },
    { sampling: { sampler: 'euler', shift: 1 } },
    { sampling: { cfgTruncation: 0 } },
    { sampling: { stepCache: 'off' } },
    { sampling: { sampler: 'euler', prompt: 'unexpected' } },
    { sampling: ['euler'] },
    { sampling: null },
    { sampling: {} },
  ])('rejects pictures and advanced or malformed Worker sampling before connecting: %j', async (input) => {
    await expect(start.startRequestedEngineJob({ ...base, hostId: workerHost.id, ...input })).rejects.toMatchObject({
      code: 'E_WORKER_UNSUPPORTED',
    })
    expect(connectWorkerHost).not.toHaveBeenCalled()
    expect(startEngineJob).not.toHaveBeenCalled()
  })

  it.each([{ scheduler: 'moss' }, { sampler: 'euler', scheduler: 'moss' }])('queues negotiated Worker sampling: %j', async (sampling) => {
    await start.startRequestedEngineJob({ ...base, hostId: workerHost.id, sampling })
    expect(startEngineJob).toHaveBeenCalledWith(expect.objectContaining({ hostId: workerHost.id, sampling }))
  })

  it.each([
    [true, { sampler: ['euler'] }, { sampler: 'unknown' }],
    [true, { sampler: ['euler'], scheduler: ['moss'] }, { sampler: 'euler', scheduler: 'euler' }],
    [true, { sampler: ['euler'] }, { scheduler: 'moss' }],
    [true, { sampler: [] }, { sampler: 'euler' }],
    [true, { sampler: ['1'] }, { sampler: 1 }],
    [false, { sampler: ['euler'] }, { sampler: 'euler' }],
  ] as const)('refuses unnegotiated Worker choices (samplers=%s, values=%j, request=%j)', async (samplers, values, sampling) => {
    workerEngineFeatures.mockResolvedValue({ ...features, samplers, values })
    await expect(start.startRequestedEngineJob({ ...base, hostId: workerHost.id, sampling })).rejects.toMatchObject({
      code: 'E_WORKER_UNSUPPORTED',
    })
    expect(resolveRemoteWorkerAdapters).not.toHaveBeenCalled()
    expect(startEngineJob).not.toHaveBeenCalled()
  })

  it('starts a plain job without LoRAs without asking the engine anything', async () => {
    resolveCanvasAdapters.mockResolvedValue([])
    await start.startRequestedEngineJob({ ...base, adapters: [] })
    expect(startEngineJob).toHaveBeenCalledWith({ ...base, adapters: [] })
    expect(getEngineFeatures).not.toHaveBeenCalled()
  })

  it('resolves LoRAs and checks the target engine takes them', async () => {
    await start.startRequestedEngineJob({ ...base, deviceUuid: 'GPU-a' })
    expect(startEngineJob).toHaveBeenCalledWith({ ...base, deviceUuid: 'GPU-a', adapters: [{ path: '/m/lora.safetensors', strength: 1 }] })
    expect(getEngineFeatures).toHaveBeenCalledWith({ deviceUuid: 'GPU-a', hostId: undefined })
  })

  it('refuses LoRAs on a CLI engine (兼容模式 / AMD 原生) and never queues the job', async () => {
    getEngineFeatures.mockResolvedValue(cliEngineFeatures('vulkan'))
    await expect(start.startRequestedEngineJob({ ...base, deviceUuid: 'vk-1002-744c-0' })).rejects.toMatchObject({
      code: 'E_NOT_SUPPORTED',
      message: '兼容模式引擎不支持 LoRA，请移除 LoRA 后再生成',
    })
    getEngineFeatures.mockResolvedValue(cliEngineFeatures('hip'))
    await expect(start.startRequestedEngineJob({ ...base, deviceUuid: 'vk-1002-744c-0' })).rejects.toMatchObject({
      code: 'E_NOT_SUPPORTED',
      message: 'AMD 原生引擎不支持 LoRA，请移除 LoRA 后再生成',
    })
    expect(startEngineJob).not.toHaveBeenCalled()
  })

  it('refuses pictures and sampling a CLI engine cannot do, saying an update will not help', async () => {
    resolveCanvasAdapters.mockResolvedValue([])
    getEngineFeatures.mockResolvedValue(cliEngineFeatures('vulkan'))
    const init = put(join(dataRoot(), 'projects', 'project-1', 'assets', 'init.png'))
    await expect(start.startRequestedEngineJob({ ...base, adapters: [], initImage: { path: init, strength: 0.5 } })).rejects.toMatchObject({
      code: 'E_NOT_SUPPORTED',
      message: '兼容模式引擎只能文生图，不支持起始图，请移除后再生成',
    })
    await expect(start.startRequestedEngineJob({ ...base, adapters: [], sampling: { cfgTruncation: 0.4 } })).rejects.toMatchObject({
      code: 'E_NOT_SUPPORTED',
      message: '兼容模式引擎只能文生图，不支持CFG 截断，请移除后再生成',
    })
    await expect(start.startRequestedEngineJob({ ...base, adapters: [], sampling: { stepCache: 'fbcache' } })).rejects.toMatchObject({
      code: 'E_NOT_SUPPORTED',
      message: '兼容模式引擎只能文生图，不支持步缓存，请移除后再生成',
    })
    expect(startEngineJob).not.toHaveBeenCalled()
    await expect(start.startRequestedEngineJob({ ...base, adapters: [], sampling: { sampler: 'heun' } })).rejects.toMatchObject({
      code: 'E_NOT_SUPPORTED',
      message: '兼容模式引擎只能文生图，不支持更换采样器，请移除后再生成',
    })
    expect(startEngineJob).not.toHaveBeenCalled()
    // Shift is a CLI flag, and euler / moss are what the CLI runs: they go through.
    await start.startRequestedEngineJob({ ...base, adapters: [], sampling: { shift: 4 } })
    await start.startRequestedEngineJob({ ...base, adapters: [], sampling: { sampler: 'euler', scheduler: 'moss' } })
    expect(startEngineJob).toHaveBeenCalledTimes(2)
  })

  it('accepts pictures from the project assets and the outputs, checked against the target engine', async () => {
    const init = put(join(dataRoot(), 'projects', 'project-1', 'assets', 'init.png'))
    const ref = put(join(dataRoot(), 'outputs', 'ref.png'))
    await start.startRequestedEngineJob({
      ...base,
      deviceUuid: 'GPU-a',
      initImage: { path: init, strength: 0.5 },
      references: { paths: [ref] },
      mask: null,
    })
    expect(getEngineFeatures).toHaveBeenCalledWith({ deviceUuid: 'GPU-a', hostId: undefined })
    const input = startEngineJob.mock.calls[0]![0] as Record<string, unknown>
    expect(input['initImage']).toEqual({ path: init, strength: 0.5 })
    expect(input['references']).toEqual({ paths: [ref] })
    expect(input).not.toHaveProperty('mask')
  })

  it("refuses another project's picture and never queues the job", async () => {
    const other = put(join(dataRoot(), 'projects', 'project-2', 'assets', 'init.png'))
    await expect(start.startRequestedEngineJob({ ...base, initImage: { path: other, strength: 0.5 } })).rejects.toMatchObject({
      code: 'E_INPUT_PATH',
    })
    expect(startEngineJob).not.toHaveBeenCalled()
  })

  it('allows no project assets for a request without a valid project id', async () => {
    const init = put(join(dataRoot(), 'projects', 'project-1', 'assets', 'init.png'))
    await expect(
      start.startRequestedEngineJob({ ...base, projectId: '../project-1', initImage: { path: init, strength: 0.5 } }),
    ).rejects.toMatchObject({ code: 'E_INPUT_PATH' })
  })

  it('refuses a control adapter that is not registered, and control on an SSH host', async () => {
    const depth = put(join(dataRoot(), 'outputs', 'depth.png'))
    const control = { adapter: '/m/control.safetensors', images: [{ kind: 'depth', path: depth, strength: 1, start: 0, end: 1 }] }
    await expect(start.startRequestedEngineJob({ ...base, control })).rejects.toMatchObject({ code: 'E_INPUT_PATH' })
    getEngineFeatures.mockResolvedValue({ ...features, control: false })
    await expect(start.startRequestedEngineJob({ ...base, hostId: 'h1', control })).rejects.toMatchObject({ code: 'E_NOT_SUPPORTED' })
    expect(getEngineFeatures).toHaveBeenLastCalledWith(
      { deviceUuid: undefined, hostId: 'h1' },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
  })

  it('resolves and forwards LoRAs on an SSH host, passes remote metadata, and refuses when the remote engine lacks lora support', async () => {
    const inv = { root: '/remote/models', files: 1, models: [], adapters: [{ id: 'lora', installed: true, path: '/remote/models/a' }] }
    resolveCanvasAdapters.mockImplementationOnce(async (_settings, _input, opts?: { onRemoteResolved?: (info: unknown) => void }) => {
      opts?.onRemoteResolved?.({ hostKey: 'hk-1', inventory: inv, adapters: [{ id: 'lora', strength: 0.75 }] })
      return [{ path: '/remote/models/lora.safetensors', strength: 0.75 }]
    })
    await start.startRequestedEngineJob({ ...base, hostId: 'h1', deviceUuid: 'GPU-local' })
    expect(resolveCanvasAdapters).toHaveBeenCalledWith(expect.anything(), base.adapters, expect.objectContaining({ hostId: 'h1' }))
    expect(getEngineFeatures).toHaveBeenCalledWith(
      { deviceUuid: undefined, hostId: 'h1' },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(startEngineJob).toHaveBeenCalledWith(
      expect.objectContaining({
        hostId: 'h1',
        remoteBackend: 'moss-ssh',
        submitSignal: expect.any(AbortSignal),
        adapters: [{ path: '/remote/models/lora.safetensors', strength: 0.75 }],
        remoteInventory: inv,
        remoteHostKey: 'hk-1',
        remoteRawAdapters: [{ id: 'lora', strength: 0.75 }],
      }),
    )

    startEngineJob.mockClear()
    getEngineFeatures.mockResolvedValue({ ...features, lora: false })
    await expect(start.startRequestedEngineJob({ ...base, hostId: 'h1' })).rejects.toMatchObject({
      code: 'E_NOT_SUPPORTED',
      message: '远端引擎不支持 LoRA，请移除 LoRA 后再生成',
    })
    expect(startEngineJob).not.toHaveBeenCalled()
  })

  it('aborts without queueing, cancels an in-flight job on signal abort, and enforces the unified remote submit budget', async () => {
    const preAborted = new AbortController()
    preAborted.abort()
    await expect(start.startRequestedEngineJob({ ...base, hostId: 'h1' }, preAborted.signal)).rejects.toMatchObject({ code: 'E_CANCELED' })
    expect(startEngineJob).not.toHaveBeenCalled()

    const midFlight = new AbortController()
    startEngineJob.mockImplementationOnce(async () => {
      midFlight.abort()
      return { id: 'job-orphan', state: 'starting' }
    })
    await expect(start.startRequestedEngineJob({ ...base, hostId: 'h1' }, midFlight.signal)).rejects.toMatchObject({ code: 'E_CANCELED' })
    expect(cancelJob).toHaveBeenCalledWith('job-orphan')

    // Enforces ENGINE_JOB_SUBMIT_BUDGET_MS across cumulative SSH steps (e.g. hanging remote hello) with E_TIMEOUT.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      startEngineJob.mockClear()
      let capturedSignal: AbortSignal | undefined
      getEngineFeatures.mockImplementationOnce(async (_target: unknown, opts?: { signal?: AbortSignal }) => {
        capturedSignal = opts?.signal
        return new Promise((_resolve, reject) => {
          opts?.signal?.addEventListener('abort', () => reject(codedError('E_CANCELED', '请求已取消')), { once: true })
        })
      })
      const pending = start.startRequestedEngineJob({ ...base, hostId: 'h1' })
      const expectation = expect(pending).rejects.toMatchObject({ code: 'E_TIMEOUT' })
      await vi.advanceTimersByTimeAsync(start.ENGINE_JOB_SUBMIT_BUDGET_MS)
      await expectation
      expect(capturedSignal?.aborted).toBe(true)
      expect(startEngineJob).not.toHaveBeenCalled()

      // Worker connects/probes that never resolve must also settle immediately on the 50s budget with E_TIMEOUT.
      connectWorkerHost.mockImplementationOnce(() => new Promise(() => undefined))
      const workerPending = start.startRequestedEngineJob({
        ...base,
        hostId: workerHost.id,
        modelBinding: { bundleId: 'remote-worker:render' },
      })
      const workerExpectation = expect(workerPending).rejects.toMatchObject({ code: 'E_TIMEOUT' })
      await vi.advanceTimersByTimeAsync(start.ENGINE_JOB_SUBMIT_BUDGET_MS)
      await workerExpectation
      expect(startEngineJob).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('strips spoofed internal scheduling metadata from external requests', async () => {
    resolveCanvasAdapters.mockResolvedValueOnce([])
    await start.startRequestedEngineJob({
      ...base,
      hostId: 'h1',
      adapters: [],
      remoteInventory: { root: '/spoofed', files: 99, models: [], adapters: [] },
      remoteHostKey: 'spoofed-key',
      remoteRawAdapters: [{ id: 'lora', strength: 1 }],
      remoteBackend: 'worker-daemon',
      submitSignal: new AbortController().signal,
    })
    const forwarded = startEngineJob.mock.calls[0]![0] as Record<string, unknown>
    expect(forwarded['remoteInventory']).toBeUndefined()
    expect(forwarded['remoteHostKey']).toBeUndefined()
    expect(forwarded['remoteRawAdapters']).toBeUndefined()
    expect(forwarded['remoteBackend']).toBe('moss-ssh')
    expect(forwarded['submitSignal']).toBeInstanceOf(AbortSignal)
  })
})

describe('codedError / errorCode', () => {
  it('carries our E_* codes and ignores system ones', () => {
    expect(errorCode(codedError('E_INPUT_PATH', 'x'))).toBe('E_INPUT_PATH')
    expect(errorCode(Object.assign(new Error('x'), { code: 'ENOENT' }))).toBeUndefined()
    expect(errorCode(new Error('x'))).toBeUndefined()
    expect(errorCode(null)).toBeUndefined()
  })
})
