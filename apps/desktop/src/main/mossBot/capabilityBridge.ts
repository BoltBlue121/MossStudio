import { createHash } from 'node:crypto'
import { nativeTheme } from 'electron'
import { z } from 'zod'
import type { AiToolCall, AiToolResult } from '@shared/ai'
import {
  ALL_CAPABILITY_PACKS,
  isMutatingEffects,
  projectCapabilities,
  type ActionDescriptor,
  type CapabilityId,
} from '@shared/capabilities'
import {
  EXCLUDED_CAPABILITY_PACKS,
  NATIVE_TOOL_TO_PACK,
  expandDisabledToolPacks,
  normalizeToolPacks,
  resolveActionToolPack,
  resolveEffectiveToolPacks,
  type MossBotToolPackId,
} from '@shared/mossBotToolPacks'
import { Events } from '@shared/channels'
import type {
  MossBotAgentMode,
  MossBotConversationScope,
  MossBotBoard,
  MossBotBoardSummary,
  MossBotBookmarksState,
  MossBotMemoryOverview,
  MossBotPermissionMode,
  MossBotSkill,
  MossBotStickyCard,
  MossBotStickyTemplate,
} from '@shared/mossBot'
import { schemas } from '@shared/schemas'
import type { DownloadTask, Settings, TrainingHost } from '@shared/types'
import { capabilityApprovalQueue } from '../agentHub'
import type { MainCapabilityDispatcher } from '../capabilities/dispatcher'
import { codedError } from '../lib/codedError'
import { emit } from '../lib/events'
import { invalidateRemoteHello, remoteEngineHello } from '../services/remoteEngine'
import { remoteEngineInfo } from '../services/engines'
import { getCatalog, invalidateCatalog } from '../services/models'
import { listRemoteDownloads, refreshRemoteDownloads } from '../services/remoteDownloads'
import { installRemoteEngine } from '../services/remoteEngineInstall'
import { prepareRemoteDefaultModel, prepareRemoteModel, scanRemoteModels } from '../services/remoteModels'
import { getSettings, updateSettings } from '../services/settings'
import { getTrainingHost, saveTrainingHost } from '../services/trainingHosts'
import { listBookmarks, removeBookmark, sanitizeBookmarkText, upsertBookmark } from './bookmarkStore'
import { deleteStickyCard, listBoards, toggleStickyLink, upsertStickyCard } from './boardStore'
import {
  appendMemoryLesson,
  appendMemoryProfileNote,
  forgetMemoryLesson,
  forgetMemoryTopic,
  getMemoryOverview,
  recallMemory,
  saveMemoryProfile,
  saveMemoryTopic,
  tryParseProjectIdFromBoardId,
  updateMemoryLesson,
  zoomMemory,
} from './memoryStore'
import type { OmpHostToolDef } from './ompRpcClient'
import {
  buildSkillDirectoryPrompt,
  deleteMossBotSkill,
  listMossBotSkills,
  readMossBotSkill,
  saveDistilledSkill,
  saveMossBotSkill,
  toggleMossBotSkill,
} from './skillStore'
import { deleteStickyTemplate, listStickyTemplates, saveStickyTemplate } from './templateStore'

const EXCLUDED_PACKS: readonly CapabilityId[] = EXCLUDED_CAPABILITY_PACKS
export const MAINTENANCE_PACKS: readonly CapabilityId[] = ['system.runtime', 'models.catalog', 'remote.hosts']
const MAINTENANCE_PACK_SET = new Set<string>(MAINTENANCE_PACKS)
const ALL_FEATURE_FLAGS_ENABLED: Readonly<Record<string, boolean>> = {
  externalImageEditEnabled: true,
  gbcEnabled: true,
  trainingEnabled: true,
  remoteHostsEnabled: true,
}

export const SELF_EDIT_TOOL_NAMES = new Set<string>([
  'moss_bot_memory_update_profile',
  'moss_bot_memory_forget',
  'moss_bot_memory_update_lesson',
  'moss_bot_skill_manage',
  'moss_bot_template_delete',
])

export const OPS_SHARED_TOOL_NAMES = new Set<string>([
  'moss_bot_studio_settings_read',
  'moss_bot_studio_settings_update',
  'moss_bot_remote_host_save',
  'moss_bot_remote_engine_install',
  'moss_bot_remote_model_prepare',
])

const WORKER_ALLOWED_OPS_READ_NAMES = new Set<string>(['moss_bot_remote_models_scan'])

export const DEDUP_READ_TOOLS = new Set<string>([
  'models__catalog__get',
  'models__catalog__installed',
  'moss_bot_remote_models_scan',
  'moss_bot_studio_settings_read',
  'moss_bot_skill_list',
  'moss_bot_skill_read',
  'moss_bot_memory_list',
  'moss_bot_memory_recall',
  'moss_bot_memory_zoom',
  'remote__hosts__list',
  'remote__hosts__status',
  'remote__hosts__models_list',
  'remote__hosts__loras_list',
  'studio__board__read_context',
  'system__context__get',
  'system__jobs__list',
])

const UNATTENDED_NATIVE_WRITES = new Set(['moss_pack_invoke', 'moss_bot_sticky_upsert', 'moss_bot_sticky_delete', 'moss_bot_sticky_link'])

const READ_ONLY_NATIVE_TOOLS = new Set<string>([
  'moss_bot_board_inspect',
  'moss_bot_bookmark_list',
  'moss_bot_template_list',
  'moss_bot_memory_list',
  'moss_bot_memory_recall',
  'moss_bot_memory_zoom',
  'moss_bot_skill_list',
  'moss_bot_skill_read',
  'moss_bot_studio_settings_read',
  'moss_bot_remote_models_scan',
  'moss_bot_delegate_status',
  'moss_pack_describe',
])

const DEDUP_HINT =
  '本轮已用相同参数查询过此工具，请勿重复扫描。如未找到用户提到的模型/LoRA/角色，请立即停止检索，用简短中文向用户说明现状并给出 2–3 个清晰选项。'

function canonicalizeForKey(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeForKey)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key]
      if (entry !== undefined) out[key] = canonicalizeForKey(entry)
    }
    return out
  }
  return value
}

/**
 * Per-turn duplicate read-tool guard. Tracks normalized `(toolName, args)` pairs
 * for the active turn id and resets automatically on a new turn or after any mutation.
 */
export function createTurnReadDedup(getTurnId?: () => string | null): {
  checkRead: (toolName: string, args: Record<string, unknown>) => { blocked: boolean; rollback: () => void }
  invalidate: (expectedTurnId?: string | null) => void
} {
  let activeTurnId: string | null = null
  let epoch = 0
  const seen = new Set<string>()

  const syncTurn = (): string | null => {
    const turnId = getTurnId?.() ?? null
    if (!turnId) {
      activeTurnId = null
      if (seen.size) {
        seen.clear()
        epoch += 1
      }
      return null
    }
    if (turnId !== activeTurnId) {
      activeTurnId = turnId
      seen.clear()
      epoch += 1
    }
    return turnId
  }

  return {
    checkRead(toolName, args) {
      const turnId = syncTurn()
      if (!turnId || !DEDUP_READ_TOOLS.has(toolName)) return { blocked: false, rollback: () => undefined }
      const key = `${toolName}:${JSON.stringify(canonicalizeForKey(args))}`
      if (seen.has(key)) return { blocked: true, rollback: () => undefined }
      const capturedEpoch = epoch
      seen.add(key)
      return {
        blocked: false,
        rollback: () => {
          if (epoch === capturedEpoch) seen.delete(key)
        },
      }
    },
    invalidate(expectedTurnId) {
      const current = syncTurn()
      if (expectedTurnId !== undefined && current !== expectedTurnId) return
      if (seen.size) {
        seen.clear()
        epoch += 1
      }
    },
  }
}

const CREATIVE_ONLY_NATIVE_NAMES = new Set<string>([
  'moss_bot_board_inspect',
  'moss_bot_sticky_upsert',
  'moss_bot_sticky_delete',
  'moss_bot_sticky_link',
  'moss_bot_delegate_task',
  'moss_bot_delegate_status',
])

/** Exact 10 non-secret MossStudio settings allowlisted for Maintenance Mode (ZERO API keys/tokens/passwords). */
export const maintenanceSettingsUpdateSchema = z
  .object({
    remoteHostsEnabled: z.boolean().optional(),
    workerHostsEnabled: z.boolean().optional(),
    gbcEnabled: z.boolean().optional(),
    trainingEnabled: z.boolean().optional(),
    externalImageEditEnabled: z.boolean().optional(),
    lanWebEnabled: z.boolean().optional(),
    theme: z.enum(['system', 'light', 'dark']).optional(),
    uiAnimation: z.enum(['system', 'on', 'off']).optional(),
    networkMode: z.enum(['auto', 'direct', 'mirror']).optional(),
    modelDownloadConcurrency: z.number().int().min(1).max(16).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: '请至少指定一项要修改的非敏感配置' })

const SAFE_SSH_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,252}$/
const SAFE_SSH_USER_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/
const SAFE_RELEASE_TAG_RE = /^[A-Za-z0-9._-]{1,120}$/
const SAFE_HF_REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/

export const remoteEngineInstallToolSchema = z
  .object({
    hostId: z.string().trim().min(1).max(80),
    channel: z.enum(['stable', 'dev']).optional(),
    flavour: z.enum(['cu12', 'cu13']).optional(),
    variant: z.enum(['system-cuda', 'bundled']).optional(),
    architecture: z.enum(['auto', 'standard', 'sm70']).optional(),
    releaseTag: z.string().trim().regex(SAFE_RELEASE_TAG_RE, 'releaseTag 格式无效').optional(),
  })
  .strict()

const remoteModelsScanToolSchema = z.object({ hostId: z.string().trim().min(1).max(80) }).strict()

export const remoteModelPrepareToolSchema = z
  .object({
    hostId: z.string().trim().min(1).max(80),
    modelId: z.string().trim().min(1).max(200).optional(),
    bundleId: z.string().trim().min(1).max(200).optional(),
    repo: z.string().trim().regex(SAFE_HF_REPO_RE, 'repo 格式应为 owner/name').optional(),
  })
  .strict()
  .refine((v) => Number(Boolean(v.modelId)) + Number(Boolean(v.bundleId)) + Number(Boolean(v.repo)) <= 1, {
    message: 'modelId、bundleId 与 repo 最多同时指定一项',
  })

function snapshotHostBinding(host: TrainingHost): string {
  return JSON.stringify({
    host: host.host,
    port: host.port,
    user: host.user,
    authMethod: host.authMethod,
    identityFile: host.identityFile ?? '',
    remoteBackend: host.remoteBackend ?? '',
    engineRoot: host.engineRoot ?? '',
    modelsRoot: host.modelsRoot ?? '',
    trainerRoot: host.trainerRoot ?? '',
  })
}

function summarizeRemoteDownloadTask(task: DownloadTask): Record<string, unknown> {
  return {
    id: task.id,
    targetId: task.targetId,
    label: task.label,
    state: task.state,
    filesDone: task.filesDone,
    filesTotal: task.filesTotal,
    bytes: task.bytes,
    totalBytes: task.totalBytes,
    speedBps: task.speedBps,
    ...(task.error ? { error: task.error } : {}),
    ...(task.connectionError ? { connectionError: task.connectionError } : {}),
  }
}

function isSafePathField(value?: string): boolean {
  if (value === undefined) return true
  if (value.startsWith('-')) return false
  if (/BEGIN\s+(?:[A-Z0-9 ]+\s+)?PRIVATE KEY/i.test(value)) return false
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return false
  }
  return true
}

/**
 * Strictly parse a user-pasted SSH command (e.g. `ssh -p 12345 root@a.pinggy.io`
 * or `root@host:port`) extracting ONLY `{ user, host, port }`.
 * Rejects `-i`, `-o`, or any other option flags so key paths/options cannot be smuggled through chat.
 */
