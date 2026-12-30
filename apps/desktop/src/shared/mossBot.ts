/** Shared contracts for Moss Bot standalone mode (ADR-0018). */
import type { MossBotToolPackId, MossBotToolPackPreset } from './mossBotToolPacks'

export type MossBotStickyKind = 'note' | 'prompt' | 'image' | 'checklist' | 'task' | 'custom'

/**
 * Execution permission posture enforced in the main process for Moss Bot:
 * - `readonly`: read-only analysis; blocks all writes on Studio, apps, and Moss Bot's board/skills.
 * - `plan`: organize sticky notes freely while Studio/app writes return dry-run proposals (`mode: 'advanced'`).
 * - `confirm`: reads auto-run; every mutating action requires approval via the Moss Bot approval dock.
 * - `auto`: standard autonomous execution; `policyFloor: 'approval'` and destructive actions still require approval.
 */
export type MossBotPermissionMode = 'readonly' | 'plan' | 'confirm' | 'auto'
export type MossBotAgentMode = 'standard' | 'chat' | 'omp'
export type MossBotConversationScope = { type: 'global' } | { type: 'project'; projectId: string }

export type MossBotThinkingLevel = 'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'auto'

export interface MossBotSessionStats {
  threadId: string
  sessionId?: string
  thinkingLevel: MossBotThinkingLevel
  effectiveThinkingLevel?: string
  userMessages: number
  assistantMessages: number
  toolCalls: number
  tokens: {
    input: number
    output: number
    reasoning: number
    cacheRead: number
    cacheWrite: number
    total: number
  }
  cacheHitRate: number | null
  cost: number
  contextUsage?: {
    tokens: number
    contextWindow: number
    percent: number
  }
  modelId?: string
  ompVersion?: string | null
  updatedAt: string
}

export type MossBotSkillSource = 'moss-studio' | 'moss-bot' | 'custom' | 'distilled'

export interface MossBotSkill {
  slug: string
  name: string
  description: string
  content: string
  enabled: boolean
  builtin: boolean
  source: MossBotSkillSource
  /** Memory provenance keys when `source === 'distilled'` (e.g. `profile`, `topic:neon-harbor`, `lesson:<id>`). */
  derivedFrom?: string[]
  /** Concise evidence note explaining why this draft skill was distilled from memory. */
  evidenceSummary?: string
  updatedAt: string
}

/** Tonal surface tokens allowed by audit.browser.js; never raw hex colors. */
export type MossBotStickyTone = 'surface' | 'accent' | 'ok' | 'warn' | 'danger'

export interface MossBotChecklistItem {
  id: string
  text: string
  done: boolean
}

export type MossBotStickyFieldType = 'text' | 'textarea' | 'tags' | 'checklist'

export interface MossBotStickyField {
  id: string
  label: string
  value: string
  multiline?: boolean
  fieldType?: MossBotStickyFieldType
}

export interface MossBotStickyTemplateField {
  label: string
  placeholder?: string
  multiline?: boolean
  fieldType?: MossBotStickyFieldType
}

export type MossBotStickyTemplateCategory = 'studio' | 'bot' | 'custom'
export type MossBotManagementPanel = 'library' | 'memory' | 'skills' | 'templates' | 'console'
export type MossBotFeatureFlag = 'externalImageEditEnabled' | 'gbcEnabled' | 'trainingEnabled' | 'remoteHostsEnabled'

export type MossBotBookmarkBuiltinId = 'library' | 'host' | 'model' | 'memory' | 'skills' | 'templates' | 'console'
export type MossBotBookmarkKind = 'reminder' | 'status' | 'note' | 'pinned-sticky'
export type MossBotBookmarkSource = 'bot' | 'user'

export const DEFAULT_VISIBLE_BOOKMARK_BUILTINS: readonly MossBotBookmarkBuiltinId[] = [
  'library',
  'host',
  'memory',
  'skills',
  'templates',
  'console',
]

export const MAX_BOOKMARK_ITEMS = 16
export const MAX_BOT_BOOKMARK_ITEMS = 8

export interface MossBotBookmarkItem {
  id: string
  kind: MossBotBookmarkKind
  title: string
  detail: string
  tone: MossBotStickyTone
  source: MossBotBookmarkSource
  dueHint?: string
  stickyId?: string
  boardId?: string
  createdAt: string
  updatedAt: string
}

export interface MossBotBookmarksState {
  visibleBuiltins: MossBotBookmarkBuiltinId[]
  items: MossBotBookmarkItem[]
}

export interface MossBotStickyTemplate {
  id: string
  name: string
  badge: string
  tone: MossBotStickyTone
  description?: string
  icon?: string
  category?: MossBotStickyTemplateCategory
  /** Immutable capability pack or app surface represented by a built-in sticky kind. */
  featureId?: string
  /** Optional feature flag gating the backing MossStudio feature. */
  featureFlag?: MossBotFeatureFlag
  /** When true, hidden from the dock quick-create picker (still usable & editable in manager). */
  hidden?: boolean
  /** True when a built-in sticky kind currently carries a persisted user presentation override. */
  hasOverride?: boolean
  fields: MossBotStickyTemplateField[]
  defaultBody?: string
  builtin?: boolean
}

