import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readdir, realpath, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { app } from 'electron'
import { APP_ACTION_SCHEMAS, type AppActionArgs } from '@shared/capabilities'
import type { MossBotToolStep } from '@shared/mossBot'
import type { JobRecord } from '@shared/types'
import { codedError, errorCode } from '../lib/codedError'
import { isNetworkPath, pathLinksToNetwork } from '../lib/localPath'
import { isInside, paths } from '../lib/paths'
import { getSettings } from '../services/settings'
import { cancelJob, listJobs } from '../services/supervisor'
import { readImageHeader } from '../services/imageHeaders'
import { redactMossBotSecrets, resolveMossBotModelDetailed } from './modelBridge'
import { getMossBotRuntimeInfo, protocolProgress, protocolWorkerId, runProtocolTurn } from './service'

interface Task {
  taskId: string
  sessionKey: string
  threadId: string
  status: 'running' | 'completed' | 'aborted' | 'error'
  replyText: string
  error?: string
  createdAt: string
  updatedAt: string
  finishedAt?: string
  toolsUsed: MossBotToolStep[]
  outputs: Output[]
  intent_images_used: boolean
  vision_mode: 'native' | 'none' | 'caption-fallback'
  intent_image_count: number
}

interface Output {
  jobId: string
  canvasId?: string
  path: string
  file: string
  bytes: number
  sha256: string
  width?: number
  height?: number
}

const tasks = new Map<string, Task>()
const active = new Map<string, (cancelJobs: boolean) => Promise<Task>>()
const now = () => new Date().toISOString()
const summary = ({ taskId, sessionKey, threadId, status, intent_images_used, intent_image_count, vision_mode }: Task) => ({
  taskId,
  sessionKey,
  threadId,
  status,
  intent_images_used,
  intent_image_count,
  vision_mode,
})
const terminal = (job: JobRecord) => ['succeeded', 'failed', 'canceled'].includes(job.state)
const MAX_REFERENCE_BYTES = 4 * 1024 * 1024
const MAX_REFERENCE_TOTAL_BYTES = 5 * 1024 * 1024

export function delegationVision() {
  const settings = getSettings()
  const provider = resolveMossBotModelDetailed(settings).resolved?.provider
  if (provider && !provider.noImageInput && provider.kind !== 'ollama') return { mode: 'native' as const, known: true }
  return { mode: 'none' as const, known: !!provider }
}

async function materializeImages(images: NonNullable<AppActionArgs<'bot.agent.run'>['referenceImages']> = []) {
  if (!images.length) return []
  const dir = join(paths.mossBotAssets(), 'external-input')
  if (isNetworkPath(dir) || (await pathLinksToNetwork(dir))) throw codedError('E_AGENT_PATH', '不能使用网络位置暂存图片')
  await mkdir(dir, { recursive: true })
  const cutoff = Date.now() - 24 * 60 * 60 * 1000
  for (const name of await readdir(dir).catch(() => [])) {
    if (!/^[a-f0-9]{32}\.(?:png|jpg|webp)$/.test(name)) continue
    const file = join(dir, name)
    const info = await stat(file).catch(() => null)
    if (info && info.mtimeMs < cutoff) await unlink(file).catch(() => undefined)
  }
  let total = 0
  const result: string[] = []
  try {
    for (const image of images) {
      const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(image.dataUrl)
      if (!match || match[1] !== image.mime) throw codedError('E_AGENT_PATH', '图片格式无效')
      const bytes = Buffer.from(match[2]!, 'base64')
      const header = readImageHeader(bytes)
      if (
        !header ||
        'image/' + header.format !== image.mime ||
        header.width < 1 ||
        header.height < 1 ||
        header.width * header.height > 100_000_000 ||
        bytes.toString('base64') !== match[2]
      ) {
        throw codedError('E_AGENT_PATH', '图片格式或尺寸无效')
      }
      if (bytes.length === 0 || bytes.length > MAX_REFERENCE_BYTES) throw codedError('E_AGENT_PATH', '单张图片不能超过 4 MB')
      total += bytes.length
      if (total > MAX_REFERENCE_TOTAL_BYTES) throw codedError('E_AGENT_PATH', '图片总大小不能超过 5 MB')
      const extension = image.mime === 'image/png' ? 'png' : image.mime === 'image/jpeg' ? 'jpg' : 'webp'
      const target = join(dir, randomUUID().replaceAll('-', '') + '.' + extension)
      await writeFile(target, bytes, { flag: 'wx' })
      result.push(target)
    }
    return result
  } catch (error) {
    await Promise.all(result.map((file) => unlink(file).catch(() => undefined)))
    throw error
  }
}
async function outputInfo(raw: string, jobId: string, canvasId: string | undefined, signal: AbortSignal): Promise<Output | null> {
  const root = paths.outputs()
  if (isNetworkPath(raw) || !isInside(root, raw) || (await pathLinksToNetwork(raw))) return null
  const path = await realpath(raw)
  if (isNetworkPath(path) || !isInside(await realpath(root), path)) return null
  const handle = await open(path, 'r')
  try {
    const info = await handle.stat()
    if (!info.isFile()) return null
    const header = Buffer.alloc(24)
    const { bytesRead } = await handle.read(header, 0, header.length, 0)
    const png = bytesRead === 24 && header.subarray(0, 16).toString('hex') === '89504e470d0a1a0a0000000d49484452'
    const hash = createHash('sha256')
    for await (const chunk of handle.createReadStream({ start: 0, autoClose: false, signal })) hash.update(chunk)
    return {
      jobId,
      canvasId,
      path,
      file: basename(path),
      bytes: info.size,
      sha256: hash.digest('hex'),
      ...(png ? { width: header.readUInt32BE(16), height: header.readUInt32BE(20) } : {}),
    }
  } finally {
    await handle.close()
  }
}

