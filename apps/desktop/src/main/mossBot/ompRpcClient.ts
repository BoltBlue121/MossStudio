import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { codedError } from '../lib/codedError'
import { redactMossBotSecrets } from './modelBridge'

/** Wire limits matching omp-rpc protocol 2 (`omp_rpc/client.py`). */
export const MAX_RPC_FRAME_BYTES = 1_048_576
export const MAX_RPC_REASSEMBLED_BYTES = 8 * 1024 * 1024
export const RPC_CHUNK_PAYLOAD_BYTES = 524_288
const MAX_CHUNK_COUNT = Math.ceil(MAX_RPC_REASSEMBLED_BYTES / RPC_CHUNK_PAYLOAD_BYTES)

const READY_TIMEOUT_MS = 15_000
const COMMAND_TIMEOUT_MS = 30_000
const KILL_GRACE_MS = 1200

const INTERACTIVE_UI_METHODS = new Set(['form', 'confirm', 'select', 'input', 'editor', 'ask'])

export interface OmpHostToolContext {
  toolCallId: string
  signal: AbortSignal
  sendUpdate: (text: string) => void
}

export type OmpHostToolContentBlock = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }

export type OmpHostToolOutcome = string | { content: string | OmpHostToolContentBlock[]; isError?: boolean }

export interface OmpHostToolDef {
  name: string
  label?: string
  description: string
  parameters: Record<string, unknown>
  loadMode?: 'essential' | 'discoverable'
  execute: (args: Record<string, unknown>, context: OmpHostToolContext) => Promise<OmpHostToolOutcome> | OmpHostToolOutcome
}

export interface OmpPromptImage {
  type: 'image'
  mimeType: string
  data: string
}

export interface OmpPromptResult {
  id: string
  status: 'completed' | 'aborted' | 'error'
  sessionSettled: boolean
  error?: { message?: string; httpStatus?: number; retryable?: boolean }
}

export interface OmpRpcClientOptions {
  command: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  tools?: readonly OmpHostToolDef[]
  /** Active secret redacted from any subprocess stderr or error string. */
  redactSecret?: string
  onTextDelta?: (delta: string) => void
  onToolStart?: (callId: string, toolName: string) => void
  onToolEnd?: (callId: string, toolName: string, isError: boolean) => void
  onPromptResult?: (result: OmpPromptResult) => void
  onSessionSettled?: () => void
  onThinkingLevelChanged?: (level: string) => void
  onExit?: (reason: string) => void
}

export interface OmpRawSessionStats {
  sessionId?: string
  userMessages?: number
  assistantMessages?: number
  toolCalls?: number
  tokens?: {
    input?: number
    output?: number
    reasoning?: number
    cacheRead?: number
    cacheWrite?: number
    total?: number
  }
  cost?: number
  contextUsage?: {
    tokens?: number
    contextWindow?: number
    percent?: number
  }
}

export interface OmpRpcClient {
  readonly pid: number | undefined
  readonly protocolVersion: number
  readonly alive: boolean
  start(): Promise<void>
  setHostTools(tools: readonly OmpHostToolDef[]): Promise<string[]>
  openSession(input: { sessionDir: string; sessionId?: string; provider?: string; modelId?: string }): Promise<{
    resumed: boolean
    sessionId: string
  }>
  prompt(message: string, options?: { images?: OmpPromptImage[]; streamingBehavior?: 'steer' | 'followUp' }): Promise<string>
  steer(message: string): Promise<void>
  getState(): Promise<{ thinkingLevel?: string; modelId?: string }>
  setThinkingLevel(level: string): Promise<void>
  getSessionStats(): Promise<OmpRawSessionStats>
  compact(): Promise<{ ok: boolean; skipped?: boolean; error?: string }>
  abort(): Promise<void>
  stop(): Promise<void>
}

interface PendingChunks {
  chunkId: string
  count: number
  byteLength: number
  nextIndex: number
  chunks: Buffer[]
  receivedBytes: number
}

