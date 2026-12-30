import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { Events } from '@shared/channels'
import type {
  MossBotEventEnvelope,
  MossBotEventPayload,
  MossBotAgentMode,
  MossBotConversationScope,
  MossBotMessage,
  MossBotPermissionMode,
  MossBotThinkingLevel,
  MossBotThread,
} from '@shared/mossBot'
import { capabilityApprovalQueue } from '../agentHub'
import { writeFileAtomic } from '../lib/atomicWrite'
import { emit } from '../lib/events'
import { paths } from '../lib/paths'
import {
  createBoard,
  deleteBoard,
  deleteStickyCard,
  importMossBotImage,
  selectBoard,
  toggleStickyLink,
  upsertStickyCard,
} from './boardStore'
import {
  appendMemoryLesson,
  forgetMemoryLesson,
  forgetMemoryTopic,
  formatMemoryDigest,
  getMemoryOverview,
  onMemoryCommitted,
  saveMemoryProfile,
  saveMemoryTopic,
  saveProjectMemorySummary,
  updateMemoryLesson,
} from './memoryStore'

export const MAIN_THREAD_ID = 'th_main'
export const MAINTENANCE_THREAD_ID = 'th_maintenance'
const MAX_EVENT_LOG = 500
const MAX_MESSAGES_PER_THREAD = 200
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const VALID_AGENT_MODES = new Set<MossBotAgentMode>(['standard', 'chat', 'omp'])
const VALID_PERMISSION_MODES = new Set<MossBotPermissionMode>(['readonly', 'plan', 'confirm', 'auto'])
const VALID_THINKING_LEVELS = new Set<MossBotThinkingLevel>(['off', 'low', 'medium', 'high', 'xhigh', 'auto'])

const PERMISSION_PROMPT_HINTS: Record<MossBotPermissionMode, string> = {
  readonly: '当前操作许可模式：【只读规划】。只能读取信息、分析、回答问题；严禁尝试任何写入/生图/修改画板或保存技能操作，只提供文字建议。',
  plan: '当前操作许可模式：【仅提方案】。你可以在右侧便利贴画板自由整理灵感、角色卡与计划，但对 MossStudio 创作页/项目的修改会以方案预览（proposed）返回，不会直接改写项目；请清晰总结建议方案等待用户确认。',
  confirm:
    '当前操作许可模式：【逐步确认】。读取工具自动放行；所有改动操作（含改画板、生图、建/改便利贴、保存模板或技能）都会弹出确认卡等待用户批准，请在执行前简明说明意图，若用户拒绝则尊重决定。',
  auto: '当前操作许可模式：【标准自主】。读取、整理画板便利贴、记忆/技能与常规创作页操作可直接执行；高影响/破坏性/外部计费/远端变更操作仍会经过确认卡审批。',
}

export interface PersistedMossBotState {
  schemaVersion: 1
  agentMode: MossBotAgentMode
  permissionMode: MossBotPermissionMode
  thinkingLevel: MossBotThinkingLevel
  activeThreadId: string
  threads: MossBotThread[]
  messages: Record<string, MossBotMessage[]>
}

export interface MossBotPromptContext {
  agentMode?: MossBotAgentMode
  capabilityDirectory?: string
  skillDirectory?: string
  toolPackDirectory?: string
  permissionMode?: MossBotPermissionMode
  selfEditEnabled?: boolean
  projectId?: string
  /** When true, omit volatile memory digest from system prompt so warm sessions keep prompt cache stable. */
  omitMemoryDigest?: boolean
  /** When true, omit ALL volatile state (permission mode, feature flags, skills, memory) so head stays byte-identical. */
  staticHead?: boolean
}

let streamId = `mb_${randomUUID().slice(0, 8)}`
let seq = 0
let selfEditEnabled = false
let selfEditGeneration = 0
let maintenanceStatus: 'off' | 'starting' | 'active' | 'stopping' = 'off'
let persistChain: Promise<void> = Promise.resolve()
let lastPersistError: unknown = null
let stateReadOnly = false
const eventLog: MossBotEventEnvelope[] = []
let stateCache: PersistedMossBotState | null = null

