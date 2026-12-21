import { languageProvider } from '@shared/ai'
import { Events, Ipc } from '@shared/channels'
import { schemas } from '@shared/schemas'
import {
  DEFAULT_VISIBLE_BOOKMARK_BUILTINS,
  MAX_BOOKMARK_ITEMS,
  type MossBotBoard,
  type MossBotBoardSummary,
  type MossBotBookmarkItem,
  type MossBotBookmarksState,
  type MossBotEventEnvelope,
  type MossBotEventPayload,
  type MossBotMemoryOverview,
  type MossBotMessage,
  type MossBotPermissionMode,
  type MossBotProjectManifest,
  type MossBotRuntimeInfo,
  type MossBotSendInput,
  type MossBotSessionStats,
  type MossBotSkill,
  type MossBotState,
  type MossBotStickyCard,
  type MossBotStickyTemplate,
  type MossBotThinkingLevel,
  type MossBotThread,
} from '@shared/mossBot'
import {
  ALL_TOOL_PACK_IDS,
  TOOL_PACK_PRESETS,
  inferToolPackPreset,
  normalizeToolPacks,
  resolveEffectiveToolPacks,
  type MossBotToolPackId,
} from '@shared/mossBotToolPacks'
import { FIXTURE_NOW } from './fixtures'
import type { MockBackendState } from './scenarios'

interface MockContext {
  state: MockBackendState
  emit: (event: string, data: unknown) => void
}
type MockHandler = (payload: unknown, context: MockContext) => unknown

export interface MockMossBotState {
  streamId: string
  seq: number
  ompFound: boolean
  ompPath: string | null
  ompVersion: string | null
  activeToolCount: number
  permissionMode: MossBotPermissionMode
  thinkingLevel: MossBotThinkingLevel
  stats: Record<string, MossBotSessionStats>
  selfEditEnabled: boolean
  activeThreadId: string
  threads: MossBotThread[]
  messages: Record<string, MossBotMessage[]>
  activeBoardId: string
  boards: MossBotBoard[]
  projectManifests: Record<string, MossBotProjectManifest>
  templates: MossBotStickyTemplate[]
  skills: MossBotSkill[]
  memory: MossBotMemoryOverview
  bookmarks: MossBotBookmarksState
  events: MossBotEventEnvelope[]
  /** Optional canned assistant reply when the UI invokes `moss-bot:send`. */
  nextReply?: { text: string; createCard?: Partial<MossBotStickyCard>; error?: boolean; tools?: MossBotMessage['tools'] }
  /** Optional canned failure message for the next `moss-bot:omp-install` call (cleared after one shot). */
  nextInstallError?: string
}

