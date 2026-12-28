import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Events } from '@shared/channels'
import { decodeEngineHello } from '@shared/engineProtocol'
import { engineBinaryName } from '@shared/enginePackages'
import type { GpuInventoryDevice, JobRecord } from '@shared/types'
import type { MossInferSink } from '@main/services/mossInfer'
import { useTempDataRoot } from '@test/helpers/tempDir'
import { MAX_QUEUED_RUNS } from '@shared/canvasJobBranch'

const runRemoteWorkerJob = vi.hoisted(() => vi.fn())
const cancelRemoteWorkerJob = vi.hoisted(() => vi.fn(async () => true))
vi.mock('@main/services/remoteWorker', () => ({ runRemoteWorkerJob, cancelRemoteWorkerJob }))
vi.mock('@main/services/workerHostManager', () => ({
  connectWorkerHost: vi.fn(async () => ({ id: 'render', hostId: 'h1', kind: 'worker-daemon' })),
  isWorkerDaemonHost: (host?: { remoteBackend?: string }) => host?.remoteBackend === 'worker-daemon',
  listActiveWorkerProfiles: () => [],
  workerProfileWith: vi.fn(async () => null),
}))

const emit = vi.hoisted(() => vi.fn())
const runMossInferJob = vi.hoisted(() => vi.fn())
const prepareModelSource = vi.hoisted(() => vi.fn())
const refreshGpuInventory = vi.hoisted(() => vi.fn())
const probeLocalEngineGpuCompatibility = vi.hoisted(() => vi.fn())
const cancelMossInferJob = vi.hoisted(() => vi.fn(() => true))
const restartMossInfer = vi.hoisted(() => vi.fn(async () => undefined))
const runRemoteEngineJob = vi.hoisted(() => vi.fn())
const cancelRemoteEngineJob = vi.hoisted(() => vi.fn(() => true))
const jobWeightPrecisions = vi.hoisted(() => vi.fn())
const getTrainingHost = vi.hoisted(() => vi.fn())
const getCatalog = vi.hoisted(() => vi.fn())
vi.mock('@main/lib/events', () => ({ emit, onEmit: () => () => undefined }))
vi.mock('@main/services/mossInfer', () => ({
  runMossInferJob,
  // No MOSS_SERVER / bundled / PATH moss-server: jobs must find the install this branch made.
  resolveServerPath: () => null,
  cancelMossInferJob,
  restartMossInfer,
}))
vi.mock('@main/services/remoteEngine', () => ({ runRemoteEngineJob, cancelRemoteEngineJob }))
vi.mock('@main/services/trainingHosts', () => ({ getTrainingHost }))
const sshExec = vi.hoisted(() => vi.fn())
vi.mock('@main/services/ssh', () => ({
  posixQuote: (value: string) => `'${value.replace(/'/g, `'\\''`)}'`,
  remoteAbsolute: async (_host: unknown, path: string) => path,
  sshExec,
}))
vi.mock('@main/services/modelBundles', () => ({ prepareModelSource }))
vi.mock('@main/services/models', async (importOriginal) => ({ ...(await importOriginal<object>()), getCatalog }))
vi.mock('@main/services/weightPrecision', () => ({ jobWeightPrecisions }))
vi.mock('@main/services/devices', () => ({ refreshGpuInventory, cachedGpuInventory: () => ({ devices: [gpu] }) }))
vi.mock('@main/services/engines', () => ({ probeLocalEngineGpuCompatibility }))
// Every GPU here runs moss-server from a real managed install (see beforeEach); supervisor.cliJobs.test.ts covers the CLI engines.
vi.mock('@main/services/desktopNotifications', () => ({ pushLocalNotification: vi.fn() }))
vi.mock('@main/services/diagnostics', () => ({ pushDiagnostic: vi.fn() }))
vi.mock('@main/lib/engineActivation', () => ({ waitForEngineActivation: async () => undefined }))

/**
 * Job list saves seen from the file system. While `hold` is set, a save waits for it at its first step
 * (making the jobs folder). `fail` makes the next saves fail at that step: 'throw' synchronously, 'reject'
 * as a rejected promise. `writing` / `maxWriting` count saves between their temp file write and rename.
 * While `holdWrite` is set, a save waits for it at its temp file write, after it took its snapshot.
 */
const jobListGate = vi.hoisted(() => ({
  /** While set, making the outputs folder (a job's first step after it is listed) waits for it. */
  outputs: null as Promise<void> | null,
  /** While set, reading the saved job list at start-up waits for it. */
  read: null as Promise<void> | null,
  hold: null as Promise<void> | null,
  holdWrite: null as Promise<void> | null,
  fail: [] as Array<'throw' | 'reject'>,
  writing: 0,
  maxWriting: 0,
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const locked = (): Error => Object.assign(new Error('EPERM: operation not permitted (locked)'), { code: 'EPERM' })
  const mkdir = ((path: Parameters<typeof actual.mkdir>[0], options?: Parameters<typeof actual.mkdir>[1]) => {
    if (/[\\/]outputs$/.test(String(path)) && jobListGate.outputs) return jobListGate.outputs.then(() => actual.mkdir(path, options))
    if (/[\\/]jobs$/.test(String(path))) {
      const failure = jobListGate.fail.shift()
      if (failure === 'throw') throw locked()
      if (failure === 'reject') return Promise.reject(locked())
      if (jobListGate.hold) return jobListGate.hold.then(() => actual.mkdir(path, options))
    }
    return actual.mkdir(path, options)
  }) as typeof actual.mkdir
  const writeFile = (async (file: Parameters<typeof actual.writeFile>[0], ...rest: [never, never?]) => {
    if (String(file).endsWith('jobs.json.tmp')) {
      jobListGate.writing += 1
      jobListGate.maxWriting = Math.max(jobListGate.maxWriting, jobListGate.writing)
      if (jobListGate.holdWrite) await jobListGate.holdWrite
    }
    return actual.writeFile(file, ...rest)
  }) as typeof actual.writeFile
  const rename = (async (from: Parameters<typeof actual.rename>[0], to: Parameters<typeof actual.rename>[1]) => {
    try {
      return await actual.rename(from, to)
    } finally {
      if (String(from).endsWith('jobs.json.tmp')) jobListGate.writing -= 1
    }
  }) as typeof actual.rename
  const readFile = (async (file: Parameters<typeof actual.readFile>[0], ...rest: [never?]) => {
    if (String(file).endsWith('jobs.json') && jobListGate.read) await jobListGate.read
    return actual.readFile(file, ...rest)
  }) as typeof actual.readFile
  return {
    ...actual,
    mkdir,
    writeFile,
    rename,
    readFile,
    default: { ...actual, mkdir, writeFile, rename, readFile },
  }
})

const dataRoot = useTempDataRoot()
let supervisor: typeof import('@main/services/supervisor')
// Runs before useTempDataRoot removes the folder (after-hooks run last-registered first): the job list and
// log writes the supervisor does not wait for must be done, or the removal races them (ENOTEMPTY).
afterEach(async () => {
  await supervisor?.settleJobWrites()
})

const gpu: GpuInventoryDevice = {
  uuid: 'GPU-a',
  index: 0,
  name: 'RTX Test',
  computeCapability: { major: 8, minor: 9 },
  driverVersion: '590.48.01',
}

const folderBundle = { id: 'b', name: 'Folder', description: '', support: 's', components: { dit: 'dit', textEncoder: 'te', vae: 'vae' } }
const fileBundle = {
  id: 'files',
  name: 'SFT · INT4',
  description: '',
  support: 's',
  components: { dit: 'dit-file', textEncoder: 'te', vae: 'vae' },
  tier: 'turbo' as const,
}

/** The sink of every job handed to the engine, by job id. */
let sinks: Map<string, MossInferSink>
let starts: Array<{ job: JobRecord; params: JobRecord['params']; opts: Record<string, unknown> }>

beforeEach(async () => {
  vi.resetModules()
  emit.mockReset()
  cancelMossInferJob.mockClear()
  restartMossInfer.mockClear()
  cancelRemoteEngineJob.mockClear()
  runRemoteEngineJob.mockReset().mockImplementation(async (_host: unknown, opts: { jobId: string }, sink: MossInferSink) => {
    sinks.set(opts.jobId, sink)
  })
  getTrainingHost.mockReset().mockReturnValue({ id: 'h1', name: 'Lab', kind: 'ssh', host: 'gpu.lab', user: 'me', outputRoot: '/out' })
  sinks = new Map()
  starts = []
  runMossInferJob
    .mockReset()
    .mockImplementation(async (job: JobRecord, params: JobRecord['params'], opts: Record<string, unknown>, sink: MossInferSink) => {
      starts.push({ job, params, opts })
      sinks.set(job.id, sink)
    })
  // What downloadMossInfer leaves behind: <engine root>/stable-<tag>-<package>/bin/moss-server, nothing in settings.
  // Named for the OS the test runs on (moss-server.exe on Windows), like the real package.
  const server = join(dataRoot(), 'mossinfer', 'stable-v2.2.0-cu13', 'bin', engineBinaryName('cuda', process.platform))
  mkdirSync(join(server, '..'), { recursive: true })
  writeFileSync(server, '#!')
  const bundle = join(dataRoot(), 'bundle')
  mkdirSync(bundle, { recursive: true })
  writeFileSync(join(bundle, 'clover_model.json'), JSON.stringify({ bundleId: 'b' }))
  prepareModelSource.mockReset().mockResolvedValue({ model: bundle, bundle: folderBundle })
  getCatalog.mockReset().mockResolvedValue({
    bundles: [folderBundle, fileBundle],
    models: [
      { id: 'dit', role: 'dit', provider: 'hf', format: 'diffusers' },
      { id: 'dit-file', role: 'dit', provider: 'hf', format: 'comfyui' },
    ],
    adapters: [],
  })
  jobWeightPrecisions.mockReset().mockResolvedValue({ dit: 'bf16', textEncoder: 'bf16' })
  refreshGpuInventory.mockReset().mockResolvedValue({ devices: [gpu] })
  const hello = decodeEngineHello({
    protocol_version: 2,
    probe: { devices: [{ index: 0, name: 'RTX Test', supported: true, compute_capability: '8.9' }] },
  })
  probeLocalEngineGpuCompatibility.mockReset().mockResolvedValue({ hello, helloFor: () => hello })
  supervisor = await import('@main/services/supervisor')
})

const request = (prompt: string, patch: Record<string, unknown> = {}) =>
  ({
    prompt,
    width: 1024,
    height: 1024,
    steps: 20,
    cfg: 4,
    seed: 1,
    deviceUuid: 'GPU-a',
    modelBinding: { bundleId: 'b' },
    ...patch,
  }) as Parameters<typeof supervisor.startEngineJob>[0]

it.each([undefined, { bundleId: 'files', dit: 'dit-file' }])(
  'runs a worker host with no remote path or downloaded model (%j)',
  async (modelBinding) => {
    const host = { id: 'h1', name: 'Worker', kind: 'ssh', remoteBackend: 'worker-daemon' }
    getTrainingHost.mockReturnValue(host)
    getCatalog.mockResolvedValue({ bundles: [], models: [], adapters: [] })
    runRemoteWorkerJob.mockReset().mockImplementation(async ({ onEvent }) => {
      onEvent({ type: 'result', images: [{ path: '/worker.png', width: 1024, height: 1024, seed: 1 }] })
      return 0
    })
    const job = await supervisor.startEngineJob(request('worker', { hostId: 'h1', modelBinding }))
    await vi.waitFor(() =>
      expect(runRemoteWorkerJob).toHaveBeenCalledWith(
        expect.objectContaining({ jobId: job.id, profile: expect.objectContaining({ hostId: 'h1' }) }),
      ),
    )
    const { connectWorkerHost } = await import('@main/services/workerHostManager')
    expect(connectWorkerHost).toHaveBeenCalledWith(host)
    expect(getCatalog).not.toHaveBeenCalled()
    expect(prepareModelSource).not.toHaveBeenCalled()
    expect(runRemoteEngineJob).not.toHaveBeenCalled()
    expect(runMossInferJob).not.toHaveBeenCalled()
    await vi.waitFor(async () => expect((await supervisor.listJobs()).find((item) => item.id === job.id)?.state).toBe('succeeded'))
  },
)

it('dispatches worker progress and cancellation through the existing lifecycle', async () => {
  getTrainingHost.mockReturnValue({ id: 'h1', name: 'Worker', kind: 'ssh', remoteBackend: 'worker-daemon' })
  let done!: (code: number) => void
  let event!: (event: Record<string, unknown>) => void
  runRemoteWorkerJob.mockImplementation((options) => {
    event = options.onEvent
    return new Promise<number>((resolve) => {
      done = resolve
    })
  })
  const job = await supervisor.startEngineJob(request('worker', { hostId: 'h1', modelBinding: { bundleId: 'remote-worker:render' } }))
  await vi.waitFor(() => expect(runRemoteWorkerJob).toHaveBeenCalled())
  expect(runRemoteEngineJob).not.toHaveBeenCalled()
  await supervisor.cancelJob(job.id)
  const cancelCalls = cancelRemoteWorkerJob.mock.calls.length
  event({ type: 'ready' })
  expect(cancelRemoteWorkerJob.mock.calls.length).toBe(cancelCalls + 1)
  event({ type: 'progress', stage: 'denoise', current: 3, total: 20, percent: 15 })
  expect(updates(job.id).at(-1)?.progress.percent).toBe(15)
  await supervisor.cancelJob(job.id)
  expect(cancelRemoteWorkerJob).toHaveBeenCalledWith(job.id)
  done(130)
  await vi.waitFor(async () => expect((await supervisor.listJobs()).find((item) => item.id === job.id)?.state).toBe('canceled'))
})

/** Every job update emitted for `id`, in order. */
const updates = (id: string): JobRecord[] =>
  emit.mock.calls.filter(([channel, job]) => channel === Events.job && (job as JobRecord).id === id).map(([, job]) => job as JobRecord)

const externalImageJob = (
  patch: Partial<Parameters<typeof supervisor.startExternalImageJob>[0]> = {},
): Parameters<typeof supervisor.startExternalImageJob>[0] => ({
  projectId: 'project-1',
  canvasId: 'result-1',
  canvasLineage: ['scene-1'],
  canvasTitle: 'Scene · result',
  modelId: 'moss-image-sft-1.0',
  modelName: 'MOSS Image SFT 1.0',
  prompt: 'a lighthouse',
  negativePrompt: '',
  width: 512,
  height: 512,
  steps: 28,
  cfg: 4.5,
  seed: 42,
  promptEnhance: false,
  execute: async () => ({ path: '/project/assets/image.png', width: 512, height: 512 }),
  ...patch,
})

describe('MOSS API image jobs', () => {
  it('serializes requests, supports canceling queued work, and records the output', async () => {
    let finishFirst!: (value: { path: string; width: number; height: number }) => void
    const executeFirst = vi.fn(
      () =>
        new Promise<{ path: string; width: number; height: number }>((resolve) => {
          finishFirst = resolve
        }),
    )
    const executeSecond = vi.fn(async () => ({ path: '/project/assets/second.png', width: 512, height: 512 }))
    const first = await supervisor.startExternalImageJob(externalImageJob({ execute: executeFirst }))
    const second = await supervisor.startExternalImageJob(externalImageJob({ canvasId: 'result-2', execute: executeSecond }))

    expect(first).toMatchObject({ engine: 'moss-api', state: 'running', modelSnapshot: { modelId: 'moss-image-sft-1.0' } })
    expect(second).toMatchObject({ state: 'queued', queuePosition: 1 })
    expect(executeFirst).toHaveBeenCalledTimes(1)
    expect(executeSecond).not.toHaveBeenCalled()

    await supervisor.cancelJob(second.id)
    expect((await supervisor.getJob(second.id))?.state).toBe('canceled')
    finishFirst({ path: '/project/assets/first.png', width: 512, height: 512 })
    await vi.waitFor(async () => expect((await supervisor.getJob(first.id))?.state).toBe('succeeded'))
    expect(await supervisor.getJob(first.id)).toMatchObject({
      outputs: [{ path: '/project/assets/first.png', width: 512, height: 512, seed: 42 }],
      progress: { percent: 100 },
    })
    expect(executeSecond).not.toHaveBeenCalled()
  })

  it('aborts an active external request when its job is canceled', async () => {
    const execute = vi.fn(
      (signal: AbortSignal) =>
        new Promise<{ path: string; width: number; height: number }>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        }),
    )
    const job = await supervisor.startExternalImageJob(externalImageJob({ execute }))
    await supervisor.cancelJob(job.id)
    await vi.waitFor(async () => expect((await supervisor.getJob(job.id))?.state).toBe('canceled'))
    expect(execute).toHaveBeenCalledTimes(1)
  })
})

describe("engine jobs: the moss-server of the GPU's own install", () => {
  it('starts on a managed install with no moss-server path in settings, and says so when there is none', async () => {
    const { getSettings } = await import('@main/services/settings')
    expect(getSettings().mossInferServerPath).toBeNull()
    await supervisor.startEngineJob(request('installed'))
    expect(runMossInferJob).toHaveBeenCalledTimes(1)

    const { rmSync } = await import('node:fs')
    rmSync(join(dataRoot(), 'mossinfer'), { recursive: true, force: true })
    // The first instance's writes are its own; the afterEach only sees the second one.
    await supervisor.settleJobWrites()
    vi.resetModules()
    supervisor = await import('@main/services/supervisor')
    await expect(supervisor.startEngineJob(request('nothing installed'))).rejects.toThrow('未找到 moss-server')
  })
})

describe('engine jobs: writes the caller does not wait for', () => {
  /** 'settled' when settleJobWrites resolves within `ms`, else 'waiting'. */
  const settledWithin = (ms: number): Promise<'settled' | 'waiting'> =>
    Promise.race([
      supervisor.settleJobWrites().then(() => 'settled' as const),
      new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), ms)),
    ])

  it('settleJobWrites resolves once the job list is on disk with every job, and at once when nothing is left', async () => {
    const jobs = [
      await supervisor.startEngineJob(request('first')),
      await supervisor.startEngineJob(request('second')),
      await supervisor.startEngineJob(request('third')),
    ]
    await supervisor.settleJobWrites()
    const saved = JSON.parse(readFileSync(join(dataRoot(), 'jobs', 'jobs.json'), 'utf8')) as JobRecord[]
    expect(saved.map((job) => job.id).sort()).toEqual(jobs.map((job) => job.id).sort())
    expect(await settledWithin(50)).toBe('settled')
  })

  it('settleJobWrites waits for a job list write that is still running', async () => {
    // Hold every job list save at its first step until the test lets it through.
    let release!: () => void
    jobListGate.hold = new Promise<void>((resolve) => {
      release = resolve
    })
    try {
      // The second job waits in the GPU's queue: queuing it saves the job list.
      await supervisor.startEngineJob(request('running'))
      await supervisor.startEngineJob(request('queued'))
      expect(await settledWithin(50)).toBe('waiting')
      release()
      expect(await settledWithin(1000)).toBe('settled')
      expect(existsSync(join(dataRoot(), 'jobs', 'jobs.json'))).toBe(true)
    } finally {
      release()
      jobListGate.hold = null
    }
  })
})

describe('engine jobs: the job list on disk', () => {
  const jobList = (): JobRecord[] | null => {
    const file = join(dataRoot(), 'jobs', 'jobs.json')
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as JobRecord[]) : null
  }
  const ids = (list: Array<{ id: string }> | null): string[] => (list ?? []).map((job) => job.id).sort()

  it('is written one save at a time: saves asked for meanwhile become later writes with the newest jobs', async () => {
    let release!: () => void
    jobListGate.hold = new Promise<void>((resolve) => {
      release = resolve
    })
    jobListGate.maxWriting = 0
    try {
      // Queuing q1 starts a save, held at its first step; q2 to q5 each ask for a save while it is held.
      const jobs = [await supervisor.startEngineJob(request('running')), await supervisor.startEngineJob(request('q1'))]
      for (const prompt of ['q2', 'q3', 'q4', 'q5']) jobs.push(await supervisor.startEngineJob(request(prompt)))
      release()
      await supervisor.settleJobWrites()
      expect(jobListGate.maxWriting).toBe(1)
      expect(ids(jobList())).toEqual(ids(jobs))
      // Written through a temp file and a rename: nothing is left beside it.
      expect(existsSync(join(dataRoot(), 'jobs', 'jobs.json.tmp'))).toBe(false)
    } finally {
      release()
      jobListGate.hold = null
    }
  })

  it('a change made while a write is under way is written right after it', async () => {
    let release!: () => void
    jobListGate.holdWrite = new Promise<void>((resolve) => {
      release = resolve
    })
    jobListGate.maxWriting = 0
    try {
      const jobs = [await supervisor.startEngineJob(request('running')), await supervisor.startEngineJob(request('q1'))]
      // q1's save has taken its snapshot and is writing it; q2 arrives now.
      await vi.waitFor(() => expect(jobListGate.writing).toBe(1))
      jobListGate.holdWrite = null
      jobs.push(await supervisor.startEngineJob(request('q2')))
      release()
      await supervisor.settleJobWrites()
      expect(jobListGate.maxWriting).toBe(1)
      expect(ids(jobList())).toEqual(ids(jobs))
    } finally {
      release()
      jobListGate.holdWrite = null
    }
  })

  it('a save that fails at once does not stop the next change from being written', async () => {
    jobListGate.fail = ['throw']
    const jobs = [await supervisor.startEngineJob(request('running')), await supervisor.startEngineJob(request('q1'))]
    // The save for q1 has failed (synchronously, at its first step).
    await vi.waitFor(() => expect(jobListGate.fail).toEqual([]))
    await new Promise((resolve) => setTimeout(resolve, 0))
    jobs.push(await supervisor.startEngineJob(request('q2')))
    // Written by q2's own save, well before the delayed retry.
    await vi.waitFor(() => expect(ids(jobList())).toEqual(ids(jobs)), { timeout: 1000, interval: 10 })
  })

  it('a failed save is tried once more a moment later, so the newest jobs are not left behind', async () => {
    jobListGate.fail = ['reject']
    const jobs = [await supervisor.startEngineJob(request('running')), await supervisor.startEngineJob(request('q1'))]
    // Nothing else changes: only the retry can write q1.
    await supervisor.settleJobWrites()
    expect(ids(jobList())).toEqual(ids(jobs))
  })

  it('retries once, not forever; the next change writes again', async () => {
    jobListGate.fail = ['reject', 'reject']
    const jobs = [await supervisor.startEngineJob(request('running')), await supervisor.startEngineJob(request('q1'))]
    await supervisor.settleJobWrites()
    expect(jobListGate.fail).toEqual([])
    expect(jobList()).toBeNull()
    jobs.push(await supervisor.startEngineJob(request('q2')))
    await supervisor.settleJobWrites()
    expect(ids(jobList())).toEqual(ids(jobs))
  })
})

describe('engine jobs: inputs', () => {
  it('records the canvas title for Activity, trimmed and at most 120 characters', async () => {
    const named = await supervisor.startEngineJob(request('installed', { canvasTitle: '  画面 1  ' }))
    expect(named.canvasTitle).toBe('画面 1')
    const long = await supervisor.startEngineJob(request('installed', { canvasTitle: 'x'.repeat(200) }))
    expect(long.canvasTitle).toHaveLength(120)
    const blank = await supervisor.startEngineJob(request('installed', { canvasTitle: '   ' }))
    expect(blank.canvasTitle).toBeUndefined()
  })

  it('carries the image inputs into the job params and to the engine', async () => {
    const job = await supervisor.startEngineJob(
      request('with inputs', {
        initImage: { path: '/assets/init.png', strength: 0.5 },
        mask: { path: '/assets/mask.png' },
        references: { paths: ['/assets/ref.png'], maxEdge: 512 },
        sampling: { sampler: 'heun' },
      }),
    )
    expect(job.params).toMatchObject({
      initImage: { path: '/assets/init.png', strength: 0.5 },
      mask: { path: '/assets/mask.png' },
      references: { paths: ['/assets/ref.png'], maxEdge: 512 },
      sampling: { sampler: 'heun' },
    })
    expect(job.params).not.toHaveProperty('control')
    expect(starts[0]!.params).toEqual(job.params)
    expect(starts[0]!.opts['previewOutput']).toBe(join(dataRoot(), 'cache', 'previews', `${job.id}.png`))
  })
})

describe('engine jobs: single-file models', () => {
  it('loads the files next to the runtime-config folder with the tier the model needs', async () => {
    const folder = join(dataRoot(), 'bundle')
    prepareModelSource.mockResolvedValue({ model: folder, ditFile: '/models/dit-int4.safetensors', bundle: fileBundle })
    jobWeightPrecisions.mockResolvedValue({ dit: 'w4a4', textEncoder: 'int8' })
    const job = await supervisor.startEngineJob(request('int4', { modelBinding: { bundleId: 'files' } }))
    expect(starts[0]!.opts).toMatchObject({ model: folder, ditFile: '/models/dit-int4.safetensors' })
    // 设置 says high (the default); an INT4 DiT runs only under turbo.
    expect((starts[0]!.opts['settings'] as { mossInferTier: string }).mossInferTier).toBe('turbo')
    expect(job.gpuProfile).toMatchObject({ tier: 'turbo', source: 'model-weights' })
    expect(job.modelSnapshot).toMatchObject({ bundleId: 'b', files: { ditFile: '/models/dit-int4.safetensors' } })
  })

  it('runs INT4 on Turing with its own tier, though Turing runs folder models at reference', async () => {
    refreshGpuInventory.mockResolvedValue({ devices: [{ ...gpu, computeCapability: { major: 7, minor: 5 } }] })
    prepareModelSource.mockResolvedValue({ model: join(dataRoot(), 'bundle'), ditFile: '/models/dit-int4.safetensors', bundle: fileBundle })
    jobWeightPrecisions.mockResolvedValue({ dit: 'w4a4', textEncoder: 'int8' })
    const job = await supervisor.startEngineJob(request('int4 on turing', { modelBinding: { bundleId: 'files' } }))
    expect(job.gpuProfile).toMatchObject({ tier: 'turbo', source: 'model-weights' })
    expect((starts[0]!.opts['settings'] as { mossInferTier: string }).mossInferTier).toBe('turbo')
  })

  it('uses the tier the model names when the engine has no name for its weights (NVFP4)', async () => {
    prepareModelSource.mockResolvedValue({ model: join(dataRoot(), 'bundle'), ditFile: '/models/nvfp4.safetensors', bundle: fileBundle })
    jobWeightPrecisions.mockResolvedValue({ dit: null, textEncoder: 'int8' })
    const job = await supervisor.startEngineJob(request('nvfp4', { modelBinding: { bundleId: 'files' } }))
    expect(job.gpuProfile).toMatchObject({ tier: 'turbo', source: 'model-weights' })
    expect((starts[0]!.opts['settings'] as { mossInferTier: string }).mossInferTier).toBe('turbo')
  })

  it('lets the weights the engine reads overrule the tier a model names', async () => {
    // A scanned file named like INT4 that is really bf16 runs as bf16.
    prepareModelSource.mockResolvedValue({ model: join(dataRoot(), 'bundle'), ditFile: '/models/dit-int4.safetensors', bundle: fileBundle })
    const job = await supervisor.startEngineJob(request('bf16 named int4', { modelBinding: { bundleId: 'files' } }))
    expect(job.gpuProfile?.tier).toBe('high')
    expect(job.gpuProfile?.source).not.toBe('model-weights')
  })

  it('keeps the tier from 设置 for a folder model', async () => {
    const job = await supervisor.startEngineJob(request('folder'))
    expect((starts[0]!.opts['settings'] as { mossInferTier: string }).mossInferTier).toBe('high')
    expect(job.gpuProfile?.source).not.toBe('model-weights')
  })

  it('refuses a model made for another GPU before starting the engine', async () => {
    prepareModelSource.mockResolvedValue({
      model: join(dataRoot(), 'bundle'),
      ditFile: '/models/nvfp4.safetensors',
      bundle: { ...fileBundle, name: 'SFT · NVFP4', requires: { computeCapability: { major: 12, minor: 0 }, label: 'RTX 50 系列显卡' } },
    })
    await expect(supervisor.startEngineJob(request('nvfp4', { modelBinding: { bundleId: 'files' } }))).rejects.toThrow(
      '「SFT · NVFP4」只能在 RTX 50 系列显卡上运行，请换一个模型',
    )
    expect(runMossInferJob).not.toHaveBeenCalled()
  })

  it('refuses a saved combination with an fp16 main model before preparing it', async () => {
    getCatalog.mockResolvedValue({
      bundles: [{ ...folderBundle, id: 'combo', name: '我的 FP16', components: { dit: 'fp16-dit', textEncoder: 'te', vae: 'vae' } }],
      models: [{ id: 'fp16-dit', role: 'dit', provider: 'hf', format: 'diffusers', precision: 'fp16', tags: ['fixed'] }],
      adapters: [],
    })
    const binding = { bundleId: 'combo', dit: 'fp16-dit', textEncoder: 'te', vae: 'vae' }
    await expect(supervisor.startEngineJob(request('fp16', { modelBinding: binding }))).rejects.toThrow(
      '「我的 FP16」主模型是 FP16 版本，引擎读不了，请换一个模型',
    )
    expect(prepareModelSource).not.toHaveBeenCalled()
    expect(runMossInferJob).not.toHaveBeenCalled()
  })

  it('refuses a single-file model on another computer', async () => {
    await expect(
      supervisor.startEngineJob(
        request('remote', { deviceUuid: undefined, hostId: 'h1', remoteModelPath: '/models/moss', modelBinding: { bundleId: 'files' } }),
      ),
    ).rejects.toThrow('「SFT · INT4」只能在这台电脑上运行')
    expect(runRemoteEngineJob).not.toHaveBeenCalled()
  })
})

describe('engine jobs: the tier follows the weights', () => {
  const turing: GpuInventoryDevice = { ...gpu, computeCapability: { major: 7, minor: 5 } }
  const turingHello = decodeEngineHello({
    protocol_version: 2,
    probe: { devices: [{ index: 0, name: 'RTX Test', supported: true, compute_capability: '7.5' }] },
  })

  it('runs an INT8 DiT file at High on a GPU without 8-bit attention, where a bf16 bundle runs Reference', async () => {
    refreshGpuInventory.mockResolvedValue({ devices: [turing] })
    probeLocalEngineGpuCompatibility.mockResolvedValue({ hello: turingHello, helloFor: () => turingHello })
    const bundle = await supervisor.startEngineJob(request('bf16 bundle'))
    expect(bundle.gpuProfile).toMatchObject({ tier: 'reference', source: 'hardware-compatibility' })
    expect((starts[0]!.opts['settings'] as { mossInferTier: string }).mossInferTier).toBe('reference')
    expect(jobWeightPrecisions).toHaveBeenLastCalledWith({ ditFile: undefined, textEncoderFile: undefined, vaeFile: undefined }, 'GPU-a')
    sinks.get(bundle.id)!.done(1)

    prepareModelSource.mockResolvedValue({ model: join(dataRoot(), 'bundle'), ditFile: '/models/moss_image_heal_int8_convrot.safetensors' })
    jobWeightPrecisions.mockResolvedValue({ dit: 'int8', textEncoder: 'bf16' })
    const int8 = await supervisor.startEngineJob(request('int8 dit'))
    await vi.waitFor(() => expect(starts).toHaveLength(2))
    expect(jobWeightPrecisions).toHaveBeenLastCalledWith(
      { ditFile: '/models/moss_image_heal_int8_convrot.safetensors', textEncoderFile: undefined, vaeFile: undefined },
      'GPU-a',
    )
    expect(int8.gpuProfile).toMatchObject({ tier: 'high', source: 'global' })
    expect((starts[1]!.opts['settings'] as { mossInferTier: string }).mossInferTier).toBe('high')
  })

  it('settles a queued job when it starts: queued as asked, run as its weights allow', async () => {
    const first = await supervisor.startEngineJob(request('first'))
    jobWeightPrecisions.mockResolvedValue({ dit: 'w4a4', textEncoder: 'bf16' })
    const queued = await supervisor.startEngineJob(request('queued int4'))
    expect(queued).toMatchObject({ state: 'queued', gpuProfile: { tier: 'high' } })

    sinks.get(first.id)!.done(1)
    await vi.waitFor(() => expect(starts).toHaveLength(2))
    expect(starts[1]!.job).toMatchObject({ id: queued.id, gpuProfile: { tier: 'turbo', source: 'model-weights' } })
    expect((starts[1]!.opts['settings'] as { mossInferTier: string }).mossInferTier).toBe('turbo')
  })

  it('never starts a job canceled while its weights are looked up, and runs the next one', async () => {
    const first = await supervisor.startEngineJob(request('first'))
    const second = await supervisor.startEngineJob(request('canceled on the way'))
    const third = await supervisor.startEngineJob(request('third'))
    let answer: (value: unknown) => void = () => undefined
    jobWeightPrecisions.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))

    sinks.get(first.id)!.done(1)
    await vi.waitFor(() => expect(jobWeightPrecisions).toHaveBeenCalledTimes(2))
    expect(await supervisor.cancelJob(second.id)).toMatchObject({ state: 'canceled' })
    answer({ dit: 'bf16', textEncoder: 'bf16' })

    await vi.waitFor(() => expect(starts.map((start) => start.job.id)).toEqual([first.id, third.id]))
    expect(updates(second.id).at(-1)).toMatchObject({ state: 'canceled' })
  })

  it('runs an INT4 DiT as Turbo even when High was chosen', async () => {
    jobWeightPrecisions.mockResolvedValue({ dit: 'w4a4', textEncoder: 'bf16' })
    const job = await supervisor.startEngineJob(request('int4 dit'))
    expect(job.gpuProfile).toMatchObject({ tier: 'turbo', source: 'model-weights' })
    expect((starts[0]!.opts['settings'] as { mossInferTier: string }).mossInferTier).toBe('turbo')
  })
})

describe('engine jobs: queue positions', () => {
  it('numbers waiting jobs from 1 and renumbers them as the queue moves', async () => {
    const first = await supervisor.startEngineJob(request('first'))
    const second = await supervisor.startEngineJob(request('second'))
    const third = await supervisor.startEngineJob(request('third'))
    expect(first.queuePosition).toBeUndefined()
    expect(second).toMatchObject({ state: 'queued', queuePosition: 1 })
    expect(third).toMatchObject({ state: 'queued', queuePosition: 2 })

    await supervisor.cancelJob(second.id)
    expect(updates(second.id).at(-1)).toMatchObject({ state: 'canceled' })
    expect(updates(second.id).at(-1)!.queuePosition).toBeUndefined()
    expect(updates(third.id).at(-1)).toMatchObject({ state: 'queued', queuePosition: 1 })

    // The first job ends: the third starts and leaves the queue.
    sinks.get(first.id)!.event({ type: 'ready' })
    sinks.get(first.id)!.event({ type: 'result', images: [{ path: '/o.png', width: 1024, height: 1024, seed: 1 }] })
    sinks.get(first.id)!.done(0)
    await vi.waitFor(() => expect(starts.map((start) => start.job.id)).toEqual([first.id, third.id]))
    const started = updates(third.id).at(-1)!
    expect(started.state).toBe('starting')
    expect(started.queuePosition).toBeUndefined()
  })
})

describe('engine jobs: runs of one canvas', () => {
  /** A run of 画面 `source` drawing into its own result `run`, as the Studio sends it. */
  const runOf = (source: string, run: string, lineage: string[] = [source]) =>
    request(`${run} of ${source}`, { projectId: 'p1', canvasId: run, canvasLineage: lineage })

  it('queues more runs of the same 画面 behind the one it is drawing, each with what it was sent', async () => {
    const first = await supervisor.startEngineJob(runOf('scene', 'run-1'))
    const second = await supervisor.startEngineJob({ ...runOf('scene', 'run-2'), seed: 2, width: 1280, height: 720 })
    const third = await supervisor.startEngineJob({ ...runOf('scene', 'run-3'), seed: 3 })
    expect([second.state, third.state]).toEqual(['queued', 'queued'])
    expect(second.params).toMatchObject({ seed: 2, width: 1280, height: 720 })

    // They run one after another, in the order they were asked for.
    sinks.get(first.id)!.done(0)
    await vi.waitFor(() => expect(starts.map((start) => start.job.id)).toEqual([first.id, second.id]))
    expect(starts[1]!.params).toMatchObject({ seed: 2, width: 1280, height: 720 })
    sinks.get(second.id)!.done(0)
    await vi.waitFor(() => expect(starts.map((start) => start.job.id)).toEqual([first.id, second.id, third.id]))
  })

  it('still refuses a run whose source is being drawn by a run started from another canvas', async () => {
    await supervisor.startEngineJob(runOf('scene', 'run-1'))
    // A result of the 画面, run again from its own card: its lineage reaches the 画面 being drawn.
    await expect(supervisor.startEngineJob(runOf('run-0', 'again', ['run-0', 'scene']))).rejects.toThrow('此 Canvas 已有任务')
    // Another 画面 is not held up.
    await expect(supervisor.startEngineJob(runOf('other', 'run-x'))).resolves.toMatchObject({ state: 'queued' })
  })

  it('refuses a second job for a canvas whose job is still going: only new result canvases of a source queue', async () => {
    await supervisor.startEngineJob(runOf('scene', 'run-1'))
    await expect(supervisor.startEngineJob(runOf('scene', 'run-1'))).rejects.toThrow('此 Canvas 已有任务')
    // A 漫画 panel draws into itself, with no lineage: a retry while its job is going is refused.
    const panel = request('panel', { projectId: 'manga-1', canvasId: 'panel-1' })
    await supervisor.startEngineJob(panel)
    await expect(supervisor.startEngineJob(panel)).rejects.toThrow('此 Canvas 已有任务')
  })

  it('starts no job before the saved job list is read, so the late read cannot mark live jobs interrupted', async () => {
    let release!: () => void
    jobListGate.read = new Promise<void>((resolve) => {
      release = resolve
    })
    try {
      const first = supervisor.startEngineJob(runOf('scene', 'run-0'))
      const second = supervisor.startEngineJob(runOf('scene', 'run-1'))
      let settled = false
      void second.then(
        () => (settled = true),
        () => (settled = true),
      )
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(settled).toBe(false)
      expect(starts).toHaveLength(0)
      release()
      const jobs = await Promise.all([first, second])
      await supervisor.settleJobWrites()
      const live = await supervisor.listJobs()
      expect(jobs.map((job) => live.find((item) => item.id === job.id)?.state)).toEqual(['starting', 'queued'])
    } finally {
      release()
      jobListGate.read = null
    }
  })

  it('counts a run once while it is both listed and still being started', async () => {
    // The first run is listed as a job and is still starting (its outputs folder is being made).
    let release!: () => void
    jobListGate.outputs = new Promise<void>((resolve) => {
      release = resolve
    })
    try {
      const first = supervisor.startEngineJob(runOf('scene', 'run-0'))
      await vi.waitFor(() =>
        expect(emit.mock.calls.some(([channel, job]) => channel === Events.job && (job as JobRecord).canvasId === 'run-0')).toBe(true),
      )
      // Room for MAX_QUEUED_RUNS more behind it, not one fewer.
      for (let index = 1; index <= MAX_QUEUED_RUNS; index += 1) {
        await expect(supervisor.startEngineJob(runOf('scene', `run-${index}`))).resolves.toMatchObject({ state: 'queued' })
      }
      await expect(supervisor.startEngineJob(runOf('scene', 'one-too-many'))).rejects.toMatchObject({ code: 'E_QUEUE_FULL' })
      release()
      await first
    } finally {
      release()
      jobListGate.outputs = null
    }
  })

  it('counts requests still being scheduled toward the limit, so a burst cannot pass it', async () => {
    const burst = await Promise.allSettled(
      Array.from({ length: MAX_QUEUED_RUNS + 3 }, (_, index) => supervisor.startEngineJob(runOf('scene', `run-${index}`))),
    )
    expect(burst.filter((item) => item.status === 'fulfilled')).toHaveLength(MAX_QUEUED_RUNS + 1)
    expect(burst.filter((item) => item.status === 'rejected').map((item) => (item as PromiseRejectedResult).reason.code)).toEqual([
      'E_QUEUE_FULL',
      'E_QUEUE_FULL',
    ])
  })

  it(`waits at most ${MAX_QUEUED_RUNS} runs behind the one being drawn`, async () => {
    for (let index = 0; index <= MAX_QUEUED_RUNS; index += 1) await supervisor.startEngineJob(runOf('scene', `run-${index}`))
    await expect(supervisor.startEngineJob(runOf('scene', 'one-too-many'))).rejects.toMatchObject({ code: 'E_QUEUE_FULL' })
    // Another project's 画面 of the same id has a queue of its own.
    await expect(supervisor.startEngineJob({ ...runOf('scene', 'elsewhere'), projectId: 'p2' })).resolves.toMatchObject({
      state: 'queued',
    })
  })
})

describe('engine jobs: live previews', () => {
  it('turns preview events into JobRecord.preview (throttled) and removes the preview when the job ends', async () => {
    const job = await supervisor.startEngineJob(request('preview'))
    const sink = sinks.get(job.id)!
    const file = starts[0]!.opts['previewOutput'] as string
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, 'png')
    sink.event({ type: 'ready' })
    sink.event({ type: 'stage', name: 'denoise' })
    for (let step = 1; step <= 5; step += 1) sink.event({ type: 'preview', path: file, step, total: 20 })

    const previews = () =>
      updates(job.id)
        .map((item) => item.preview)
        .filter(Boolean)
    // The first write shows at once; the burst behind it collapses into its latest frame.
    expect(previews()).toEqual([{ path: file, step: 1, total: 20, seq: 1 }])
    await vi.waitFor(() => expect(previews().at(-1)).toEqual({ path: file, step: 5, total: 20, seq: 5 }), { timeout: 2000 })
    expect(previews()).toHaveLength(2)

    sink.event({ type: 'result', images: [{ path: '/o.png', width: 1024, height: 1024, seed: 1 }] })
    sink.done(0)
    const last = updates(job.id).at(-1)!
    expect(last.state).toBe('succeeded')
    expect(last.preview).toBeUndefined()
    await vi.waitFor(() => expect(existsSync(file)).toBe(false))
    // A late write after the end changes nothing.
    sink.event({ type: 'preview', path: file, step: 6, total: 20 })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(updates(job.id).at(-1)!.preview).toBeUndefined()
  })
})

describe('engine jobs: failures', () => {
  it("words an out-of-memory failure plainly and keeps the engine's own text in the job log", async () => {
    const { pushLocalNotification } = await import('@main/services/desktopNotifications')
    const job = await supervisor.startEngineJob(request('oom'))
    const sink = sinks.get(job.id)!
    sink.event({ type: 'ready' })
    sink.event({ type: 'error', code: 'E_OOM', message: 'CUDA out of memory. Tried to allocate 2.00 GiB', fatal: true })
    sink.done(1)

    expect(updates(job.id).at(-1)).toMatchObject({
      state: 'failed',
      error: { code: 'E_OOM', message: 'CUDA out of memory. Tried to allocate 2.00 GiB' },
    })
    const logs = await supervisor.getJobLogs(job.id)
    expect(logs.map((line) => line.text)).toContain('CUDA out of memory. Tried to allocate 2.00 GiB')
    expect(vi.mocked(pushLocalNotification)).toHaveBeenCalledWith(
      expect.objectContaining({ title: '生成失败', body: expect.stringContaining('显存不够这个尺寸') }),
    )
  })
})

describe('engine jobs: cancel', () => {
  it('cancels a remote job over its own session and never touches the local engines', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      const job = await supervisor.startEngineJob(
        request('remote', { deviceUuid: undefined, hostId: 'h1', remoteModelPath: '/models/moss' }),
      )
      expect(runRemoteEngineJob).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ jobId: job.id }), expect.anything())
      await supervisor.cancelJob(job.id)
      expect(cancelRemoteEngineJob).toHaveBeenCalledWith(job.id)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(cancelMossInferJob).not.toHaveBeenCalled()
      expect(restartMossInfer).not.toHaveBeenCalled()
      sinks.get(job.id)!.event({ type: 'canceled', at_stage: 'denoise' })
      sinks.get(job.id)!.done(130)
      expect(updates(job.id).at(-1)).toMatchObject({ state: 'canceled' })
    } finally {
      vi.useRealTimers()
    }
  })

  it("restarts only the local job's own GPU runtime when the engine does not confirm", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      const job = await supervisor.startEngineJob(request('local'))
      await supervisor.cancelJob(job.id)
      expect(cancelMossInferJob).toHaveBeenCalledWith(job.id)
      expect(cancelRemoteEngineJob).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(5000)
      expect(restartMossInfer.mock.calls).toEqual([['GPU-a']])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('engine jobs: pure-SSH inventory reuse and mid-queue config change', () => {
  it('reuses scanned inventory on immediate start and re-resolves queued LoRAs when host modelsRoot changes', async () => {
    const { remoteHostConfigKey } = await import('@main/services/remoteModels')
    const oldHost = { id: 'h1', name: 'Lab', kind: 'ssh' as const, host: 'gpu.lab', user: 'me', modelsRoot: '/old', outputRoot: '/out' }
    const newHost = { ...oldHost, modelsRoot: '/new' }
    getTrainingHost.mockReturnValue(oldHost)
    getCatalog.mockResolvedValue({
      bundles: [
        {
          id: 'moss-sft',
          name: 'SFT',
          support: 'sup-1',
          components: { dit: 'dit-1', textEncoder: 'te-1', vae: 'vae-1' },
        },
      ],
      models: [
        {
          id: 'sup-1',
          name: 'sup',
          provider: 'hf',
          repo: 'org/sft',
          revision: 'main',
          role: 'support',
          format: 'diffusers',
          precision: 'bf16',
          files: ['model_index.json'],
          sizeBytes: 1,
          license: 'apache-2.0',
          tags: [],
          installed: false,
          installedBytes: 0,
        },
        {
          id: 'dit-1',
          name: 'dit',
          provider: 'hf',
          repo: 'org/sft',
          revision: 'main',
          role: 'dit',
          format: 'diffusers',
          precision: 'bf16',
          subfolder: 'transformer',
          files: ['transformer/*'],
          sizeBytes: 1,
          license: 'apache-2.0',
          tags: [],
          installed: false,
          installedBytes: 0,
        },
        {
          id: 'te-1',
          name: 'te',
          provider: 'hf',
          repo: 'org/sft',
          revision: 'main',
          role: 'text_encoder',
          format: 'diffusers',
          precision: 'bf16',
          subfolder: 'text_encoder',
          files: ['text_encoder/*', 'tokenizer/*'],
          sizeBytes: 1,
          license: 'apache-2.0',
          tags: [],
          installed: false,
          installedBytes: 0,
        },
        {
          id: 'vae-1',
          name: 'vae',
          provider: 'hf',
          repo: 'org/sft',
          revision: 'main',
          role: 'vae',
          format: 'diffusers',
          precision: 'bf16',
          subfolder: 'vae',
          files: ['vae/*'],
          sizeBytes: 1,
          license: 'apache-2.0',
          tags: [],
          installed: false,
          installedBytes: 0,
        },
      ],
      adapters: [
        {
          id: 'lora-destripe',
          name: 'Destripe',
          provider: 'hf',
          repo: 'nynxz/MOSS-Image',
          revision: 'main',
          kind: 'lora',
          license: 'apache-2.0',
          files: ['loras/destripe.safetensors'],
          sizeBytes: 100,
          tags: [],
          installed: false,
          installedBytes: 0,
        },
      ],
    })
    sshExec.mockReset().mockResolvedValueOnce({ code: 0, stdout: '', stderr: '', timedOut: false })
    const bundleSnap = '/old/hf/hub/models--org--sft/snapshots/s0'
    const first = await supervisor.startEngineJob(
      request('first', {
        deviceUuid: undefined,
        hostId: 'h1',
        modelBinding: { bundleId: 'moss-sft', dit: 'dit-1', textEncoder: 'te-1', vae: 'vae-1', support: 'sup-1' },
        adapters: [{ path: '/old/hf/hub/models--nynxz--MOSS-Image/snapshots/s1/loras/destripe.safetensors', strength: 0.8 }],
        remoteHostKey: remoteHostConfigKey(oldHost),
        remoteRawAdapters: [{ id: 'lora-destripe', strength: 0.8 }],
        remoteInventory: {
          root: '/old',
          files: 5,
          models: [
            { id: 'sup-1', installed: true, path: bundleSnap },
            { id: 'dit-1', installed: true, path: bundleSnap },
            { id: 'te-1', installed: true, path: bundleSnap },
            { id: 'vae-1', installed: true, path: bundleSnap },
          ],
          adapters: [{ id: 'lora-destripe', installed: true, path: '/old/hf/hub/models--nynxz--MOSS-Image/snapshots/s1' }],
        },
      }),
    )
    // Immediate start with a real catalog bundle reuses remoteInventory (only symlink materialization runs, zero find scans).
    expect(sshExec).toHaveBeenCalledTimes(1)
    expect(String(sshExec.mock.calls[0]![1])).toContain('ln -sfn')
    expect(String(sshExec.mock.calls[0]![1])).not.toContain('find -H')
    expect(runRemoteEngineJob).toHaveBeenCalledTimes(1)
    const firstOpts = runRemoteEngineJob.mock.calls[0]![1] as { model: string }
    expect(firstOpts.model).toMatch(/^\/old\/bundles\//)
    sshExec.mockReset()

    // Queue a second job while the first is still running on host:h1.
    const second = await supervisor.startEngineJob(
      request('second', {
        deviceUuid: undefined,
        hostId: 'h1',
        remoteModelPath: '/models/moss',
        modelBinding: undefined,
        adapters: [{ path: '/old/hf/hub/models--nynxz--MOSS-Image/snapshots/s1/loras/destripe.safetensors', strength: 0.9 }],
        remoteHostKey: remoteHostConfigKey(oldHost),
        remoteRawAdapters: [{ id: 'lora-destripe', strength: 0.9 }],
      }),
    )
    expect(second.state).toBe('queued')

    // Change modelsRoot before the queued job dequeues.
    getTrainingHost.mockReturnValue(newHost)
    const newSnap = '/new/hf/hub/models--nynxz--MOSS-Image/snapshots/s2'
    sshExec
      .mockResolvedValueOnce({ code: 0, stdout: `${newSnap}/loras/destripe.safetensors\n`, stderr: '', timedOut: false })
      .mockResolvedValueOnce({ code: 0, stdout: '', stderr: '', timedOut: false })

    // Complete first job so second dequeues and re-resolves against /new.
    sinks.get(first.id)!.event({ type: 'result', images: [{ path: '/o.png', width: 1024, height: 1024, seed: 1 }] })
    sinks.get(first.id)!.done(0)

    await vi.waitFor(() => expect(runRemoteEngineJob).toHaveBeenCalledTimes(2))
    expect(String(sshExec.mock.calls[0]![1])).toContain("r='/new'")
    const secondOpts = runRemoteEngineJob.mock.calls[1]![1] as { params: { adapters?: Array<{ path: string; strength: number }> } }
    expect(secondOpts.params.adapters).toEqual([{ path: `${newSnap}/loras/destripe.safetensors`, strength: 0.9 }])
  })

  it('fails a queued pure-SSH job cleanly when mid-queue re-scan against the new modelsRoot fails', async () => {
    const { remoteHostConfigKey } = await import('@main/services/remoteModels')
    const oldHost = { id: 'h1', name: 'Lab', kind: 'ssh' as const, host: 'gpu.lab', user: 'me', modelsRoot: '/old', outputRoot: '/out' }
    const newHost = { ...oldHost, modelsRoot: '/broken-new' }
    getTrainingHost.mockReturnValue(oldHost)
    getCatalog.mockResolvedValue({
      bundles: [],
      models: [],
      adapters: [
        {
          id: 'lora-destripe',
          name: 'Destripe',
          provider: 'hf',
          repo: 'nynxz/MOSS-Image',
          revision: 'main',
          kind: 'lora',
          license: 'apache-2.0',
          files: ['loras/destripe.safetensors'],
          sizeBytes: 100,
          tags: [],
          installed: false,
          installedBytes: 0,
        },
      ],
    })
    sshExec.mockReset()
    const first = await supervisor.startEngineJob(
      request('first', {
        deviceUuid: undefined,
        hostId: 'h1',
        remoteModelPath: '/models/moss',
        modelBinding: undefined,
        remoteBackend: 'moss-ssh',
      }),
    )
    const second = await supervisor.startEngineJob(
      request('second', {
        deviceUuid: undefined,
        hostId: 'h1',
        remoteModelPath: '/models/moss',
        modelBinding: undefined,
        remoteBackend: 'moss-ssh',
        adapters: [{ path: '/old/loras/destripe.safetensors', strength: 0.9 }],
        remoteHostKey: remoteHostConfigKey(oldHost),
        remoteRawAdapters: [{ id: 'lora-destripe', strength: 0.9 }],
      }),
    )
    expect(second.state).toBe('queued')

    getTrainingHost.mockReturnValue(newHost)
    sshExec.mockResolvedValueOnce({ code: 2, stdout: '', stderr: '远端模型目录不可读：/broken-new', timedOut: false })

    sinks.get(first.id)!.event({ type: 'result', images: [{ path: '/o.png', width: 1024, height: 1024, seed: 1 }] })
    sinks.get(first.id)!.done(0)

    await vi.waitFor(() => expect(updates(second.id).at(-1)?.state).toBe('failed'))
    expect(String(sshExec.mock.calls[0]![1])).toContain("r='/broken-new'")
    expect(updates(second.id).at(-1)?.error?.message).toContain('不可读')
    expect(runRemoteEngineJob).toHaveBeenCalledTimes(1)
  })

  it('refuses queued jobs when the host switches between pure-SSH and Worker modes mid-queue', async () => {
    const { remoteHostConfigKey } = await import('@main/services/remoteModels')
    const sshHost = {
      id: 'h1',
      name: 'Lab',
      kind: 'ssh' as const,
      remoteBackend: 'moss-ssh' as const,
      host: 'gpu.lab',
      user: 'me',
      modelsRoot: '/old',
      outputRoot: '/out',
    }
    const workerHost = { ...sshHost, remoteBackend: 'worker-daemon' as const }

    // 1) Submitted as pure SSH, switched to Worker before dequeue: must fail with E_REMOTE and never hand SSH paths to Worker.
    getTrainingHost.mockReturnValue(sshHost)
    const sshFirst = await supervisor.startEngineJob(
      request('ssh-1', {
        deviceUuid: undefined,
        hostId: 'h1',
        remoteModelPath: '/models/moss',
        modelBinding: undefined,
        remoteBackend: 'moss-ssh',
      }),
    )
    const sshQueued = await supervisor.startEngineJob(
      request('ssh-2', {
        deviceUuid: undefined,
        hostId: 'h1',
        remoteModelPath: '/models/moss',
        modelBinding: undefined,
        remoteBackend: 'moss-ssh',
        adapters: [{ path: '/old/loras/destripe.safetensors', strength: 0.8 }],
        remoteHostKey: remoteHostConfigKey(sshHost),
        remoteRawAdapters: [{ id: 'lora-destripe', strength: 0.8 }],
      }),
    )
    expect(sshQueued.state).toBe('queued')

    getTrainingHost.mockReturnValue(workerHost)
    sinks.get(sshFirst.id)!.event({ type: 'result', images: [{ path: '/o.png', width: 1024, height: 1024, seed: 1 }] })
    sinks.get(sshFirst.id)!.done(0)

    await vi.waitFor(() => expect(updates(sshQueued.id).at(-1)?.state).toBe('failed'))
    expect(updates(sshQueued.id).at(-1)?.error).toMatchObject({
      code: 'E_REMOTE',
      message: expect.stringContaining('运行模式在排队期间已切换'),
    })
    expect(runRemoteWorkerJob).not.toHaveBeenCalled()
    expect(runRemoteEngineJob).toHaveBeenCalledTimes(1)

    // 2) Submitted as Worker, switched to pure SSH before dequeue: must fail with E_REMOTE and never run on pure SSH.
    let resolveWorker!: (code: number) => void
    runRemoteWorkerJob.mockImplementationOnce(() => new Promise<number>((resolve) => (resolveWorker = resolve)))
    getTrainingHost.mockReturnValue(workerHost)
    await supervisor.startEngineJob(
      request('worker-1', {
        deviceUuid: undefined,
        hostId: 'h1',
        modelBinding: { bundleId: 'worker-model-a' },
        remoteBackend: 'worker-daemon',
      }),
    )
    const workerQueued = await supervisor.startEngineJob(
      request('worker-2', {
        deviceUuid: undefined,
        hostId: 'h1',
        remoteModelPath: '/models/moss',
        modelBinding: { bundleId: 'worker-model-a' },
        remoteBackend: 'worker-daemon',
        adapters: [{ path: 'destripe.safetensors', strength: 0.8 }],
      }),
    )
    expect(workerQueued.state).toBe('queued')

    getTrainingHost.mockReturnValue(sshHost)
    resolveWorker(0)

    await vi.waitFor(() => expect(updates(workerQueued.id).at(-1)?.state).toBe('failed'))
    expect(updates(workerQueued.id).at(-1)?.error).toMatchObject({
      code: 'E_REMOTE',
      message: expect.stringContaining('运行模式在排队期间已切换'),
    })
    expect(runRemoteEngineJob).toHaveBeenCalledTimes(1)
    expect(runRemoteWorkerJob).toHaveBeenCalledTimes(1)
  })
})