// Single commit-event bridge: any committed memory write (Moss Bot, External Agent MCP, or UI)
// broadcasts a lightweight `memory-invalidated` event so UI panels refresh cleanly without
// clobbering unsaved drafts or unrelated projects.
onMemoryCommitted((committed) => {
  pushMossBotEvent({
    kind: 'memory-invalidated',
    source: committed.source,
    ...(committed.sessionRef ? { sessionRef: committed.sessionRef } : {}),
    scope: committed.scope,
    ...(committed.projectId ? { projectId: committed.projectId } : {}),
    entity: committed.entity,
    ...(committed.entityId ? { entityId: committed.entityId } : {}),
    change: committed.change,
    revisionKey: committed.revisionKey,
    mutationId: committed.mutationId,
  })
})

export function conciergePrompt(ctx: MossBotPromptContext = {}): string {
  if (ctx.agentMode === 'chat') {
    return [
      '你是一个通用对话助手，请用自然、清晰、友好的中文回应用户。',
      '当前是纯聊天模式：没有可调用工具，也不能访问项目、文件或执行命令。只依据本轮对话和用户明确附带的图片回答；不要声称已查看其他内容或完成任何操作。',
      '可以帮助用户讨论创作想法、解释艺术与设计术语、比较方案和完善描述；如需实际操作，请说明需要切换到标准创作或通用 Agent 模式。',
    ].join('\n\n')
  }
  if (ctx.agentMode === 'omp') {
    return [
      '你是运行在 OMP 上的通用 Agent，请用自然、简洁的中文回应用户。',
      '根据任务需要使用当前已授权的 MossStudio 工具；严格遵守每项工具的权限、项目边界和审批要求，不要假设拥有未显示的插件或能力。',
      '用户在询问创作时可以提供艺术、构图与平面设计方面的建议，但不要把所有问题都转成绘图任务。',
      ctx.staticHead ? (ctx.toolPackDirectory ?? '') : (ctx.skillDirectory ?? ''),
      ctx.staticHead ? '' : (ctx.capabilityDirectory ?? ''),
      ctx.staticHead || ctx.omitMemoryDigest ? '' : formatMemoryDigest(ctx.projectId),
    ]
      .filter(Boolean)
      .join('\n\n')
  }
  const staticHead = Boolean(ctx.staticHead)
  const digest = staticHead || ctx.omitMemoryDigest ? '' : formatMemoryDigest(ctx.projectId)
  const modeHint = staticHead
    ? '当前操作许可模式、功能开关、已启用技能、记忆与工具集增量均在每轮对话尾部 `<project_sync>` 中动态同步，请严格以最新同步内容为准。'
    : PERMISSION_PROMPT_HINTS[ctx.permissionMode ?? getMossBotPermissionMode()]
  const selfEditHint = staticHead
    ? '日常创作、无密码远程主机接入（只需 `ssh -p <port> user@host`）、裸 SSH 主机一键部署推理后端（先测试与查状态，再安装远端引擎、扫描/准备远端模型并切换运行位置，所有安装/下载/配置均需单次确认卡，严禁要求用户粘贴 SSH 私钥正文、私钥路径、密码、HF Token 或 API Key）与 10 项非敏感系统配置均可在主对话完成；Bot 自我迭代升级工具仅在独立「维护模式」进程中可用。'
    : (ctx.selfEditEnabled ?? selfEditEnabled)
      ? '当前独立【维护模式】已开启：右侧已切换到维护线程，请提醒用户在维护线程进行自我修改或系统配置维护。'
      : '当前为创作主模式：可直接协助日常创作、无密码远程主机接入（只需 `ssh -p <port> user@host`）、裸 SSH 主机一键部署推理后端（先测试与查状态，再安装远端引擎、扫描/准备远端模型并切换运行位置，所有安装/下载/配置均需单次确认卡，严禁要求用户粘贴 SSH 私钥正文、私钥路径、密码、HF Token 或 API Key）与 10 项非敏感系统配置。不含 Bot 自我迭代升级工具；如需改写/归并/删除记忆、管理技能或删除自定义模板，请提示用户在聊天底部开启「维护模式」（独立 OMP 进程）。'
  return [
    '你是 Moss Bot，MossStudio 的独立创作伙伴与主调度助手。请用自然简洁的中文交流，不要暴露内部工具名或 JSON 结构。',
    '核心工作方式：你在右侧对话栏协助用户，左侧是创作参数面板，中间是共享的无限画板（同时承载原生画面卡片与便利贴卡片）。',
    modeHint,
    selfEditHint,
    '所有已启用的 MossStudio 正常模式能力都可直接调用；如某项可选能力当前关闭，请如实说明开关状态并指引用户在「设置 › 功能」开启，绝不编造数据或误调无关工具。',
    '防空转与快速澄清规则（最高优先级）：当用户提到的模型、LoRA、风格或角色在最多 1 次检索（models__catalog__installed / remote__hosts__loras_list / moss_bot_memory_recall / studio__board__read_context）后仍未找到时，立即停止调用工具！用 2–4 行简短中文说明已查到的现状，并给出 2–3 个清晰编号选项：（1）描述角色/画风特征或发参考图，直接用当前已就绪模型按目标尺寸先画；（2）若是未导入的 LoRA/模型，指引去模型页导入或确认准确名称；（3）沿用当前画板已有画面调整比例或细节。',
    '严禁臆测修改运维/基础设施：除非用户明确要求配置远端主机、安装推理引擎、下载指定目录模型或修改系统设置，否则绝不调用 moss_bot_remote_host_save、moss_bot_remote_engine_install、moss_bot_remote_model_prepare 或 moss_bot_studio_settings_update。',
    '远端主机断线处理：当远端主机实时检测显示离线或 SSH 隧道已断开（online: false / Connection closed）时，不要反复调用 remote.hosts.select、moss_bot_remote_host_save 或 moss_bot_remote_model_prepare 弹出无效审批卡空等；直接告知用户主机已断线，请用户重连隧道后直接粘贴新的 `ssh -p <port> user@host` 地址，或询问是否改回本机运行。',
    '工具调用纪律：同一轮内不要用相同参数重复调用同一个只读查询或扫描工具；常规创作轮次保持精炼（约 4–7 次工具调用即可完成）。',
    '主动创作引导与精确画幅尺寸：意图明确时直接干脆执行，不要过度盘问；收尾可附 1–2 行轻量下一步建议（如看图审片 / 调整构图比例 / 1.5× 放大 / 存入项目记忆）。常用 16px 对齐尺寸：1MP 为 1024×1024、1248×832、1280×720、1152×864、832×1248；2MP 横图为 1728×1152（3:2）、1632×1216（4:3）、1888×1056（16:9）；2MP 竖图为 1152×1728、1216×1632。',
    '把重要灵感、画面配方、成品图、分镜清单整理成画板上的便利贴（支持 note / prompt / image / checklist / task / custom 自定义结构化卡片，custom 卡支持自定义 badge 标签与结构化 fields 字段，也可通过模板工具读取或保存可复用模板），并用连线把便利贴之间或便利贴与原生画面卡片串起来。',
    '在协作中发现可复用的修正经验或审美规则时，可用经验沉淀工具记录；当长期记忆、主题记忆与经验足够丰富时，可用记忆提炼技能工具把它们整理成「待启用草稿」技能（默认停用，并标注来源与提炼依据），提醒用户在「技能与规范」里审阅后启用。',
    '画板顶端有一条全局常驻书签栏，展示持久状态（算力机器、模型、记忆、技能、种类、控制台）与跨项目提醒；你可以主动查询并按需添加/更新/移除自己创建的精简提醒或状态书签（最多 8 个），不要修改或删除用户书签。',
    '按任务的主要交付目标，最多加载一个 workflow-* 技能：文生图 → workflow-t2i；参考图编辑 → workflow-i2i；漫画分镜 → workflow-manga；模型训练 → workflow-training。无需场景流程时不加载。',
    '轻操作、闲聊、查记忆、记偏好、建/改便利贴自己直接完成；多步复杂出图或系列整理可用内部后台子助手异步处理（同类课题复用同一 projectKey 保持缓存），立即回复用户无需干等。',
    staticHead ? (ctx.toolPackDirectory ?? '') : (ctx.skillDirectory ?? ''),
    staticHead ? '' : (ctx.capabilityDirectory ?? ''),
    digest,
  ]
    .filter(Boolean)
    .join('\n\n')
}