export interface MossBotStickyCard {
  id: string
  kind: MossBotStickyKind
  title: string
  /** Concise preview text shown while the sticky card is collapsed. */
  summary: string
  /** Full editable body shown when expanded (Markdown, notes, or full prompt). */
  body: string
  tone: MossBotStickyTone
  x: number
  y: number
  w: number
  h: number
  expanded: boolean
  pinned?: boolean
  /** Controlled local picture path (gallery, project asset, or moss-bot asset). */
  imagePath?: string
  /** Optional link to a Studio project or canvas for one-click jump or generation. */
  studioProjectId?: string
  studioCanvasId?: string
  /** Optional negative prompt or generation hints for `prompt` cards. */
  negativePrompt?: string
  sizeHint?: string
  checklist?: MossBotChecklistItem[]
  /** Custom type badge shown on the card tag (e.g. 角色卡、分镜、色板). */
  badge?: string
  /** Structured key/value fields for custom or template-driven sticky cards. */
  fields?: MossBotStickyField[]
  /** Source template id when created from a reusable sticky template. */
  templateId?: string
  /** Worker thread id for `task` cards. */
  threadId?: string
  taskStatus?: 'idle' | 'running' | 'done' | 'error'
  createdAt: string
  updatedAt: string
}

export interface MossBotStickyLink {
  id: string
  fromId: string
  toId: string
  label?: string
}

export interface MossBotBoard {
  schemaVersion: 1
  id: string
  title: string
  revision: number
  cards: MossBotStickyCard[]
  links: MossBotStickyLink[]
  createdAt: string
  updatedAt: string
}

export interface MossBotBoardSummary {
  id: string
  title: string
  cardCount: number
  updatedAt: string
}

export interface MossBotToolStep {
  id: string
  name: string
  label: string
  status: 'running' | 'ok' | 'error'
  summary?: string
  startedAt: string
  durationMs?: number
}

export interface MossBotAttachment {
  path: string
  name: string
  width?: number
  height?: number
}

export interface MossBotCardRef {
  kind: 'sticky' | 'worker' | 'studio'
  id: string
  title: string
  subtitle?: string
  status?: 'running' | 'done' | 'error'
}

export type MossBotContextRefKind = 'canvas' | 'sticky' | 'bookmark'

export interface MossBotContextRef {
  id: string
  kind: MossBotContextRefKind
  targetId: string
  title: string
  subtitle?: string
  preview: string
  payload: string
}

export interface MossBotMessage {
  id: string
  threadId: string
  role: 'user' | 'assistant' | 'system'
  text: string
  createdAt: string
  attachments?: MossBotAttachment[]
  contextRefs?: MossBotContextRef[]
  tools?: MossBotToolStep[]
  refs?: MossBotCardRef[]
  durationMs?: number
  error?: boolean
}

export interface MossBotThread {
  id: string
  title: string
  role: 'concierge' | 'worker' | 'maintenance'
  /** Bound Studio project ID for per-project concierge threads (`thp-*`). */
  studioProjectId?: string
  /** Explicit resource scope for concierge conversations. Legacy project threads are migrated from studioProjectId. */
  scope?: MossBotConversationScope
  /** Optional project-scoped provider override; omitted means inherit the global Moss Bot provider. */
  providerId?: string
  /** Worker topic key chosen by the concierge (scoped under `studioProjectId` when present). */
  projectKey?: string
  status: 'idle' | 'running' | 'error'
  sessionId: string
  createdAt: string
  updatedAt: string
  lastError?: string
}

export interface MossBotProjectBoardEntry {
  id: string
  title: string
  kind: 'primary' | 'sheet'
  createdAt: string
}

export interface MossBotProjectToolPackHistoryEntry {
  rev: number
  at: string
  add: MossBotToolPackId[]
  remove: MossBotToolPackId[]
  folded?: boolean
}

export interface MossBotProjectManifest {
  schemaVersion: 1
  projectId: string
  status: 'active' | 'orphaned'
  createdAt: string
  updatedAt: string
  toolPacks: {
    preset: MossBotToolPackPreset
    locked: MossBotToolPackId[]
    pending: {
      add: MossBotToolPackId[]
      remove: MossBotToolPackId[]
    }
    revision: number
    boundRevision: number
    history: MossBotProjectToolPackHistoryEntry[]
  }
  boards: MossBotProjectBoardEntry[]
  primaryBoardId: string
  activeBoardId: string
  session: {
    threadId: string
    ompSessionId: string
    headHash?: string
    lastFoldAt?: string
  }
  memory: {
    l2: string
  }
}

export type MossBotMemoryScope = 'global' | 'project'
export type MossBotMemoryLessonStatus = 'active' | 'promoted' | 'archived'

export interface MossBotMemoryTopic {
  slug: string
  title: string
  content: string
  scope?: MossBotMemoryScope
  projectId?: string
  updatedAt: string
}