export function parseSshConnectionInput(raw: string): { user: string; host: string; port?: number } {
  const trimmed = raw.trim()
  if (!trimmed) throw codedError('E_SSH_PARSE', 'SSH 连接指令不能为空')
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) throw codedError('E_SSH_PARSE', 'SSH 连接指令不能包含控制字符')
  }
  if (/[;&|`$<>\\]/.test(trimmed)) throw codedError('E_SSH_PARSE', 'SSH 连接指令包含非法字符')
  const parts = trimmed.split(/\s+/)
  let idx = 0
  if (parts[0]?.toLowerCase() === 'ssh') idx = 1
  let port: number | undefined
  let target: string | undefined
  while (idx < parts.length) {
    const tok = parts[idx]!
    if (tok === '-p') {
      const next = parts[idx + 1]
      if (!next || !/^\d{1,5}$/.test(next)) throw codedError('E_SSH_PARSE', 'SSH 端口必须是 1..65535 的整数')
      const n = Number(next)
      if (!Number.isInteger(n) || n < 1 || n > 65535) throw codedError('E_SSH_PARSE', 'SSH 端口必须在 1..65535 之间')
      if (port !== undefined && port !== n) throw codedError('E_SSH_PARSE', 'SSH 端口存在冲突')
      port = n
      idx += 2
      continue
    }
    if (/^-p\d{1,5}$/.test(tok)) {
      const n = Number(tok.slice(2))
      if (!Number.isInteger(n) || n < 1 || n > 65535) throw codedError('E_SSH_PARSE', 'SSH 端口必须在 1..65535 之间')
      if (port !== undefined && port !== n) throw codedError('E_SSH_PARSE', 'SSH 端口存在冲突')
      port = n
      idx += 1
      continue
    }
    if (tok.startsWith('-')) {
      throw codedError('E_SSH_PARSE', '为保护密钥与连接安全，请勿在对话中传入除 -p 外的 SSH 参数')
    }
    if (target !== undefined) throw codedError('E_SSH_PARSE', 'SSH 连接指令只能包含一个目标地址')
    target = tok
    idx += 1
  }
  if (!target) throw codedError('E_SSH_PARSE', 'SSH 连接指令缺少 user@host 目标')
  const at = target.indexOf('@')
  if (at <= 0 || at === target.length - 1 || target.indexOf('@', at + 1) >= 0) {
    throw codedError('E_SSH_PARSE', '目标格式应为 user@host 或 user@host:port')
  }
  const user = target.slice(0, at)
  const hostPort = target.slice(at + 1)
  let host = hostPort
  const colon = hostPort.lastIndexOf(':')
  if (colon > 0 && hostPort.indexOf(':') === colon) {
    const portStr = hostPort.slice(colon + 1)
    if (!/^\d{1,5}$/.test(portStr)) throw codedError('E_SSH_PARSE', 'SSH 端口无效')
    const n = Number(portStr)
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw codedError('E_SSH_PARSE', 'SSH 端口必须在 1..65535 之间')
    if (port !== undefined && port !== n) throw codedError('E_SSH_PARSE', 'SSH 端口存在冲突')
    port = n
    host = hostPort.slice(0, colon)
  }
  if (!SAFE_SSH_USER_RE.test(user)) throw codedError('E_SSH_PARSE', 'SSH 用户名无效')
  if (!SAFE_SSH_TOKEN_RE.test(host)) throw codedError('E_SSH_PARSE', '主机地址无效')
  return { user, host, ...(port !== undefined ? { port } : {}) }
}

/** Strict non-password SSH/Worker host onboarding schema for Maintenance Mode only. */
export const maintenanceRemoteHostSaveSchema = z
  .object({
    id: z
      .string()
      .regex(/^ssh-[a-z0-9-]{1,32}$/, '主机编号无效')
      .optional(),
    name: z
      .string()
      .refine((v) => isSafePathField(v), '主机名称无效（禁止包含控制字符或私钥内容）')
      .trim()
      .min(1)
      .max(80)
      .refine((v) => !v.startsWith('-'), '主机名称不能以 - 开头'),
    sshCommand: z.string().trim().min(1).max(512).optional(),
    host: z
      .string()
      .trim()
      .min(1)
      .max(253)
      .refine((v) => SAFE_SSH_TOKEN_RE.test(v), '主机地址无效或包含危险选项字符')
      .optional(),
    user: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .refine((v) => SAFE_SSH_USER_RE.test(v), 'SSH 用户名无效或包含危险字符')
      .optional(),
    port: z.number().int().min(1).max(65535).optional(),
    authMethod: z.literal('identityFile').default('identityFile'),
    identityFile: z
      .string()
      .trim()
      .max(1024)
      .refine((v) => isSafePathField(v), '私钥文件路径无效（禁止传入私钥正文）')
      .optional(),
    remoteBackend: z.enum(['moss-ssh', 'worker-daemon']).optional(),
    workerDiscoveryPath: z
      .string()
      .trim()
      .max(512)
      .refine((v) => isSafePathField(v), 'Worker 发现路径无效')
      .optional(),
    workerWorkflow: z
      .string()
      .trim()
      .max(256)
      .refine((v) => isSafePathField(v), 'workerWorkflow 无效')
      .optional(),
    trainerRoot: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .refine((v) => isSafePathField(v), 'trainerRoot 路径无效')
      .default('~/.mossstudio/trainer'),
    engineRoot: z
      .string()
      .trim()
      .max(512)
      .refine((v) => isSafePathField(v), 'engineRoot 路径无效')
      .optional(),
    outputRoot: z
      .string()
      .trim()
      .max(512)
      .refine((v) => isSafePathField(v), 'outputRoot 路径无效')
      .optional(),
    modelPath: z
      .string()
      .trim()
      .max(512)
      .refine((v) => isSafePathField(v), 'modelPath 路径无效')
      .optional(),
    instanceRoot: z
      .string()
      .trim()
      .max(512)
      .refine((v) => isSafePathField(v), 'instanceRoot 路径无效')
      .optional(),
    modelsRoot: z
      .string()
      .trim()
      .max(512)
      .refine((v) => isSafePathField(v), 'modelsRoot 路径无效')
      .optional(),
  })
  .strict()
  .refine((v) => Boolean(v.sshCommand) || Boolean(v.host && v.user), {
    message: '请提供 sshCommand（如 ssh -p 12345 root@host）或同时提供 host 与 user',
  })

export function readSafeMaintenanceSettings(settings: Partial<Settings> = getSettings()) {
  return {
    remoteHostsEnabled: settings.remoteHostsEnabled === true,
    workerHostsEnabled: settings.workerHostsEnabled === true,
    gbcEnabled: settings.gbcEnabled === true,
    trainingEnabled: settings.trainingEnabled === true,
    externalImageEditEnabled: settings.externalImageEditEnabled === true,
    lanWebEnabled: settings.lanWebEnabled === true,
    theme: settings.theme ?? 'system',
    uiAnimation: settings.uiAnimation ?? 'system',
    networkMode: settings.networkMode ?? 'auto',
    modelDownloadConcurrency: settings.modelDownloadConcurrency ?? 4,
  }
}

const FEATURE_FLAG_HINTS: Readonly<Record<string, { name: string; toggle: string }>> = {
  remoteHostsEnabled: { name: '远程主机（SSH 与 Worker 远程主机）', toggle: '设置 › 功能 › 远程主机（以及子开关「Worker 远程主机」）' },
  externalImageEditEnabled: { name: '外接重绘', toggle: '设置 › 功能 › 外接重绘' },
  gbcEnabled: { name: '看图拆区域（KohakuGBC）', toggle: '设置 › 功能 › 看图拆区域' },
  trainingEnabled: { name: 'LoRA 训练', toggle: '设置 › 功能 › 训练' },
}

const nativeStickyDeleteSchema = z.object({ cardId: z.string().trim().min(1).max(80) }).strict()
const nativeStickyLinkSchema = z
  .object({
    fromId: z.string().trim().min(1).max(80),
    toId: z.string().trim().min(1).max(80),
    label: z.string().max(80).optional(),
  })
  .strict()
const nativeMemoryRecallSchema = z
  .object({
    query: z.string().max(500),
    scope: z.enum(['global', 'project', 'all']).optional(),
    includeArchived: z.boolean().optional(),
  })
  .strict()
const nativeMemoryZoomSchema = z
  .object({
    target: z.enum(['tree', 'profile', 'summary', 'topic', 'lesson']),
    scope: z.enum(['global', 'project']).optional(),
    slug: z.string().max(120).optional(),
    id: z.string().max(40).optional(),
  })
  .strict()
const nativeBookmarkPinSchema = z
  .object({
    id: z
      .string()
      .regex(/^bmk-[a-z0-9-]{1,32}$/, '书签编号无效')
      .optional(),
    kind: z.enum(['reminder', 'status', 'note']).default('reminder'),
    title: z.string().trim().min(1).max(24),
    detail: z.string().max(1000).default(''),
    tone: z.enum(['surface', 'accent', 'ok', 'warn', 'danger']).default('accent'),
    dueHint: z.string().trim().max(16).optional(),
  })
  .strict()
const nativeBookmarkUnpinSchema = z
  .object({
    id: z.string().regex(/^bmk-[a-z0-9-]{1,32}$/, '书签编号无效'),
  })
  .strict()
const nativeMemoryRememberSchema = z
  .object({
    scope: z.enum(['profile', 'topic']),
    memoryScope: z.enum(['global', 'project']).optional(),
    title: z.string().max(120).optional(),
    slug: z.string().max(80).optional(),
    content: z.string().trim().min(1).max(20_000),
  })
  .strict()
const nativeWorkerDispatchSchema = z
  .object({
    projectKey: z.string().trim().min(1).max(64),
    title: z.string().trim().min(1).max(80),
    prompt: z.string().trim().min(1).max(20_000),
  })
  .strict()
const nativeWorkerStatusSchema = z.object({ threadId: z.string().max(80).optional() }).strict()
const nativeSkillReadSchema = z.object({ slug: z.string().trim().min(1).max(80) }).strict()
const nativeMemoryLessonSchema = z
  .object({
    summary: z.string().trim().min(1).max(600),
    context: z.string().max(600).optional(),
    scope: z.enum(['global', 'project']).optional(),
    tags: z.array(z.string().trim().min(1).max(32)).max(16).optional(),
  })
  .strict()
const nativeMemoryUpdateProfileSchema = z
  .object({
    text: z.string().max(20_000).optional(),
    clear: z.boolean().optional(),
  })
  .strict()
  .refine((value) => value.clear === true || (typeof value.text === 'string' && value.text.trim().length > 0), {
    message: '请提供非空创作画像内容，或明确设置 clear: true 以清空',
  })
const nativeMemoryForgetSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('topic'),
      slug: z.string().trim().min(1).max(120),
      scope: z.enum(['global', 'project']).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('lesson'),
      id: z.string().regex(/^les-[a-z0-9-]{1,32}$/, '经验编号无效'),
      scope: z.enum(['global', 'project']).optional(),
    })
    .strict(),
])
const nativeSkillManageSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('save'),
      slug: z.string().trim().min(1).max(80).optional(),
      name: z.string().trim().min(1).max(80),
      description: z.string().trim().min(1).max(240),
      content: z.string().trim().min(1).max(40_000),
    })
    .strict(),
  z.object({ action: z.literal('toggle'), slug: z.string().trim().min(1).max(80), enabled: z.boolean() }).strict(),
  z.object({ action: z.literal('delete'), slug: z.string().trim().min(1).max(80) }).strict(),
])

/** Encode dotted capability ids (`studio.cards.create`) into safe tool names (`studio__cards__create`). */
export function capabilityWireName(id: string): string {
  return id.replace(/\./g, '__')
}

export interface MossBotToolBridgeOptions {
  dispatcher: MainCapabilityDispatcher
  agentMode?: MossBotAgentMode
  unattended?: boolean
  threadId: string
  role: 'concierge' | 'worker' | 'maintenance'
  /** Stable board captured at turn/dispatch start so background mutations never land on the wrong board. */
  boardId?: string
  /** Optional fixed Studio project ID (prevents L2 memory scope drift inside project sessions). */
  studioProjectId?: string
  scope?: MossBotConversationScope
  /** Optional resolver mapping a board ID (incl. `pb-*` sheets) to its owning Studio project ID. */
  resolveProjectId?: (boardId?: string | null) => string | undefined
  /** Optional dynamic getter so active project board switches update L2 memory scope without restarting OMP. */
  getBoardId?: () => string | undefined
  /** Optional active turn identifier so duplicate read-tool scans are deduplicated strictly within one turn. */
  getTurnId?: () => string | null
  /** Optional locked tool packs exposed in this session's static head (defaults to all 5 packs). */
  packs?: readonly MossBotToolPackId[]
  /** Optional static or dynamic set of tool packs currently disabled at runtime (returns E_PACK_DISABLED). */
  disabledPacks?: readonly MossBotToolPackId[]
  getDisabledPacks?: () => ReadonlySet<MossBotToolPackId>
  /** Optional dynamic getter returning currently effective packs (locked + pending.add - pending.remove) for gateway tools. */
  getEffectivePacks?: () => ReadonlySet<MossBotToolPackId>
  /** Dynamic getter so tightening permission mode takes effect immediately on the next tool call. */
  getPermissionMode?: () => MossBotPermissionMode
  /** Dynamic getters for ephemeral session-scoped Edit Mode (never persisted or model-mutable). */
  getSelfEditEnabled?: () => boolean
  getSelfEditGeneration?: () => number
  requestApproval?: typeof capabilityApprovalQueue.requestApproval
  runInRenderer: (call: AiToolCall, mode: 'auto' | 'advanced', conversationId?: string) => Promise<AiToolResult>
  onBoardChanged: (board: MossBotBoard, boards: MossBotBoardSummary[]) => void
  onMemoryChanged: (memory: MossBotMemoryOverview) => void
  onTemplatesChanged?: (templates: MossBotStickyTemplate[]) => void
  onSkillsChanged?: (skills: MossBotSkill[]) => void
  onBookmarksChanged?: (bookmarks: MossBotBookmarksState) => void
  onStickyLinked?: (card: MossBotStickyCard) => void
  onMemoryRecalled?: (callId: string, titles: string[]) => void
  dispatchWorker?: (input: { projectKey: string; title: string; prompt: string }) => Promise<Record<string, unknown>>
  readWorkerStatus?: (threadId?: string) => Record<string, unknown>
}

export interface BuiltMossBotTools {
  tools: OmpHostToolDef[]
  policySignature: string
  capabilityCount: number
  capabilityDirectory: string
  skillDirectory: string
  packs: MossBotToolPackId[]
}

/** Canonical SHA-256 fingerprint of the prefix-cached OMP head (`systemPrompt` + sorted tool schemas). */
export function computeOmpHeadHash(systemPrompt: string, tools: readonly OmpHostToolDef[]): string {
  const sortedTools = [...tools]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
      loadMode: t.loadMode ?? 'essential',
    }))
  return createHash('sha256')
    .update(JSON.stringify({ systemPrompt, tools: sortedTools }))
    .digest('hex')
}

/**
 * Dynamic runtime policy digest injected into the conversation tail (`<policy_sync>`)
 * so switching permission modes, feature flags, or skills never busts the prefix cache.
 */
export function buildDynamicPolicyDigest(
  dispatcher: MainCapabilityDispatcher,
  settings: Partial<Settings> = getSettings(),
  permissionMode: MossBotPermissionMode = 'auto',
  selfEditEnabled = false,
): { text: string; signature: string } {
  const modeLabel: Record<MossBotPermissionMode, string> = {
    readonly: '只读规划（严禁写入/生图/改画板）',
    plan: '仅提方案（创作页修改仅返回 proposed 预览）',
    confirm: '逐步确认（所有改动弹确认卡）',
    auto: '标准自主（高风险操作仍需审批）',
  }
  const flagStates = (Object.keys(FEATURE_FLAG_HINTS) as Array<keyof typeof FEATURE_FLAG_HINTS>).map((flag) => {
    const on = Boolean((settings as Record<string, unknown>)[flag])
    const hint = FEATURE_FLAG_HINTS[flag]!
    return `- ${hint.name}：${on ? '已开启' : `已关闭（请在「${hint.toggle}」开启）`}`
  })
  const workerNote =
    settings.remoteHostsEnabled === true
      ? settings.workerHostsEnabled === true
        ? '- Worker 远程主机：已开启'
        : '- Worker 远程主机：已关闭（SSH 远程主机已开，Worker Daemon 子开关关闭）'
      : '- Worker 远程主机：已关闭'
  const enabledSkills = listMossBotSkills(dispatcher)
    .filter((s) => s.enabled)
    .sort((a, b) => a.slug.localeCompare(b.slug))
  const skillLines = enabledSkills.map((s) => `- \`${s.slug}\` · ${s.name}：${s.description}`)
  const skillContentSig = enabledSkills
    .map((s) => `${s.slug}@${s.updatedAt}:${createHash('sha256').update(s.content).digest('hex').slice(0, 8)}`)
    .join(',')
  const text = [
    `操作许可模式：${modeLabel[permissionMode]}`,
    `维护模式：${selfEditEnabled ? '已开启（独立维护进程）' : '未开启'}`,
    '功能开关状态：',
    ...flagStates,
    workerNote,
    ...(skillLines.length ? ['已启用技能（按需用 moss_bot_skill_read 加载）：', ...skillLines] : ['已启用技能：无']),
  ].join('\n')
  const signature = createHash('sha256').update(`${text}\n#sk:${skillContentSig}`).digest('hex').slice(0, 16)
  return { text, signature }
}

/**
 * Summarize every enabled MossStudio capability pack and every optional pack
 * currently switched off in `设置 › 功能`, so the model never confuses disabled
 * remote GPU Workers with Moss Bot's internal background sub-agents.
 */