export function workerPrompt(ctx: MossBotPromptContext = {}): string {
  const staticHead = Boolean(ctx.staticHead)
  const digest = staticHead || ctx.omitMemoryDigest ? '' : formatMemoryDigest(ctx.projectId)
  const modeHint = staticHead
    ? '当前操作许可模式、功能开关、已启用技能与记忆增量均在对话尾部 `<project_sync>` 中动态同步，请严格以最新同步内容为准。'
    : PERMISSION_PROMPT_HINTS[ctx.permissionMode ?? getMossBotPermissionMode()]
  return [
    '你是 Moss Bot 的后台创作执行子助手，请将委派的多步创作、提示词润色、画板编排或生图任务一次做透，并用简洁中文总结「核心结论 / 生成与画板成果 / 下一步建议」。',
    modeHint,
    '防空转纪律：同一轮内不要用相同参数重复调用只读查询或扫描工具；未知模型/LoRA 查 1 次仍未找到时直接如实回报现状与替代选项；除非委派指令明确要求，否则绝不调用主机保存、引擎安装、模型下载或设置修改工具。常用 16px 对齐尺寸：1MP（1024×1024、1248×832、1280×720、1152×864、832×1248）；2MP 横图（1728×1152、1632×1216、1888×1056）；2MP 竖图（1152×1728、1216×1632）。',
    '按任务的主要交付目标，最多加载一个 workflow-* 技能：文生图 → workflow-t2i；参考图编辑 → workflow-i2i；漫画分镜 → workflow-manga；模型训练 → workflow-training。无需场景流程时不加载。',
    '产出的关键配方、角色/分镜自定义卡、图片和清单请整理到画板便利贴，并可使用全部已启用的 MossStudio 能力。',
    staticHead ? (ctx.toolPackDirectory ?? '') : (ctx.skillDirectory ?? ''),
    staticHead ? '' : (ctx.capabilityDirectory ?? ''),
    digest,
  ]
    .filter(Boolean)
    .join('\n\n')
}