function trackJobs(before: Set<string>, signal: AbortSignal) {
  const ids = new Map<string, string | undefined>()
  const canvases = new Set<string>()
  let cancelLate = false
  const owned = async () => {
    const jobs = (await listJobs()).filter((job) => !before.has(job.id) && job.kind !== 'training')
    for (const canvasId of canvases) {
      const matches = jobs.filter((job) => job.canvasId === canvasId)
      if (matches.length === 1) {
        ids.set(matches[0].id, canvasId)
        canvases.delete(canvasId)
      }
    }
    return jobs.filter((job) => ids.has(job.id))
  }
  const cancel = async () => {
    cancelLate = true
    const jobs = await owned()
    await Promise.all(jobs.filter((job) => !terminal(job)).map((job) => cancelJob(job.id)))
  }
  function onToolResult(name: string, content: string) {
    if (name !== 'studio.runs.generate' && name !== 'image.edit.run') return
    const result = JSON.parse(content) as { queued?: boolean; jobId?: string; canvasId?: string }
    if (result.queued === false) return
    if (result.jobId && !before.has(result.jobId)) ids.set(result.jobId, result.canvasId)
    else if (!result.jobId && result.queued && result.canvasId) canvases.add(result.canvasId)
    if (cancelLate) void cancel().catch(() => undefined)
  }
  async function collect(task: Task) {
    if (!ids.size && !canvases.size) return
    for (;;) {
      signal.throwIfAborted()
      const jobs = await owned()
      if (!canvases.size && jobs.length === ids.size && jobs.every(terminal)) {
        for (const job of jobs) {
          for (const file of job.outputs ?? []) {
            signal.throwIfAborted()
            const output = await outputInfo(file.path, job.id, job.canvasId ?? ids.get(job.id), signal)
            if (output) task.outputs.push(output)
          }
        }
        const failed = jobs.find((job) => job.state !== 'succeeded')
        if (failed) throw codedError('E_JOB_FAILED', failed.error?.message ?? '生成失败或已取消')
        return
      }
      await delay(300, undefined, { signal })
    }
  }
  return { onToolResult, collect, cancel }
}