export function mossBotStateFixture(patch: Partial<MockMossBotState> = {}): MockMossBotState {
  const defaultBoard: MossBotBoard = {
    schemaVersion: 1,
    id: 'board-main',
    title: '主画板',
    revision: 1,
    cards: [],
    links: [],
    createdAt: FIXTURE_NOW,
    updatedAt: FIXTURE_NOW,
  }
  return {
    streamId: 'mb_fixture',
    seq: 0,
    ompFound: true,
    ompPath: '/fixture/bin/omp',
    ompVersion: '19.6.0',
    activeToolCount: 38,
    permissionMode: 'auto',
    thinkingLevel: 'off',
    stats: {
      th_main: {
        threadId: 'th_main',
        sessionId: 'sess-main',
        thinkingLevel: 'off',
        effectiveThinkingLevel: 'off',
        userMessages: 1,
        assistantMessages: 1,
        toolCalls: 2,
        tokens: { input: 2200, output: 420, reasoning: 0, cacheRead: 9800, cacheWrite: 0, total: 12420 },
        cacheHitRate: 9800 / 12000,
        cost: 0.0042,
        contextUsage: { tokens: 12420, contextWindow: 128000, percent: 9.7 },
        modelId: 'deepseek-chat',
        ompVersion: '19.6.0',
        updatedAt: FIXTURE_NOW,
      },
    },
    selfEditEnabled: false,
    activeThreadId: 'th_main',
    threads: [
      {
        id: 'th_main',
        title: 'Moss Bot',
        role: 'concierge',
        status: 'idle',
        sessionId: 'sess-main',
        createdAt: FIXTURE_NOW,
        updatedAt: FIXTURE_NOW,
      },
    ],
    messages: { th_main: [] },
    activeBoardId: 'board-main',
    boards: [defaultBoard],
    projectManifests: {},
    templates: [
      {
        id: 'tpl-studio-gen',
        name: '画面配方',
        badge: '生成',
        tone: 'accent',
        icon: 'sparkles',
        category: 'studio',
        featureId: 'studio.board.cards',
        description: '对应画板出图卡片：描述、尺寸、步数与模型',
        builtin: true,
        fields: [
          { label: '画面描述', placeholder: '主体、场景、光影', multiline: true, fieldType: 'textarea' },
          { label: '画幅尺寸', placeholder: '1024×1024' },
        ],
      },
      {
        id: 'tpl-studio-regions',
        name: '空间布局',
        badge: '区域',
        tone: 'warn',
        icon: 'clapperboard',
        category: 'studio',
        featureId: 'studio.board.regions',
        description: '对应区域控制与文字框',
        builtin: true,
        fields: [
          { label: '主体站位', placeholder: '前景/中景/背景', multiline: true, fieldType: 'textarea' },
          { label: '画面文字', placeholder: '准确文字内容' },
        ],
      },
      {
        id: 'tpl-studio-style',
        name: '风格与 LoRA',
        badge: '风格',
        tone: 'accent',
        icon: 'palette',
        category: 'studio',
        featureId: 'studio.cards.create_style',
        description: '对应风格卡片与 LoRA 列表',
        builtin: true,
        fields: [
          { label: '共享画风', placeholder: '笔触、色调', multiline: true, fieldType: 'textarea' },
          { label: 'LoRA 与权重', placeholder: 'cel-shade:0.8', fieldType: 'tags' },
        ],
      },
      {
        id: 'tpl-studio-upscale',
        name: '高清放大',
        badge: '放大',
        tone: 'ok',
        icon: 'maximize',
        category: 'studio',
        featureId: 'studio.cards.create_upscale',
        description: '对应放大节点：1.5x/2x 倍率与重绘幅度',
        builtin: true,
        fields: [
          { label: '放大倍率', placeholder: '1.5 或 2' },
          { label: '重绘幅度', placeholder: '0.4' },
        ],
      },
      {
        id: 'tpl-studio-wire',
        name: '参考与连线',
        badge: '参考',
        tone: 'surface',
        icon: 'link',
        category: 'studio',
        featureId: 'studio.board.wires',
        description: '对应输入连线与作品库选图',
        builtin: true,
        fields: [
          { label: '连线角色', placeholder: 'init / control / reference / style' },
          { label: '参考说明', placeholder: '构图或配色' },
        ],
      },
      {
        id: 'tpl-image-edit',
        name: '外接重绘',
        badge: '重绘',
        tone: 'danger',
        icon: 'wand',
        category: 'studio',
        featureId: 'image.edit',
        featureFlag: 'externalImageEditEnabled',
        description: '对应外接重绘渠道',
        builtin: true,
        fields: [{ label: '修改指令', placeholder: '描述局部重绘内容', multiline: true, fieldType: 'textarea' }],
      },
      {
        id: 'tpl-gbc-parse',
        name: '看图拆区域',
        badge: '解析',
        tone: 'warn',
        icon: 'scan',
        category: 'studio',
        featureId: 'studio.gbc.parse',
        featureFlag: 'gbcEnabled',
        description: '对应 KohakuGBC 拆图',
        builtin: true,
        fields: [{ label: '检测器', placeholder: 'sam3 或 owlv2' }],
      },
      {
        id: 'tpl-manga',
        name: '漫画连载',
        badge: '漫画',
        tone: 'warn',
        icon: 'book-open',
        category: 'studio',
        featureId: 'manga.series',
        description: '对应漫画页',
        builtin: true,
        fields: [{ label: '系列 / 章节', placeholder: '第 1 话' }],
      },
      {
        id: 'tpl-training',
        name: 'LoRA 训练',
        badge: '训练',
        tone: 'ok',
        icon: 'cpu',
        category: 'studio',
        featureId: 'training.jobs',
        featureFlag: 'trainingEnabled',
        description: '对应训练页',
        builtin: true,
        fields: [{ label: '触发词', placeholder: 'trigger_word' }],
      },
      {
        id: 'tpl-remote-host',
        name: '远程算力',
        badge: '远端',
        tone: 'surface',
        icon: 'server',
        category: 'studio',
        featureId: 'remote.hosts',
        featureFlag: 'remoteHostsEnabled',
        description: '对应远程主机与 Worker 节点',
        builtin: true,
        fields: [{ label: '目标主机', placeholder: 'local' }],
      },
      {
        id: 'tpl-review',
        name: '审片记录',
        badge: '审片',
        tone: 'ok',
        icon: 'check-circle',
        category: 'studio',
        featureId: 'system.reviews',
        description: '对应成图评审记录',
        builtin: true,
        fields: [
          { label: '画面观察', placeholder: '优点', multiline: true, fieldType: 'textarea' },
          { label: '下轮改法', placeholder: '调整点' },
        ],
      },
      {
        id: 'tpl-bot-memory',
        name: '长期记忆页',
        badge: '记忆',
        tone: 'accent',
        icon: 'brain',
        category: 'bot',
        featureId: 'bot.memory',
        description: '跨项目共享的全局记忆索引卡',
        builtin: true,
        fields: [],
      },
      {
        id: 'tpl-bot-skills',
        name: '技能手册页',
        badge: '技能',
        tone: 'ok',
        icon: 'book-marked',
        category: 'bot',
        featureId: 'bot.skills',
        description: '内置与自定义技能索引卡',
        builtin: true,
        fields: [],
      },
      {
        id: 'tpl-bot-templates',
        name: '便利贴目录页',
        badge: '种类',
        tone: 'warn',
        icon: 'layout-grid',
        category: 'bot',
        featureId: 'bot.templates',
        description: '管理全部便利贴种类',
        builtin: true,
        fields: [],
      },
      {
        id: 'tpl-bot-console',
        name: 'Bot 控制台',
        badge: '控制',
        tone: 'surface',
        icon: 'sliders',
        category: 'bot',
        featureId: 'bot.console',
        description: '模型、许可模式与编辑模式控制台',
        builtin: true,
        fields: [],
      },
    ],
    skills: [
      {
        slug: 'moss-promptcraft',
        name: 'MOSS 提示词工艺',
        description: '标准描述模式下的宏观到微观提示词写法',
        content: '# MOSS Promptcraft Skill\nMacro -> Micro prompt writing.',
        enabled: true,
        builtin: true,
        source: 'moss-studio',
        updatedAt: FIXTURE_NOW,
      },
      {
        slug: 'moss-layout-design',
        name: 'MOSS 空间构图与区域版式',
        description: '多主体与 normalized 0..1 区域盒子空间构图规则',
        content: '# MOSS Layout Design Skill\nSpatial region composition.',
        enabled: true,
        builtin: true,
        source: 'moss-studio',
        updatedAt: FIXTURE_NOW,
      },
      {
        slug: 'moss-bot-board-craft',
        name: '无限便利贴画板与自定义卡片编排',
        description: '把灵感与配方整理为结构化便利贴与连线',
        content: '# Board Craft\nUse custom cards and links.',
        enabled: true,
        builtin: true,
        source: 'moss-bot',
        updatedAt: FIXTURE_NOW,
      },
      {
        slug: 'workflow-t2i',
        name: '文生图工作流：快抽与空间布局',
        description: '单剧本：覆盖快抽与 normalized 0..1 BBox 多主体防串色布局',
        content: '# workflow-t2i\nSingle-playbook T2I workflow.',
        enabled: true,
        builtin: true,
        source: 'moss-bot',
        updatedAt: FIXTURE_NOW,
      },
      {
        slug: 'workflow-i2i',
        name: '图生图与精修工作流',
        description: '单剧本：覆盖 init/reference/control、放大与外接重绘',
        content: '# workflow-i2i\nSingle-playbook I2I workflow.',
        enabled: true,
        builtin: true,
        source: 'moss-bot',
        updatedAt: FIXTURE_NOW,
      },
      {
        slug: 'workflow-manga',
        name: '漫画连载制作工作流',
        description: '单剧本：L2 角色锚点与 /manga 跨页协同',
        content: '# workflow-manga\nSingle-playbook manga workflow.',
        enabled: true,
        builtin: true,
        source: 'moss-bot',
        updatedAt: FIXTURE_NOW,
      },
      {
        slug: 'workflow-training',
        name: 'LoRA 训练工作流',
        description: '单剧本：数据集审查、打标与检查点对比',
        content: '# workflow-training\nSingle-playbook training workflow.',
        enabled: true,
        builtin: true,
        source: 'moss-bot',
        updatedAt: FIXTURE_NOW,
      },
    ],
    memory: { profile: '', topics: [] },
    bookmarks: {
      visibleBuiltins: [...DEFAULT_VISIBLE_BOOKMARK_BUILTINS],
      items: [],
    },
    events: [],
    ...patch,
  }
}

function summarizeBoards(boards: readonly MossBotBoard[]): MossBotBoardSummary[] {
  return boards.map((b) => ({ id: b.id, title: b.title, cardCount: b.cards.length, updatedAt: b.updatedAt }))
}