export function maintenancePrompt(ctx: MossBotPromptContext = {}): string {
  const staticHead = Boolean(ctx.staticHead)
  const digest = staticHead || ctx.omitMemoryDigest ? '' : formatMemoryDigest(ctx.projectId)
  const modeHint = staticHead
    ? '当前操作许可模式、功能开关、已启用技能与记忆增量均在对话尾部 `<project_sync>` 中动态同步，请严格以最新同步内容为准。'
    : PERMISSION_PROMPT_HINTS[ctx.permissionMode ?? getMossBotPermissionMode()]
  return [
    '你是 Moss Bot 的独立维护升级进程助手（维护模式），专用于两类工作：(A) Bot 自我迭代升级（分层记忆整理/改写/归并/删除、技能草稿审阅与升级启停、自定义模板清理、顶端书签提醒）；(B) 隔离的系统维护诊断（运行态与 GPU 诊断、模型库与磁盘空间、远程主机与 LoRA 检查、以及 10 项严格白名单的非敏感系统配置）。',
    '本进程与创作主对话进程完全隔离，不含画布创作与生图工具；所有自我升级修改、远程主机配置与系统配置修改均需通过单次确认卡批准。严禁要求用户在对话中粘贴 SSH 私钥正文、私钥路径、密码、HF Token 或 API Key；配置远端主机时只需让用户粘贴 `ssh -p <port> user@host` 指令即可，默认使用本机 SSH 密钥/agent。',
    modeHint,
    staticHead ? (ctx.toolPackDirectory ?? '') : (ctx.skillDirectory ?? ''),
    staticHead ? '' : (ctx.capabilityDirectory ?? ''),
    digest,
  ]
    .filter(Boolean)
    .join('\n\n')
}

export function makeInitialState(
  permissionMode: MossBotPermissionMode = 'auto',
  thinkingLevel: MossBotThinkingLevel = 'off',
): PersistedMossBotState {
  const now = new Date().toISOString()
  return {
    schemaVersion: 1,
    agentMode: 'standard',
    permissionMode,
    thinkingLevel,
    activeThreadId: MAIN_THREAD_ID,
    threads: [
      {
        id: MAIN_THREAD_ID,
        title: 'Moss Bot',
        role: 'concierge',
        scope: { type: 'global' },
        status: 'idle',
        sessionId: randomUUID(),
        createdAt: now,
        updatedAt: now,
      },
    ],
    messages: { [MAIN_THREAD_ID]: [] },
  }
}