/** Validates and reassembles protocol 2 `rpc_chunk` sequences strictly before JSON parsing. */
export function createRpcFrameDecoder() {
  let pending: PendingChunks | null = null
  return {
    reset(): void {
      pending = null
    },
    push(value: unknown, v2Enabled: boolean): Record<string, unknown> | null {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        pending = null
        throw codedError('E_OMP_RPC', 'RPC 帧格式无效')
      }
      const record = value as Record<string, unknown>
      if (record.type !== 'rpc_chunk') {
        if (pending) {
          pending = null
          throw codedError('E_OMP_RPC', 'RPC 分片序列被中断')
        }
        return record
      }
      if (!v2Enabled) {
        pending = null
        throw codedError('E_OMP_RPC', '协议协商前收到非法分片')
      }
      const { chunkId, index, count, byteLength, data } = record
      if (
        typeof chunkId !== 'string' ||
        !chunkId ||
        chunkId.length > 128 ||
        typeof index !== 'number' ||
        !Number.isInteger(index) ||
        typeof count !== 'number' ||
        !Number.isInteger(count) ||
        typeof byteLength !== 'number' ||
        !Number.isInteger(byteLength) ||
        index < 0 ||
        count < 2 ||
        count > MAX_CHUNK_COUNT ||
        index >= count ||
        byteLength < MAX_RPC_FRAME_BYTES ||
        byteLength > MAX_RPC_REASSEMBLED_BYTES ||
        typeof data !== 'string' ||
        !data
      ) {
        pending = null
        throw codedError('E_OMP_RPC', 'RPC 分片元数据无效')
      }
      const chunk = Buffer.from(data, 'base64')
      if (chunk.toString('base64') !== data || chunk.byteLength > RPC_CHUNK_PAYLOAD_BYTES) {
        pending = null
        throw codedError('E_OMP_RPC', 'RPC 分片负载无效')
      }
      if (!pending) {
        if (index !== 0) throw codedError('E_OMP_RPC', 'RPC 分片序号未从 0 开始')
        pending = { chunkId, count, byteLength, nextIndex: 0, chunks: [], receivedBytes: 0 }
      }
      if (pending.chunkId !== chunkId || pending.count !== count || pending.byteLength !== byteLength || pending.nextIndex !== index) {
        pending = null
        throw codedError('E_OMP_RPC', 'RPC 分片序列不匹配')
      }
      pending.chunks.push(chunk)
      pending.receivedBytes += chunk.byteLength
      pending.nextIndex += 1
      if (pending.receivedBytes > pending.byteLength) {
        pending = null
        throw codedError('E_OMP_RPC', 'RPC 分片总长度越界')
      }
      if (pending.nextIndex < pending.count) return null
      if (pending.receivedBytes !== pending.byteLength) {
        pending = null
        throw codedError('E_OMP_RPC', 'RPC 分片长度不完整')
      }
      const merged = Buffer.concat(pending.chunks)
      pending = null
      let parsed: unknown
      try {
        const decoded = new TextDecoder('utf-8', { fatal: true }).decode(merged)
        parsed = JSON.parse(decoded)
      } catch {
        throw codedError('E_OMP_RPC', '无法解码重组后的 RPC 帧')
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw codedError('E_OMP_RPC', '重组后的 RPC 帧不是对象')
      }
      return parsed as Record<string, unknown>
    },
  }
}