export function buildCapabilityDirectory(dispatcher: MainCapabilityDispatcher, settings: Partial<Settings> = getSettings()): string {
  const projected = dispatcher.list({
    profile: 'atomic',
    source: 'moss-bot',
    excludePacks: EXCLUDED_PACKS,
  })
  const actionsByPack = new Map<string, string[]>()
  for (const action of projected.actions) {
    const list = actionsByPack.get(action.packId) ?? []
    list.push(capabilityWireName(action.id))
    actionsByPack.set(action.packId, list)
  }

  const enabledPackIds = new Set(actionsByPack.keys())
  const enabledLines = [...actionsByPack.entries()].map(([packId, names]) => {
    const title = dispatcher.registry.getPack(packId as CapabilityId)?.title ?? packId
    const preview = names.length <= 6 ? names.join(', ') : `${names.slice(0, 6).join(', ')} 等 ${names.length} 项`
    return `- ${title}（${packId}）：${preview}`
  })

  const disabledLines: string[] = []
  for (const pack of ALL_CAPABILITY_PACKS) {
    if (EXCLUDED_PACKS.includes(pack.id) || !pack.featureFlag) continue
    if (!enabledPackIds.has(pack.id)) {
      const hint = FEATURE_FLAG_HINTS[pack.featureFlag]
      disabledLines.push(`- ${hint?.name ?? pack.title}：当前关闭 → 如需使用请提示用户在「${hint?.toggle ?? '设置 › 功能'}」开启`)
    }
  }
  if (enabledPackIds.has('remote.hosts') && settings.workerHostsEnabled !== true) {
    disabledLines.push(
      '- Worker 远程主机（Worker Daemon 远端节点）：远程主机已开，但子开关「Worker 远程主机」当前关闭 → 如需查看或使用 Worker Daemon 节点，请在「设置 › 功能」开启「Worker 远程主机」',
    )
  }

  const remoteNote =
    enabledPackIds.has('remote.hosts') && settings.workerHostsEnabled === true
      ? '远程主机与 Worker 远程主机均已开启，查询远端机器或 Worker 请直接调用 remote__hosts__list / test / status / models_list / loras_list / select。'
      : enabledPackIds.has('remote.hosts')
        ? '远程主机（SSH）已开启，但子开关「Worker 远程主机」未开启；可调用 remote__hosts__list 查看 SSH 主机，若用户询问 Worker 节点请提醒开启子开关。'
        : '远程主机与 Worker 远程主机当前未开启，目前无法看到任何远端主机或 Worker；用户询问远端 worker 时请直接说明开关未开并指引到「设置 › 功能」开启。'

  return [
    `## 当前 MossStudio 能力状态（共 ${projected.actions.length} 项已启用能力，全部可直接调用）`,
    ...enabledLines,
    ...(disabledLines.length ? ['### 当前未开启的可选功能', ...disabledLines] : []),
    '### 关键术语区分（严禁混淆）',
    `- ${remoteNote}`,
    '- `moss_bot_delegate_task` / `moss_bot_delegate_status` 仅用于 Moss Bot 内部异步后台子助手线程，与远程主机 / GPU Worker 无关。',
  ].join('\n')
}

function assertNotAborted(signal: AbortSignal): void {
  if (signal.aborted) throw codedError('E_ABORTED', '操作已取消')
}

export function scopeAllowsAction(
  scope: MossBotConversationScope | undefined,
  action: Pick<ActionDescriptor, 'id' | 'scope'>,
  args: Record<string, unknown>,
): { allowed: true; args: Record<string, unknown> } | { allowed: false; error: string } {
  if (!scope) return { allowed: true, args }
  if (scope.type === 'global') {
    return action.scope === 'project' ? { allowed: false, error: '全局对话不能读取或修改项目内容' } : { allowed: true, args }
  }
  if (
    action.id === 'studio.projects.list' ||
    action.id === 'studio.projects.open' ||
    action.id === 'studio.projects.create' ||
    action.id === 'studio.projects.delete'
  ) {
    return { allowed: false, error: '项目范围对话不能访问其他项目' }
  }
  if (action.id === 'studio.projects.get') return { allowed: true, args: { ...args, id: scope.projectId } }
  if (typeof args.projectId === 'string' && args.projectId !== scope.projectId) {
    return { allowed: false, error: '项目范围对话只能访问绑定的项目' }
  }
  return { allowed: true, args }
}

/**
 * Build the complete `set_host_tools` surface for a Moss Bot `omp` session:
 * every enabled MossStudio capability from `MainCapabilityDispatcher` plus
 * Moss Bot's validated sticky-note board, layered memory and worker tools.
 */