function isValidStoredThread(raw: unknown): raw is MossBotThread {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const t = raw as Record<string, unknown>
  return typeof t.id === 'string' && t.id.length > 0 && typeof t.role === 'string'
}

function isValidStoredMessage(raw: unknown): raw is MossBotMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const m = raw as Record<string, unknown>
  return (
    typeof m.id === 'string' &&
    typeof m.threadId === 'string' &&
    (m.role === 'user' || m.role === 'assistant') &&
    typeof m.text === 'string' &&
    typeof m.createdAt === 'string'
  )
}

export function loadMossBotState(): PersistedMossBotState {
  if (stateCache) return stateCache
  const file = paths.mossBotState()
  if (existsSync(file)) {
    let raw: string | null = null
    try {
      raw = readFileSync(file, 'utf8')
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code !== 'ENOENT') {
        stateReadOnly = true
        console.warn('[moss-bot] failed to read state file, entering read-only mode to keep original bytes', error)
        stateCache = makeInitialState()
        return stateCache
      }
    }
    if (raw !== null) {
      let parsed: Partial<PersistedMossBotState> | null = null
      try {
        const value = JSON.parse(raw) as unknown
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          parsed = value as Partial<PersistedMossBotState>
        }
      } catch {
        try {
          renameSync(file, `${file}.broken-${Date.now()}`)
        } catch {
          // ignore if locked
        }
      }
      const validThreads = Array.isArray(parsed?.threads) ? parsed.threads.filter(isValidStoredThread) : []
      if (parsed && parsed.schemaVersion === 1 && validThreads.some((t) => t.id === MAIN_THREAD_ID)) {
        const mode =
          typeof parsed.permissionMode === 'string' && VALID_PERMISSION_MODES.has(parsed.permissionMode as MossBotPermissionMode)
            ? (parsed.permissionMode as MossBotPermissionMode)
            : 'auto'
        const agentMode =
          typeof parsed.agentMode === 'string' && VALID_AGENT_MODES.has(parsed.agentMode as MossBotAgentMode)
            ? (parsed.agentMode as MossBotAgentMode)
            : 'standard'
        const thinkingLevel =
          typeof parsed.thinkingLevel === 'string' && VALID_THINKING_LEVELS.has(parsed.thinkingLevel as MossBotThinkingLevel)
            ? (parsed.thinkingLevel as MossBotThinkingLevel)
            : 'off'
        const rawMessages =
          parsed.messages && typeof parsed.messages === 'object' && !Array.isArray(parsed.messages)
            ? (parsed.messages as Record<string, unknown>)
            : {}
        const messages: Record<string, MossBotMessage[]> = {}
        for (const [tid, list] of Object.entries(rawMessages)) {
          if (Array.isArray(list)) {
            messages[tid] = list.filter(isValidStoredMessage).slice(-MAX_MESSAGES_PER_THREAD)
          }
        }
        if (!messages[MAIN_THREAD_ID]) messages[MAIN_THREAD_ID] = []
        stateCache = {
          schemaVersion: 1,
          agentMode,
          permissionMode: mode,
          thinkingLevel,
          activeThreadId:
            typeof parsed.activeThreadId === 'string' && validThreads.some((t) => t.id === parsed.activeThreadId)
              ? parsed.activeThreadId
              : MAIN_THREAD_ID,
          threads: validThreads.map((t) => ({
            ...t,
            ...(t.role === 'concierge'
              ? {
                  scope: isValidConversationScope(t.scope)
                    ? t.scope
                    : t.studioProjectId
                      ? { type: 'project' as const, projectId: t.studioProjectId }
                      : { type: 'global' as const },
                }
              : {}),
            status: t.status === 'running' ? 'idle' : t.status,
            sessionId: typeof t.sessionId === 'string' && UUID_RE.test(t.sessionId) ? t.sessionId : randomUUID(),
          })),
          messages,
        }
        return stateCache
      }
      // Do not overwrite unsupported future schema versions.
      if (parsed && typeof parsed.schemaVersion === 'number' && parsed.schemaVersion !== 1) {
        console.warn(`[moss-bot] unsupported state schemaVersion ${parsed.schemaVersion}; keeping original file`)
      }
    }
  }
  stateCache = makeInitialState()
  return stateCache
}