/** Ends an `omp` process tree unconditionally on Windows (`taskkill /T /F`) and POSIX (`-pid`). */
export async function killProcessTree(child: ChildProcessWithoutNullStreams, graceMs = KILL_GRACE_MS): Promise<void> {
  const pid = child.pid
  try {
    child.stdin.end()
  } catch {
    // stdin may already be closed
  }

  const waitExit = (ms: number): Promise<boolean> =>
    new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve(true)
        return
      }
      const timer = setTimeout(() => {
        child.off('exit', onExit)
        resolve(false)
      }, ms)
      timer.unref?.()
      const onExit = (): void => {
        clearTimeout(timer)
        resolve(true)
      }
      child.once('exit', onExit)
    })

  if (!pid) {
    try {
      child.kill('SIGKILL')
    } catch {
      // ignore
    }
    return
  }

  if (process.platform === 'win32') {
    // Always invoke taskkill /T /F so any surviving descendants are cleaned even if the leader exited.
    await waitExit(Math.min(250, graceMs))
    await new Promise<void>((resolve) => {
      const killer = spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
      const timer = setTimeout(() => {
        try {
          killer.kill()
        } catch {
          // ignore
        }
        resolve()
      }, 3000)
      timer.unref?.()
      killer.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      killer.once('error', () => {
        clearTimeout(timer)
        resolve()
      })
    })
    await waitExit(300)
    return
  }

  // POSIX detached process group: signal the whole group even if leader already exited.
  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    // group may already be gone
  }
  await waitExit(graceMs)
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    // group already exited
  }
  await waitExit(300)
}