function run(input: AppActionArgs<'bot.agent.run'>, caller?: AbortSignal) {
  caller?.throwIfAborted()
  const { sessionKey = 'default', timeoutMs = 240000, wait = true } = input
  if ([...tasks.values()].some((item) => item.sessionKey === sessionKey && item.status === 'running')) {
    throw codedError('E_MOSS_BOT_BUSY', '该委派会话已有任务正在执行')
  }
  if (tasks.size >= 100) {
    const oldest = [...tasks.values()].find((item) => item.status !== 'running')
    if (!oldest) throw codedError('E_MOSS_BOT_BUSY', '委派任务已满')
    tasks.delete(oldest.taskId)
  }
  const threadId = protocolWorkerId(sessionKey)
  const task: Task = {
    taskId: randomUUID(),
    sessionKey,
    threadId,
    status: 'running',
    createdAt: now(),
    updatedAt: now(),
    replyText: '',
    toolsUsed: [],
    outputs: [],
    intent_image_count: input.intentImages?.length ?? 0,
    intent_images_used: false,
    vision_mode: 'none',
  }
  tasks.set(task.taskId, task)
  const controller = new AbortController()
  const { signal } = controller
  let cancelJobs = true
  const timedOut = codedError('E_TIMEOUT', '委派任务超时')
  const timer = setTimeout(() => controller.abort(timedOut), timeoutMs)
  const disconnect = () => controller.abort()
  caller?.addEventListener('abort', disconnect, { once: true })
  let jobs: ReturnType<typeof trackJobs> | undefined
  let staged: string[] = []
  async function execute() {
    try {
      const before = new Set((await listJobs()).map((job) => job.id))
      signal.throwIfAborted()
      jobs = trackJobs(before, signal)
      const { intentImages = [], referenceImages = [], attachments = [], intentCaptions } = input
      if (intentImages.length + referenceImages.length + attachments.length > 4) throw codedError('E_AGENT_PATH', '最多提交 4 张图片')
      if (intentCaptions && intentCaptions.length !== intentImages.length)
        throw codedError('E_AGENT_CAPTIONS', 'intentCaptions 必须与 intentImages 一一对应')
      staged = await materializeImages([...intentImages, ...referenceImages])
      signal.throwIfAborted()
      const { message, status } = await runProtocolTurn(
        { threadId, message: input.prompt, attachments: [...attachments, ...staged] },
        {
          signal,
          timeoutMs,
          resetSession: input.resetSession,
          onToolResult: jobs.onToolResult,
          intentCount: intentImages.length,
          referenceCount: referenceImages.length,
          intentCaptions,
          onVision(mode) {
            task.vision_mode = mode
            task.intent_images_used = mode === 'native'
          },
        },
      )
      task.replyText = redactMossBotSecrets(message.text)
      task.toolsUsed = message.tools ?? []
      task.updatedAt = now()
      if (status === 'aborted') controller.abort()
      if (status === 'error') throw new Error(task.replyText)
      await jobs.collect(task)
    } finally {
      await Promise.all(staged.map((file) => unlink(file).catch(() => undefined)))
    }
  }
  const aborted = new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  const done = Promise.race([execute(), aborted])
    .then(
      () => {
        task.status = 'completed'
      },
      async (error: unknown) => {
        const timeout = signal.reason === timedOut
        const reason = timeout ? timedOut : error
        const code = errorCode(reason)
        if (cancelJobs && jobs)
          await jobs.cancel().catch(() => {
            task.error = '未能停止生成任务'
          })
        task.status = signal.aborted && !timeout ? 'aborted' : 'error'
        if (task.status === 'error')
          task.error = redactMossBotSecrets(`${code ? `${code}: ` : ''}${reason instanceof Error ? reason.message : String(reason)}`)
      },
    )
    .then(() => {
      clearTimeout(timer)
      caller?.removeEventListener('abort', disconnect)
      active.delete(task.taskId)
      task.finishedAt = task.updatedAt = now()
      return task
    })
  active.set(task.taskId, (cancel) => {
    if (!signal.aborted) cancelJobs = cancel
    controller.abort()
    return done
  })
  return wait ? done : summary(task)
}

export async function stopDelegations() {
  await Promise.all([...active.values()].map((cancel) => cancel(true)))
}

export async function handleDelegation(
  action: 'bot.agent.run' | 'bot.agent.status' | 'bot.agent.cancel',
  args: Record<string, unknown>,
  signal?: AbortSignal,
) {
  const settings = getSettings()
  const enabled = settings.mossBotEnabled === true && settings.externalAgentsEnabled === true
  if (!enabled) throw codedError('E_FEATURE_OFF', '请开启 Moss Bot 和外部 Agent')
  if (action === 'bot.agent.run') return run(APP_ACTION_SCHEMAS[action].parse(args), signal)
  const { taskId } = APP_ACTION_SCHEMAS[action].parse(args)
  if (taskId) {
    const task = tasks.get(taskId)
    if (!task) throw codedError('E_TASK_NOT_FOUND', '找不到委派任务，可能已过期')
    if (action === 'bot.agent.cancel') return active.get(taskId)?.(args.cancelJobs !== false) ?? task
    return task.status === 'running' ? { ...task, ...protocolProgress(task.threadId) } : task
  }
  const { ompFound, ompVersion, ompSource, providerName, model, activeToolCount, runningThreads, error } = await getMossBotRuntimeInfo()
  const safe = (value: string | null) => (value === null ? null : redactMossBotSecrets(value))
  const vision = delegationVision()
  return {
    capabilities: {
      botAgentProtocolVersion: 1,
      visionMode: vision.mode,
      visionKnown: vision.known,
      intentImages: true,
      referenceImages: true,
      intentCaptions: true,
      refModes: ['auto', 'init', 'reference'],
      limits: { maxImages: 4, maxImageBytes: MAX_REFERENCE_BYTES, maxTotalBytes: MAX_REFERENCE_TOTAL_BYTES, maxCaptionChars: 1200 },
    },
    appVersion: app?.getVersion?.() || '2.1.0',
    enabled,
    ready: ompFound && !!model && activeToolCount > 0 && !error,
    runtime: {
      ompFound,
      ompVersion: safe(ompVersion),
      ompSource: ompSource ?? null,
      providerName: safe(providerName),
      model: safe(model),
      activeToolCount,
      runningThreads,
      ...(error ? { error: redactMossBotSecrets(error) } : {}),
    },
    activeTasks: [...tasks.values()].filter((task) => task.status === 'running').map(summary),
  }
}