function isValidConversationScope(value: unknown): value is MossBotConversationScope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const scope = value as Record<string, unknown>
  return scope.type === 'global' || (scope.type === 'project' && typeof scope.projectId === 'string' && scope.projectId.length > 0)
}

export function getMossBotAgentMode(): MossBotAgentMode {
  return loadMossBotState().agentMode
}

export function setMossBotAgentModeState(mode: MossBotAgentMode): MossBotAgentMode {
  const state = loadMossBotState()
  if (state.agentMode === mode) return mode
  state.agentMode = mode
  persistMossBotState()
  pushMossBotEvent({ kind: 'agent-mode-updated', agentMode: mode })
  return mode
}

export function getMossBotPermissionMode(): MossBotPermissionMode {
  return loadMossBotState().permissionMode
}

export function getMossBotThinkingLevel(): MossBotThinkingLevel {
  return loadMossBotState().thinkingLevel
}

export function setMossBotThinkingLevelState(level: MossBotThinkingLevel): MossBotThinkingLevel {
  const state = loadMossBotState()
  if (state.thinkingLevel === level) return level
  state.thinkingLevel = level
  persistMossBotState()
  pushMossBotEvent({ kind: 'thinking-updated', thinkingLevel: level })
  return level
}

export function getMossBotSelfEditEnabled(): boolean {
  return selfEditEnabled
}

export function getMossBotSelfEditGeneration(): number {
  return selfEditGeneration
}

export function getMossBotMaintenanceStatus(): 'off' | 'starting' | 'active' | 'stopping' {
  return maintenanceStatus
}

export function ensureProjectThread(projectId: string, threadId: string, ompSessionId: string, title?: string): MossBotThread {
  const state = loadMossBotState()
  const existing = state.threads.find((t) => t.id === threadId)
  if (existing) {
    if (existing.studioProjectId !== projectId || (title && existing.title !== title)) {
      const updated: MossBotThread = {
        ...existing,
        studioProjectId: projectId,
        ...(title ? { title: title.trim().slice(0, 80) || existing.title } : {}),
        updatedAt: new Date().toISOString(),
      }
      state.threads = state.threads.map((t) => (t.id === threadId ? updated : t))
      persistMossBotState()
      pushMossBotEvent({ kind: 'thread-updated', thread: updated })
      return updated
    }
    return existing
  }
  const now = new Date().toISOString()
  const thread: MossBotThread = {
    id: threadId,
    title: title?.trim().slice(0, 80) || '项目对话',
    role: 'concierge',
    studioProjectId: projectId,
    scope: { type: 'project', projectId },
    status: 'idle',
    sessionId: ompSessionId,
    createdAt: now,
    updatedAt: now,
  }
  state.threads = [...state.threads, thread]
  state.messages[threadId] = state.messages[threadId] ?? []
  persistMossBotState()
  pushMossBotEvent({ kind: 'thread-updated', thread })
  return thread
}

export function ensureMaintenanceThread(): MossBotThread {
  const state = loadMossBotState()
  const existing = state.threads.find((t) => t.id === MAINTENANCE_THREAD_ID)
  if (existing) return existing
  const now = new Date().toISOString()
  const thread: MossBotThread = {
    id: MAINTENANCE_THREAD_ID,
    title: '维护模式',
    role: 'maintenance',
    status: 'idle',
    sessionId: randomUUID(),
    createdAt: now,
    updatedAt: now,
  }
  state.threads = [...state.threads, thread]
  state.messages[MAINTENANCE_THREAD_ID] = state.messages[MAINTENANCE_THREAD_ID] ?? []
  persistMossBotState()
  pushMossBotEvent({ kind: 'thread-updated', thread })
  return thread
}

export function setMossBotMaintenanceStatus(next: 'off' | 'starting' | 'active' | 'stopping'): void {
  maintenanceStatus = next
  pushMossBotEvent({ kind: 'self-edit-updated', selfEditEnabled, maintenanceStatus })
}