interface PendingRequest {
  expectedCommand: string
  resolve: (data: Record<string, unknown>) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export function createOmpRpcClient(options: OmpRpcClientOptions): OmpRpcClient {
  let child: ChildProcessWithoutNullStreams | null = null
  let reqSeq = 0
  let protocolVersion = 1
  let v2Enabled = false
  let toolsRegistered = false
  let closed = true
  let stopping = false
  let stderrTail = ''
  let exitNotified = false

  const decoder = createRpcFrameDecoder()
  const hostTools = new Map<string, OmpHostToolDef>()
  for (const tool of options.tools ?? []) hostTools.set(tool.name, tool)

  const pendingReqs = new Map<string, PendingRequest>()
  const pendingTools = new Map<string, AbortController>()
  const dispatchNames = new Map<string, string>()

  const cleanText = (raw: string): string => redactMossBotSecrets(raw, options.redactSecret)

  function failAllPending(err: Error): void {
    for (const req of pendingReqs.values()) {
      clearTimeout(req.timer)
      req.reject(err)
    }
    pendingReqs.clear()
    for (const controller of pendingTools.values()) controller.abort()
    pendingTools.clear()
    dispatchNames.clear()
  }

  function handleFatalTransport(reason: string): void {
    if (closed && exitNotified) return
    closed = true
    const safeReason = cleanText(reason)
    failAllPending(codedError('E_OMP_CLOSED', safeReason))
    const current = child
    child = null
    if (current) void killProcessTree(current)
    if (!stopping && !exitNotified) {
      exitNotified = true
      options.onExit?.(safeReason)
    }
  }

  function sendRaw(frame: Record<string, unknown>): void {
    if (!child || closed || !child.stdin.writable) {
      throw codedError('E_OMP_CLOSED', 'Moss Bot 引擎未运行')
    }
    const serialized = `${JSON.stringify(frame)}\n`
    if (Buffer.byteLength(serialized, 'utf8') > MAX_RPC_REASSEMBLED_BYTES) {
      throw codedError('E_OMP_FRAME_SIZE', '请求内容超过 RPC 帧大小上限，请减少图片附件体积后重试')
    }
    child.stdin.write(serialized)
  }

  function request(type: string, extra: Record<string, unknown> = {}, timeoutMs = COMMAND_TIMEOUT_MS): Promise<Record<string, unknown>> {
    const id = `mb-${++reqSeq}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingReqs.delete(id)
        reject(codedError('E_OMP_TIMEOUT', `Moss Bot 引擎指令超时 (${type})`))
      }, timeoutMs)
      timer.unref?.()
      pendingReqs.set(id, { expectedCommand: type, resolve, reject, timer })
      try {
        sendRaw({ id, type, ...extra })
      } catch (error) {
        pendingReqs.delete(id)
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  function handleHostToolCall(frame: Record<string, unknown>): void {
    if (closed) return
    const id = typeof frame.id === 'string' ? frame.id : ''
    const toolCallId = typeof frame.toolCallId === 'string' ? frame.toolCallId : id
    const toolName = typeof frame.toolName === 'string' ? frame.toolName : ''
    const rawArgs = frame.arguments
    if (!id || !toolName) return
    if (!v2Enabled || !toolsRegistered) {
      try {
        sendRaw({
          type: 'host_tool_result',
          id,
          result: { content: [{ type: 'text', text: '协议尚未初始化完成，拒绝调用工具' }] },
          isError: true,
        })
      } catch {
        // ignore if closed
      }
      return
    }
    const tool = hostTools.get(toolName)
    if (!tool) {
      try {
        sendRaw({
          type: 'host_tool_result',
          id,
          result: { content: [{ type: 'text', text: `未知宿主工具：${toolName}` }] },
          isError: true,
        })
      } catch {
        // ignore if closed
      }
      return
    }

    const controller = new AbortController()
    pendingTools.set(id, controller)
    dispatchNames.set(toolCallId, toolName)
    options.onToolStart?.(toolCallId, toolName)

    const sendUpdate = (text: string): void => {
      if (closed || controller.signal.aborted) return
      try {
        sendRaw({
          type: 'host_tool_update',
          id,
          partialResult: { content: [{ type: 'text', text: cleanText(text) }] },
        })
      } catch {
        // ignore update send race on close
      }
    }

    const argsObj = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? (rawArgs as Record<string, unknown>) : {}
    void Promise.resolve()
      .then(() => {
        if (closed || controller.signal.aborted) throw codedError('E_ABORTED', '操作已取消')
        return tool.execute(argsObj, { toolCallId, signal: controller.signal, sendUpdate })
      })
      .then((outcome) => {
        const isObj = typeof outcome === 'object' && outcome !== null
        const content = isObj ? outcome.content : outcome
        const isError = isObj ? outcome.isError === true : false
        pendingTools.delete(id)
        options.onToolEnd?.(toolCallId, toolName, isError)
        if (!closed) {
          const blocks: OmpHostToolContentBlock[] = Array.isArray(content)
            ? content.map((block) =>
                block.type === 'image'
                  ? { type: 'image', data: block.data, mimeType: block.mimeType }
                  : { type: 'text', text: cleanText(block.text) },
              )
            : [{ type: 'text', text: cleanText(content) }]
          sendRaw({
            type: 'host_tool_result',
            id,
            result: { content: blocks },
            isError,
          })
        }
      })
      .catch((error: unknown) => {
        pendingTools.delete(id)
        const message = cleanText(error instanceof Error ? error.message : String(error))
        options.onToolEnd?.(toolCallId, toolName, true)
        if (!closed) {
          try {
            sendRaw({
              type: 'host_tool_result',
              id,
              result: { content: [{ type: 'text', text: message }] },
              isError: true,
            })
          } catch {
            // ignore if closed
          }
        }
      })
  }

  function handleExtensionUiRequest(frame: Record<string, unknown>): void {
    const id = typeof frame.id === 'string' ? frame.id : ''
    const method = typeof frame.method === 'string' ? frame.method : ''
    if (!id || !INTERACTIVE_UI_METHODS.has(method)) return
    try {
      sendRaw({ type: 'extension_ui_response', id, cancelled: true })
    } catch {
      // ignore if closed
    }
  }

  return {
    get pid() {
      return child?.pid
    },
    get protocolVersion() {
      return protocolVersion
    },
    get alive() {
      return !closed && child !== null && child.exitCode === null && child.signalCode === null
    },

    async start(): Promise<void> {
      if (child && !closed) return
      stopping = false
      closed = false
      exitNotified = false
      v2Enabled = false
      toolsRegistered = false
      protocolVersion = 1
      stderrTail = ''
      decoder.reset()

      const spawned = spawn(options.command, options.args, {
        cwd: options.cwd,
        env: options.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
      })
      child = spawned

      let readyResolved = false
      let resolveReady!: (frame: Record<string, unknown>) => void
      let rejectReady!: (err: Error) => void
      const readyPromise = new Promise<Record<string, unknown>>((resolve, reject) => {
        resolveReady = resolve
        rejectReady = reject
      })
      const readyTimer = setTimeout(() => {
        if (!readyResolved) {
          readyResolved = true
          rejectReady(codedError('E_OMP_READY_TIMEOUT', 'Moss Bot 引擎启动超时'))
        }
      }, READY_TIMEOUT_MS)
      readyTimer.unref?.()

      spawned.stdin.on('error', (error) => {
        if (!readyResolved) {
          readyResolved = true
          clearTimeout(readyTimer)
          rejectReady(codedError('E_OMP_PIPE', `引擎输入管道错误：${cleanText(error.message)}`))
        }
        handleFatalTransport(`引擎输入管道中断：${error.message}`)
      })

      spawned.stderr.on('error', () => {
        // stderr errors are non-fatal unless stdout/process also fails
      })
      spawned.stderr.on('data', (chunk: Buffer) => {
        stderrTail = cleanText((stderrTail + chunk.toString('utf8')).slice(-4000))
      })

      spawned.once('error', (error) => {
        clearTimeout(readyTimer)
        const err = codedError('E_OMP_SPAWN', `无法启动 omp 进程：${cleanText(error.message)}`)
        if (!readyResolved) {
          readyResolved = true
          rejectReady(err)
        }
        handleFatalTransport(err.message)
      })

      spawned.once('exit', (code, signal) => {
        clearTimeout(readyTimer)
        const tail = stderrTail.trim().slice(-300)
        const reason = cleanText(`omp 进程已退出（code=${code ?? 'null'}, signal=${signal ?? 'null'}）${tail ? `：${tail}` : ''}`)
        if (!readyResolved) {
          readyResolved = true
          rejectReady(codedError('E_OMP_CLOSED', reason))
        }
        if (child === spawned) child = null
        handleFatalTransport(reason)
      })

      // Bounded NDJSON line splitter on raw stdout chunks so an unbounded line cannot OOM main.
      let lineChunks: Buffer[] = []
      let lineBytes = 0
      const processLine = (lineBuf: Buffer): void => {
        if (closed) return
        const trimmed = lineBuf.toString('utf8').trim()
        if (!trimmed) return
        let raw: unknown
        try {
          raw = JSON.parse(trimmed)
        } catch {
          handleFatalTransport('收到无法解析的 RPC JSON 帧，已断开引擎连接')
          return
        }
        let frame: Record<string, unknown> | null
        try {
          frame = decoder.push(raw, v2Enabled)
        } catch (error) {
          handleFatalTransport(error instanceof Error ? error.message : 'RPC 分片协议错误')
          return
        }
        if (!frame) return
        const type = typeof frame.type === 'string' ? frame.type : ''

        if (type === 'ready') {
          if (!readyResolved) {
            readyResolved = true
            clearTimeout(readyTimer)
            resolveReady(frame)
          }
          return
        }
        if (type === 'response') {
          const id = typeof frame.id === 'string' ? frame.id : ''
          const pending = pendingReqs.get(id)
          if (!pending) return
          pendingReqs.delete(id)
          clearTimeout(pending.timer)
          const command = typeof frame.command === 'string' ? frame.command : ''
          if (command && command !== pending.expectedCommand) {
            pending.reject(codedError('E_OMP_RPC', `RPC 响应命令不匹配：期望 ${pending.expectedCommand}，收到 ${command}`))
            return
          }
          if (frame.success !== true) {
            const msg = typeof frame.error === 'string' ? cleanText(frame.error) : 'omp 指令执行失败'
            pending.reject(codedError('E_OMP_CMD', msg))
            return
          }
          const data = frame.data && typeof frame.data === 'object' ? (frame.data as Record<string, unknown>) : {}
          pending.resolve(data)
          return
        }
        if (type === 'host_tool_call') {
          handleHostToolCall(frame)
          return
        }
        if (type === 'host_tool_cancel') {
          const targetId = typeof frame.targetId === 'string' ? frame.targetId : typeof frame.id === 'string' ? frame.id : ''
          const controller = targetId ? pendingTools.get(targetId) : undefined
          if (controller) controller.abort()
          return
        }
        if (type === 'extension_ui_request') {
          handleExtensionUiRequest(frame)
          return
        }
        if (type === 'message_update') {
          const inner = frame.assistantMessageEvent as Record<string, unknown> | undefined
          if (inner?.type === 'text_delta' && typeof inner.delta === 'string') {
            options.onTextDelta?.(inner.delta)
          }
          return
        }
        if (type === 'tool_execution_end') {
          const callId = typeof frame.toolCallId === 'string' ? frame.toolCallId : ''
          if (callId) dispatchNames.delete(callId)
          return
        }
        if (type === 'prompt_result') {
          const status = frame.status === 'aborted' || frame.status === 'error' ? frame.status : 'completed'
          const rawErr = frame.error && typeof frame.error === 'object' ? (frame.error as OmpPromptResult['error']) : undefined
          const errObj = rawErr
            ? {
                ...rawErr,
                ...(typeof rawErr.message === 'string' ? { message: cleanText(rawErr.message) } : {}),
              }
            : undefined
          options.onPromptResult?.({
            id: typeof frame.id === 'string' ? frame.id : '',
            status,
            sessionSettled: frame.sessionSettled === true,
            ...(errObj ? { error: errObj } : {}),
          })
          return
        }
        if (type === 'thinking_level_changed') {
          const level = typeof frame.thinkingLevel === 'string' ? frame.thinkingLevel : ''
          if (level) options.onThinkingLevelChanged?.(level)
          return
        }
        if (type === 'session_settled') {
          options.onSessionSettled?.()
        }
      }

      spawned.stdout.on('error', (error) => {
        handleFatalTransport(`引擎输出管道中断：${error.message}`)
      })
      spawned.stdout.once('end', () => {
        if (!stopping && !closed) handleFatalTransport('引擎输出流意外结束，已断开连接')
      })
      spawned.stdout.on('data', (chunk: Buffer) => {
        let offset = 0
        while (offset < chunk.length) {
          const nl = chunk.indexOf(0x0a, offset)
          if (nl === -1) {
            const tail = chunk.subarray(offset)
            lineBytes += tail.length
            if (lineBytes > MAX_RPC_REASSEMBLED_BYTES) {
              lineChunks = []
              lineBytes = 0
              handleFatalTransport('RPC 单行响应超过 8 MiB 上限，已断开连接')
              return
            }
            lineChunks.push(tail)
            return
          }
          const part = chunk.subarray(offset, nl)
          lineBytes += part.length
          if (lineBytes > MAX_RPC_REASSEMBLED_BYTES) {
            lineChunks = []
            lineBytes = 0
            handleFatalTransport('RPC 单行响应超过 8 MiB 上限，已断开连接')
            return
          }
          lineChunks.push(part)
          const fullLine = lineChunks.length === 1 ? lineChunks[0]! : Buffer.concat(lineChunks, lineBytes)
          lineChunks = []
          lineBytes = 0
          offset = nl + 1
          processLine(fullLine)
          if (closed) return
        }
      })

      try {
        const ready = await readyPromise
        const versions = Array.isArray(ready.supportedProtocolVersions) ? ready.supportedProtocolVersions : []
        if (!versions.includes(2)) {
          throw codedError('E_OMP_RPC', '当前 omp 版本不支持 RPC 协议 v2，请升级 omp 后重试')
        }
        const negotiated = await request('negotiate_protocol', { protocolVersion: 2 })
        if (negotiated.protocolVersion !== 2) throw codedError('E_OMP_RPC', 'RPC 协议 v2 协商失败')
        protocolVersion = 2
        v2Enabled = true
        if (hostTools.size > 0) {
          await this.setHostTools([...hostTools.values()])
        }
        toolsRegistered = true
      } catch (error) {
        await this.stop()
        throw error
      }
    },

    async setHostTools(tools: readonly OmpHostToolDef[]): Promise<string[]> {
      hostTools.clear()
      for (const tool of tools) hostTools.set(tool.name, tool)
      if (!child || closed) return tools.map((t) => t.name)
      const definitions = tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        hidden: false,
        readsSkillUris: false,
        ...(tool.label ? { label: tool.label } : {}),
        ...(tool.loadMode ? { loadMode: tool.loadMode } : {}),
      }))
      const data = await request('set_host_tools', { tools: definitions })
      return Array.isArray(data.toolNames) ? data.toolNames.map(String) : []
    },

    async openSession(input): Promise<{ resumed: boolean; sessionId: string }> {
      const data = await request('open_session', {
        sessionDir: input.sessionDir,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.provider ? { provider: input.provider } : {}),
        ...(input.modelId ? { modelId: input.modelId } : {}),
      })
      return {
        resumed: data.resumed === true,
        sessionId: typeof data.sessionId === 'string' ? data.sessionId : (input.sessionId ?? ''),
      }
    },

    async prompt(message, opts): Promise<string> {
      const id = `mb-${++reqSeq}`
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingReqs.delete(id)
          const err = codedError('E_OMP_TIMEOUT', '发送消息超时，已重置引擎连接')
          reject(err)
          handleFatalTransport(err.message)
        }, COMMAND_TIMEOUT_MS)
        timer.unref?.()
        pendingReqs.set(id, { expectedCommand: 'prompt', resolve: () => resolve(), reject, timer })
        try {
          sendRaw({
            id,
            type: 'prompt',
            message,
            ...(opts?.images?.length ? { images: opts.images } : {}),
            ...(opts?.streamingBehavior ? { streamingBehavior: opts.streamingBehavior } : {}),
          })
        } catch (error) {
          pendingReqs.delete(id)
          clearTimeout(timer)
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      })
      return id
    },

    async steer(message: string): Promise<void> {
      await request('steer', { message })
    },

    async getState(): Promise<{ thinkingLevel?: string; modelId?: string }> {
      const data = await request('get_state', {}, 10_000)
      const model = data.model && typeof data.model === 'object' ? (data.model as Record<string, unknown>) : undefined
      return {
        ...(typeof data.thinkingLevel === 'string' ? { thinkingLevel: data.thinkingLevel } : {}),
        ...(typeof model?.id === 'string' ? { modelId: model.id } : {}),
      }
    },

    async setThinkingLevel(level: string): Promise<void> {
      await request('set_thinking_level', { level }, 10_000)
    },

    async getSessionStats(): Promise<OmpRawSessionStats> {
      const data = await request('get_session_stats', {}, 10_000)
      return data as OmpRawSessionStats
    },

    async compact(): Promise<{ ok: boolean; skipped?: boolean; error?: string }> {
      try {
        await request('compact', {}, 60_000)
        return { ok: true }
      } catch (error) {
        const msg = cleanText(error instanceof Error ? error.message : String(error))
        const skipped = /nothing to compact|too small|empty/i.test(msg)
        return { ok: false, skipped, error: msg }
      }
    },

    async abort(): Promise<void> {
      for (const controller of pendingTools.values()) controller.abort()
      await request('abort', {}, 8_000).catch(() => undefined)
    },

    async stop(): Promise<void> {
      stopping = true
      closed = true
      failAllPending(codedError('E_OMP_CLOSED', 'Moss Bot 引擎已停止'))
      const current = child
      child = null
      if (current) await killProcessTree(current)
    },
  }
}