function runtimeFor(state: MockBackendState): MossBotRuntimeInfo {
  const mb = state.mossBot
  const custom = state.settings.mossBotProviderId ? state.aiProviders.find((p) => p.id === state.settings.mossBotProviderId) : undefined
  const provider = custom ?? languageProvider(state.aiProviders, state.settings.languageProviderId)
  let error: string | undefined
  if (!mb.ompFound) error = '未检测到 omp 命令，请先安装 omp 或在 设置 › 功能 › Moss Bot 中指定路径'
  else if (!provider) error = '尚未连接语言模型，请先在 设置 › 语言模型 中添加模型'
  return {
    ompFound: mb.ompFound,
    ompPath: mb.ompPath,
    ompVersion: mb.ompVersion,
    ompSource: mb.ompFound ? 'bundled' : null,
    providerId: provider?.id ?? null,
    providerName: provider?.name ?? null,
    model: provider?.model ?? null,
    followsMainModel: !custom,
    activeToolCount: mb.activeToolCount,
    runningThreads: mb.threads.filter((t) => t.status === 'running').length,
    ...(error ? { error } : {}),
  }
}

function activeBoardOf(mb: MockMossBotState): MossBotBoard {
  return mb.boards.find((b) => b.id === mb.activeBoardId) ?? mb.boards[0]!
}

function snapshotOf(state: MockBackendState): MossBotState {
  const mb = state.mossBot
  const board = activeBoardOf(mb)
  return {
    streamId: mb.streamId,
    seq: mb.seq,
    runtime: runtimeFor(state),
    permissionMode: mb.permissionMode,
    thinkingLevel: mb.thinkingLevel,
    stats: mb.stats,
    selfEditEnabled: mb.selfEditEnabled,
    activeThreadId: mb.activeThreadId,
    threads: mb.threads,
    messages: mb.messages,
    activeBoardId: board.id,
    boards: summarizeBoards(mb.boards),
    board,
    templates: mb.templates,
    skills: mb.skills,
    memory: mb.memory,
    bookmarks: mb.bookmarks,
  }
}

function push(context: MockContext, payload: MossBotEventPayload): MossBotEventEnvelope {
  const mb = context.state.mossBot
  mb.seq += 1
  const envelope: MossBotEventEnvelope = {
    streamId: mb.streamId,
    seq: mb.seq,
    timestamp: FIXTURE_NOW,
    payload,
  }
  mb.events.push(envelope)
  context.emit(Events.mossBotEvent, envelope)
  return envelope
}