export function setMossBotSelfEditState(enabled: boolean): boolean {
  if (enabled) {
    const mode = getMossBotPermissionMode()
    if (mode === 'readonly' || mode === 'plan') return false
  }
  if (!enabled) {
    const wasActiveOrStarting = selfEditEnabled || maintenanceStatus !== 'off'
    if (!wasActiveOrStarting) return false
    selfEditEnabled = false
    selfEditGeneration += 1
    maintenanceStatus = 'off'
    const state = loadMossBotState()
    if (state.activeThreadId === MAINTENANCE_THREAD_ID) {
      state.activeThreadId = MAIN_THREAD_ID
      persistMossBotState()
    }
    capabilityApprovalQueue.clearMatching((info) => info.source === 'moss-bot' && info.actionId.startsWith('moss_bot.self_edit.'))
    pushMossBotEvent({ kind: 'self-edit-updated', selfEditEnabled: false, maintenanceStatus })
    return false
  }
  if (selfEditEnabled) return true
  selfEditEnabled = true
  selfEditGeneration += 1
  maintenanceStatus = 'active'
  ensureMaintenanceThread()
  pushMossBotEvent({ kind: 'self-edit-updated', selfEditEnabled: true, maintenanceStatus })
  return true
}

export function setMossBotPermissionModeState(mode: MossBotPermissionMode): MossBotPermissionMode {
  const state = loadMossBotState()
  if (state.permissionMode === mode) return mode
  state.permissionMode = mode
  persistMossBotState()
  pushMossBotEvent({ kind: 'permission-updated', permissionMode: mode })
  if ((mode === 'readonly' || mode === 'plan') && selfEditEnabled) {
    setMossBotSelfEditState(false)
  }
  return mode
}

/** Serialized atomic write chain for `state.json` so concurrent updates never race on `.tmp`. */
export function persistMossBotState(): void {
  if (stateReadOnly) return
  const snapshot = JSON.stringify(loadMossBotState(), null, 2)
  persistChain = persistChain
    .then(async () => {
      mkdirSync(paths.mossBot(), { recursive: true })
      await writeFileAtomic(paths.mossBotState(), snapshot)
      lastPersistError = null
    })
    .catch((error: unknown) => {
      lastPersistError = error
      console.warn('[moss-bot] failed to persist state', error)
    })
}

export async function flushMossBotPersistence(): Promise<void> {
  await persistChain
  if (lastPersistError !== null) {
    const err = lastPersistError
    lastPersistError = null
    throw err
  }
}

export function getMossBotStreamCursor(): { streamId: string; seq: number } {
  return { streamId, seq }
}

export function pushMossBotEvent(payload: MossBotEventPayload): MossBotEventEnvelope {
  seq += 1
  const envelope: MossBotEventEnvelope = structuredClone({ streamId, seq, timestamp: new Date().toISOString(), payload })
  eventLog.push(envelope)
  if (eventLog.length > MAX_EVENT_LOG) eventLog.splice(0, eventLog.length - MAX_EVENT_LOG)
  emit(Events.mossBotEvent, envelope)
  return envelope
}

export function listMossBotEventsSince(
  sinceSeq: number,
  expectedStreamId?: string,
): {
  streamId: string
  seq: number
  events: MossBotEventEnvelope[]
  resyncRequired: boolean
} {
  const oldest = eventLog[0]?.seq ?? seq + 1
  const resyncRequired = Boolean(expectedStreamId && expectedStreamId !== streamId) || sinceSeq > seq || (sinceSeq < oldest - 1 && seq > 0)
  return {
    streamId,
    seq,
    events: resyncRequired ? [] : eventLog.filter((item) => item.seq > sinceSeq),
    resyncRequired,
  }
}

export function updateMossBotThread(threadId: string, patch: Partial<MossBotThread>): MossBotThread | null {
  const state = loadMossBotState()
  const idx = state.threads.findIndex((t) => t.id === threadId)
  if (idx < 0) return null
  const updated: MossBotThread = { ...state.threads[idx]!, ...patch, updatedAt: new Date().toISOString() }
  state.threads = state.threads.map((t, i) => (i === idx ? updated : t))
  persistMossBotState()
  pushMossBotEvent({ kind: 'thread-updated', thread: updated })
  return updated
}

export function appendMossBotMessage(threadId: string, message: MossBotMessage): void {
  const state = loadMossBotState()
  const list = [...(state.messages[threadId] ?? []), message]
  state.messages[threadId] = list.length > MAX_MESSAGES_PER_THREAD ? list.slice(-MAX_MESSAGES_PER_THREAD) : list
  persistMossBotState()
}

