import { CLI_ENGINE_LABEL } from '@shared/cliEngine'
import { isWorkerSamplingKey } from '@shared/remoteWorker'
import { isSharedModelId } from '@shared/sharedModels'
import type { JobRecord, JobSampling } from '@shared/types'
import { codedError } from '../lib/codedError'
import { resolveCanvasAdapters, type RemoteAdapterResolutionInfo } from './adapterResolution'
import { listControlAdapters } from './controlAdapters'
import { resolveSharedWeight } from './modelSources'
import { getEngineFeatures } from './engineFeatures'
import { galleryRoots } from './gallery'
import { pickJobInputs, validateJobInputs } from './jobInputs'
import { PROJECT_ID_PATTERN, projectAssetsDir } from './projects'
import { getSettings } from './settings'
import { cancelJob, startEngineJob } from './supervisor'
import { getTrainingHost } from './trainingHosts'
import { connectWorkerHost, isWorkerDaemonHost, listActiveWorkerProfiles, workerEngineFeatures } from './workerHostManager'
import { resolveRemoteWorkerAdapters } from './remoteWorker'
import { assertGenerationAllowed } from '../update/gate'

const INPUT_KEYS = new Set(['initImage', 'mask', 'control', 'references', 'visionReferences', 'sampling'])
/** Main-process-only scheduling metadata; always stripped from external HTTP/IPC payloads. */
const INTERNAL_KEYS = new Set(['remoteInventory', 'remoteHostKey', 'remoteRawAdapters', 'remoteBackend', 'submitSignal'])

const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined)

function workerSampling(raw: Record<string, unknown>): Pick<JobSampling, 'sampler' | 'scheduler'> | undefined {
  if (Object.keys(pickJobInputs(raw)).some((key) => key !== 'sampling') || raw['init'] != null || raw['styles'] != null)
    throw codedError('E_WORKER_UNSUPPORTED', '远端服务暂不支持图像输入，请移除后再生成')
  const sampling = raw['sampling']
  if (sampling === undefined) return undefined

  const unsupported = () => codedError('E_WORKER_UNSUPPORTED', '远端服务仅支持选择采样器和调度器，请移除其他采样设置')
  if (typeof sampling !== 'object' || sampling === null || Array.isArray(sampling)) throw unsupported()
  const entries: [string, unknown][] = Object.entries(sampling)
  if (!entries.length || entries.some(([key, value]) => !isWorkerSamplingKey(key) || typeof value !== 'string' || !value))
    throw unsupported()
  return Object.fromEntries(entries)
}

/**
 * The one way a generation request from outside main (IPC, the local HTTP
 * backend the Studio and the LAN web UI post to) becomes a job: blocked while an
 * update is required (minimumVersion), then LoRA ids are
 * resolved to files, and image inputs are validated and canonicalized before
 * anything is queued.
 */
/** Overall remote submit preflight budget, kept under the renderer's 60s SUBMIT_TIMEOUT_MS. */
export const ENGINE_JOB_SUBMIT_BUDGET_MS = 50_000

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw codedError('E_CANCELED', '请求已取消')
}

