import { createHash, randomUUID } from 'node:crypto'
import { open, realpath } from 'node:fs/promises'
import { basename } from 'node:path'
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
import { redactMossBotSecrets } from './modelBridge'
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
const summary = ({ taskId, sessionKey, threadId, status }: Task) => ({ taskId, sessionKey, threadId, status })
const terminal = (job: JobRecord) => ['succeeded', 'failed', 'canceled'].includes(job.state)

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
  async function execute() {
    const before = new Set((await listJobs()).map((job) => job.id))
    signal.throwIfAborted()
    jobs = trackJobs(before, signal)
    const { message, status } = await runProtocolTurn(
      { threadId, message: input.prompt, attachments: input.attachments },
      { signal, timeoutMs, resetSession: input.resetSession, onToolResult: jobs.onToolResult },
    )
    task.replyText = redactMossBotSecrets(message.text)
    task.toolsUsed = message.tools ?? []
    task.updatedAt = now()
    if (status === 'aborted') controller.abort()
    if (status === 'error') throw new Error(task.replyText)
    await jobs.collect(task)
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
  return {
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