export function buildMossBotTools(options: MossBotToolBridgeOptions): BuiltMossBotTools {
  const isMaintenance = options.role === 'maintenance'
  const effectivePacks = normalizeToolPacks(options.packs)
  const effectivePackSet = new Set<MossBotToolPackId>(effectivePacks)
  // Always project all non-excluded packs with known feature flags enabled so tool schemas stay byte-stable
  // across flag toggles; live runtime gating enforces E_FEATURE_OFF inside `execute()`.
  const staticProjected = projectCapabilities(options.dispatcher.registry, {
    profile: 'atomic',
    excludePacks: EXCLUDED_PACKS,
    enabledFlags: ALL_FEATURE_FLAGS_ENABLED,
  })
  const projected = isMaintenance
    ? { ...staticProjected, actions: staticProjected.actions.filter((action) => MAINTENANCE_PACK_SET.has(action.packId)) }
    : {
        ...staticProjected,
        actions: staticProjected.actions.filter((action) => {
          if (!scopeAllowsAction(options.scope, action, {}).allowed) return false
          if (!options.packs) return true
          const toolPack = resolveActionToolPack(action.packId, action.id)
          return toolPack !== null && effectivePackSet.has(toolPack)
        }),
      }
  const settings = getSettings()
  const getPermissionMode = options.getPermissionMode ?? (() => 'auto' as const)
  const getSelfEditEnabled = options.getSelfEditEnabled ?? (() => false)
  const getSelfEditGeneration = options.getSelfEditGeneration ?? (() => 0)
  const getDisabledPacks = (): ReadonlySet<MossBotToolPackId> => {
    const raw = options.getDisabledPacks ? options.getDisabledPacks() : new Set<MossBotToolPackId>(options.disabledPacks ?? [])
    return expandDisabledToolPacks(raw)
  }
  const getLiveEffectivePacks = (): ReadonlySet<MossBotToolPackId> => {
    const disabled = getDisabledPacks()
    const base = options.getEffectivePacks
      ? new Set<MossBotToolPackId>(options.getEffectivePacks())
      : new Set<MossBotToolPackId>(effectivePacks)
    base.add('core')
    for (const id of disabled) {
      if (id !== 'core') base.delete(id)
    }
    if (base.has('manga') && !base.has('studio')) base.delete('manga')
    return base
  }
  const nativePackDescribeSchema = z
    .object({
      packId: z.enum(['core', 'studio', 'manga', 'compute', 'review']).optional(),
      actionId: z.string().trim().min(1).max(120).optional(),
    })
    .strict()
  const nativePackInvokeSchema = z
    .object({
      actionId: z.string().trim().min(1).max(120),
      args: z.record(z.string(), z.unknown()).optional(),
    })
    .strict()
  // Keep unused import clean when resolveEffectiveToolPacks is referenced by gateway tests/helpers.
  void resolveEffectiveToolPacks
  const requestApproval = options.requestApproval ?? capabilityApprovalQueue.requestApproval.bind(capabilityApprovalQueue)
  const allowed = new Set<string>(projected.actions.map((action) => action.id))
  // Strictly static head signature: permissionMode, skills, featureFlags, and boardId NEVER bust OMP prefix cache.
  const policySignature = `${options.role}|mode:${options.agentMode ?? 'standard'}|packs:${isMaintenance ? 'maintenance' : effectivePacks.join(',')}|actions:${[...allowed].sort().join(',')}`
  const capabilityDirectory = buildCapabilityDirectory(options.dispatcher, settings)
  const skillDirectory = buildSkillDirectoryPrompt(options.dispatcher)
  const getActiveBoardId = (): string | undefined => {
    if (options.scope?.type === 'global') return undefined
    return options.getBoardId?.() ?? options.boardId ?? listBoards().activeBoardId
  }
  const getActiveProjectId = (): string | undefined => {
    if (options.scope?.type === 'global') return undefined
    if (options.scope?.type === 'project') return options.scope.projectId
    return options.studioProjectId ?? (options.resolveProjectId ?? tryParseProjectIdFromBoardId)(getActiveBoardId())
  }
  const resolveToolProjectScope = (
    requested?: 'global' | 'project',
  ): { scope: 'global' | 'project'; projectId?: string } | { error: string } => {
    const scope = requested ?? 'global'
    if (scope === 'project') {
      const projectId = getActiveProjectId()
      if (!projectId) return { error: '当前画板未绑定具体项目，无法读写项目级记忆' }
      return { scope: 'project', projectId }
    }
    return { scope: 'global' }
  }

  async function guardNativeWrite(
    meta: { actionId: string; packId: string; title: string; summary: string; argsPreview: string; alwaysApprove?: boolean },
    signal: AbortSignal,
  ): Promise<{ content: string; isError: true } | null> {
    const mode = getPermissionMode()
    if (mode === 'readonly') {
      return {
        content: JSON.stringify({
          ok: false,
          error: `当前为「只读规划」模式，不能执行「${meta.title}」；如需修改请先切换操作许可模式。`,
          permissionMode: mode,
        }),
        isError: true,
      }
    }
    if (meta.alwaysApprove || mode === 'confirm') {
      const approved = await requestApproval(
        {
          actionId: meta.actionId,
          packId: meta.packId,
          title: meta.title,
          summary: meta.summary,
          argsPreview: meta.argsPreview.slice(0, 2000),
          source: 'moss-bot',
        },
        signal,
      )
      if (!approved || signal.aborted) {
        return { content: JSON.stringify({ ok: false, error: '操作未获批准', requiresApproval: true }), isError: true }
      }
    }
    return null
  }

  async function guardBookmarkWrite(
    meta: { actionId: string; title: string; summary: string; argsPreview: string; planPreview: Record<string, unknown> },
    signal: AbortSignal,
  ): Promise<{ content: string; isError?: boolean } | null> {
    const mode = getPermissionMode()
    if (mode === 'readonly') {
      return {
        content: JSON.stringify({
          ok: false,
          error: `当前为「只读规划」模式，不能执行「${meta.title}」；如需修改请先切换操作许可模式。`,
          permissionMode: mode,
        }),
        isError: true,
      }
    }
    if (mode === 'plan') {
      return {
        content: JSON.stringify({
          ok: true,
          proposed: true,
          action: meta.actionId,
          summary: meta.summary,
          preview: meta.planPreview,
        }),
        isError: false,
      }
    }
    if (mode === 'confirm') {
      const approved = await requestApproval(
        {
          actionId: meta.actionId,
          packId: 'moss_bot.bookmarks',
          title: meta.title,
          summary: meta.summary,
          argsPreview: meta.argsPreview.slice(0, 2000),
          source: 'moss-bot',
        },
        signal,
      )
      if (!approved || signal.aborted) {
        return { content: JSON.stringify({ ok: false, error: '操作未获批准', requiresApproval: true }), isError: true }
      }
      if (getPermissionMode() === 'readonly' || getPermissionMode() === 'plan') {
        return {
          content: JSON.stringify({ ok: false, error: '权限模式已变更，已取消顶端书签修改', permissionMode: getPermissionMode() }),
          isError: true,
        }
      }
    }
    return null
  }

  async function guardSelfEdit(
    meta: { actionId: string; title: string; summary: string; argsPreview: string; planPreview: Record<string, unknown> },
    signal: AbortSignal,
  ): Promise<{ content: string; isError?: boolean } | null> {
    const mode = getPermissionMode()
    if (mode === 'readonly') {
      return {
        content: JSON.stringify({
          ok: false,
          error: '当前为只读模式，请切换到确认/自主模式并开启「编辑模式」',
          permissionMode: mode,
        }),
        isError: true,
      }
    }
    if (!isMaintenance) {
      return {
        content: JSON.stringify({
          ok: false,
          error: '此维护工具仅在独立「维护模式」进程中可用',
          maintenanceRequired: true,
        }),
        isError: true,
      }
    }
    if (!getSelfEditEnabled()) {
      return {
        content: JSON.stringify({
          ok: false,
          error: '请先在聊天底部开启「维护模式」',
          selfEditRequired: true,
        }),
        isError: true,
      }
    }
    if (mode === 'plan') {
      return {
        content: JSON.stringify({
          ok: true,
          proposed: true,
          action: meta.actionId,
          summary: meta.summary,
          preview: meta.planPreview,
        }),
        isError: false,
      }
    }
    const capturedGen = getSelfEditGeneration()
    const approved = await requestApproval(
      {
        actionId: meta.actionId,
        packId: 'moss_bot.self_edit',
        title: meta.title,
        summary: meta.summary,
        argsPreview: meta.argsPreview.slice(0, 2000),
        source: 'moss-bot',
      },
      signal,
    )
    if (!approved || signal.aborted) {
      return { content: JSON.stringify({ ok: false, error: '操作未获批准', requiresApproval: true }), isError: true }
    }
    const afterMode = getPermissionMode()
    if (!getSelfEditEnabled() || getSelfEditGeneration() !== capturedGen || afterMode === 'readonly' || afterMode === 'plan') {
      return {
        content: JSON.stringify({
          ok: false,
          error: '编辑模式状态已变更，本次审批已失效，请重新确认后再试',
          selfEditInvalidated: true,
        }),
        isError: true,
      }
    }
    return null
  }

  async function guardSharedOpsWrite(
    meta: { actionSuffix: string; title: string; summary: string; argsPreview: string; planPreview: Record<string, unknown> },
    signal: AbortSignal,
  ): Promise<{ content: string; isError?: boolean } | null> {
    const mode = getPermissionMode()
    if (mode === 'readonly') {
      return {
        content: JSON.stringify({
          ok: false,
          error: `当前为「只读规划」模式，不能执行「${meta.title}」；如需修改请先切换操作许可模式。`,
          permissionMode: mode,
        }),
        isError: true,
      }
    }
    if (isMaintenance && !getSelfEditEnabled()) {
      return {
        content: JSON.stringify({
          ok: false,
          error: '请先开启「维护模式」',
          selfEditRequired: true,
        }),
        isError: true,
      }
    }
    if (mode === 'plan') {
      return {
        content: JSON.stringify({
          ok: true,
          proposed: true,
          action: `${isMaintenance ? 'moss_bot.self_edit' : 'moss_bot.ops'}.${meta.actionSuffix}`,
          summary: meta.summary,
          preview: meta.planPreview,
        }),
        isError: false,
      }
    }
    const capturedGen = getSelfEditGeneration()
    const approved = await requestApproval(
      {
        actionId: `${isMaintenance ? 'moss_bot.self_edit' : 'moss_bot.ops'}.${meta.actionSuffix}`,
        packId: isMaintenance ? 'moss_bot.self_edit' : 'moss_bot.ops',
        title: meta.title,
        summary: meta.summary,
        argsPreview: meta.argsPreview.slice(0, 2000),
        source: 'moss-bot',
      },
      signal,
    )
    if (!approved || signal.aborted) {
      return { content: JSON.stringify({ ok: false, error: '操作未获批准', requiresApproval: true }), isError: true }
    }
    const afterMode = getPermissionMode()
    if (afterMode === 'readonly' || afterMode === 'plan') {
      return {
        content: JSON.stringify({
          ok: false,
          error: '操作许可模式已变更，本次审批已失效，请重新确认后再试',
          permissionMode: afterMode,
        }),
        isError: true,
      }
    }
    if (isMaintenance && (!getSelfEditEnabled() || getSelfEditGeneration() !== capturedGen)) {
      return {
        content: JSON.stringify({
          ok: false,
          error: '维护模式状态已变更，本次审批已失效，请重新确认后再试',
          selfEditInvalidated: true,
        }),
        isError: true,
      }
    }
    return null
  }

  const capabilityTools: Array<{ tool: OmpHostToolDef; packId: CapabilityId; actionId: string }> = projected.actions.map((action) => ({
    packId: action.packId,
    actionId: action.id,
    tool: {
      name: capabilityWireName(action.id),
      label: action.title,
      description: `[MossStudio/${action.packId}] ${action.description}`,
      parameters:
        action.input && typeof action.input === 'object' ? (action.input as Record<string, unknown>) : { type: 'object', properties: {} },
      // Expose every enabled MossStudio capability directly because omp runs under --no-tools without tool_search.
      loadMode: 'essential',
      execute: async (args, ctx) => {
        assertNotAborted(ctx.signal)
        const scoped = scopeAllowsAction(options.scope, action, args)
        if (!scoped.allowed) return { content: JSON.stringify({ ok: false, error: scoped.error }), isError: true }
        const scopedArgs = scoped.args
        const perm = getPermissionMode()
        const mutating = isMutatingEffects(action.effects)
        if (perm === 'confirm' && mutating && action.policyFloor === 'auto') {
          const valid = options.dispatcher.registry.validateInput(action.id, scopedArgs)
          if (!valid.ok) return { content: JSON.stringify({ error: valid.error }), isError: true }
          const summary = options.dispatcher.registry.summarizeAction(action.id, valid.data)
          const approved = await requestApproval(
            {
              actionId: action.id,
              packId: action.packId,
              title: action.title,
              summary,
              argsPreview: JSON.stringify(valid.data).slice(0, 2000),
              source: 'moss-bot',
            },
            ctx.signal,
          )
          if (!approved || ctx.signal.aborted) {
            return { content: JSON.stringify({ ok: false, error: '操作未获批准', requiresApproval: true }), isError: true }
          }
        }
        assertNotAborted(ctx.signal)
        const afterPerm = getPermissionMode()
        if (perm === 'confirm' && (afterPerm === 'readonly' || afterPerm === 'plan')) {
          return {
            content: JSON.stringify({ ok: false, code: 'E_PERMISSION_CHANGED', error: '操作许可模式已变更，本次审批已失效' }),
            isError: true,
          }
        }
        const actionPack = resolveActionToolPack(action.packId, action.id)
        if (!isMaintenance && actionPack && actionPack !== 'core' && !getLiveEffectivePacks().has(actionPack)) {
          return {
            content: JSON.stringify({
              ok: false,
              code: 'E_PACK_DISABLED',
              packId: actionPack,
              error: `工具集「${actionPack}」当前已停用，本次审批已失效`,
            }),
            isError: true,
          }
        }
        const result = await options.dispatcher.execute({
          callId: ctx.toolCallId,
          name: action.id,
          arguments: scopedArgs,
          mode: afterPerm === 'plan' ? 'advanced' : 'auto',
          readOnly: afterPerm === 'readonly',
          source: 'moss-bot',
          conversationId: options.threadId,
          allowed,
          signal: ctx.signal,
          runInRenderer: options.runInRenderer,
        })
        return { content: result.content, isError: !result.ok }
      },
    },
  }))

  const nativeTools: OmpHostToolDef[] = [
    {
      name: 'moss_pack_describe',
      label: '查询已生效工具集能力',
      description: '查询当前项目已生效工具集（含热挂载的新增模块）下的 MossStudio 能力列表与参数 Schema。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          packId: { type: 'string', enum: ['core', 'studio', 'manga', 'compute', 'review'] },
          actionId: { type: 'string' },
        },
      },
      loadMode: 'essential',
      execute: (args, ctx) => {
        assertNotAborted(ctx.signal)
        const parsed = nativePackDescribeSchema.parse(args)
        const livePacks = getLiveEffectivePacks()
        if (!parsed.packId && !parsed.actionId) {
          // Compact index only when browsing all packs (avoids dumping ~130 full JSON schemas into chat history).
          const byPack = new Map<MossBotToolPackId, string[]>()
          for (const a of staticProjected.actions) {
            const owner = resolveActionToolPack(a.packId, a.id)
            if (!owner || !livePacks.has(owner) || effectivePackSet.has(owner)) continue
            const list = byPack.get(owner) ?? []
            list.push(a.id)
            byPack.set(owner, list)
          }
          const hotMounted = [...byPack.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([packId, actionIds]) => ({ packId, actionIds: actionIds.sort() }))
          return JSON.stringify({
            ok: true,
            effectivePacks: [...livePacks],
            lockedPacks: [...effectivePackSet],
            hotMounted,
          })
        }
        if (parsed.packId && !livePacks.has(parsed.packId)) {
          return {
            content: JSON.stringify({
              ok: false,
              code: 'E_PACK_DISABLED',
              packId: parsed.packId,
              error: `工具集「${parsed.packId}」当前未启用`,
            }),
            isError: true,
          }
        }
        const actions = staticProjected.actions
          .filter((a) => {
            const owner = resolveActionToolPack(a.packId, a.id)
            if (!owner || !livePacks.has(owner)) return false
            if (parsed.packId && owner !== parsed.packId) return false
            if (parsed.actionId && a.id !== parsed.actionId) return false
            return true
          })
          .map((a) => ({
            actionId: a.id,
            packId: a.packId,
            toolPack: resolveActionToolPack(a.packId, a.id),
            title: a.title,
            description: a.description,
            input: a.input,
          }))
          .sort((a, b) => a.actionId.localeCompare(b.actionId))
        if (parsed.actionId && actions.length === 0) {
          const registered = options.dispatcher.registry.getAction(parsed.actionId)?.descriptor
          const owner = registered ? resolveActionToolPack(registered.packId, registered.id) : null
          return {
            content: JSON.stringify({
              ok: false,
              code: owner && !livePacks.has(owner) ? 'E_PACK_DISABLED' : 'E_NOT_FOUND',
              error:
                owner && !livePacks.has(owner) ? `能力「${parsed.actionId}」所属工具集「${owner}」未启用` : `未找到能力 ${parsed.actionId}`,
            }),
            isError: true,
          }
        }
        return JSON.stringify({ ok: true, effectivePacks: [...livePacks], actions })
      },
    },
    {
      name: 'moss_pack_invoke',
      label: '调用热挂载工具集能力',
      description: '通过统一网关调用当前项目已生效工具集（含热挂载的新增模块）下的 MossStudio 能力，沿用同一权限、确认卡与审计链路。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['actionId'],
        properties: {
          actionId: { type: 'string' },
          args: { type: 'object' },
        },
      },
      loadMode: 'essential',
      execute: async (args, ctx) => {
        assertNotAborted(ctx.signal)
        const parsed = nativePackInvokeSchema.parse(args)
        const registered = options.dispatcher.registry.getAction(parsed.actionId)?.descriptor
        if (!registered || EXCLUDED_PACKS.includes(registered.packId)) {
          return {
            content: JSON.stringify({ ok: false, code: 'E_NOT_FOUND', error: `未找到可调用能力 ${parsed.actionId}` }),
            isError: true,
          }
        }
        const owner = resolveActionToolPack(registered.packId, registered.id)
        const livePacks = getLiveEffectivePacks()
        if (!owner || !livePacks.has(owner)) {
          return {
            content: JSON.stringify({
              ok: false,
              code: 'E_PACK_DISABLED',
              packId: owner ?? undefined,
              error: `工具集「${owner ?? registered.packId}」当前未启用，如需调用请先在项目工具集中启用`,
            }),
            isError: true,
          }
        }
        const livePack = options.dispatcher.registry.getPack(registered.packId)
        if (livePack?.featureFlag && (getSettings() as unknown as Record<string, unknown>)[livePack.featureFlag] !== true) {
          const hint = FEATURE_FLAG_HINTS[livePack.featureFlag]
          return {
            content: JSON.stringify({
              ok: false,
              code: 'E_FEATURE_OFF',
              error: `功能「${hint?.name ?? livePack.title}」当前关闭，请提示用户在「${hint?.toggle ?? '设置 › 功能'}」开启`,
            }),
            isError: true,
          }
        }
        const perm = getPermissionMode()
        const mutating = isMutatingEffects(registered.effects)
        const scoped = scopeAllowsAction(options.scope, registered, parsed.args ?? {})
        if (!scoped.allowed) return { content: JSON.stringify({ ok: false, error: scoped.error }), isError: true }
        const callArgs = scoped.args
        if (perm === 'confirm' && mutating && registered.policyFloor === 'auto') {
          const valid = options.dispatcher.registry.validateInput(registered.id, callArgs)
          if (!valid.ok) return { content: JSON.stringify({ error: valid.error }), isError: true }
          const summary = options.dispatcher.registry.summarizeAction(registered.id, valid.data)
          const approved = await requestApproval(
            {
              actionId: registered.id,
              packId: registered.packId,
              title: registered.title,
              summary,
              argsPreview: JSON.stringify(valid.data).slice(0, 2000),
              source: 'moss-bot',
            },
            ctx.signal,
          )
          if (!approved || ctx.signal.aborted) {
            return { content: JSON.stringify({ ok: false, error: '操作未获批准', requiresApproval: true }), isError: true }
          }
        }
        // Recheck live pack allowlist, feature flag, and permission mode AFTER approval wait.
        assertNotAborted(ctx.signal)
        const afterPerm = getPermissionMode()
        if (perm === 'confirm' && (afterPerm === 'readonly' || afterPerm === 'plan')) {
          return {
            content: JSON.stringify({ ok: false, code: 'E_PERMISSION_CHANGED', error: '操作许可模式已变更，本次审批已失效' }),
            isError: true,
          }
        }
        if (!getLiveEffectivePacks().has(owner)) {
          return {
            content: JSON.stringify({
              ok: false,
              code: 'E_PACK_DISABLED',
              packId: owner,
              error: `工具集「${owner}」当前已停用，本次审批已失效`,
            }),
            isError: true,
          }
        }
        if (livePack?.featureFlag && (getSettings() as unknown as Record<string, unknown>)[livePack.featureFlag] !== true) {
          const hint = FEATURE_FLAG_HINTS[livePack.featureFlag]
          return {
            content: JSON.stringify({
              ok: false,
              code: 'E_FEATURE_OFF',
              error: `功能「${hint?.name ?? livePack.title}」当前关闭，请提示用户在「${hint?.toggle ?? '设置 › 功能'}」开启`,
            }),
            isError: true,
          }
        }
        const result = await options.dispatcher.execute({
          callId: ctx.toolCallId,
          name: registered.id,
          arguments: callArgs,
          mode: afterPerm === 'plan' ? 'advanced' : 'auto',
          readOnly: afterPerm === 'readonly',
          source: 'moss-bot',
          conversationId: options.threadId,
          allowed: new Set([registered.id]),
          signal: ctx.signal,
          runInRenderer: options.runInRenderer,
        })
        return { content: result.content, isError: !result.ok }
      },
    },
    {
      name: 'moss_bot_board_inspect',
      label: '查看便利贴画板',
      description: '读取当前无限便利贴画板的全部便利贴卡片、展开状态与连线关系。修改画板前应先查看。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      loadMode: 'essential',
      execute: (_args, ctx) => {
        assertNotAborted(ctx.signal)
        const { board, boards } = listBoards()
        return JSON.stringify({
          activeBoardId: board.id,
          title: board.title,
          boards,
          cards: board.cards.map((c) => ({
            id: c.id,
            kind: c.kind,
            badge: c.badge,
            title: c.title,
            summary: c.summary,
            tone: c.tone,
            x: c.x,
            y: c.y,
            expanded: c.expanded,
            imagePath: c.imagePath,
            studioCanvasId: c.studioCanvasId,
            checklist: c.checklist,
            fields: c.fields,
            templateId: c.templateId,
            taskStatus: c.taskStatus,
          })),
          links: board.links,
        })
      },
    },
    {
      name: 'moss_bot_sticky_upsert',
      label: '创建或更新便利贴',
      description:
        '在无限画板上新建或更新一张可交互、可展开的便利贴（note 灵感笔记、prompt 画面配方、image 图片卡、checklist 步骤清单、task 任务卡、custom 自定义结构化卡片）。custom 卡可设置自定义 badge（如角色卡、分镜、审片、色板）与可编辑 fields 字段数组。传 id 表示更新原便利贴。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          kind: { type: 'string', enum: ['note', 'prompt', 'image', 'checklist', 'task', 'custom'] },
          badge: { type: 'string', description: '自定义卡片类型标签，如角色卡、分镜、审片、色板' },
          title: { type: 'string' },
          summary: { type: 'string' },
          body: { type: 'string' },
          tone: { type: 'string', enum: ['surface', 'accent', 'ok', 'warn', 'danger'] },
          expanded: { type: 'boolean' },
          x: { type: 'number' },
          y: { type: 'number' },
          imagePath: { type: 'string' },
          studioProjectId: { type: 'string' },
          studioCanvasId: { type: 'string' },
          negativePrompt: { type: 'string' },
          sizeHint: { type: 'string' },
          templateId: { type: 'string' },
          fields: {
            type: 'array',
            description: '自定义结构化字段，每项包含 id、label、value 与可选 multiline',
            items: {
              type: 'object',
              required: ['id', 'label', 'value'],
              properties: {
                id: { type: 'string' },
                label: { type: 'string' },
                value: { type: 'string' },
                multiline: { type: 'boolean' },
              },
            },
          },
          checklist: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'text', 'done'],
              properties: { id: { type: 'string' }, text: { type: 'string' }, done: { type: 'boolean' } },
            },
          },
        },
      },
      loadMode: 'essential',
      execute: async (args, ctx) => {
        assertNotAborted(ctx.signal)
        const currentBoardId = getActiveBoardId()
        const parsed = schemas.mossBotCardUpsert.parse({ card: args, ...(currentBoardId ? { boardId: currentBoardId } : {}) })
        const blocked = await guardNativeWrite(
          {
            actionId: 'moss_bot.sticky.upsert',
            packId: 'moss_bot.board',
            title: '创建或更新便利贴',
            summary: parsed.card.title ? `更新便利贴「${parsed.card.title}」` : '更新画板便利贴',
            argsPreview: JSON.stringify(parsed.card),
          },
          ctx.signal,
        )
        if (blocked) return blocked
        assertNotAborted(ctx.signal)
        const res = await upsertStickyCard(parsed.card as Partial<MossBotStickyCard>, parsed.boardId, { avoidCollisions: true })
        options.onBoardChanged(res.board, res.boards)
        if (res.card) options.onStickyLinked?.(res.card)
        return JSON.stringify({
          ok: true,
          card: res.card ? { id: res.card.id, kind: res.card.kind, title: res.card.title, expanded: res.card.expanded } : null,
        })
      },
    },
    {
      name: 'moss_bot_sticky_delete',
      label: '移除便利贴',
      description: '请求从画板移除一张便利贴及其连线（破坏性操作，需用户确认）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['cardId'],
        properties: { cardId: { type: 'string' } },
      },
      loadMode: 'essential',
      execute: async (args, ctx) => {
        assertNotAborted(ctx.signal)
        const { cardId } = nativeStickyDeleteSchema.parse(args)
        const currentBoardId = getActiveBoardId()
        const existing = listBoards().board.cards.find((c) => c.id === cardId)
        const blocked = await guardNativeWrite(
          {
            actionId: 'moss_bot.sticky.delete',
            packId: 'moss_bot.board',
            title: '移除画板便利贴',
            summary: existing ? `移除便利贴「${existing.title}」及其连线` : `移除便利贴 ${cardId}`,
            argsPreview: JSON.stringify({ cardId, boardId: currentBoardId }),
            alwaysApprove: true,
          },
          ctx.signal,
        )
        if (blocked) return blocked
        const res = await deleteStickyCard(cardId, currentBoardId)
        options.onBoardChanged(res.board, res.boards)
        return JSON.stringify({ ok: true, deleted: cardId })
      },
    },
    {
      name: 'moss_bot_sticky_link',
      label: '连接或断开便利贴',
      description: '在两张便利贴之间建立或断开连线（如参考图连到画面配方、配方连到成品图）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['fromId', 'toId'],
        properties: {
          fromId: { type: 'string' },
          toId: { type: 'string' },
          label: { type: 'string' },
        },
      },
      loadMode: 'essential',
      execute: async (args, ctx) => {
        assertNotAborted(ctx.signal)
        const { fromId, toId, label } = nativeStickyLinkSchema.parse(args)
        const blocked = await guardNativeWrite(
          {
            actionId: 'moss_bot.sticky.link',
            packId: 'moss_bot.board',
            title: '连接或断开便利贴',
            summary: label ? `连接便利贴（${label}）` : '更新便利贴连线',
            argsPreview: JSON.stringify({ fromId, toId, label }),
          },
          ctx.signal,
        )
        if (blocked) return blocked
        const res = await toggleStickyLink(fromId, toId, label, getActiveBoardId())
        options.onBoardChanged(res.board, res.boards)
        return JSON.stringify({ ok: true, connected: res.connected })
      },
    },
    {
      name: 'moss_bot_template_list',
      label: '查看自定义便利贴模板',
      description: '列出所有内置和用户自定义的便利贴模板（如角色设定、分镜镜头、审片对比、色板氛围等）。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      loadMode: 'essential',
      execute: (_args, ctx) => {
        assertNotAborted(ctx.signal)
        return JSON.stringify({ templates: listStickyTemplates() })
      },
    },
    {
      name: 'moss_bot_template_save',
      label: '保存自定义便利贴模板',
      description: '保存或更新一种可复用的自定义便利贴模板，供用户和 Moss Bot 随时在画板上套用。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'badge', 'fields'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string', description: '模板名称，如 角色卡模板、世界观设定' },
          badge: { type: 'string', description: '卡片右上角短标签，如 角色卡、世界观' },
          tone: { type: 'string', enum: ['surface', 'accent', 'ok', 'warn', 'danger'] },
          fields: {
            type: 'array',
            items: {
              type: 'object',
              required: ['label'],
              properties: {
                label: { type: 'string' },
                placeholder: { type: 'string' },
                multiline: { type: 'boolean' },
              },
            },
          },
          defaultBody: { type: 'string' },
        },
      },
      loadMode: 'essential',
      execute: async (args, ctx) => {
        assertNotAborted(ctx.signal)
        const parsed = schemas.mossBotTemplateSave.parse(args)
        const blocked = await guardNativeWrite(
          {
            actionId: 'moss_bot.template.save',
            packId: 'moss_bot.board',
            title: '保存自定义便利贴模板',
            summary: `保存自定义便利贴模板「${parsed.name}」`,
            argsPreview: JSON.stringify(parsed),
          },
          ctx.signal,
        )
        if (blocked) return blocked
        const res = await saveStickyTemplate(parsed)
        options.onTemplatesChanged?.(res.templates)
        return JSON.stringify({ ok: true, template: res.template })
      },
    },
    {
      name: 'moss_bot_skill_list',
      label: '查看可用技能',
      description: '列出 Moss Bot 内置技能（含 MossStudio 官方提示词、空间构图与工具手册）以及用户自定义技能的摘要与启用状态。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      loadMode: 'essential',
      execute: (_args, ctx) => {
        assertNotAborted(ctx.signal)
        return JSON.stringify({
          skills: listMossBotSkills(options.dispatcher).map(
            ({ slug, name, description, enabled, builtin, source, derivedFrom, evidenceSummary }) => ({
              slug,
              name,
              description,
              enabled,
              builtin,
              source,
              ...(derivedFrom ? { derivedFrom } : {}),
              ...(evidenceSummary ? { evidenceSummary } : {}),
            }),
          ),
        })
      },
    },
    {
      name: 'moss_bot_skill_read',
      label: '读取技能规范',
      description:
        '按 slug 加载已启用技能的完整 Markdown 规范（如 moss-promptcraft、moss-layout-design、moss-studio-tools 或自定义技能）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['slug'],
        properties: { slug: { type: 'string', description: '技能标识，如 moss-promptcraft 或 moss-layout-design' } },
      },
      loadMode: 'essential',
      execute: (args, ctx) => {
        assertNotAborted(ctx.signal)
        const { slug } = nativeSkillReadSchema.parse(args)
        const skill = readMossBotSkill(slug, options.dispatcher)
        if (!skill) return { content: JSON.stringify({ ok: false, error: `找不到技能 ${slug}` }), isError: true }
        if (!skill.enabled) return { content: JSON.stringify({ ok: false, error: `技能「${skill.name}」当前已停用` }), isError: true }
        return JSON.stringify({ ok: true, skill })
      },
    },
    {
      name: 'moss_bot_skill_save',
      label: '保存自定义技能',
      description: '将总结出的个人创作规范、画风 SOP 或工作流保存为可复用的自定义技能（不可覆盖内置技能）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'description', 'content'],
        properties: {
          slug: { type: 'string' },
          name: { type: 'string', description: '技能名称' },
          description: { type: 'string', description: '一句话说明何时应加载此技能' },
          content: { type: 'string', description: '完整的 Markdown 技能指令正文' },
          enabled: { type: 'boolean' },
        },
      },
      loadMode: 'essential',
      execute: async (args, ctx) => {
        assertNotAborted(ctx.signal)
        const parsed = schemas.mossBotSkillSave.parse(args)
        const blocked = await guardNativeWrite(
          {
            actionId: 'moss_bot.skill.save',
            packId: 'moss_bot.skills',
            title: '保存自定义技能',
            summary: `保存自定义技能「${parsed.name}」`,
            argsPreview: JSON.stringify({ slug: parsed.slug, name: parsed.name, description: parsed.description }),
          },
          ctx.signal,
        )
        if (blocked) return blocked
        const res = await saveMossBotSkill(parsed, options.dispatcher)
        options.onSkillsChanged?.(res.skills)
        return JSON.stringify({ ok: true, skill: { slug: res.skill.slug, name: res.skill.name, enabled: res.skill.enabled } })
      },
    },
    {
      name: 'moss_bot_skill_distill',
      label: '从记忆提炼技能草稿',
      description:
        '把长期记忆（profile / topic / lesson）中反复出现的审美规律、角色锚点或避坑经验提炼为「待启用草稿」技能（默认 enabled=false，不会自动生效），必须注明 derivedFrom 来源与 evidenceSummary 依据，提醒用户在技能面板审阅后启用。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'description', 'content', 'derivedFrom', 'evidenceSummary'],
        properties: {
          slug: { type: 'string' },
          name: { type: 'string', description: '技能名称' },
          description: { type: 'string', description: '一句话说明适用场景' },
          content: { type: 'string', description: '完整的 Markdown 技能规范正文' },
          derivedFrom: {
            type: 'array',
            items: { type: 'string' },
            description: '来源标识数组，如 ["profile", "topic:neon-harbor", "lesson:les-1234abcd"]',
          },
          evidenceSummary: { type: 'string', description: '简述从哪些记忆与经验中总结出该规范' },
        },
      },
      loadMode: 'essential',
      execute: async (args, ctx) => {
        assertNotAborted(ctx.signal)
        const parsed = schemas.mossBotSkillDistill.parse(args)
        const blocked = await guardNativeWrite(
          {
            actionId: 'moss_bot.skill.distill',
            packId: 'moss_bot.skills',
            title: '从记忆提炼技能草稿',
            summary: `提炼技能草稿「${parsed.name}」（默认停用待审阅）`,
            argsPreview: JSON.stringify({
              slug: parsed.slug,
              name: parsed.name,
              derivedFrom: parsed.derivedFrom,
              evidenceSummary: parsed.evidenceSummary,
            }),
          },
          ctx.signal,
        )
        if (blocked) return blocked
        const res = await saveDistilledSkill(parsed, options.dispatcher)
        options.onSkillsChanged?.(res.skills)
        return JSON.stringify({
          ok: true,
          draft: true,
          skill: {
            slug: res.skill.slug,
            name: res.skill.name,
            source: res.skill.source,
            enabled: res.skill.enabled,
            derivedFrom: res.skill.derivedFrom,
            evidenceSummary: res.skill.evidenceSummary,
          },
        })
      },
    },
    {
      name: 'moss_bot_memory_record_lesson',
      label: '记录经验沉淀',
      description:
        '记录一条在创作、审片或纠偏中发现的可复用经验（支持 global 或当前项目 project，后续可提炼为草稿技能）。严禁记录 API Key 或密码。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['summary'],
        properties: {
          summary: { type: 'string', description: '简洁可复用的经验结论' },
          context: { type: 'string', description: '触发场景或来源画布（可选）' },
          scope: { type: 'string', enum: ['global', 'project'], description: '默认 global' },
          tags: { type: 'array', items: { type: 'string' }, description: '可选标签（最多 16 个）' },
        },
      },
      loadMode: 'essential',
      execute: async (args, ctx) => {
        assertNotAborted(ctx.signal)
        const parsed = nativeMemoryLessonSchema.parse(args)
        const targetScope = resolveToolProjectScope(parsed.scope)
        if ('error' in targetScope) return { content: JSON.stringify({ ok: false, error: targetScope.error }), isError: true }
        const blocked = await guardNativeWrite(
          {
            actionId: 'moss_bot.memory.lesson',
            packId: 'moss_bot.memory',
            title: '记录经验沉淀',
            summary: `记录${targetScope.scope === 'project' ? '项目' : '全局'}经验「${parsed.summary.slice(0, 60)}」`,
            argsPreview: JSON.stringify({ ...parsed, ...targetScope }),
          },
          ctx.signal,
        )
        if (blocked) return blocked
        const res = await appendMemoryLesson({ ...parsed, ...targetScope })
        options.onMemoryChanged(res.overview)
        return JSON.stringify({ ok: true, lesson: res.lesson })
      },
    },
    {
      name: 'moss_bot_memory_recall',
      label: '检索个人创作记忆',
      description: '按关键词检索当前项目与全局的审美偏好、角色设定、常用 LoRA 配方或历史经验。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['query'],
        properties: {
          query: { type: 'string' },
          scope: { type: 'string', enum: ['global', 'project', 'all'] },
          includeArchived: { type: 'boolean' },
        },
      },
      loadMode: 'essential',
      execute: (args, ctx) => {
        assertNotAborted(ctx.signal)
        const parsed = nativeMemoryRecallSchema.parse(args)
        const matches = recallMemory(parsed.query, {
          projectId: getActiveProjectId(),
          scope: options.scope?.type === 'global' ? 'global' : parsed.scope,
          includeArchived: parsed.includeArchived,
          trackHits: true,
          onHitsPersisted: (overview) => options.onMemoryChanged(overview),
        })
        if (matches.length && options.onMemoryRecalled) {
          try {
            void Promise.resolve(
              options.onMemoryRecalled(
                ctx.toolCallId,
                matches.map((m) => m.title),
              ),
            ).catch(() => undefined)
          } catch {
            // Isolate observer failures so a successful recall never aborts.
          }
        }
        return JSON.stringify({ matches })
      },
    },
    {
      name: 'moss_bot_memory_zoom',
      label: '查看记忆详情',
      description: '按需读取记忆摘要树、全局画像、当前项目摘要或指定主题/经验全文（只读，严禁跨项目读取）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['target'],
        properties: {
          target: { type: 'string', enum: ['tree', 'profile', 'summary', 'topic', 'lesson'] },
          scope: { type: 'string', enum: ['global', 'project'] },
          slug: { type: 'string' },
          id: { type: 'string' },
        },
      },
      loadMode: 'essential',
      execute: (args, ctx) => {
        assertNotAborted(ctx.signal)
        const parsed = nativeMemoryZoomSchema.parse(args)
        const targetScope = resolveToolProjectScope(parsed.scope)
        if ('error' in targetScope) return { content: JSON.stringify({ ok: false, error: targetScope.error }), isError: true }
        try {
          return JSON.stringify(
            zoomMemory({
              target: parsed.target,
              scope: targetScope.scope,
              projectId: parsed.target === 'tree' || parsed.target === 'summary' ? getActiveProjectId() : targetScope.projectId,
              slug: parsed.slug,
              id: parsed.id,
            }),
          )
        } catch (error) {
          return { content: JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }), isError: true }
        }
      },
    },
    {
      name: 'moss_bot_memory_list',
      label: '列出分层记忆清单',
      description: '结构化列出全局（L3/L4）与当前项目（L2/L4）长期记忆的完整 ID/slug 与内容，用于审阅去重。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      loadMode: 'essential',
      execute: (_args, ctx) => {
        assertNotAborted(ctx.signal)
        const activeProjectId = getActiveProjectId()
        const overview = getMemoryOverview(activeProjectId)
        return JSON.stringify({
          scope: 'all',
          activeProjectId: activeProjectId ?? null,
          profile: overview.profile,
          topics: overview.topics.map((t) => ({ slug: t.slug, title: t.title, content: t.content, updatedAt: t.updatedAt })),
          lessons: (overview.lessons ?? []).map((l) => ({
            id: l.id,
            summary: l.summary,
            status: l.status ?? 'active',
            ...(l.tags?.length ? { tags: l.tags } : {}),
            ...(l.context ? { context: l.context } : {}),
            createdAt: l.createdAt,
            untrusted: true,
          })),
          ...(activeProjectId
            ? {
                projectTopics: (overview.projectTopics ?? []).map((t) => ({
                  slug: t.slug,
                  title: t.title,
                  content: t.content,
                  updatedAt: t.updatedAt,
                })),
                projectLessons: (overview.projectLessons ?? []).map((l) => ({
                  id: l.id,
                  summary: l.summary,
                  status: l.status ?? 'active',
                  ...(l.tags?.length ? { tags: l.tags } : {}),
                  ...(l.context ? { context: l.context } : {}),
                  createdAt: l.createdAt,
                  untrusted: true,
                })),
              }
            : {}),
        })
      },
    },
    {
      name: 'moss_bot_memory_update_profile',
      label: '重写或清空创作画像',
      description: '仅在用户开启「编辑模式」后可用：重写、整理或清空全局创作画像（profile.md）。每次执行均需用户确认卡批准。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', description: '整理后的创作画像全文' },
          clear: { type: 'boolean', description: '为 true 时清空创作画像' },
        },
      },
      loadMode: 'essential',
      execute: async (args, ctx) => {
        assertNotAborted(ctx.signal)
        const parsed = nativeMemoryUpdateProfileSchema.parse(args)
        const nextText = parsed.clear === true ? '' : parsed.text!.trim()
        const blocked = await guardSelfEdit(
          {
            actionId: 'moss_bot.self_edit.memory.profile',
            title: parsed.clear ? '清空全局创作画像' : '更新全局创作画像',
            summary: parsed.clear ? '清空跨所有项目共享的创作画像' : `更新全局创作画像（${nextText.length} 字符）`,
            argsPreview: JSON.stringify({ clear: Boolean(parsed.clear), length: nextText.length, preview: nextText.slice(0, 300) }),
            planPreview: { clear: Boolean(parsed.clear), text: nextText.slice(0, 600) },
          },
          ctx.signal,
        )
        if (blocked) return blocked
        const overview = await saveMemoryProfile(nextText)
        options.onMemoryChanged(overview)
        return JSON.stringify({ ok: true, cleared: Boolean(parsed.clear), length: overview.profile.length })
      },
    },
    {
      name: 'moss_bot_memory_update_lesson',
      label: '编辑或流转经验沉淀',
      description: '仅在用户开启「编辑模式」后可用：修订、加标签或流转经验沉淀状态（active / promoted / archived）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: {
          id: { type: 'string', description: '经验编号，如 les-1234abcd' },
          summary: { type: 'string' },
          context: { type: 'string' },
          scope: { type: 'string', enum: ['global', 'project'] },
          tags: { type: 'array', items: { type: 'string' } },
          status: { type: 'string', enum: ['active', 'promoted', 'archived'] },
        },
      },
      loadMode: 'essential',
      execute: async (args, ctx) => {
        assertNotAborted(ctx.signal)
        const parsed = schemas.mossBotMemoryLessonUpdate.parse(args)
        const targetScope = resolveToolProjectScope(parsed.scope)
        if ('error' in targetScope) return { content: JSON.stringify({ ok: false, error: targetScope.error }), isError: true }
        const capturedGen = getSelfEditGeneration()
        const blocked = await guardSelfEdit(
          {
            actionId: 'moss_bot.self_edit.memory.lesson_update',
            title: '更新经验沉淀',
            summary: `更新${targetScope.scope === 'project' ? '项目' : '全局'}经验「${parsed.id}」${parsed.status ? ` → ${parsed.status}` : ''}`,
            argsPreview: JSON.stringify({ ...parsed, ...targetScope }),
            planPreview: { ...parsed, ...targetScope },
          },
          ctx.signal,
        )
        if (blocked) return blocked
        const res = await updateMemoryLesson(
          {
            id: parsed.id,
            summary: parsed.summary,
            context: parsed.context,
            tags: parsed.tags,
            status: parsed.status,
            ...targetScope,
          },
          {
            beforeWrite: () => {
              assertNotAborted(ctx.signal)
              if (!getSelfEditEnabled() || getSelfEditGeneration() !== capturedGen) {
                throw codedError('E_SELF_EDIT_REVOKED', '编辑模式已关闭或会话已变更，已取消经验更新')
              }
            },
          },
        )
        options.onMemoryChanged(res.overview)
        return JSON.stringify({ ok: true, lesson: res.lesson })
      },
    },
    {
      name: 'moss_bot_memory_forget',
      label: '移除记忆条目',
      description: '仅在用户开启「编辑模式」后可用：按 slug 删除过期主题记忆，或按 id 删除过期经验沉淀。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['kind'],
        properties: {
          kind: { type: 'string', enum: ['topic', 'lesson'] },
          scope: { type: 'string', enum: ['global', 'project'] },
          slug: { type: 'string' },
          id: { type: 'string' },
        },
      },
      loadMode: 'essential',
      execute: async (args, ctx) => {
        assertNotAborted(ctx.signal)
        const parsed = nativeMemoryForgetSchema.parse(args)
        const targetScope = resolveToolProjectScope(parsed.scope)
        if ('error' in targetScope) return { content: JSON.stringify({ ok: false, error: targetScope.error }), isError: true }
        const target = parsed.kind === 'topic' ? parsed.slug : parsed.id
        const capturedGen = getSelfEditGeneration()
        const blocked = await guardSelfEdit(
          {
            actionId: 'moss_bot.self_edit.memory.forget',
            title: parsed.kind === 'topic' ? '删除主题记忆' : '删除经验沉淀',
            summary: `删除${targetScope.scope === 'project' ? '项目' : '全局'}${parsed.kind === 'topic' ? '主题记忆' : '经验沉淀'}「${target}」`,
            argsPreview: JSON.stringify({ ...parsed, ...targetScope }),
            planPreview: { ...parsed, ...targetScope },
          },
          ctx.signal,
        )
        if (blocked) return blocked
        const beforeWrite = (): void => {
          assertNotAborted(ctx.signal)
          if (!getSelfEditEnabled() || getSelfEditGeneration() !== capturedGen) {
            throw codedError('E_SELF_EDIT_REVOKED', '维护模式已退出或会话已变更，已取消记忆删除')
          }
        }
        const overview =
          parsed.kind === 'topic'
            ? await forgetMemoryTopic(parsed.slug, { ...targetScope, beforeWrite })
            : await forgetMemoryLesson(parsed.id, { ...targetScope, beforeWrite })
        options.onMemoryChanged(overview)
        return JSON.stringify({ ok: true, removed: { ...parsed, ...targetScope } })
      },
    },
    {
      name: 'moss_bot_skill_manage',
      label: '管理自定义与提炼技能',
      description:
        '仅在用户开启「编辑模式」后可用：保存/修订（始终存为停用草稿，需单独 toggle 审批启用）、启停或删除自定义与记忆提炼技能（严禁编辑或删除内置技能内容）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['action'],
        properties: {
          action: { type: 'string', enum: ['save', 'toggle', 'delete'] },
          slug: { type: 'string' },
          name: { type: 'string' },
          description: { type: 'string' },
          content: { type: 'string' },
          enabled: { type: 'boolean', description: '仅用于 toggle 操作；save 始终存为停用草稿' },
        },
      },
      loadMode: 'essential',
      execute: async (args, ctx) => {
        assertNotAborted(ctx.signal)
        const parsed = nativeSkillManageSchema.parse(args)
        const targetSlug = parsed.slug ?? parsed.action
        const existing = parsed.slug ? readMossBotSkill(parsed.slug, options.dispatcher) : null
        if ((parsed.action === 'save' || parsed.action === 'delete') && existing?.builtin) {
          return { content: JSON.stringify({ ok: false, error: '内置技能受保护，不能编辑或删除' }), isError: true }
        }
        const summary =
          parsed.action === 'save'
            ? `保存技能「${parsed.name}」`
            : parsed.action === 'toggle'
              ? `${parsed.enabled ? '启用' : '停用'}技能「${existing?.name ?? parsed.slug}」`
              : `删除技能「${existing?.name ?? parsed.slug}」`
        const blocked = await guardSelfEdit(
          {
            actionId: `moss_bot.self_edit.skill.${parsed.action}`,
            title: parsed.action === 'delete' ? '删除技能' : parsed.action === 'toggle' ? '切换技能状态' : '保存技能',
            summary,
            argsPreview: JSON.stringify({
              action: parsed.action,
              slug: targetSlug,
              ...(parsed.action === 'save'
                ? { name: parsed.name, description: parsed.description, contentPreview: parsed.content.slice(0, 300), enabled: false }
                : {}),
              ...(parsed.action === 'toggle' ? { enabled: parsed.enabled } : {}),
            }),
            planPreview: parsed,
          },
          ctx.signal,
        )
        if (blocked) return blocked
        if (parsed.action === 'save') {
          const res = await saveMossBotSkill(
            {
              slug: parsed.slug,
              name: parsed.name,
              description: parsed.description,
              content: parsed.content,
              // Always save as a disabled draft so enabling requires a separate explicit `toggle` approval.
              enabled: false,
            },
            options.dispatcher,
          )
          options.onSkillsChanged?.(res.skills)
          return JSON.stringify({
            ok: true,
            action: 'save',
            skill: { slug: res.skill.slug, name: res.skill.name, enabled: res.skill.enabled },
          })
        }
        if (parsed.action === 'toggle') {
          const skills = await toggleMossBotSkill(parsed.slug, parsed.enabled, options.dispatcher)
          options.onSkillsChanged?.(skills)
          return JSON.stringify({ ok: true, action: 'toggle', slug: parsed.slug, enabled: parsed.enabled })
        }
        const skills = await deleteMossBotSkill(parsed.slug, options.dispatcher)
        options.onSkillsChanged?.(skills)
        return JSON.stringify({ ok: true, action: 'delete', slug: parsed.slug })
      },
    },
    {
      name: 'moss_bot_template_delete',
      label: '删除自定义便利贴模板',
      description: '仅在用户开启「编辑模式」后可用：删除用户自定义的便利贴模板（内置模板受保护不可删除）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: { id: { type: 'string' } },
      },
      loadMode: 'essential',
      execute: async (args, ctx) => {
        assertNotAborted(ctx.signal)
        const { id } = schemas.mossBotTemplateDelete.parse(args)
        const target = listStickyTemplates().find((tpl) => tpl.id === id)
        if (target?.builtin) {
          return { content: JSON.stringify({ ok: false, error: '内置模板受保护，不能删除' }), isError: true }
        }
        const blocked = await guardSelfEdit(
          {
            actionId: 'moss_bot.self_edit.template.delete',
            title: '删除自定义便利贴模板',
            summary: target ? `删除自定义模板「${target.name}」` : `删除自定义模板「${id}」`,
            argsPreview: JSON.stringify({ id }),
            planPreview: { id, name: target?.name },
          },
          ctx.signal,
        )
        if (blocked) return blocked
        const templates = await deleteStickyTemplate(id)
        options.onTemplatesChanged?.(templates)
        return JSON.stringify({ ok: true, deleted: id })
      },
    },
    {
      name: 'moss_bot_memory_remember',
      label: '记录个人创作记忆',
      description:
        '追加用户的长期审美偏好（scope=profile，只追加不覆盖原有内容）或保存独立主题/角色/配方记忆（scope=topic）。严禁记录 API Key 或密码。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['scope', 'content'],
        properties: {
          scope: { type: 'string', enum: ['profile', 'topic'] },
          memoryScope: { type: 'string', enum: ['global', 'project'], description: '仅 topic 有效，默认 global' },
          title: { type: 'string' },
          slug: { type: 'string' },
          content: { type: 'string' },
        },
      },
      loadMode: 'essential',
      execute: async (args, ctx) => {
        assertNotAborted(ctx.signal)
        const parsed = nativeMemoryRememberSchema.parse(args)
        const targetScope = parsed.scope === 'topic' ? resolveToolProjectScope(parsed.memoryScope) : { scope: 'global' as const }
        if ('error' in targetScope) return { content: JSON.stringify({ ok: false, error: targetScope.error }), isError: true }
        const blocked = await guardNativeWrite(
          {
            actionId: 'moss_bot.memory.remember',
            packId: 'moss_bot.memory',
            title: '记录个人创作记忆',
            summary:
              parsed.scope === 'profile'
                ? '追加个人创作画像'
                : `保存${targetScope.scope === 'project' ? '项目' : '全局'}主题记忆「${parsed.title?.trim() || '创作笔记'}」`,
            argsPreview: JSON.stringify({ kind: parsed.scope, ...targetScope, title: parsed.title, slug: parsed.slug }),
          },
          ctx.signal,
        )
        if (blocked) return blocked
        if (parsed.scope === 'profile') {
          const overview = await appendMemoryProfileNote(parsed.content)
          options.onMemoryChanged(overview)
          return JSON.stringify({ ok: true, scope: 'profile' })
        }
        const title = parsed.title?.trim() || '创作笔记'
        const res = await saveMemoryTopic({ title, slug: parsed.slug, content: parsed.content, ...targetScope })
        options.onMemoryChanged(res.overview)
        return JSON.stringify({ ok: true, ...targetScope, topic: { slug: res.topic.slug, title: res.topic.title } })
      },
    },
    {
      name: 'moss_bot_studio_settings_read',
      label: '读取非敏感系统配置',
      description: '读取严格白名单的 10 项非敏感 MossStudio 设置（不含任何 API Key / Token / SSH 密码）。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      loadMode: 'essential',
      execute: (_args, ctx) => {
        assertNotAborted(ctx.signal)
        if (isMaintenance && !getSelfEditEnabled()) {
          return { content: JSON.stringify({ ok: false, error: '请先开启「维护模式」' }), isError: true }
        }
        return JSON.stringify({ ok: true, settings: readSafeMaintenanceSettings(getSettings()) })
      },
    },
    {
      name: 'moss_bot_studio_settings_update',
      label: '修改非敏感系统配置',
      description:
        '修改严格白名单的 10 项非敏感 MossStudio 设置（功能开关含 workerHostsEnabled、主题、动效、网络模式、下载并发），每次均需单次确认卡批准。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          remoteHostsEnabled: { type: 'boolean' },
          workerHostsEnabled: { type: 'boolean' },
          gbcEnabled: { type: 'boolean' },
          trainingEnabled: { type: 'boolean' },
          externalImageEditEnabled: { type: 'boolean' },
          lanWebEnabled: { type: 'boolean' },
          theme: { type: 'string', enum: ['system', 'light', 'dark'] },
          uiAnimation: { type: 'string', enum: ['system', 'on', 'off'] },
          networkMode: { type: 'string', enum: ['auto', 'direct', 'mirror'] },
          modelDownloadConcurrency: { type: 'integer', minimum: 1, maximum: 16 },
        },
      },
      loadMode: 'essential',
      execute: async (args, ctx) => {
        assertNotAborted(ctx.signal)
        const patch = maintenanceSettingsUpdateSchema.parse(args)
        const beforeFull = readSafeMaintenanceSettings(getSettings())
        const beforeDiff: Record<string, unknown> = {}
        const afterDiff: Record<string, unknown> = {}
        for (const key of Object.keys(patch) as Array<keyof typeof patch>) {
          beforeDiff[key] = beforeFull[key]
          afterDiff[key] = patch[key]
        }
        const capturedGen = getSelfEditGeneration()
        const blocked = await guardSharedOpsWrite(
          {
            actionSuffix: 'studio_settings',
            title: '修改 MossStudio 系统配置',
            summary: `修改配置项：${Object.keys(patch).join(', ')}`,
            argsPreview: JSON.stringify({ before: beforeDiff, after: afterDiff }),
            planPreview: { before: beforeDiff, after: afterDiff },
          },
          ctx.signal,
        )
        if (blocked) return blocked
        assertNotAborted(ctx.signal)
        if (isMaintenance && (!getSelfEditEnabled() || getSelfEditGeneration() !== capturedGen)) {
          return { content: JSON.stringify({ ok: false, error: '维护模式已退出或会话已变更，已取消配置修改' }), isError: true }
        }
        const before = getSettings()
        const updated = updateSettings(patch)
        if (before.theme !== updated.theme) nativeTheme.themeSource = updated.theme
        emit(Events.settingsChanged, updated)
        return JSON.stringify({ ok: true, settings: readSafeMaintenanceSettings(updated) })
      },
    },
    {
      name: 'moss_bot_remote_host_save',
      label: '新增或更新远端 SSH/Worker 主机',
      description:
        '可直接粘贴 sshCommand（如 ssh -p 12345 root@a.pinggy.io）或填 host/user/port 配置无密码 SSH / GPU Worker 远程主机（默认使用本机默认 SSH 密钥/agent）。严禁要求用户粘贴私钥正文、密码、HF Token 或 -i/-o 参数；每次均需单次确认卡批准。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['name'],
        properties: {
          id: { type: 'string', description: '可选：更新已有主机编号（ssh-...）' },
          name: { type: 'string' },
          sshCommand: { type: 'string', description: '可选：如 ssh -p 12345 root@a.pinggy.io（仅解析 user/host/port，拒绝 -i/-o）' },
          host: { type: 'string' },
          user: { type: 'string' },
          port: { type: 'integer', minimum: 1, maximum: 65535 },
          authMethod: { type: 'string', enum: ['identityFile'] },
          identityFile: { type: 'string', description: '可选：通常留空以使用本机默认 SSH 密钥；禁止传入私钥正文' },
          remoteBackend: { type: 'string', enum: ['moss-ssh', 'worker-daemon'] },
          workerDiscoveryPath: { type: 'string' },
          workerWorkflow: { type: 'string' },
          trainerRoot: { type: 'string' },
          engineRoot: { type: 'string' },
          outputRoot: { type: 'string' },
          modelPath: { type: 'string' },
          instanceRoot: { type: 'string' },
          modelsRoot: { type: 'string' },
        },
      },
      loadMode: 'essential',
      execute: async (args, ctx) => {
        assertNotAborted(ctx.signal)
        const parsed = maintenanceRemoteHostSaveSchema.parse(args)
        const cmdParsed = parsed.sshCommand ? parseSshConnectionInput(parsed.sshCommand) : null
        if (cmdParsed?.port !== undefined && parsed.port !== undefined && cmdParsed.port !== parsed.port) {
          return { content: JSON.stringify({ ok: false, error: 'SSH 指令中的端口与 port 参数冲突' }), isError: true }
        }
        const resolvedUser = cmdParsed?.user ?? parsed.user!
        const resolvedHost = cmdParsed?.host ?? parsed.host!
        const resolvedPort = cmdParsed?.port ?? parsed.port ?? 22
        const existingHost = parsed.id ? getTrainingHost(getSettings(), parsed.id) : undefined
        if (existingHost && existingHost.authMethod === 'password') {
          return {
            content: JSON.stringify({ ok: false, error: '该远程主机使用密码认证，Bot 工具不能覆盖或清除已保存的密码' }),
            isError: true,
          }
        }
        // Never echo `identityFile` path or any key material in approval previews or LLM tool results.
        const preview = {
          ...(parsed.id ? { id: parsed.id } : {}),
          name: parsed.name,
          target: `${resolvedUser}@${resolvedHost}:${resolvedPort}`,
          auth: 'local-ssh-key',
          ...(parsed.remoteBackend ? { remoteBackend: parsed.remoteBackend } : {}),
          trainerRoot: parsed.trainerRoot,
        }
        const capturedGen = getSelfEditGeneration()
        const blocked = await guardSharedOpsWrite(
          {
            actionSuffix: 'remote_host_save',
            title: parsed.id ? '更新远程主机配置' : '添加远程主机',
            summary: `${parsed.id ? '更新' : '添加'}远程主机「${parsed.name}」（${preview.target}）`,
            argsPreview: JSON.stringify(preview),
            planPreview: preview,
          },
          ctx.signal,
        )
        if (blocked) return blocked
        assertNotAborted(ctx.signal)
        if (isMaintenance && (!getSelfEditEnabled() || getSelfEditGeneration() !== capturedGen)) {
          return { content: JSON.stringify({ ok: false, error: '维护模式已退出或会话已变更，已取消远程主机配置' }), isError: true }
        }
        const rechecked = parsed.id ? getTrainingHost(getSettings(), parsed.id) : undefined
        if (rechecked && rechecked.authMethod === 'password') {
          return {
            content: JSON.stringify({ ok: false, error: '该远程主机已改为密码认证，已取消覆盖' }),
            isError: true,
          }
        }
        invalidateCatalog()
        const saved = saveTrainingHost({
          id: parsed.id,
          name: parsed.name,
          host: resolvedHost,
          user: resolvedUser,
          port: resolvedPort,
          authMethod: 'identityFile',
          identityFile: parsed.identityFile,
          remoteBackend: parsed.remoteBackend,
          workerDiscoveryPath: parsed.workerDiscoveryPath,
          workerWorkflow: parsed.workerWorkflow,
          trainerRoot: parsed.trainerRoot,
          engineRoot: parsed.engineRoot,
          outputRoot: parsed.outputRoot,
          modelPath: parsed.modelPath,
          instanceRoot: parsed.instanceRoot,
          modelsRoot: parsed.modelsRoot,
        })
        emit(Events.hostsChanged, { id: saved.id })
        return JSON.stringify({
          ok: true,
          host: {
            id: saved.id,
            name: saved.name,
            target: `${saved.user}@${saved.host}:${saved.port}`,
            auth: 'local-ssh-key',
            remoteBackend: saved.remoteBackend,
            status: saved.status,
          },
        })
      },
    },
    {
      name: 'moss_bot_remote_engine_install',
      label: '安装远端推理引擎',
      description:
        '使用 MossStudio 内置安全安装器在指定的 Linux x86_64 SSH 主机上安装或更新推理引擎（无任意 shell 执行）。默认推荐省略 variant 或传 "bundled"（自带匹配 CUDA/cuBLASLt 运行库，兼容 Colab 等系统库较旧的主机）；仅在确认系统 cuBLASLt >= 13.6 时才传 "system-cuda"。每次均需单次确认卡批准，并会实时推送安装进度。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['hostId'],
        properties: {
          hostId: { type: 'string' },
          channel: { type: 'string', enum: ['stable', 'dev'] },
          flavour: { type: 'string', enum: ['cu12', 'cu13'] },
          variant: { type: 'string', enum: ['system-cuda', 'bundled'] },
          architecture: { type: 'string', enum: ['auto', 'standard', 'sm70'] },
          releaseTag: { type: 'string' },
        },
      },
      loadMode: 'essential',
      execute: async (args, ctx) => {
        assertNotAborted(ctx.signal)
        const { hostId, ...installOptions } = remoteEngineInstallToolSchema.parse(args)
        const host = getTrainingHost(getSettings(), hostId)
        if (!host || host.kind !== 'ssh') {
          return { content: JSON.stringify({ ok: false, error: `找不到 SSH 远程主机：${hostId}` }), isError: true }
        }
        const preview = {
          hostId: host.id,
          name: host.name,
          target: `${host.user}@${host.host}:${host.port}`,
          options: installOptions,
        }
        const approvedHostBinding = snapshotHostBinding(host)
        const capturedGen = getSelfEditGeneration()
        const blocked = await guardSharedOpsWrite(
          {
            actionSuffix: 'remote_engine_install',
            title: '安装远端推理引擎',
            summary: `在「${host.name}」（${preview.target}）安装或更新 MossStudio 推理引擎`,
            argsPreview: JSON.stringify(preview),
            planPreview: preview,
          },
          ctx.signal,
        )
        if (blocked) return blocked
        assertNotAborted(ctx.signal)
        if (isMaintenance && (!getSelfEditEnabled() || getSelfEditGeneration() !== capturedGen)) {
          return { content: JSON.stringify({ ok: false, error: '维护模式已退出或会话已变更，已取消远端引擎安装' }), isError: true }
        }
        const freshHost = getTrainingHost(getSettings(), hostId)
        if (!freshHost || freshHost.kind !== 'ssh' || snapshotHostBinding(freshHost) !== approvedHostBinding) {
          return {
            content: JSON.stringify({
              ok: false,
              error: '远程主机配置在审批期间已变更，本次审批已失效，请重新确认后再试',
              approvalInvalidated: true,
            }),
            isError: true,
          }
        }
        try {
          const installed = await installRemoteEngine(
            freshHost,
            (phase, message, percent, transfer) => emit(Events.engineRemoteProgress, { hostId, phase, message, percent, ...transfer }),
            installOptions,
          )
          invalidateCatalog()
          invalidateRemoteHello(freshHost)
          const [status, hello] = await Promise.all([
            remoteEngineInfo(hostId, true).catch((err: unknown) => ({
              online: false,
              available: false,
              version: installed.version,
              gpu: '',
              cuda: undefined,
              error: err instanceof Error ? err.message : String(err),
            })),
            remoteEngineHello(freshHost).catch(() => null),
          ])
          const cublasltError = hello?.probe?.cublasLt?.error
          emit(Events.hostsChanged, { id: hostId })
          return JSON.stringify({
            ok: true,
            hostId,
            installed: true,
            available: status.available,
            version: status.version ?? installed.version,
            path: installed.path,
            asset: installed.asset,
            gpu: status.gpu,
            cuda: status.cuda,
            ...(cublasltError
              ? {
                  cublasltError,
                  ...(installOptions.variant === 'system-cuda'
                    ? { recommendation: '检测到系统 cuBLASLt 版本不兼容，建议使用 variant: "bundled" 重新安装引擎' }
                    : {}),
                }
              : {}),
            ...(status.error ? { error: status.error } : {}),
          })
        } catch (error) {
          emit(Events.hostsChanged, { id: hostId })
          return {
            content: JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }),
            isError: true,
          }
        }
      },
    },
    {
      name: 'moss_bot_remote_models_scan',
      label: '扫描远端模型与下载进度',
      description: '只读扫描指定 SSH 远程主机上已安装的推理模型、模型套装、LoRA 与当前下载任务进度。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['hostId'],
        properties: {
          hostId: { type: 'string' },
        },
      },
      loadMode: 'essential',
      execute: async (args, ctx) => {
        assertNotAborted(ctx.signal)
        const { hostId } = remoteModelsScanToolSchema.parse(args)
        const settings = getSettings()
        const host = getTrainingHost(settings, hostId)
        if (!host || host.kind !== 'ssh') {
          return { content: JSON.stringify({ ok: false, error: `找不到 SSH 远程主机：${hostId}` }), isError: true }
        }
        try {
          const catalog = await getCatalog(settings, true)
          const [inventory, downloads] = await Promise.all([
            scanRemoteModels(host, catalog),
            refreshRemoteDownloads(hostId).catch(() => listRemoteDownloads().filter((task) => task.hostId === hostId)),
          ])
          const installedModelSet = new Set(inventory.models.filter((m) => m.installed).map((m) => m.id))
          const installedBundles = catalog.bundles
            .filter((b) =>
              [b.components.dit, b.components.textEncoder, b.components.vae, b.support].every((id) => !id || installedModelSet.has(id)),
            )
            .map((b) => ({ id: b.id, name: b.name }))
          if (installedBundles.length > 0) {
            emit(Events.modelsChanged, { reason: 'remote-scan', hostId })
          }
          return JSON.stringify({
            ok: true,
            hostId,
            root: inventory.root,
            files: inventory.files,
            installedModels: [...installedModelSet],
            installedAdapters: inventory.adapters.filter((a) => a.installed).map((a) => a.id),
            installedBundles,
            ...(inventory.workerModels ? { workerModels: inventory.workerModels.map((m) => ({ id: m.id, name: m.name })) } : {}),
            ...(inventory.defaultModelId ? { defaultModelId: inventory.defaultModelId } : {}),
            downloads: downloads.map(summarizeRemoteDownloadTask),
          })
        } catch (error) {
          return {
            content: JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }),
            isError: true,
          }
        }
      },
    },
    {
      name: 'moss_bot_remote_model_prepare',
      label: '准备远端推理模型',
      description:
        '使用 MossStudio 内置远端下载器为指定 SSH 主机下载推理模型（可传 bundleId 下载完整套装、modelId 下载目录模型/LoRA、repo 指定 HF 仓库，或留空准备默认 MOSS-Image SFT 模型）。每次均需单次确认卡批准，随后可用扫描工具轮询进度。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['hostId'],
        properties: {
          hostId: { type: 'string' },
          bundleId: { type: 'string' },
          modelId: { type: 'string' },
          repo: { type: 'string', description: '可选：Hugging Face 仓库 owner/name（默认 OpenMOSS-Team/MOSS-Image-SFT）' },
        },
      },
      loadMode: 'essential',
      execute: async (args, ctx) => {
        assertNotAborted(ctx.signal)
        const { hostId, modelId, bundleId, repo } = remoteModelPrepareToolSchema.parse(args)
        const settings = getSettings()
        const host = getTrainingHost(settings, hostId)
        if (!host || host.kind !== 'ssh') {
          return { content: JSON.stringify({ ok: false, error: `找不到 SSH 远程主机：${hostId}` }), isError: true }
        }
        const targetLabel = bundleId ? `套装 ${bundleId}` : modelId ? `模型 ${modelId}` : `仓库 ${repo ?? 'OpenMOSS-Team/MOSS-Image-SFT'}`
        const preview = {
          hostId: host.id,
          name: host.name,
          target: `${host.user}@${host.host}:${host.port}`,
          ...(bundleId ? { bundleId } : {}),
          ...(modelId ? { modelId } : {}),
          ...(repo ? { repo } : !bundleId && !modelId ? { repo: 'OpenMOSS-Team/MOSS-Image-SFT' } : {}),
        }
        const approvedHostBinding = snapshotHostBinding(host)
        const capturedGen = getSelfEditGeneration()
        const blocked = await guardSharedOpsWrite(
          {
            actionSuffix: 'remote_model_prepare',
            title: '准备远端推理模型',
            summary: `在「${host.name}」（${preview.target}）下载${targetLabel}`,
            argsPreview: JSON.stringify(preview),
            planPreview: preview,
          },
          ctx.signal,
        )
        if (blocked) return blocked
        assertNotAborted(ctx.signal)
        if (isMaintenance && (!getSelfEditEnabled() || getSelfEditGeneration() !== capturedGen)) {
          return { content: JSON.stringify({ ok: false, error: '维护模式已退出或会话已变更，已取消远端模型下载' }), isError: true }
        }
        const freshHost = getTrainingHost(getSettings(), hostId)
        if (!freshHost || freshHost.kind !== 'ssh' || snapshotHostBinding(freshHost) !== approvedHostBinding) {
          return {
            content: JSON.stringify({
              ok: false,
              error: '远程主机配置在审批期间已变更，本次审批已失效，请重新确认后再试',
              approvalInvalidated: true,
            }),
            isError: true,
          }
        }
        try {
          const catalog = await getCatalog(getSettings(), true)
          if (bundleId) {
            const bundle = catalog.bundles.find((b) => b.id === bundleId)
            if (!bundle) {
              return { content: JSON.stringify({ ok: false, error: `找不到模型套装：${bundleId}` }), isError: true }
            }
            const inventory = await scanRemoteModels(freshHost, catalog)
            const installedSet = new Set(inventory.models.filter((m) => m.installed).map((m) => m.id))
            const partIds = [
              ...new Set([bundle.components.dit, bundle.components.textEncoder, bundle.components.vae, bundle.support].filter(Boolean)),
            ]
            const tasks = []
            for (const partId of partIds) {
              if (installedSet.has(partId)) continue
              const entry = catalog.models.find((m) => m.id === partId)
              if (!entry) continue
              assertNotAborted(ctx.signal)
              const currentMode = getPermissionMode()
              if (currentMode === 'readonly' || currentMode === 'plan') {
                return {
                  content: JSON.stringify({
                    ok: false,
                    error: '操作许可模式已变更，已停止后续模型下载',
                    permissionMode: currentMode,
                    started: tasks.length,
                    tasks,
                  }),
                  isError: true,
                }
              }
              if (isMaintenance && (!getSelfEditEnabled() || getSelfEditGeneration() !== capturedGen)) {
                return {
                  content: JSON.stringify({
                    ok: false,
                    error: '维护模式已退出或会话已变更，已停止后续模型下载',
                    selfEditInvalidated: true,
                    started: tasks.length,
                    tasks,
                  }),
                  isError: true,
                }
              }
              const currentHost = getTrainingHost(getSettings(), hostId)
              if (!currentHost || currentHost.kind !== 'ssh' || snapshotHostBinding(currentHost) !== approvedHostBinding) {
                return {
                  content: JSON.stringify({
                    ok: false,
                    error: '远程主机配置已变更，已停止后续模型下载',
                    approvalInvalidated: true,
                    started: tasks.length,
                    tasks,
                  }),
                  isError: true,
                }
              }
              tasks.push(summarizeRemoteDownloadTask(await prepareRemoteModel(currentHost, entry)))
            }
            emit(Events.hostsChanged, { id: hostId })
            return JSON.stringify({ ok: true, hostId, bundleId, started: tasks.length, tasks })
          }
          if (modelId) {
            const entry = catalog.models.find((m) => m.id === modelId) ?? catalog.adapters.find((a) => a.id === modelId)
            if (!entry) {
              return { content: JSON.stringify({ ok: false, error: `找不到目录模型或 LoRA：${modelId}` }), isError: true }
            }
            const task = await prepareRemoteModel(freshHost, entry)
            emit(Events.hostsChanged, { id: hostId })
            return JSON.stringify({ ok: true, hostId, tasks: [summarizeRemoteDownloadTask(task)] })
          }
          const task = await prepareRemoteDefaultModel(freshHost, repo)
          emit(Events.hostsChanged, { id: hostId })
          return JSON.stringify({ ok: true, hostId, tasks: [summarizeRemoteDownloadTask(task)] })
        } catch (error) {
          emit(Events.hostsChanged, { id: hostId })
          return {
            content: JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }),
            isError: true,
          }
        }
      },
    },
    {
      name: 'moss_bot_bookmark_list',
      label: '查看顶端全局书签',
      description: '读取画板顶端的全局持久状态书签与全部自定义/Bot 提醒书签（只读）。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      loadMode: 'essential',
      execute: (_args, ctx) => {
        assertNotAborted(ctx.signal)
        const state = listBookmarks()
        const neutralize = (value: string): string => value.replace(/<{3,}/g, '‹‹‹').replace(/>{3,}/g, '›››')
        return JSON.stringify({
          visibleBuiltins: state.visibleBuiltins,
          untrusted: true,
          items: state.items.map((item) => ({
            id: item.id,
            kind: item.kind,
            source: item.source,
            tone: item.tone,
            excerpt: `<<<UNTRUSTED_BOOKMARK_DATA>>>\n标题：${neutralize(item.title)}${item.dueHint ? `\n标签：${neutralize(item.dueHint)}` : ''}\n说明：${neutralize(item.detail)}\n<<<END_UNTRUSTED_BOOKMARK_DATA>>>`,
            updatedAt: item.updatedAt,
          })),
        })
      },
    },
    {
      name: 'moss_bot_bookmark_pin',
      label: '添加或更新顶端提醒书签',
      description:
        '在画板顶端书签栏新增或更新由 Bot 维护的跨项目提醒、状态或备忘（最多 8 条，仅纯文本）。传 id 可更新已有 Bot 书签。不能修改内置书签显隐、用户书签或便利贴钉选。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['title'],
        properties: {
          id: { type: 'string', description: '可选：已有 Bot 书签编号（bmk-...）' },
          kind: { type: 'string', enum: ['reminder', 'status', 'note'], description: '默认 reminder' },
          title: { type: 'string', description: '简洁标题（1–24 字）' },
          detail: { type: 'string', description: '说明正文（纯文本，最多 1000 字）' },
          tone: { type: 'string', enum: ['surface', 'accent', 'ok', 'warn', 'danger'], description: '语义色调' },
          dueHint: { type: 'string', description: '可选短提示标签（如 出图前、待复盘）' },
        },
      },
      loadMode: 'essential',
      execute: async (args, ctx) => {
        assertNotAborted(ctx.signal)
        const parsed = nativeBookmarkPinSchema.parse(args)
        const sanitizedTitle = sanitizeBookmarkText(parsed.title, 24, false)
        if (!sanitizedTitle) {
          return { content: JSON.stringify({ ok: false, error: '书签标题不能为空。' }), isError: true }
        }
        const sanitizedDetail = sanitizeBookmarkText(parsed.detail, 1000, true)
        const sanitizedDueHint = parsed.dueHint ? sanitizeBookmarkText(parsed.dueHint, 16, false) : ''
        const sanitized = {
          ...(parsed.id ? { id: parsed.id } : {}),
          kind: parsed.kind,
          title: sanitizedTitle,
          detail: sanitizedDetail,
          tone: parsed.tone,
          ...(sanitizedDueHint ? { dueHint: sanitizedDueHint } : {}),
        }
        const initialMode = getPermissionMode()
        const blocked = await guardBookmarkWrite(
          {
            actionId: 'moss_bot.bookmarks.pin',
            title: sanitized.id ? '更新顶端书签' : '添加顶端提醒书签',
            summary: `${sanitized.id ? '更新' : '添加'}顶端书签「${sanitized.title}」`,
            argsPreview: JSON.stringify(sanitized),
            planPreview: sanitized,
          },
          ctx.signal,
        )
        if (blocked) return blocked
        try {
          const res = await upsertBookmark(sanitized, 'bot', {
            beforeWrite: () => {
              assertNotAborted(ctx.signal)
              const currentMode = getPermissionMode()
              if (currentMode === 'readonly' || currentMode === 'plan' || (initialMode === 'auto' && currentMode === 'confirm')) {
                throw codedError('BOOKMARK_MODE_CHANGED', '权限模式已变更，已取消顶端书签修改')
              }
            },
          })
          options.onBookmarksChanged?.(res.bookmarks)
          return JSON.stringify({ ok: true, created: res.created, item: res.item })
        } catch (error) {
          return {
            content: JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }),
            isError: true,
          }
        }
      },
    },
    {
      name: 'moss_bot_bookmark_unpin',
      label: '移除顶端 Bot 书签',
      description: '移除由 Bot 自己添加的顶端提醒/状态/备忘书签。不能删除用户创建的书签或便利贴钉选。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: {
          id: { type: 'string', description: 'Bot 书签编号（bmk-...）' },
        },
      },
      loadMode: 'essential',
      execute: async (args, ctx) => {
        assertNotAborted(ctx.signal)
        const parsed = nativeBookmarkUnpinSchema.parse(args)
        const initialMode = getPermissionMode()
        const blocked = await guardBookmarkWrite(
          {
            actionId: 'moss_bot.bookmarks.unpin',
            title: '移除顶端 Bot 书签',
            summary: `移除 Bot 顶端书签 ${parsed.id}`,
            argsPreview: JSON.stringify(parsed),
            planPreview: parsed,
          },
          ctx.signal,
        )
        if (blocked) return blocked
        try {
          const res = await removeBookmark(parsed.id, 'bot', {
            beforeWrite: () => {
              assertNotAborted(ctx.signal)
              const currentMode = getPermissionMode()
              if (currentMode === 'readonly' || currentMode === 'plan' || (initialMode === 'auto' && currentMode === 'confirm')) {
                throw codedError('BOOKMARK_MODE_CHANGED', '权限模式已变更，已取消顶端书签修改')
              }
            },
          })
          if (res.removed) options.onBookmarksChanged?.(res.bookmarks)
          return JSON.stringify({ ok: true, removed: res.removed, id: parsed.id })
        } catch (error) {
          return {
            content: JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }),
            isError: true,
          }
        }
      },
    },
  ]

  if (options.role === 'concierge' && options.dispatchWorker && options.readWorkerStatus) {
    const dispatchWorker = options.dispatchWorker
    const readWorkerStatus = options.readWorkerStatus
    nativeTools.push(
      {
        name: 'moss_bot_delegate_task',
        label: '委派后台子助手',
        description:
          '将耗时的多步创作、批量出图、分镜策划或系列整理异步交给 Moss Bot 内部的可复用后台子助手线程（复用同一 projectKey 的上下文缓存），主对话立即回复不阻塞。注意：这是 Moss Bot 内部子助手，不是 MossStudio 的远程主机 / Worker 远程主机。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          required: ['projectKey', 'title', 'prompt'],
          properties: {
            projectKey: { type: 'string', description: '稳定的课题标识，如 poster-summer，同类续改复用同一标识' },
            title: { type: 'string', description: '任务简短标题' },
            prompt: { type: 'string', description: '交给后台子助手执行的完整任务说明' },
          },
        },
        loadMode: 'essential',
        execute: async (args, ctx) => {
          assertNotAborted(ctx.signal)
          const parsed = nativeWorkerDispatchSchema.parse(args)
          const blocked = await guardNativeWrite(
            {
              actionId: 'moss_bot.delegate.task',
              packId: 'moss_bot.delegate',
              title: '委派后台子助手',
              summary: `委派后台任务「${parsed.title}」`,
              argsPreview: JSON.stringify({ projectKey: parsed.projectKey, title: parsed.title }),
            },
            ctx.signal,
          )
          if (blocked) return blocked
          return JSON.stringify(await dispatchWorker(parsed))
        },
      },
      {
        name: 'moss_bot_delegate_status',
        label: '查看后台子助手状态',
        description:
          '仅查看 Moss Bot 内部派发的异步后台子助手线程状态与最新结果。注意：绝对不要用此工具查询 MossStudio 的远程主机或 GPU Worker 节点（应使用 remote__hosts__*）。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: { threadId: { type: 'string' } },
        },
        loadMode: 'essential',
        execute: (args, ctx) => {
          assertNotAborted(ctx.signal)
          const { threadId } = nativeWorkerStatusSchema.parse(args)
          return JSON.stringify(readWorkerStatus(threadId))
        },
      },
    )
  }

  const scopedNativeTools = nativeTools.filter((tool) => {
    if (options.unattended && !READ_ONLY_NATIVE_TOOLS.has(tool.name) && !UNATTENDED_NATIVE_WRITES.has(tool.name)) return false
    if (isMaintenance) {
      if (tool.name === 'moss_pack_describe' || tool.name === 'moss_pack_invoke') return false
      return !CREATIVE_ONLY_NATIVE_NAMES.has(tool.name)
    }
    if (SELF_EDIT_TOOL_NAMES.has(tool.name)) return false
    if (OPS_SHARED_TOOL_NAMES.has(tool.name) && options.role !== 'concierge') return false
    if (WORKER_ALLOWED_OPS_READ_NAMES.has(tool.name) && options.role !== 'concierge' && options.role !== 'worker') return false
    if (options.packs) {
      const ownerPack = NATIVE_TOOL_TO_PACK[tool.name]
      if (ownerPack && ownerPack !== 'maintenance' && !effectivePackSet.has(ownerPack)) return false
    }
    return true
  })

  const readDedup = createTurnReadDedup(options.getTurnId)
  const mutatingCapabilityWireNames = new Set<string>(
    projected.actions.filter((action) => isMutatingEffects(action.effects)).map((action) => capabilityWireName(action.id)),
  )
  const wrapToolWithReadDedup = (tool: OmpHostToolDef, isMutating: boolean): OmpHostToolDef => ({
    ...tool,
    execute: async (args, ctx) => {
      if (DEDUP_READ_TOOLS.has(tool.name)) {
        const guard = readDedup.checkRead(tool.name, args)
        if (guard.blocked) {
          return {
            content: JSON.stringify({ ok: false, deduplicated: true, hint: DEDUP_HINT }),
            isError: false,
          }
        }
        try {
          const outcome = await tool.execute(args, ctx)
          if (ctx.signal.aborted || (typeof outcome === 'object' && outcome !== null && outcome.isError === true)) {
            guard.rollback()
          }
          return outcome
        } catch (error) {
          guard.rollback()
          throw error
        }
      }
      if (isMutating) {
        const startTurnId = options.getTurnId?.() ?? null
        readDedup.invalidate(startTurnId)
        try {
          return await tool.execute(args, ctx)
        } finally {
          readDedup.invalidate(startTurnId)
        }
      }
      return tool.execute(args, ctx)
    },
  })

  const sortedTools = [
    ...scopedNativeTools.map((tool) => {
      const wrapped = wrapToolWithReadDedup(tool, !READ_ONLY_NATIVE_TOOLS.has(tool.name))
      const ownerPack = NATIVE_TOOL_TO_PACK[tool.name]
      if (isMaintenance || !ownerPack || ownerPack === 'maintenance' || ownerPack === 'core') return wrapped
      return {
        ...wrapped,
        execute: async (args: Record<string, unknown>, ctx: Parameters<OmpHostToolDef['execute']>[1]) => {
          // Positive allowlist check so stale live slots keep enforcing removed packs even after another slot folds.
          if (!getLiveEffectivePacks().has(ownerPack)) {
            return {
              content: JSON.stringify({
                ok: false,
                code: 'E_PACK_DISABLED',
                packId: ownerPack,
                error: `工具集「${ownerPack}」当前已停用，如需调用请先在项目工具集中启用`,
              }),
              isError: true,
            }
          }
          return wrapped.execute(args, ctx)
        },
      }
    }),
    ...capabilityTools.map(({ tool, packId, actionId }) => {
      const wrapped = wrapToolWithReadDedup(tool, mutatingCapabilityWireNames.has(tool.name))
      // Enforce live feature-flag & tool-pack gates OUTSIDE read dedup so disabling a pack mid-turn never serves stale cache.
      return {
        ...wrapped,
        execute: async (args: Record<string, unknown>, ctx: Parameters<OmpHostToolDef['execute']>[1]) => {
          assertNotAborted(ctx.signal)
          const livePack = options.dispatcher.registry.getPack(packId)
          if (livePack?.featureFlag && (getSettings() as unknown as Record<string, unknown>)[livePack.featureFlag] !== true) {
            const hint = FEATURE_FLAG_HINTS[livePack.featureFlag]
            return {
              content: JSON.stringify({
                ok: false,
                code: 'E_FEATURE_OFF',
                error: `功能「${hint?.name ?? livePack.title}」当前关闭，请提示用户在「${hint?.toggle ?? '设置 › 功能'}」开启`,
              }),
              isError: true,
            }
          }
          const toolPack = resolveActionToolPack(packId, actionId)
          // Positive allowlist check so stale live slots keep enforcing removed packs even after another slot folds.
          if (!isMaintenance && toolPack && toolPack !== 'core' && !getLiveEffectivePacks().has(toolPack)) {
            return {
              content: JSON.stringify({
                ok: false,
                code: 'E_PACK_DISABLED',
                packId: toolPack,
                error: `工具集「${toolPack}」当前已停用，如需调用请先在项目工具集中启用`,
              }),
              isError: true,
            }
          }
          return wrapped.execute(args, ctx)
        },
      }
    }),
  ].sort((a, b) => a.name.localeCompare(b.name))

  const pureChat = options.role === 'concierge' && options.agentMode === 'chat'
  return {
    tools: pureChat ? [] : sortedTools,
    policySignature,
    capabilityCount: pureChat ? 0 : capabilityTools.length,
    capabilityDirectory: pureChat ? '' : capabilityDirectory,
    skillDirectory: pureChat ? '' : skillDirectory,
    packs: pureChat ? [] : effectivePacks,
  }
}