export async function startRequestedEngineJob(raw: Record<string, unknown>, signal?: AbortSignal): Promise<JobRecord> {
  // Clients below the feed's minimumVersion must update first (必须更新).
  assertGenerationAllowed()
  assertNotAborted(signal)
  const settings = getSettings()
  const hostId = text(raw['hostId'])
  const binding = raw['modelBinding'] as { bundleId?: unknown } | undefined
  const bundleId = text(binding?.bundleId)
  let host = hostId ? getTrainingHost(settings, hostId) : undefined
  const isWorker = Boolean((host && isWorkerDaemonHost(host)) || bundleId?.startsWith('remote-worker:'))

  const budget = hostId || isWorker ? new AbortController() : undefined
  let budgetTimedOut = false
  const onCallerAbort = (): void => budget?.abort()
  if (budget) {
    if (signal?.aborted) budget.abort()
    else signal?.addEventListener('abort', onCallerAbort, { once: true })
  }
  const budgetTimer = budget
    ? setTimeout(() => {
        budgetTimedOut = true
        budget.abort()
      }, ENGINE_JOB_SUBMIT_BUDGET_MS)
    : undefined
  const effectiveSignal = budget?.signal ?? signal
  const abortError = (): Error =>
    signal?.aborted
      ? codedError('E_CANCELED', '请求已取消')
      : codedError('E_TIMEOUT', '远端主机响应超时，未能提交生成任务，请检查连接后重试')
  const assertActive = (): void => {
    if (signal?.aborted || budgetTimedOut) throw abortError()
  }
  const awaitWithinBudget = <T>(value: T | PromiseLike<T>): Promise<T> => {
    const promise = Promise.resolve(value)
    if (!effectiveSignal) return promise
    if (effectiveSignal.aborted) {
      void promise.catch(() => undefined)
      return Promise.reject(abortError())
    }
    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => reject(abortError())
      effectiveSignal.addEventListener('abort', onAbort, { once: true })
      promise.then(
        (resolved) => {
          effectiveSignal.removeEventListener('abort', onAbort)
          resolve(resolved)
        },
        (error) => {
          effectiveSignal.removeEventListener('abort', onAbort)
          reject(error)
        },
      )
    })
  }
  const startOrCancel = async (payload: Record<string, unknown>): Promise<JobRecord> => {
    assertActive()
    const job = await startEngineJob(payload as never)
    if (signal?.aborted || budgetTimedOut) {
      await cancelJob(job.id).catch(() => undefined)
      assertActive()
    }
    return job
  }
  const cleanRaw = Object.fromEntries(Object.entries(raw).filter(([key]) => !INTERNAL_KEYS.has(key)))

  try {
    if (isWorker) {
      const profileId = bundleId?.startsWith('remote-worker:') ? bundleId.slice('remote-worker:'.length) : undefined
      if (!hostId && profileId) {
        const targetId = listActiveWorkerProfiles().find((profile) => profile.id === profileId)?.hostId
        host = targetId ? getTrainingHost(settings, targetId) : undefined
      }
      if (!host || !isWorkerDaemonHost(host)) throw codedError('E_WORKER_CONFIG', '请选择已连接的远端服务主机')
      const sampling = workerSampling(cleanRaw)
      const profile = await awaitWithinBudget(connectWorkerHost(host))
      assertActive()
      if (profileId && profile.id !== profileId) throw codedError('E_WORKER_CONFIG', '所选模型与远端服务不匹配')
      if (sampling) {
        const features = await awaitWithinBudget(workerEngineFeatures(host))
        assertActive()
        if (!features?.samplers || Object.entries(sampling).some(([key, value]) => !features.values[key]?.includes(value)))
          throw codedError('E_WORKER_UNSUPPORTED', '远端服务不支持所选采样器或调度器，请重新选择')
      }
      const adapters = await awaitWithinBudget(resolveRemoteWorkerAdapters(profile, cleanRaw['adapters']))
      return await startOrCancel({
        ...cleanRaw,
        sampling,
        hostId: host.id,
        deviceUuid: undefined,
        remoteBackend: 'worker-daemon',
        adapters,
      })
    }
    let remoteResolved: RemoteAdapterResolutionInfo | undefined
    const adapters = await resolveCanvasAdapters(
      settings,
      cleanRaw['adapters'],
      hostId
        ? {
            hostId,
            ...(effectiveSignal ? { signal: effectiveSignal } : {}),
            onRemoteResolved: (info) => {
              remoteResolved = info
            },
          }
        : {},
    )
    assertActive()
    const remoteMeta = hostId
      ? {
          remoteBackend: 'moss-ssh' as const,
          ...(effectiveSignal ? { submitSignal: effectiveSignal } : {}),
          ...(remoteResolved
            ? {
                remoteInventory: remoteResolved.inventory,
                remoteHostKey: remoteResolved.hostKey,
                remoteRawAdapters: remoteResolved.adapters,
              }
            : {}),
        }
      : {}
    const base = Object.fromEntries(Object.entries(cleanRaw).filter(([key]) => !INPUT_KEYS.has(key)))
    const wantsInputs = Object.keys(pickJobInputs(raw)).length > 0
    // A plain job asks the engine nothing; LoRAs and pictures are checked against what it can do.
    if (!wantsInputs && !adapters.length) return await startOrCancel({ ...base, ...remoteMeta, adapters })
    const features = await (
      hostId
        ? getEngineFeatures({ deviceUuid: undefined, hostId }, { signal: effectiveSignal })
        : getEngineFeatures({ deviceUuid: text(raw['deviceUuid']), hostId: undefined })
    ).catch(() => null)
    assertActive()
    if (adapters.length && features && !features.lora) {
      const engine = features.cli ? `${CLI_ENGINE_LABEL[features.cli]}引擎` : hostId ? '远端引擎' : '当前引擎'
      throw codedError('E_NOT_SUPPORTED', `${engine}不支持 LoRA，请移除 LoRA 后再生成`)
    }
    if (!wantsInputs) return await startOrCancel({ ...base, ...remoteMeta, adapters })

    const projectId = text(raw['projectId'])
    const imageRoots = await galleryRoots(settings)
    if (projectId && PROJECT_ID_PATTERN.test(projectId)) imageRoots.push(projectAssetsDir(projectId))
    const controlAdapters = (
      await Promise.all(
        listControlAdapters().map(async (entry) => (!isSharedModelId(entry.id) || (await resolveSharedWeight(entry.id)) ? entry : null)),
      )
    ).filter((entry) => entry !== null)
    const inputs = await validateJobInputs(raw, {
      imageRoots,
      controlAdapters,
      features,
      remote: Boolean(hostId),
    })
    return await startOrCancel({ ...base, ...remoteMeta, ...inputs, adapters })
  } catch (error) {
    assertActive()
    throw error
  } finally {
    if (budgetTimer) clearTimeout(budgetTimer)
    signal?.removeEventListener('abort', onCallerAbort)
  }
}