export interface MossBotMemoryLesson {
  id: string
  summary: string
  context?: string
  scope?: MossBotMemoryScope
  projectId?: string
  tags?: string[]
  status?: MossBotMemoryLessonStatus
  hitCount?: number
  createdAt: string
}

export interface MossBotMemoryOverview {
  profile: string
  topics: MossBotMemoryTopic[]
  lessons?: MossBotMemoryLesson[]
  activeProjectId?: string
  projectSummary?: string
  projectTopics?: MossBotMemoryTopic[]
  projectLessons?: MossBotMemoryLesson[]
  consolidationHint?: boolean
}

export type MossBotOmpSource = 'custom' | 'managed' | 'bundled' | 'system'

export interface MossBotOmpInstallState {
  phase: 'idle' | 'downloading' | 'verifying' | 'done' | 'error'
  version?: string
  bytes: number
  totalBytes: number
  percent: number
  path?: string
  error?: string
}

export interface MossBotRuntimeInfo {
  ompFound: boolean
  ompPath: string | null
  ompVersion: string | null
  ompSource?: MossBotOmpSource | null
  providerId: string | null
  providerName: string | null
  model: string | null
  followsMainModel: boolean
  activeToolCount: number
  runningThreads: number
  error?: string
}

export interface MossBotState {
  streamId: string
  seq: number
  runtime: MossBotRuntimeInfo
  agentMode: MossBotAgentMode
  permissionMode: MossBotPermissionMode
  thinkingLevel?: MossBotThinkingLevel
  stats?: Record<string, MossBotSessionStats>
  /** Ephemeral session-scoped toggle enabling the isolated Maintenance Mode OMP process (never persisted). */
  selfEditEnabled: boolean
  maintenanceStatus?: 'off' | 'starting' | 'active' | 'stopping'
  activeThreadId: string
  threads: MossBotThread[]
  messages: Record<string, MossBotMessage[]>
  activeBoardId: string
  boards: MossBotBoardSummary[]
  board: MossBotBoard
  projectManifest?: MossBotProjectManifest | null
  templates: MossBotStickyTemplate[]
  skills: MossBotSkill[]
  memory: MossBotMemoryOverview
  bookmarks?: MossBotBookmarksState
}

export interface MossBotConversationSnapshot {
  activeThreadId: string
  agentMode: MossBotAgentMode
  threads: MossBotThread[]
}

export type MossBotEventPayload =
  | { kind: 'message-start'; threadId: string; message: MossBotMessage }
  | { kind: 'message-delta'; threadId: string; messageId: string; delta: string }
  | { kind: 'tool-step'; threadId: string; messageId: string; step: MossBotToolStep }
  | { kind: 'message-done'; threadId: string; message: MossBotMessage }
  | { kind: 'thread-updated'; thread: MossBotThread }
  | { kind: 'board-updated'; board: MossBotBoard; boards: MossBotBoardSummary[]; switchActive?: boolean }
  | { kind: 'project-updated'; manifest: MossBotProjectManifest }
  | { kind: 'templates-updated'; templates: MossBotStickyTemplate[] }
  | { kind: 'skills-updated'; skills: MossBotSkill[] }
  | { kind: 'permission-updated'; permissionMode: MossBotPermissionMode }
  | { kind: 'agent-mode-updated'; agentMode: MossBotAgentMode }
  | { kind: 'thinking-updated'; thinkingLevel: MossBotThinkingLevel }
  | { kind: 'stats-updated'; stats: MossBotSessionStats }
  | { kind: 'self-edit-updated'; selfEditEnabled: boolean; maintenanceStatus?: 'off' | 'starting' | 'active' | 'stopping' }
  | { kind: 'memory-updated'; memory: MossBotMemoryOverview }
  | {
      kind: 'memory-invalidated'
      source?: 'moss-bot' | 'external-agent' | 'ipc' | 'assistant' | 'system'
      sessionRef?: string
      scope: MossBotMemoryScope
      projectId?: string
      entity: 'profile' | 'summary' | 'topic' | 'lesson' | 'hits'
      entityId?: string
      change: 'add' | 'update' | 'delete' | 'hits'
      revisionKey: string
      mutationId: string
    }
  | { kind: 'bookmarks-updated'; bookmarks: MossBotBookmarksState }
  | { kind: 'runtime-updated'; runtime: MossBotRuntimeInfo }
  | { kind: 'omp-install-progress'; state: MossBotOmpInstallState }
  | { kind: 'error'; threadId?: string; message: string }

/** Monotonic event envelope compatible with future remote WS `last_seq` replay. */
export interface MossBotEventEnvelope {
  streamId: string
  seq: number
  timestamp: string
  payload: MossBotEventPayload
}

export interface MossBotSendInput {
  threadId?: string
  message: string
  attachments?: string[]
  referenceImages?: Array<{ mime: 'image/png' | 'image/jpeg' | 'image/webp'; dataUrl: string }>
  contextRefs?: MossBotContextRef[]
  /** When true on a running thread, steer the active turn instead of queuing. */
  steer?: boolean
}