export function addMossBotHandlers(
  register: (channel: string, handler: MockHandler) => void,
  fail: (code: string, message: string) => Error,
): void {
  const gated =
    (handler: MockHandler): MockHandler =>
    (payload, context) => {
      if (context.state.settings.mossBotEnabled !== true) {
        throw fail('E_FEATURE_OFF', '请先在设置 › 功能中打开 Moss Bot')
      }
      return handler(payload, context)
    }

  register(
    Ipc.mossBotState,
    gated((_, { state }) => snapshotOf(state)),
  )

  register(
    Ipc.mossBotOmpInstall,
    gated((_, context) => {
      const mb = context.state.mossBot
      if (mb.nextInstallError) {
        const message = mb.nextInstallError
        delete mb.nextInstallError
        const failed = { phase: 'error' as const, bytes: 0, totalBytes: 0, percent: 0, error: message }
        push(context, { kind: 'omp-install-progress', state: failed })
        return failed
      }
      const done = {
        phase: 'done' as const,
        version: 'v19.6.0',
        bytes: 1024,
        totalBytes: 1024,
        percent: 100,
        path: '/fixture/runtime/omp-v19.6.0/omp',
      }
      mb.ompFound = true
      mb.ompPath = done.path
      mb.ompVersion = '19.6.0'
      push(context, { kind: 'omp-install-progress', state: done })
      push(context, { kind: 'runtime-updated', runtime: runtimeFor(context.state) })
      return done
    }),
  )

  register(
    Ipc.mossBotSend,
    gated((payload, context) => {
      const input = (payload ?? {}) as MossBotSendInput
      const mb = context.state.mossBot
      const threadId = input.threadId || 'th_main'
      const userMsg: MossBotMessage = {
        id: `msg-u-${mb.seq + 1}`,
        threadId,
        role: 'user',
        text: input.message,
        createdAt: FIXTURE_NOW,
        ...(input.contextRefs?.length ? { contextRefs: input.contextRefs } : {}),
      }
      mb.messages[threadId] = [...(mb.messages[threadId] ?? []), userMsg]
      push(context, { kind: 'message-done', threadId, message: userMsg })

      const replySpec = mb.nextReply
      const assistantId = `msg-a-${mb.seq + 1}`
      const replyText = replySpec?.text ?? `已收到：${input.message}`
      const refs: MossBotMessage['refs'] = []
      const tools: MossBotMessage['tools'] = [...(replySpec?.tools ?? [])]

      if (replySpec?.createCard) {
        const board = activeBoardOf(mb)
        const created: MossBotStickyCard = {
          id: replySpec.createCard.id ?? `sticky-bot-${mb.seq + 1}`,
          kind: replySpec.createCard.kind ?? 'prompt',
          title: replySpec.createCard.title ?? 'Moss Bot 配方',
          summary: replySpec.createCard.summary ?? '自动整理的画面配方',
          body: replySpec.createCard.body ?? 'sunset over quiet harbor, flat anime cel shading',
          tone: replySpec.createCard.tone ?? 'accent',
          x: replySpec.createCard.x ?? 420,
          y: replySpec.createCard.y ?? 60,
          w: replySpec.createCard.w ?? 300,
          h: replySpec.createCard.h ?? 200,
          expanded: replySpec.createCard.expanded ?? false,
          createdAt: FIXTURE_NOW,
          updatedAt: FIXTURE_NOW,
        }
        board.cards = [...board.cards, created]
        board.revision += 1
        push(context, { kind: 'board-updated', board, boards: summarizeBoards(mb.boards) })
        tools.push({
          id: `tool-${mb.seq}`,
          name: 'moss_bot_sticky_upsert',
          label: '更新画板便利贴',
          status: 'ok',
          startedAt: FIXTURE_NOW,
          durationMs: 600,
        })
        refs.push({ kind: 'sticky', id: created.id, title: created.title, subtitle: created.summary })
      }

      const assistantMsg: MossBotMessage = {
        id: assistantId,
        threadId,
        role: 'assistant',
        text: replyText,
        createdAt: FIXTURE_NOW,
        ...(tools.length ? { tools } : {}),
        ...(refs.length ? { refs } : {}),
        durationMs: 1200,
        ...(replySpec?.error ? { error: true } : {}),
      }
      mb.messages[threadId] = [...(mb.messages[threadId] ?? []), assistantMsg]
      push(context, { kind: 'message-done', threadId, message: assistantMsg })
      return { messageId: assistantId, threadId }
    }),
  )

  register(
    Ipc.mossBotStop,
    gated(() => false),
  )

  register(
    Ipc.mossBotReset,
    gated((_, { state }) => {
      const mb = state.mossBot
      mb.selfEditEnabled = false
      mb.messages = { th_main: [] }
      mb.threads = mb.threads.filter((t) => t.id === 'th_main')
      mb.activeThreadId = 'th_main'
      mb.streamId = `mb_reset_${mb.seq + 1}`
      mb.seq = 0
      mb.events = []
      return snapshotOf(state)
    }),
  )

  register(
    Ipc.mossBotBoardCreate,
    gated((payload, context) => {
      const { title } = (payload ?? {}) as { title: string }
      const mb = context.state.mossBot
      const board: MossBotBoard = {
        schemaVersion: 1,
        id: `board-${mb.boards.length + 1}`,
        title: title.trim() || '新画板',
        revision: 1,
        cards: [],
        links: [],
        createdAt: FIXTURE_NOW,
        updatedAt: FIXTURE_NOW,
      }
      mb.boards = [...mb.boards, board]
      mb.activeBoardId = board.id
      const boards = summarizeBoards(mb.boards)
      push(context, { kind: 'board-updated', board, boards, switchActive: true })
      return { activeBoardId: board.id, boards, board }
    }),
  )

  register(
    Ipc.mossBotBoardSelect,
    gated((payload, context) => {
      const { boardId, title } = schemas.mossBotBoardId.parse(payload)
      const mb = context.state.mossBot
      let board = mb.boards.find((b) => b.id === boardId)
      if (!board) {
        if (!title) throw fail('E_BOARD_NOT_FOUND', '找不到这个画板')
        board = {
          schemaVersion: 1,
          id: boardId,
          title,
          revision: 1,
          cards: [],
          links: [],
          createdAt: FIXTURE_NOW,
          updatedAt: FIXTURE_NOW,
        }
        mb.boards = [...mb.boards, board]
      }
      mb.activeBoardId = board.id
      const boards = summarizeBoards(mb.boards)
      push(context, { kind: 'board-updated', board, boards, switchActive: true })
      return { activeBoardId: board.id, boards, board }
    }),
  )

  register(
    Ipc.mossBotBoardDelete,
    gated((payload, context) => {
      const { boardId } = (payload ?? {}) as { boardId: string }
      const mb = context.state.mossBot
      if (mb.boards.length <= 1) throw fail('E_BOARD_LAST', '至少保留一个画板')
      mb.boards = mb.boards.filter((b) => b.id !== boardId)
      if (mb.activeBoardId === boardId) mb.activeBoardId = mb.boards[0]!.id
      const board = activeBoardOf(mb)
      const boards = summarizeBoards(mb.boards)
      push(context, { kind: 'board-updated', board, boards, switchActive: true })
      return { activeBoardId: board.id, boards, board }
    }),
  )

  register(
    Ipc.mossBotCardUpsert,
    gated((payload, context) => {
      const { card: patch } = schemas.mossBotCardUpsert.parse(payload) as { card: Partial<MossBotStickyCard> }
      const mb = context.state.mossBot
      const board = activeBoardOf(mb)
      const existing = patch.id ? board.cards.find((c) => c.id === patch.id) : undefined
      let card: MossBotStickyCard
      if (existing) {
        card = { ...existing, ...patch, id: existing.id, updatedAt: new Date(Date.now() + mb.seq).toISOString() }
        board.cards = board.cards.map((c) => (c.id === existing.id ? card : c))
      } else {
        card = {
          id: patch.id ?? `sticky-${board.cards.length + 1}`,
          kind: patch.kind ?? 'note',
          title: patch.title ?? '新便利贴',
          summary: patch.summary ?? (patch.body ?? '').slice(0, 180),
          body: patch.body ?? '',
          tone: patch.tone ?? 'surface',
          x: patch.x ?? 48 + board.cards.length * 40,
          y: patch.y ?? 72 + board.cards.length * 30,
          w: patch.w ?? 280,
          h: patch.h ?? 180,
          expanded: patch.expanded ?? false,
          ...(patch.checklist ? { checklist: patch.checklist } : {}),
          ...(patch.badge ? { badge: patch.badge } : {}),
          ...(patch.fields ? { fields: patch.fields } : {}),
          ...(patch.templateId ? { templateId: patch.templateId } : {}),
          ...(patch.imagePath ? { imagePath: patch.imagePath } : {}),
          ...(patch.negativePrompt ? { negativePrompt: patch.negativePrompt } : {}),
          ...(patch.sizeHint ? { sizeHint: patch.sizeHint } : {}),
          createdAt: FIXTURE_NOW,
          updatedAt: FIXTURE_NOW,
        }
        board.cards = [...board.cards, card]
      }
      board.revision += 1
      const boards = summarizeBoards(mb.boards)
      push(context, { kind: 'board-updated', board, boards })
      return { card, board, boards }
    }),
  )

  register(
    Ipc.mossBotCardDelete,
    gated((payload, context) => {
      const { cardId } = (payload ?? {}) as { cardId: string }
      const mb = context.state.mossBot
      const board = activeBoardOf(mb)
      board.cards = board.cards.filter((c) => c.id !== cardId)
      board.links = board.links.filter((l) => l.fromId !== cardId && l.toId !== cardId)
      board.revision += 1
      const boards = summarizeBoards(mb.boards)
      push(context, { kind: 'board-updated', board, boards })
      return { board, boards }
    }),
  )

  register(
    Ipc.mossBotLinkToggle,
    gated((payload, context) => {
      const { fromId, toId, label } = (payload ?? {}) as { fromId: string; toId: string; label?: string }
      const mb = context.state.mossBot
      const board = activeBoardOf(mb)
      const exists = board.links.find((l) => (l.fromId === fromId && l.toId === toId) || (l.fromId === toId && l.toId === fromId))
      let connected: boolean
      if (exists) {
        board.links = board.links.filter((l) => l.id !== exists.id)
        connected = false
      } else {
        const hasFrom = board.cards.some((c) => c.id === fromId)
        const hasTo = board.cards.some((c) => c.id === toId)
        if (!hasFrom && !hasTo) throw fail('E_BOARD_LINK', '找不到要连接的便利贴或画面卡片')
        const linkId = `link-${mb.seq + 1}-${board.links.length + 1}`
        board.links = [...board.links, { id: linkId, fromId, toId, ...(label ? { label } : {}) }]
        connected = true
      }
      board.revision += 1
      const boards = summarizeBoards(mb.boards)
      push(context, { kind: 'board-updated', board, boards })
      return { connected, board, boards }
    }),
  )

  register(
    Ipc.mossBotImportImage,
    gated((payload) => {
      const { path } = (payload ?? {}) as { path: string }
      return { path, name: path.split(/[\\/]/).pop() ?? 'image.png', width: 1024, height: 1024 }
    }),
  )

  register(
    Ipc.mossBotTemplateSave,
    gated((payload, context) => {
      const parsed = schemas.mossBotTemplateSave.parse(payload)
      const mb = context.state.mossBot
      const id = parsed.id ?? `tpl-custom-${mb.templates.length + 1}`
      const template: MossBotStickyTemplate = {
        id,
        name: parsed.name,
        badge: parsed.badge,
        tone: parsed.tone ?? 'surface',
        ...(parsed.description ? { description: parsed.description } : {}),
        ...(parsed.icon ? { icon: parsed.icon } : {}),
        fields: parsed.fields,
        ...(parsed.defaultBody ? { defaultBody: parsed.defaultBody } : {}),
      }
      const idx = mb.templates.findIndex((t) => t.id === id)
      mb.templates = idx >= 0 ? mb.templates.map((t, i) => (i === idx ? template : t)) : [...mb.templates, template]
      push(context, { kind: 'templates-updated', templates: mb.templates })
      return { template, templates: mb.templates }
    }),
  )

  register(
    Ipc.mossBotTemplateDelete,
    gated((payload, context) => {
      const { id } = schemas.mossBotTemplateDelete.parse(payload)
      const mb = context.state.mossBot
      mb.templates = mb.templates.filter((t) => t.id !== id || t.builtin)
      push(context, { kind: 'templates-updated', templates: mb.templates })
      return mb.templates
    }),
  )

  register(
    Ipc.mossBotTemplateOverrideSave,
    gated((payload, context) => {
      const { id, ...patch } = schemas.mossBotTemplateOverrideSave.parse(payload)
      const mb = context.state.mossBot
      const existing = mb.templates.find((t) => t.id === id && t.builtin)
      if (!existing) throw fail('E_TEMPLATE_NOT_FOUND', '找不到这个内置便利贴种类')
      const updated: MossBotStickyTemplate = {
        ...existing,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.badge !== undefined ? { badge: patch.badge } : {}),
        ...(patch.tone !== undefined ? { tone: patch.tone } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
        ...(patch.hidden !== undefined ? { hidden: patch.hidden } : {}),
        ...(patch.fields !== undefined ? { fields: patch.fields } : {}),
        ...(patch.defaultBody !== undefined ? { defaultBody: patch.defaultBody } : {}),
        hasOverride: true,
      }
      mb.templates = mb.templates.map((t) => (t.id === id ? updated : t))
      push(context, { kind: 'templates-updated', templates: mb.templates })
      return { template: updated, templates: mb.templates }
    }),
  )

  register(
    Ipc.mossBotTemplateOverrideReset,
    gated((payload, context) => {
      const { id } = schemas.mossBotTemplateOverrideReset.parse(payload)
      const mb = context.state.mossBot
      const defaults = mossBotStateFixture().templates.find((t) => t.id === id)
      if (!defaults) throw fail('E_TEMPLATE_NOT_FOUND', '找不到这个内置便利贴种类')
      mb.templates = mb.templates.map((t) => (t.id === id ? { ...defaults } : t))
      push(context, { kind: 'templates-updated', templates: mb.templates })
      return mb.templates
    }),
  )

  register(
    Ipc.mossBotSkillSave,
    gated((payload, context) => {
      const parsed = schemas.mossBotSkillSave.parse(payload)
      const mb = context.state.mossBot
      const slug = parsed.slug ?? `skill-${mb.skills.length + 1}`
      const prev = mb.skills.find((s) => s.slug === slug)
      const skill: MossBotSkill = {
        slug,
        name: parsed.name,
        description: parsed.description,
        content: parsed.content,
        enabled: parsed.enabled ?? prev?.enabled ?? true,
        builtin: false,
        source: prev?.source === 'distilled' ? 'distilled' : 'custom',
        ...(prev?.derivedFrom ? { derivedFrom: prev.derivedFrom } : {}),
        ...(prev?.evidenceSummary ? { evidenceSummary: prev.evidenceSummary } : {}),
        updatedAt: FIXTURE_NOW,
      }
      const idx = mb.skills.findIndex((s) => s.slug === slug)
      mb.skills = idx >= 0 ? mb.skills.map((s, i) => (i === idx ? skill : s)) : [...mb.skills, skill]
      push(context, { kind: 'skills-updated', skills: mb.skills })
      return { skill, skills: mb.skills }
    }),
  )

  register(
    Ipc.mossBotSkillDistill,
    gated((payload, context) => {
      const parsed = schemas.mossBotSkillDistill.parse(payload)
      const mb = context.state.mossBot
      const slug = parsed.slug ?? `distilled-${mb.skills.length + 1}`
      const skill: MossBotSkill = {
        slug,
        name: parsed.name,
        description: parsed.description,
        content: parsed.content,
        enabled: false,
        builtin: false,
        source: 'distilled',
        derivedFrom: parsed.derivedFrom,
        evidenceSummary: parsed.evidenceSummary,
        updatedAt: FIXTURE_NOW,
      }
      const idx = mb.skills.findIndex((s) => s.slug === slug)
      mb.skills = idx >= 0 ? mb.skills.map((s, i) => (i === idx ? skill : s)) : [...mb.skills, skill]
      push(context, { kind: 'skills-updated', skills: mb.skills })
      return { skill, skills: mb.skills }
    }),
  )

  register(
    Ipc.mossBotSkillToggle,
    gated((payload, context) => {
      const { slug, enabled } = schemas.mossBotSkillToggle.parse(payload)
      const mb = context.state.mossBot
      mb.skills = mb.skills.map((s) => (s.slug === slug ? { ...s, enabled } : s))
      push(context, { kind: 'skills-updated', skills: mb.skills })
      return mb.skills
    }),
  )

  register(
    Ipc.mossBotSkillDelete,
    gated((payload, context) => {
      const { slug } = schemas.mossBotSkillDelete.parse(payload)
      const mb = context.state.mossBot
      mb.skills = mb.skills.filter((s) => s.slug !== slug || s.builtin)
      push(context, { kind: 'skills-updated', skills: mb.skills })
      return mb.skills
    }),
  )

  register(
    Ipc.mossBotPermissionSet,
    gated((payload, context) => {
      const { mode } = schemas.mossBotPermissionSet.parse(payload)
      context.state.mossBot.permissionMode = mode
      push(context, { kind: 'permission-updated', permissionMode: mode })
      if ((mode === 'readonly' || mode === 'plan') && context.state.mossBot.selfEditEnabled) {
        context.state.mossBot.selfEditEnabled = false
        push(context, { kind: 'self-edit-updated', selfEditEnabled: false })
      }
      return mode
    }),
  )

  register(
    Ipc.mossBotThinkingSet,
    gated((payload, context) => {
      const { level } = schemas.mossBotThinkingSet.parse(payload)
      const mb = context.state.mossBot
      mb.thinkingLevel = level
      push(context, { kind: 'thinking-updated', thinkingLevel: level })
      const mainStats = mb.stats.th_main
      if (mainStats) {
        const updated = { ...mainStats, thinkingLevel: level, effectiveThinkingLevel: level, updatedAt: FIXTURE_NOW }
        mb.stats.th_main = updated
        push(context, { kind: 'stats-updated', stats: updated })
      }
      return level
    }),
  )

  register(
    Ipc.mossBotStatsGet,
    gated((payload, context) => {
      const input = schemas.mossBotStatsGet.parse(payload)
      const tid = input?.threadId || 'th_main'
      return context.state.mossBot.stats[tid] ?? context.state.mossBot.stats.th_main ?? null
    }),
  )

  register(
    Ipc.mossBotCompact,
    gated((payload, context) => {
      const input = schemas.mossBotCompact.parse(payload)
      const tid = input?.threadId || 'th_main'
      const cur = context.state.mossBot.stats[tid] ?? context.state.mossBot.stats.th_main ?? null
      return { ok: false, skipped: true, message: '当前会话较短，无需压缩', stats: cur }
    }),
  )

  register(
    Ipc.mossBotSelfEditSet,
    gated((payload, context) => {
      const { enabled } = schemas.mossBotSelfEditSet.parse(payload)
      context.state.mossBot.selfEditEnabled = enabled
      if (enabled && !context.state.mossBot.threads.some((t) => t.id === 'th_maintenance')) {
        const maint = {
          id: 'th_maintenance',
          title: '维护模式',
          role: 'maintenance' as const,
          status: 'idle' as const,
          sessionId: 'sess-maint',
          createdAt: FIXTURE_NOW,
          updatedAt: FIXTURE_NOW,
        }
        context.state.mossBot.threads = [...context.state.mossBot.threads, maint]
        context.state.mossBot.messages['th_maintenance'] = []
        push(context, { kind: 'thread-updated', thread: maint })
      }
      push(context, { kind: 'self-edit-updated', selfEditEnabled: enabled, maintenanceStatus: enabled ? 'active' : 'off' })
      return enabled
    }),
  )

  register(
    Ipc.mossBotMemorySaveProfile,
    gated((payload, context) => {
      const { profile } = (payload ?? {}) as { profile: string }
      context.state.mossBot.memory = { ...context.state.mossBot.memory, profile }
      push(context, { kind: 'memory-updated', memory: context.state.mossBot.memory })
      return context.state.mossBot.memory
    }),
  )

  register(
    Ipc.mossBotMemorySaveTopic,
    gated((payload, context) => {
      const { slug, title, content, scope, projectId } = schemas.mossBotMemorySaveTopic.parse(payload)
      const isProject = scope === 'project'
      const list = isProject ? (context.state.mossBot.memory.projectTopics ?? []) : context.state.mossBot.memory.topics
      const id = slug || `topic-${list.length + 1}`
      const topic = {
        slug: id,
        title,
        content,
        ...(isProject ? { scope: 'project' as const, projectId } : { scope: 'global' as const }),
        updatedAt: FIXTURE_NOW,
      }
      const rest = list.filter((t) => t.slug !== id)
      context.state.mossBot.memory = isProject
        ? { ...context.state.mossBot.memory, activeProjectId: projectId, projectTopics: [topic, ...rest] }
        : { ...context.state.mossBot.memory, topics: [topic, ...rest] }
      push(context, { kind: 'memory-updated', memory: context.state.mossBot.memory })
      return { topic, overview: context.state.mossBot.memory }
    }),
  )

  register(
    Ipc.mossBotMemoryForgetTopic,
    gated((payload, context) => {
      const { slug, scope } = schemas.mossBotMemoryForgetTopic.parse(payload)
      const isProject = scope === 'project'
      context.state.mossBot.memory = isProject
        ? {
            ...context.state.mossBot.memory,
            projectTopics: (context.state.mossBot.memory.projectTopics ?? []).filter((t) => t.slug !== slug),
          }
        : {
            ...context.state.mossBot.memory,
            topics: context.state.mossBot.memory.topics.filter((t) => t.slug !== slug),
          }
      push(context, { kind: 'memory-updated', memory: context.state.mossBot.memory })
      return context.state.mossBot.memory
    }),
  )

  register(
    Ipc.mossBotMemoryLessonAdd,
    gated((payload, context) => {
      const { summary, context: lessonContext, scope, projectId, tags } = schemas.mossBotMemoryLessonAdd.parse(payload)
      const isProject = scope === 'project'
      const existing = isProject ? (context.state.mossBot.memory.projectLessons ?? []) : (context.state.mossBot.memory.lessons ?? [])
      const lesson = {
        id: `les-${(context.state.mossBot.seq + 1).toString(16).padStart(8, '0')}`,
        summary,
        ...(lessonContext?.trim() ? { context: lessonContext.trim() } : {}),
        scope: (isProject ? 'project' : 'global') as 'project' | 'global',
        ...(isProject && projectId ? { projectId } : {}),
        ...(tags?.length ? { tags } : {}),
        status: 'active' as const,
        createdAt: FIXTURE_NOW,
      }
      context.state.mossBot.memory = isProject
        ? { ...context.state.mossBot.memory, activeProjectId: projectId, projectLessons: [lesson, ...existing] }
        : { ...context.state.mossBot.memory, lessons: [lesson, ...existing] }
      push(context, { kind: 'memory-updated', memory: context.state.mossBot.memory })
      return { lesson, overview: context.state.mossBot.memory }
    }),
  )

  register(
    Ipc.mossBotMemoryLessonUpdate,
    gated((payload, context) => {
      const { id, summary, context: lessonContext, scope, tags, status } = schemas.mossBotMemoryLessonUpdate.parse(payload)
      const isProject = scope === 'project'
      const existing = isProject ? (context.state.mossBot.memory.projectLessons ?? []) : (context.state.mossBot.memory.lessons ?? [])
      const target = existing.find((item) => item.id === id)
      if (!target) throw fail('E_MEMORY_LESSON_NOT_FOUND', '找不到这条经验记录')
      const updated = {
        ...target,
        ...(summary !== undefined ? { summary } : {}),
        ...(lessonContext !== undefined ? (lessonContext.trim() ? { context: lessonContext.trim() } : {}) : {}),
        ...(tags !== undefined ? { tags } : {}),
        ...(status !== undefined ? { status } : {}),
      }
      context.state.mossBot.memory = isProject
        ? { ...context.state.mossBot.memory, projectLessons: existing.map((item) => (item.id === id ? updated : item)) }
        : { ...context.state.mossBot.memory, lessons: existing.map((item) => (item.id === id ? updated : item)) }
      push(context, { kind: 'memory-updated', memory: context.state.mossBot.memory })
      return { lesson: updated, overview: context.state.mossBot.memory }
    }),
  )

  register(
    Ipc.mossBotMemoryLessonDelete,
    gated((payload, context) => {
      const { id, scope } = schemas.mossBotMemoryLessonDelete.parse(payload)
      const isProject = scope === 'project'
      const existing = isProject ? (context.state.mossBot.memory.projectLessons ?? []) : (context.state.mossBot.memory.lessons ?? [])
      context.state.mossBot.memory = isProject
        ? { ...context.state.mossBot.memory, projectLessons: existing.filter((item) => item.id !== id) }
        : { ...context.state.mossBot.memory, lessons: existing.filter((item) => item.id !== id) }
      push(context, { kind: 'memory-updated', memory: context.state.mossBot.memory })
      return context.state.mossBot.memory
    }),
  )

  register(
    Ipc.mossBotMemoryProjectGet,
    gated((payload, context) => {
      const { projectId } = schemas.mossBotMemoryProjectGet.parse(payload)
      return { ...context.state.mossBot.memory, ...(projectId ? { activeProjectId: projectId } : {}) }
    }),
  )

  register(
    Ipc.mossBotMemorySummarySave,
    gated((payload, context) => {
      const { projectId, summary } = schemas.mossBotMemorySummarySave.parse(payload)
      context.state.mossBot.memory = { ...context.state.mossBot.memory, activeProjectId: projectId, projectSummary: summary }
      push(context, { kind: 'memory-updated', memory: context.state.mossBot.memory })
      return context.state.mossBot.memory
    }),
  )

  register(
    Ipc.mossBotBookmarksGet,
    gated((_, { state }) => state.mossBot.bookmarks),
  )

  register(
    Ipc.mossBotBookmarksSetBuiltins,
    gated((payload, context) => {
      const { visibleBuiltins } = schemas.mossBotBookmarksSetBuiltins.parse(payload)
      const deduped = [...new Set(visibleBuiltins)]
      context.state.mossBot.bookmarks = {
        ...context.state.mossBot.bookmarks,
        visibleBuiltins: deduped,
      }
      push(context, { kind: 'bookmarks-updated', bookmarks: context.state.mossBot.bookmarks })
      return context.state.mossBot.bookmarks
    }),
  )

  register(
    Ipc.mossBotBookmarkUpsert,
    gated((payload, context) => {
      const input = schemas.mossBotBookmarkUpsert.parse(payload)
      const current = context.state.mossBot.bookmarks
      const now = new Date().toISOString()
      let idx = input.id ? current.items.findIndex((it) => it.id === input.id) : -1
      if (idx < 0 && input.kind === 'pinned-sticky' && input.stickyId && input.boardId) {
        idx = current.items.findIndex((it) => it.kind === 'pinned-sticky' && it.boardId === input.boardId && it.stickyId === input.stickyId)
      }
      let item: MossBotBookmarkItem
      let created = false
      let items: MossBotBookmarkItem[]
      if (idx >= 0) {
        const existing = current.items[idx]!
        item = {
          ...existing,
          kind: input.kind,
          title: input.title,
          detail: input.detail,
          tone: input.tone,
          ...(input.dueHint ? { dueHint: input.dueHint } : {}),
          ...(input.kind === 'pinned-sticky' ? { stickyId: input.stickyId, boardId: input.boardId } : {}),
          updatedAt: now,
        }
        if (!input.dueHint) delete item.dueHint
        items = current.items.map((it, i) => (i === idx ? item : it))
      } else {
        if (current.items.length >= MAX_BOOKMARK_ITEMS) throw fail('BOOKMARK_LIMIT', '顶端书签已达上限')
        created = true
        item = {
          id: `bmk-${current.items.length + 1}`,
          kind: input.kind,
          title: input.title,
          detail: input.detail,
          tone: input.tone,
          source: 'user',
          ...(input.dueHint ? { dueHint: input.dueHint } : {}),
          ...(input.kind === 'pinned-sticky' ? { stickyId: input.stickyId, boardId: input.boardId } : {}),
          createdAt: now,
          updatedAt: now,
        }
        items = [...current.items, item]
      }
      context.state.mossBot.bookmarks = { ...current, items }
      push(context, { kind: 'bookmarks-updated', bookmarks: context.state.mossBot.bookmarks })
      return { item, bookmarks: context.state.mossBot.bookmarks, created }
    }),
  )

  register(
    Ipc.mossBotBookmarkRemove,
    gated((payload, context) => {
      const { id } = schemas.mossBotBookmarkRemove.parse(payload)
      const current = context.state.mossBot.bookmarks
      const before = current.items.length
      const items = current.items.filter((it) => it.id !== id)
      context.state.mossBot.bookmarks = { ...current, items }
      if (items.length !== before) push(context, { kind: 'bookmarks-updated', bookmarks: context.state.mossBot.bookmarks })
      return { removed: items.length !== before, bookmarks: context.state.mossBot.bookmarks }
    }),
  )

  register(
    Ipc.mossBotApprovals,
    gated((_, { state }) => state.agents.approvals.filter((item) => item.source === 'moss-bot')),
  )

  register(
    Ipc.mossBotResolveApproval,
    gated((payload, { state, emit }) => {
      const { id } = (payload ?? {}) as { id: string }
      const before = state.agents.approvals.length
      state.agents.approvals = state.agents.approvals.filter((item) => !(item.id === id && item.source === 'moss-bot'))
      emit(Events.capabilityApproval, { pending: state.agents.approvals })
      return state.agents.approvals.length < before
    }),
  )

  register(
    Ipc.mossBotEventsSince,
    gated((payload, { state }) => {
      const { seq } = (payload ?? {}) as { seq: number }
      return {
        streamId: state.mossBot.streamId,
        seq: state.mossBot.seq,
        events: state.mossBot.events.filter((e) => e.seq > seq),
        resyncRequired: false,
      }
    }),
  )

  const ensureMockManifest = (
    context: MockContext,
    projectId: string,
    title = '主画板',
    preset?: 'paint' | 'manga' | 'lab' | 'full' | 'custom',
    packs?: readonly MossBotToolPackId[],
  ): MossBotProjectManifest => {
    const existing = context.state.mossBot.projectManifests[projectId]
    if (existing) return existing
    const resolvedPacks = packs
      ? normalizeToolPacks(packs)
      : preset && preset !== 'custom'
        ? normalizeToolPacks(TOOL_PACK_PRESETS[preset].packs)
        : [...ALL_TOOL_PACK_IDS]
    const primaryBoardId = `proj-${projectId}`
    const manifest: MossBotProjectManifest = {
      schemaVersion: 1,
      projectId,
      status: 'active',
      createdAt: FIXTURE_NOW,
      updatedAt: FIXTURE_NOW,
      toolPacks: {
        preset: inferToolPackPreset(resolvedPacks),
        locked: resolvedPacks,
        pending: { add: [], remove: [] },
        revision: 1,
        boundRevision: 1,
        history: [],
      },
      boards: [{ id: primaryBoardId, title, kind: 'primary', createdAt: FIXTURE_NOW }],
      primaryBoardId,
      activeBoardId: primaryBoardId,
      session: { threadId: `thp-${projectId.slice(0, 12)}`, ompSessionId: `sess-${projectId}` },
      memory: { l2: `memory/projects/${projectId}` },
    }
    context.state.mossBot.projectManifests[projectId] = manifest
    if (!context.state.mossBot.threads.some((t) => t.id === manifest.session.threadId)) {
      const thread: MossBotThread = {
        id: manifest.session.threadId,
        title,
        role: 'concierge',
        studioProjectId: projectId,
        status: 'idle',
        sessionId: manifest.session.ompSessionId,
        createdAt: FIXTURE_NOW,
        updatedAt: FIXTURE_NOW,
      }
      context.state.mossBot.threads = [...context.state.mossBot.threads, thread]
      context.state.mossBot.messages[thread.id] = []
    }
    return manifest
  }

  register(
    Ipc.mossBotProjectGet,
    gated((payload, context) => {
      const { projectId, title } = schemas.mossBotProjectGet.parse(payload)
      const manifest = ensureMockManifest(context, projectId, title)
      const thread = context.state.mossBot.threads.find((t) => t.id === manifest.session.threadId)!
      return { manifest, thread }
    }),
  )

  register(
    Ipc.mossBotProjectInit,
    gated((payload, context) => {
      const { projectId, title, preset, packs } = schemas.mossBotProjectInit.parse(payload)
      const manifest = ensureMockManifest(context, projectId, title, preset, packs)
      const thread = context.state.mossBot.threads.find((t) => t.id === manifest.session.threadId)!
      push(context, { kind: 'project-updated', manifest })
      return { manifest, thread }
    }),
  )

  register(
    Ipc.mossBotProjectPacksSet,
    gated((payload, context) => {
      const { projectId, preset, packs, title } = schemas.mossBotProjectPacksSet.parse(payload)
      const current = ensureMockManifest(context, projectId, title)
      const target = normalizeToolPacks(
        packs ?? (preset && preset !== 'custom' ? TOOL_PACK_PRESETS[preset].packs : current.toolPacks.locked),
      )
      const lockedSet = new Set(current.toolPacks.locked)
      const targetSet = new Set(target)
      const add = target.filter((id) => id !== 'core' && !lockedSet.has(id))
      const remove = [...lockedSet].filter((id) => id !== 'core' && !targetSet.has(id))
      const rev = current.toolPacks.revision + 1
      const manifest: MossBotProjectManifest = {
        ...current,
        updatedAt: FIXTURE_NOW,
        toolPacks: {
          ...current.toolPacks,
          preset: inferToolPackPreset(target),
          pending: { add, remove },
          revision: rev,
          history: [...current.toolPacks.history, { rev, at: FIXTURE_NOW, add, remove, folded: add.length === 0 && remove.length === 0 }],
        },
      }
      context.state.mossBot.projectManifests[projectId] = manifest
      push(context, { kind: 'project-updated', manifest })
      return { manifest }
    }),
  )

  register(
    Ipc.mossBotProjectFoldNow,
    gated((payload, context) => {
      const { projectId } = schemas.mossBotProjectFoldNow.parse(payload)
      const current = ensureMockManifest(context, projectId)
      const effective = resolveEffectiveToolPacks({
        locked: current.toolPacks.locked,
        pendingAdd: current.toolPacks.pending.add,
        pendingRemove: current.toolPacks.pending.remove,
      })
      const manifest: MossBotProjectManifest = {
        ...current,
        updatedAt: FIXTURE_NOW,
        toolPacks: {
          ...current.toolPacks,
          preset: inferToolPackPreset(effective),
          locked: effective,
          pending: { add: [], remove: [] },
          boundRevision: current.toolPacks.revision,
          history: current.toolPacks.history.map((h) => ({ ...h, folded: true })),
        },
        session: { ...current.session, lastFoldAt: FIXTURE_NOW },
      }
      context.state.mossBot.projectManifests[projectId] = manifest
      push(context, { kind: 'project-updated', manifest })
      return { manifest }
    }),
  )

  register(
    Ipc.mossBotProjectBoardAdd,
    gated((payload, context) => {
      const { projectId, title, projectTitle } = schemas.mossBotProjectBoardAdd.parse(payload)
      const current = ensureMockManifest(context, projectId, projectTitle)
      const id = `pb-${current.boards.length + 1}`
      const board: MossBotBoard = {
        schemaVersion: 1,
        id,
        title,
        revision: 1,
        cards: [],
        links: [],
        createdAt: FIXTURE_NOW,
        updatedAt: FIXTURE_NOW,
      }
      context.state.mossBot.boards = [...context.state.mossBot.boards, board]
      context.state.mossBot.activeBoardId = id
      const manifest: MossBotProjectManifest = {
        ...current,
        boards: [...current.boards, { id, title, kind: 'sheet', createdAt: FIXTURE_NOW }],
        activeBoardId: id,
        updatedAt: FIXTURE_NOW,
      }
      context.state.mossBot.projectManifests[projectId] = manifest
      const summaries = context.state.mossBot.boards.map((b) => ({
        id: b.id,
        title: b.title,
        cardCount: b.cards.length,
        updatedAt: b.updatedAt,
      }))
      push(context, { kind: 'project-updated', manifest })
      push(context, { kind: 'board-updated', board, boards: summaries, switchActive: true })
      return { manifest, board, boards: summaries }
    }),
  )

  register(
    Ipc.mossBotProjectBoardSelect,
    gated((payload, context) => {
      const { projectId, boardId } = schemas.mossBotProjectBoardSelect.parse(payload)
      const current = ensureMockManifest(context, projectId)
      const manifest: MossBotProjectManifest = { ...current, activeBoardId: boardId, updatedAt: FIXTURE_NOW }
      context.state.mossBot.projectManifests[projectId] = manifest
      let board = context.state.mossBot.boards.find((b) => b.id === boardId)
      if (!board) {
        board = {
          schemaVersion: 1,
          id: boardId,
          title: current.boards.find((b) => b.id === boardId)?.title ?? '画板',
          revision: 1,
          cards: [],
          links: [],
          createdAt: FIXTURE_NOW,
          updatedAt: FIXTURE_NOW,
        }
        context.state.mossBot.boards = [...context.state.mossBot.boards, board]
      }
      context.state.mossBot.activeBoardId = boardId
      const summaries = context.state.mossBot.boards.map((b) => ({
        id: b.id,
        title: b.title,
        cardCount: b.cards.length,
        updatedAt: b.updatedAt,
      }))
      push(context, { kind: 'project-updated', manifest })
      push(context, { kind: 'board-updated', board, boards: summaries, switchActive: true })
      return { manifest, board, boards: summaries }
    }),
  )
}