export function replaceMossBotMessage(threadId: string, message: MossBotMessage): void {
  const state = loadMossBotState()
  const list = state.messages[threadId] ?? []
  const idx = list.findIndex((m) => m.id === message.id)
  const next = idx >= 0 ? list.map((m, i) => (i === idx ? message : m)) : [...list, message]
  state.messages[threadId] = next.length > MAX_MESSAGES_PER_THREAD ? next.slice(-MAX_MESSAGES_PER_THREAD) : next
  persistMossBotState()
}

export async function resetMossBotStateStore(): Promise<void> {
  const loaded = loadMossBotState()
  const preservedMode = loaded.permissionMode
  const preservedThinking = loaded.thinkingLevel
  setMossBotSelfEditState(false)
  stateReadOnly = false
  stateCache = makeInitialState(preservedMode, preservedThinking)
  streamId = `mb_${randomUUID().slice(0, 8)}`
  seq = 0
  eventLog.length = 0
  persistMossBotState()
  await flushMossBotPersistence()
}

export const mossBotBoards = {
  async create(title: string) {
    const res = await createBoard(title)
    pushMossBotEvent({ kind: 'board-updated', board: res.board, boards: res.boards, switchActive: true })
    return res
  },
  async select(boardId: string, title?: string) {
    const res = await selectBoard(boardId, title)
    pushMossBotEvent({ kind: 'board-updated', board: res.board, boards: res.boards, switchActive: true })
    return res
  },
  async remove(boardId: string) {
    const res = await deleteBoard(boardId)
    pushMossBotEvent({ kind: 'board-updated', board: res.board, boards: res.boards, switchActive: true })
    return res
  },
  async upsertCard(card: Parameters<typeof upsertStickyCard>[0], boardId?: string) {
    const res = await upsertStickyCard(card, boardId)
    pushMossBotEvent({ kind: 'board-updated', board: res.board, boards: res.boards })
    return res
  },
  async deleteCard(cardId: string, boardId?: string) {
    const res = await deleteStickyCard(cardId, boardId)
    pushMossBotEvent({ kind: 'board-updated', board: res.board, boards: res.boards })
    return res
  },
  async toggleLink(fromId: string, toId: string, label?: string, boardId?: string) {
    const res = await toggleStickyLink(fromId, toId, label, boardId)
    pushMossBotEvent({ kind: 'board-updated', board: res.board, boards: res.boards })
    return res
  },
  importImage: importMossBotImage,
}

export const mossBotMemory = {
  get(projectId?: string) {
    return getMemoryOverview(projectId)
  },
  async saveProfile(profile: string) {
    const memory = await saveMemoryProfile(profile)
    pushMossBotEvent({ kind: 'memory-updated', memory })
    return memory
  },
  async saveProjectSummary(projectId: string, summary: string) {
    const memory = await saveProjectMemorySummary(projectId, summary)
    pushMossBotEvent({ kind: 'memory-updated', memory })
    return memory
  },
  async saveTopic(input: Parameters<typeof saveMemoryTopic>[0]) {
    const res = await saveMemoryTopic(input)
    pushMossBotEvent({ kind: 'memory-updated', memory: res.overview })
    return res
  },
  async forgetTopic(slug: string, options?: Parameters<typeof forgetMemoryTopic>[1]) {
    const memory = await forgetMemoryTopic(slug, options)
    pushMossBotEvent({ kind: 'memory-updated', memory })
    return memory
  },
  async addLesson(input: Parameters<typeof appendMemoryLesson>[0]) {
    const res = await appendMemoryLesson(input)
    pushMossBotEvent({ kind: 'memory-updated', memory: res.overview })
    return res
  },
  async updateLesson(input: Parameters<typeof updateMemoryLesson>[0] & { expectedRevision?: string }) {
    const { expectedRevision, ...rest } = input
    const res = await updateMemoryLesson(rest, expectedRevision ? { expectedRevision, requireRevision: true } : undefined)
    pushMossBotEvent({ kind: 'memory-updated', memory: res.overview })
    return res
  },
  async forgetLesson(id: string, options?: Parameters<typeof forgetMemoryLesson>[1]) {
    const memory = await forgetMemoryLesson(id, options)
    pushMossBotEvent({ kind: 'memory-updated', memory })
    return memory
  },
}
