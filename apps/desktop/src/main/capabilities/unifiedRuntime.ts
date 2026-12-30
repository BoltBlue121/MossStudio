import { randomUUID } from 'node:crypto'
import type { AgentMode, AiToolCall, AiToolResult } from '@shared/ai'
import {
  UNIFIED_TOOL_BY_ID,
  UNIFIED_TOOL_CATALOG,
  capabilityFail,
  capabilityOk,
  computeToolAnnotations,
  fromLegacyAiToolResult,
  fromWireName,
  makeHandoffHint,
  projectUnifiedCatalog,
  resolveUnifiedTarget,
  toWireName,
  type AgentPermissionMode,
  type CapabilityCallSource,
  type CapabilityResult,
  type GatewayChannelId,
  type ToolAnnotations,
  type ToolDeliveryMode,
  type UnifiedOperationSpec,
  type UnifiedToolSpec,
} from '@shared/capabilities'
import type { MossBotBookmarkKind, MossBotMemoryLessonStatus, MossBotMemoryScope, MossBotStickyCard } from '@shared/mossBot'
import { schemas } from '@shared/schemas'
import type { Settings } from '@shared/types'
import { errorCode } from '../lib/codedError'
import { deleteStickyCard, listBoards, toggleStickyLink, upsertStickyCard } from '../mossBot/boardStore'
import { listBookmarks, removeBookmark, upsertBookmark } from '../mossBot/bookmarkStore'
import {
  appendMemoryLesson,
  appendMemoryProfileNote,
  buildScopedMemoryDigest,
  forgetMemoryLesson,
  forgetMemoryTopic,
  getMemoryRevisionKey,
  getScopedMemoryOverview,
  recallMemory,
  saveMemoryProfile,
  saveMemoryTopic,
  saveProjectMemorySummary,
  updateMemoryLesson,
  validateMemoryProjectId,
  zoomScopedMemory,
} from '../mossBot/memoryStore'
import {
  deleteMossBotSkill,
  listMossBotSkills,
  readMossBotSkill,
  saveDistilledSkill,
  saveMossBotSkill,
  toggleMossBotSkill,
} from '../mossBot/skillStore'
import { deleteStickyTemplate, listStickyTemplates, saveStickyTemplate } from '../mossBot/templateStore'
import { getSettings, updateSettings } from '../services/settings'
import { recordCapabilityAudit } from './audit'
import type { ApprovalHandler, MainCapabilityDispatcher } from './dispatcher'
import { externalSessionRegistry } from './externalSessions'

/**
 * Single Unified Execution Runtime shared by Moss Bot (OMP RPC) and External
 * Agents (MCP JSON-RPC).
 *
 * Guarantees identical tool schemas, 4-level permission enforcement
 * (`readonly` / `plan` / `confirm` / `auto`), 4-channel risk-tiered meta
 * gateway (`tools.describe` / `tools.read` / `tools.apply` / `tools.maintain`),
 * scoped L2/L3/L4 memory access, and unified `CapabilityResult` across both
 * callers while preserving independent caller identities & approval queues.
 */

export interface UnifiedExecutionContext {
  source: 'moss-bot' | 'external-agent'
  sessionRef?: string
  conversationId?: string
  permissionMode: AgentPermissionMode
  delivery: ToolDeliveryMode
  /** Exact authorized leaf `originalId`s computed from domain grants + flags. */
  allowedOriginalIds: ReadonlySet<string>
  /** Authorized memory scopes (`project`, `global`). Empty = memory disallowed. */
  allowedMemoryScopes: readonly MossBotMemoryScope[]
  /** Server-verified project binding for this session/thread. */
  boundProjectId?: string
  /** Monotonic binding/project epoch used to invalidate stale approvals. */
  bindingEpoch?: number
  /** Active sticky board id (when acting on workspace stickies). */
  boardId?: string
  /** Enforce strict 3-tool bot-only delegation projection. */
  botOnly?: boolean
  unattended?: boolean
  signal?: AbortSignal
  requestApproval?: ApprovalHandler
  runInRenderer?: (call: AiToolCall, mode: AgentMode, conversationId?: string) => Promise<AiToolResult>
}

export interface UnifiedWireToolDefinition {
  id: string
  name: string
  title: string
  description: string
  inputSchema: Record<string, unknown>
  annotations: ToolAnnotations
}

const SAFE_READ_SETTING_KEYS: readonly (keyof Settings)[] = [
  'theme',
  'language',
  'uiScale',
  'uiAnimation',
  'networkMode',
  'remoteHostsEnabled',
  'workerHostsEnabled',
  'trainingEnabled',
  'gbcEnabled',
  'toolHubEnabled',
  'externalAgentsEnabled',
  'mossBotEnabled',
  'externalImageEditEnabled',
  'engineAutoUpdate',
  'desktopNotifications',
]

const SAFE_EDIT_SETTING_KEYS = new Set<keyof Settings>([
  'theme',
  'uiScale',
  'uiAnimation',
  'desktopNotifications',
  'engineAutoUpdate',
  'toolHubEnabled',
  'gbcEnabled',
  'trainingEnabled',
  'remoteHostsEnabled',
  'workerHostsEnabled',
])

const GATEWAY_IDS = new Set(['tools.describe', 'tools.read', 'tools.apply', 'tools.maintain'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function buildGatewayInputSchema(toolId: string): Record<string, unknown> {
  if (toolId === 'tools.describe') {
    return {
      type: 'object',
      additionalProperties: false,
      properties: {
        domain: { type: 'string', description: 'Optional domain filter (e.g. board, memory, workspace, models, training).' },
        query: { type: 'string', description: 'Optional keyword search across authorized tools.' },
        id: { type: 'string', description: 'Inspect detailed schema, ops and gateway channel for a specific canonical tool id.' },
        op: { type: 'string', description: 'Optional sub-operation discriminator when inspecting a specific tool.' },
        cursor: { type: 'integer', minimum: 0, description: 'Pagination offset for directory listing.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Page size (default 20).' },
      },
    }
  }
  return {
    type: 'object',
    additionalProperties: false,
    required: ['id'],
    properties: {
      id: { type: 'string', description: 'Canonical tool id (e.g. sampling.configure, workspace.read) or legacy action id.' },
      args: { type: 'object', description: 'Arguments validated against the target tool schema.' },
    },
  }
}

function buildConsolidatedInputSchema(spec: UnifiedToolSpec, activeOps: readonly UnifiedOperationSpec[]): Record<string, unknown> {
  if (spec.isGateway) return buildGatewayInputSchema(spec.id)
  if (spec.id === 'memory.read') {
    return {
      type: 'object',
      additionalProperties: false,
      required: ['view'],
      properties: {
        view: { type: 'string', enum: ['digest', 'list', 'recall', 'zoom'] },
        scope: { type: 'string', enum: ['project', 'global', 'all'] },
        projectId: { type: 'string' },
        ifRevision: { type: 'string', description: 'Return changed=false if memory revision is unchanged (view=digest).' },
        query: { type: 'string', description: 'Search query (required for view=recall).' },
        limit: { type: 'integer', minimum: 1, maximum: 20 },
        includeArchived: { type: 'boolean' },
        target: { type: 'string', enum: ['tree', 'profile', 'summary', 'topic', 'lesson'], description: 'Target kind for view=zoom.' },
        slug: { type: 'string' },
        id: { type: 'string' },
      },
    }
  }
  if (spec.id === 'memory.add') {
    return {
      type: 'object',
      additionalProperties: false,
      required: ['kind'],
      properties: {
        kind: { type: 'string', enum: ['profile_note', 'topic', 'lesson'] },
        scope: { type: 'string', enum: ['project', 'global'] },
        projectId: { type: 'string' },
        title: { type: 'string' },
        slug: { type: 'string' },
        content: { type: 'string' },
        summary: { type: 'string' },
        context: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
      },
    }
  }
  if (spec.id === 'memory.edit') {
    return {
      type: 'object',
      additionalProperties: false,
      required: ['op'],
      properties: {
        op: { type: 'string', enum: ['update_profile', 'update_lesson', 'update_summary', 'replace_topic'] },
        scope: { type: 'string', enum: ['project', 'global'] },
        projectId: { type: 'string' },
        expectedRevision: { type: 'string', description: 'Optional CAS revision key from memory.read(view=digest).' },
        text: { type: 'string' },
        summary: { type: 'string' },
        context: { type: 'string' },
        title: { type: 'string' },
        slug: { type: 'string' },
        content: { type: 'string' },
        id: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        status: { type: 'string', enum: ['active', 'promoted', 'archived'] },
      },
    }
  }
  if (spec.id === 'memory.remove') {
    return {
      type: 'object',
      additionalProperties: false,
      required: ['op'],
      properties: {
        op: { type: 'string', enum: ['forget_topic', 'forget_lesson', 'clear_profile', 'clear_summary'] },
        scope: { type: 'string', enum: ['project', 'global'] },
        projectId: { type: 'string' },
        expectedRevision: { type: 'string' },
        slug: { type: 'string' },
        id: { type: 'string' },
      },
    }
  }
  if (spec.id === 'sampling.configure') {
    return {
      type: 'object',
      additionalProperties: false,
      properties: {
        canvasId: { type: 'string' },
        modelBundleId: { type: 'string' },
        basic: { type: 'object', description: 'width, height, steps, cfg, seed, shift, sampler, scheduler, negative' },
        adapters: { type: 'array', items: { type: 'object' } },
        advanced: { type: 'object' },
      },
    }
  }
  if (activeOps.length === 1) {
    return {
      type: 'object',
      additionalProperties: true,
      properties: {
        op: { type: 'string', enum: [activeOps[0]!.op] },
      },
    }
  }
  const discKey = activeOps.every((o) => !o.isSideEffect) ? 'view' : spec.id === 'card.create' ? 'kind' : 'op'
  return {
    type: 'object',
    additionalProperties: true,
    required: [discKey],
    properties: {
      [discKey]: {
        type: 'string',
        enum: activeOps.map((o) => o.op),
        description: `Select one authorized operation: ${activeOps.map((o) => `${o.op} (${o.title})`).join(', ')}`,
      },
    },
  }
}

/**
 * Project the unified catalog into wire-ready tool definitions shared by both
 * MCP (`tools/list`) and OMP (`set_host_tools`).
 */
export function buildUnifiedWireTools(
  ctx: Pick<UnifiedExecutionContext, 'source' | 'delivery' | 'permissionMode' | 'allowedOriginalIds' | 'botOnly'>,
  dispatcher?: MainCapabilityDispatcher,
): {
  tools: UnifiedWireToolDefinition[]
  visibleCount: number
  availableCount: number
  callableOriginalIds: Set<string>
  activeGatewayChannels: GatewayChannelId[]
} {
  const projected = projectUnifiedCatalog({
    caller: ctx.source,
    delivery: ctx.delivery,
    permissionMode: ctx.permissionMode,
    allowedOriginalIds: ctx.allowedOriginalIds,
    botOnly: ctx.botOnly,
  })
  const tools: UnifiedWireToolDefinition[] = projected.visibleTools.map((spec) => {
    const activeOps = spec.isGateway ? spec.operations : spec.operations.filter((o) => projected.callableOriginalIds.has(o.originalId))
    // For single-leaf tools whose original action lives in the registry, reuse its exact closed JSON Schema!
    let inputSchema: Record<string, unknown>
    if (!spec.isGateway && activeOps.length === 1 && dispatcher) {
      const reg = dispatcher.registry.getAction(activeOps[0]!.originalId)
      inputSchema = reg ? ({ ...reg.descriptor.input } as Record<string, unknown>) : buildConsolidatedInputSchema(spec, activeOps)
    } else {
      inputSchema = buildConsolidatedInputSchema(spec, activeOps)
    }
    return {
      id: spec.id,
      name: spec.wireName,
      title: spec.title,
      description: spec.description,
      inputSchema,
      annotations: computeToolAnnotations(spec, spec.isGateway ? undefined : projected.callableOriginalIds),
    }
  })

  return {
    tools,
    visibleCount: tools.length,
    availableCount: projected.callableTools.length,
    callableOriginalIds: projected.callableOriginalIds,
    activeGatewayChannels: projected.activeGatewayChannels,
  }
}

function resolveMemoryScope(
  ctx: UnifiedExecutionContext,
  requestedScope: string | undefined,
  requestedProjectId: string | undefined,
  options?: { allowAll?: boolean },
):
  | { ok: true; scope: 'project' | 'global' | 'all'; projectId?: string; allowedScopes: MossBotMemoryScope[] }
  | { ok: false; result: CapabilityResult } {
  const allowed = new Set<MossBotMemoryScope>(ctx.allowedMemoryScopes)
  if (allowed.size === 0) {
    return { ok: false, result: capabilityFail('E_POLICY_DENIED', '当前会话未开放分层记忆访问权限') }
  }

  let effectiveProjectId = ctx.boundProjectId
  if (requestedProjectId) {
    let safeRequested: string
    try {
      safeRequested = validateMemoryProjectId(requestedProjectId)
    } catch (error) {
      return { ok: false, result: capabilityFail('E_MEMORY_PROJECT_ID', error instanceof Error ? error.message : '项目编号无效') }
    }
    if (ctx.boundProjectId && ctx.boundProjectId !== safeRequested) {
      return {
        ok: false,
        result: capabilityFail('E_PROJECT_CHANGED', `当前会话已绑定项目「${ctx.boundProjectId}」，不能跨项目访问「${safeRequested}」`),
      }
    }
    effectiveProjectId = safeRequested
  }

  const rawScope =
    requestedScope ??
    (effectiveProjectId && allowed.has('project') ? (options?.allowAll && allowed.has('global') ? 'all' : 'project') : 'global')
  if (rawScope === 'all') {
    if (!options?.allowAll) {
      return { ok: false, result: capabilityFail('E_POLICY_DENIED', '写入操作必须明确指定 project 或 global 作用域') }
    }
    const scopes: MossBotMemoryScope[] = []
    if (allowed.has('project') && effectiveProjectId) scopes.push('project')
    if (allowed.has('global')) scopes.push('global')
    if (scopes.length === 0) {
      return { ok: false, result: capabilityFail('E_PROJECT_REQUIRED', '当前仅授权项目记忆，请先绑定或指定项目') }
    }
    return { ok: true, scope: 'all', projectId: effectiveProjectId, allowedScopes: scopes }
  }

  if (rawScope === 'project') {
    if (!allowed.has('project')) {
      return { ok: false, result: capabilityFail('E_POLICY_DENIED', '当前会话未授权访问项目级记忆') }
    }
    if (!effectiveProjectId) {
      return { ok: false, result: capabilityFail('E_PROJECT_REQUIRED', '操作项目级记忆必须先绑定或指定有效项目，禁止静默回退到全局记忆') }
    }
    return { ok: true, scope: 'project', projectId: effectiveProjectId, allowedScopes: ['project'] }
  }

  if (rawScope === 'global') {
    if (!allowed.has('global')) {
      return { ok: false, result: capabilityFail('E_POLICY_DENIED', '当前会话未授权访问全局共享记忆') }
    }
    if (requestedProjectId) {
      return { ok: false, result: capabilityFail('E_POLICY_DENIED', '全局记忆操作不能夹带 projectId') }
    }
    return { ok: true, scope: 'global', allowedScopes: ['global'] }
  }

  return { ok: false, result: capabilityFail('E_INVALID_ARGS', `未知记忆作用域：${rawScope}`) }
}

async function enforcePermissionAndApproval(
  ctx: UnifiedExecutionContext,
  info: {
    actionId: string
    packId: string
    title: string
    summary: string
    isSideEffect: boolean
    policyFloor: 'auto' | 'approval' | 'human-only'
    argsPreview: string
    alwaysApprove?: boolean
  },
): Promise<{ blocked?: CapabilityResult; approved: boolean }> {
  if (info.policyFloor === 'human-only') {
    return { blocked: capabilityFail('E_POLICY_DENIED', `操作「${info.title}」需要你在界面中手动完成`), approved: false }
  }
  if (!info.isSideEffect) return { approved: false }
  if (ctx.permissionMode === 'readonly') {
    return { blocked: capabilityFail('E_POLICY_DENIED', `当前为「只读规划」模式，已拦截「${info.title}」`), approved: false }
  }
  if (ctx.permissionMode === 'plan') {
    return {
      blocked: capabilityOk(
        {
          proposed: true,
          actionId: info.actionId,
          title: info.title,
          summary: info.summary,
          mode: 'plan',
        },
        { proposed: true },
      ),
      approved: false,
    }
  }
  const needsApproval = info.alwaysApprove || info.policyFloor === 'approval' || ctx.permissionMode === 'confirm'
  if (!needsApproval) return { approved: false }
  if (ctx.unattended) {
    return {
      blocked: capabilityFail('E_UNATTENDED_APPROVAL', `无人值守任务不能执行需要确认的操作「${info.title}」`, { requiresApproval: true }),
      approved: false,
    }
  }
  if (!ctx.requestApproval || ctx.signal?.aborted) {
    return {
      blocked: capabilityFail('E_APPROVAL_REQUIRED', `操作「${info.title}」需要你的确认后才能执行`, { requiresApproval: true }),
      approved: false,
    }
  }
  const ok = await ctx.requestApproval(
    {
      actionId: info.actionId as `${string}.${string}`,
      packId: info.packId as `${string}.${string}`,
      title: info.title,
      summary: info.summary,
      argsPreview: info.argsPreview.slice(0, 600),
      source: ctx.source,
      ...(ctx.conversationId ? { conversationId: ctx.conversationId } : {}),
    },
    ctx.signal,
  )
  if (!ok) {
    return { blocked: capabilityFail('E_APPROVAL_DENIED', `已取消：用户拒绝了「${info.title}」`), approved: false }
  }
  // Re-verify bindingEpoch after async approval wait so A -> B switch invalidates stale approvals.
  if (ctx.bindingEpoch !== undefined && ctx.sessionRef) {
    const live = externalSessionRegistry.getByRef(ctx.sessionRef)
    if (!live || live.bindingEpoch !== ctx.bindingEpoch) {
      return {
        blocked: capabilityFail('E_PROJECT_CHANGED', '等待审批期间会话绑定项目已变更，本次批准已作废'),
        approved: false,
      }
    }
  }
  return { approved: true }
}

function auditUnifiedCall(
  ctx: UnifiedExecutionContext,
  startedAt: number,
  info: {
    actionId: string
    packId: string
    title: string
    summary: string
    effects: readonly ('read' | 'select' | 'write' | 'run' | 'delete' | 'export' | 'install' | 'configure' | 'interact')[]
    policyFloor: 'auto' | 'approval' | 'human-only'
    target: 'main' | 'renderer' | 'hybrid'
    approved: boolean
    result: CapabilityResult
    isMemoryWrite?: boolean
  },
): void {
  const nowIso = new Date().toISOString()
  recordCapabilityAudit({
    id: `uni-${randomUUID().slice(0, 8)}`,
    timestamp: nowIso,
    source: ctx.source as CapabilityCallSource,
    ...(ctx.conversationId ? { conversationId: ctx.conversationId } : {}),
    actionId: (info.actionId.includes('.') ? info.actionId : `unified.${info.actionId}`) as `${string}.${string}`,
    packId: (info.packId.includes('.') ? info.packId : `unified.${info.packId}`) as `${string}.${string}`,
    target: info.target,
    effects: info.effects,
    policyFloor: info.policyFloor,
    mode: ctx.permissionMode === 'plan' ? 'advanced' : 'auto',
    approved: info.approved,
    summary: info.summary.slice(0, 180),
    ok: info.result.ok,
    durationMs: Math.max(0, Date.now() - startedAt),
    ...(info.result.ok ? {} : { error: info.result.error?.message?.slice(0, 180) }),
  })
  if (ctx.source === 'external-agent' && ctx.sessionRef) {
    externalSessionRegistry.recordActivity(ctx.sessionRef, {
      toolId: info.actionId,
      summary: info.summary,
      ok: info.result.ok,
      at: nowIso,
      isMemoryWrite: info.isMemoryWrite,
    })
  }
}

async function executeMemoryOperation(
  toolId: string,
  op: string,
  args: Record<string, unknown>,
  ctx: UnifiedExecutionContext,
): Promise<CapabilityResult> {
  const startedAt = Date.now()
  const isRead = toolId === 'memory.read'
  const isMaintenance = toolId === 'memory.edit' || toolId === 'memory.remove'

  if (isRead) {
    const view = asString(args.view) ?? op
    const scopeRes = resolveMemoryScope(ctx, asString(args.scope), asString(args.projectId), { allowAll: true })
    if (!scopeRes.ok) return scopeRes.result

    let result: CapabilityResult
    try {
      if (view === 'digest') {
        const digest = buildScopedMemoryDigest({
          allowedScopes: scopeRes.allowedScopes,
          projectId: scopeRes.projectId,
          ifRevision: asString(args.ifRevision),
        })
        result = capabilityOk(digest)
      } else if (view === 'list') {
        const overview = getScopedMemoryOverview({
          allowedScopes: scopeRes.allowedScopes,
          projectId: scopeRes.projectId,
        })
        result = capabilityOk({
          revision: getMemoryRevisionKey(scopeRes.projectId),
          scope: scopeRes.scope,
          ...(scopeRes.projectId ? { projectId: scopeRes.projectId } : {}),
          hasProfile: Boolean(overview.profile.trim()),
          ...(overview.projectSummary !== undefined ? { hasProjectSummary: Boolean(overview.projectSummary.trim()) } : {}),
          topics: overview.topics.map((t) => ({ slug: t.slug, title: t.title, scope: t.scope, updatedAt: t.updatedAt })),
          lessons: (overview.lessons ?? []).map((l) => ({ id: l.id, summary: l.summary, status: l.status, hitCount: l.hitCount })),
          ...(overview.projectTopics
            ? {
                projectTopics: overview.projectTopics.map((t) => ({
                  slug: t.slug,
                  title: t.title,
                  scope: t.scope,
                  updatedAt: t.updatedAt,
                })),
              }
            : {}),
          ...(overview.projectLessons
            ? {
                projectLessons: overview.projectLessons.map((l) => ({
                  id: l.id,
                  summary: l.summary,
                  status: l.status,
                  hitCount: l.hitCount,
                })),
              }
            : {}),
        })
      } else if (view === 'recall') {
        const query = asString(args.query)
        if (!query) return capabilityFail('E_INVALID_ARGS', 'memory.read(view="recall") 需要提供 query 检索词')
        const limit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.min(20, Math.max(1, Math.floor(args.limit))) : 6
        // Never mutate hit counts in readonly/plan mode.
        const trackHits = ctx.permissionMode !== 'readonly' && ctx.permissionMode !== 'plan'
        const rawMatches = recallMemory(query, {
          projectId: scopeRes.projectId,
          scope: scopeRes.scope,
          limit,
          includeArchived: args.includeArchived === true,
          trackHits,
        })
        // Enforce allowedScopes filter before returning.
        const allowedSet = new Set(scopeRes.allowedScopes)
        const matches = rawMatches.filter((m) => allowedSet.has(m.scope ?? 'global'))
        result = capabilityOk({
          revision: getMemoryRevisionKey(scopeRes.projectId),
          matches,
        })
      } else if (view === 'zoom') {
        const target = asString(args.target) as 'tree' | 'profile' | 'summary' | 'topic' | 'lesson' | undefined
        if (!target || !['tree', 'profile', 'summary', 'topic', 'lesson'].includes(target)) {
          return capabilityFail('E_INVALID_ARGS', 'memory.read(view="zoom") 需要合法的 target（tree/profile/summary/topic/lesson）')
        }
        const zoomed = zoomScopedMemory(
          {
            target,
            scope: scopeRes.scope === 'all' ? (scopeRes.projectId ? 'project' : 'global') : scopeRes.scope,
            projectId: scopeRes.projectId,
            slug: asString(args.slug),
            id: asString(args.id),
          },
          scopeRes.allowedScopes,
        )
        result = zoomed.ok
          ? capabilityOk({ ...zoomed, revision: getMemoryRevisionKey(scopeRes.projectId) })
          : capabilityFail('E_NOT_FOUND', zoomed.content)
      } else {
        return capabilityFail('E_INVALID_ARGS', `不支持的 memory.read view：${view}`)
      }
    } catch (error) {
      result = capabilityFail(errorCode(error) ?? 'E_MEMORY_READ', error instanceof Error ? error.message : String(error))
    }

    auditUnifiedCall(ctx, startedAt, {
      actionId: `memory.read.${view}`,
      packId: 'memory.read',
      title: '读取分层记忆',
      summary: `memory.read(${view})`,
      effects: ['read'],
      policyFloor: 'auto',
      target: 'main',
      approved: false,
      result,
    })
    return result
  }

  // Write / Edit / Remove operations
  if (toolId === 'memory.add') {
    const kind = asString(args.kind) ?? (op === 'lesson' ? 'lesson' : asString(args.title) ? 'topic' : 'profile_note')
    const reqScope = kind === 'profile_note' ? 'global' : (asString(args.scope) ?? (ctx.boundProjectId ? 'project' : 'global'))
    const scopeRes = resolveMemoryScope(ctx, reqScope, asString(args.projectId))
    if (!scopeRes.ok) return scopeRes.result
    const targetScope = scopeRes.scope as MossBotMemoryScope

    const title = kind === 'lesson' ? '记录经验沉淀' : kind === 'profile_note' ? '追加全局画像备注' : '新建记忆主题'
    const summaryText =
      kind === 'lesson'
        ? `新增${targetScope === 'project' ? '项目' : '全局'}经验「${String(args.summary ?? '').slice(0, 60)}」`
        : kind === 'topic'
          ? `新建${targetScope === 'project' ? '项目' : '全局'}主题「${String(args.title ?? '').slice(0, 60)}」`
          : `追加全局画像备注`
    const gate = await enforcePermissionAndApproval(ctx, {
      actionId: `memory.add.${kind}`,
      packId: 'memory.write',
      title,
      summary: summaryText,
      isSideEffect: true,
      policyFloor: 'auto',
      argsPreview: JSON.stringify(args),
    })
    if (gate.blocked) return gate.blocked

    let result: CapabilityResult
    try {
      if (kind === 'profile_note') {
        const content = asString(args.content) ?? asString(args.summary)
        if (!content) return capabilityFail('E_INVALID_ARGS', '追加画像备注需要 content')
        await appendMemoryProfileNote(content, {
          strictCapacity: true,
          source: ctx.source,
          sessionRef: ctx.sessionRef,
        })
        result = capabilityOk({
          ok: true,
          kind: 'profile_note',
          scope: 'global',
          revision: getMemoryRevisionKey(),
        })
      } else if (kind === 'topic') {
        const topicTitle = asString(args.title)
        const content = asString(args.content)
        if (!topicTitle || !content) return capabilityFail('E_INVALID_ARGS', '新建记忆主题需要 title 与 content')
        const saved = await saveMemoryTopic({
          slug: asString(args.slug),
          title: topicTitle,
          content,
          scope: targetScope,
          projectId: scopeRes.projectId,
          createOnly: true,
          source: ctx.source,
          sessionRef: ctx.sessionRef,
        })
        result = capabilityOk({
          ok: true,
          topic: saved.topic,
          revision: getMemoryRevisionKey(scopeRes.projectId),
        })
      } else if (kind === 'lesson') {
        const summary = asString(args.summary)
        if (!summary) return capabilityFail('E_INVALID_ARGS', '记录经验沉淀需要 summary')
        const tags = Array.isArray(args.tags) ? args.tags.filter((t): t is string => typeof t === 'string') : undefined
        const saved = await appendMemoryLesson({
          summary,
          context: asString(args.context),
          scope: targetScope,
          projectId: scopeRes.projectId,
          tags,
          strictCapacity: true,
          source: ctx.source,
          sessionRef: ctx.sessionRef,
        })
        result = capabilityOk({
          ok: true,
          lesson: saved.lesson,
          ...(saved.duplicate ? { unchanged: true } : {}),
          revision: getMemoryRevisionKey(scopeRes.projectId),
        })
      } else {
        return capabilityFail('E_INVALID_ARGS', `不支持的 memory.add kind：${kind}`)
      }
    } catch (error) {
      const code = errorCode(error) ?? 'E_MEMORY_WRITE'
      result = capabilityFail(code, error instanceof Error ? error.message : String(error))
    }

    auditUnifiedCall(ctx, startedAt, {
      actionId: `memory.add.${kind}`,
      packId: 'memory.write',
      title,
      summary: summaryText,
      effects: ['write'],
      policyFloor: 'auto',
      target: 'main',
      approved: gate.approved,
      result,
      isMemoryWrite: true,
    })
    return result
  }

  if (isMaintenance) {
    const actionOp = asString(args.op) ?? op
    const isGlobalOnly = actionOp === 'update_profile' || actionOp === 'clear_profile'
    const isProjectOnly = actionOp === 'update_summary' || actionOp === 'clear_summary'
    const reqScope = isGlobalOnly
      ? 'global'
      : isProjectOnly
        ? 'project'
        : (asString(args.scope) ?? (ctx.boundProjectId ? 'project' : 'global'))
    const scopeRes = resolveMemoryScope(ctx, reqScope, asString(args.projectId))
    if (!scopeRes.ok) return scopeRes.result
    const targetScope = scopeRes.scope as MossBotMemoryScope
    const expectedRevision = asString(args.expectedRevision)

    const summaryText = `${toolId}(${actionOp}) [${targetScope}${scopeRes.projectId ? `:${scopeRes.projectId}` : ''}]`
    const gate = await enforcePermissionAndApproval(ctx, {
      actionId: `${toolId}.${actionOp}`,
      packId: 'memory.maintenance',
      title: toolId === 'memory.remove' ? '移除或清空记忆' : '修改或覆盖已有记忆',
      summary: summaryText,
      isSideEffect: true,
      policyFloor: 'approval',
      alwaysApprove: true,
      argsPreview: JSON.stringify({ op: actionOp, scope: targetScope, projectId: scopeRes.projectId, slug: args.slug, id: args.id }),
    })
    if (gate.blocked) return gate.blocked

    let result: CapabilityResult
    try {
      if (actionOp === 'update_profile') {
        const text = typeof args.text === 'string' ? args.text : typeof args.content === 'string' ? args.content : ''
        await saveMemoryProfile(text, { expectedRevision, source: ctx.source, sessionRef: ctx.sessionRef })
        result = capabilityOk({ ok: true, revision: getMemoryRevisionKey() })
      } else if (actionOp === 'clear_profile') {
        await saveMemoryProfile('', { expectedRevision, source: ctx.source, sessionRef: ctx.sessionRef })
        result = capabilityOk({ ok: true, cleared: 'profile', revision: getMemoryRevisionKey() })
      } else if (actionOp === 'update_summary') {
        const summary = typeof args.summary === 'string' ? args.summary : ''
        await saveProjectMemorySummary(scopeRes.projectId!, summary, { expectedRevision, source: ctx.source, sessionRef: ctx.sessionRef })
        result = capabilityOk({ ok: true, projectId: scopeRes.projectId, revision: getMemoryRevisionKey(scopeRes.projectId) })
      } else if (actionOp === 'clear_summary') {
        await saveProjectMemorySummary(scopeRes.projectId!, '', { expectedRevision, source: ctx.source, sessionRef: ctx.sessionRef })
        result = capabilityOk({
          ok: true,
          cleared: 'summary',
          projectId: scopeRes.projectId,
          revision: getMemoryRevisionKey(scopeRes.projectId),
        })
      } else if (actionOp === 'replace_topic') {
        const topicTitle = asString(args.title)
        const content = typeof args.content === 'string' ? args.content : undefined
        if (!topicTitle || content === undefined) return capabilityFail('E_INVALID_ARGS', '覆盖主题需要 title 与 content')
        const saved = await saveMemoryTopic({
          slug: asString(args.slug),
          title: topicTitle,
          content,
          scope: targetScope,
          projectId: scopeRes.projectId,
          createOnly: false,
          expectedRevision,
          source: ctx.source,
          sessionRef: ctx.sessionRef,
        })
        result = capabilityOk({ ok: true, topic: saved.topic, revision: getMemoryRevisionKey(scopeRes.projectId) })
      } else if (actionOp === 'update_lesson') {
        const id = asString(args.id)
        if (!id) return capabilityFail('E_INVALID_ARGS', 'update_lesson 需要 id')
        const status = asString(args.status) as MossBotMemoryLessonStatus | undefined
        const tags = Array.isArray(args.tags) ? args.tags.filter((t): t is string => typeof t === 'string') : undefined
        const saved = await updateMemoryLesson(
          {
            id,
            summary: typeof args.summary === 'string' ? args.summary : undefined,
            context: typeof args.context === 'string' ? args.context : undefined,
            scope: targetScope,
            projectId: scopeRes.projectId,
            tags,
            status,
          },
          { expectedRevision, source: ctx.source, sessionRef: ctx.sessionRef },
        )
        result = capabilityOk({ ok: true, lesson: saved.lesson, revision: getMemoryRevisionKey(scopeRes.projectId) })
      } else if (actionOp === 'forget_topic' || (actionOp === 'forget' && asString(args.slug))) {
        const slug = asString(args.slug)
        if (!slug) return capabilityFail('E_INVALID_ARGS', '移除主题需要 slug')
        await forgetMemoryTopic(slug, {
          scope: targetScope,
          projectId: scopeRes.projectId,
          expectedRevision,
          source: ctx.source,
          sessionRef: ctx.sessionRef,
        })
        result = capabilityOk({ ok: true, deleted: slug, revision: getMemoryRevisionKey(scopeRes.projectId) })
      } else if (actionOp === 'forget_lesson' || (actionOp === 'forget' && asString(args.id))) {
        const id = asString(args.id)
        if (!id) return capabilityFail('E_INVALID_ARGS', '移除经验需要 id')
        await forgetMemoryLesson(id, {
          scope: targetScope,
          projectId: scopeRes.projectId,
          expectedRevision,
          source: ctx.source,
          sessionRef: ctx.sessionRef,
        })
        result = capabilityOk({ ok: true, deleted: id, revision: getMemoryRevisionKey(scopeRes.projectId) })
      } else {
        return capabilityFail('E_INVALID_ARGS', `不支持的记忆维护操作：${actionOp}`)
      }
    } catch (error) {
      result = capabilityFail(errorCode(error) ?? 'E_MEMORY_WRITE', error instanceof Error ? error.message : String(error))
    }

    auditUnifiedCall(ctx, startedAt, {
      actionId: `${toolId}.${actionOp}`,
      packId: 'memory.maintenance',
      title: toolId === 'memory.remove' ? '移除或清空记忆' : '修改或覆盖已有记忆',
      summary: summaryText,
      effects: toolId === 'memory.remove' ? ['delete'] : ['write'],
      policyFloor: 'approval',
      target: 'main',
      approved: gate.approved,
      result,
      isMemoryWrite: true,
    })
    return result
  }

  return capabilityFail('E_INVALID_ARGS', `未知记忆工具：${toolId}`)
}

async function executeWorkspaceOperation(
  toolId: string,
  op: string,
  args: Record<string, unknown>,
  ctx: UnifiedExecutionContext,
): Promise<CapabilityResult> {
  const startedAt = Date.now()
  if (toolId === 'workspace.read') {
    const view = asString(args.view) ?? op
    let result: CapabilityResult
    if (view === 'board') {
      const { board, boards } = listBoards()
      result = capabilityOk({ activeBoardId: board.id, title: board.title, boards, cards: board.cards, links: board.links })
    } else if (view === 'templates') {
      result = capabilityOk({ templates: listStickyTemplates() })
    } else if (view === 'bookmarks') {
      result = capabilityOk({ bookmarks: listBookmarks() })
    } else {
      return capabilityFail('E_INVALID_ARGS', `未知 workspace.read view：${view}`)
    }
    auditUnifiedCall(ctx, startedAt, {
      actionId: `workspace.read.${view}`,
      packId: 'workspace.board',
      title: '读取工作台',
      summary: `workspace.read(${view})`,
      effects: ['read'],
      policyFloor: 'auto',
      target: 'main',
      approved: false,
      result,
    })
    return result
  }

  const actionOp = asString(args.op) ?? op
  const isRemove = toolId === 'workspace.remove'
  const gate = await enforcePermissionAndApproval(ctx, {
    actionId: `${toolId}.${actionOp}`,
    packId: 'workspace.board',
    title: isRemove ? '移除工作台条目' : '更新工作台条目',
    summary: `${toolId}(${actionOp})`,
    isSideEffect: true,
    policyFloor: isRemove ? 'approval' : 'auto',
    alwaysApprove: isRemove,
    argsPreview: JSON.stringify(args),
  })
  if (gate.blocked) return gate.blocked

  let result: CapabilityResult
  try {
    if (actionOp === 'sticky_upsert') {
      const { op: _op, ...cardFields } = args
      void _op
      const parsed = schemas.mossBotCardUpsert.parse({ card: cardFields, ...(ctx.boardId ? { boardId: ctx.boardId } : {}) })
      const res = await upsertStickyCard(parsed.card as Partial<MossBotStickyCard>, parsed.boardId, {
        avoidCollisions: true,
        source: ctx.source,
      })
      result = capabilityOk({ ok: true, card: res.card })
    } else if (actionOp === 'sticky_link') {
      const fromId = asString(args.fromId)
      const toId = asString(args.toId)
      if (!fromId || !toId) return capabilityFail('E_INVALID_ARGS', 'sticky_link 需要 fromId 与 toId')
      const res = await toggleStickyLink(fromId, toId, asString(args.label), ctx.boardId)
      result = capabilityOk({ ok: true, connected: res.connected })
    } else if (actionOp === 'template_save') {
      const { op: _op, ...tplFields } = args
      void _op
      const parsed = schemas.mossBotTemplateSave.parse(tplFields)
      const res = await saveStickyTemplate(parsed)
      result = capabilityOk({ ok: true, template: res.template })
    } else if (actionOp === 'bookmark_pin') {
      const { op: _op, ...bmFields } = args
      void _op
      const title = asString(bmFields.title)
      if (!title) return capabilityFail('E_INVALID_ARGS', 'bookmark_pin 需要 title')
      const res = await upsertBookmark(
        {
          id: asString(bmFields.id),
          kind: (asString(bmFields.kind) as MossBotBookmarkKind | undefined) ?? 'reminder',
          title,
          detail:
            typeof bmFields.detail === 'string' ? bmFields.detail : typeof bmFields.content === 'string' ? bmFields.content : undefined,
          dueHint: asString(bmFields.dueHint) ?? asString(bmFields.subtitle),
          tone: asString(bmFields.tone) as 'surface' | 'accent' | 'ok' | 'warn' | 'danger' | undefined,
        },
        'bot',
      )
      result = capabilityOk({ ok: true, bookmark: res.item })
    } else if (actionOp === 'sticky_delete') {
      const cardId = asString(args.cardId)
      if (!cardId) return capabilityFail('E_INVALID_ARGS', 'sticky_delete 需要 cardId')
      await deleteStickyCard(cardId, ctx.boardId)
      result = capabilityOk({ ok: true, deleted: cardId })
    } else if (actionOp === 'bookmark_unpin') {
      const id = asString(args.id) ?? asString(args.bookmarkId)
      if (!id) return capabilityFail('E_INVALID_ARGS', 'bookmark_unpin 需要 id')
      await removeBookmark(id, 'bot')
      result = capabilityOk({ ok: true, removed: id })
    } else if (actionOp === 'template_delete') {
      const id = asString(args.id) ?? asString(args.templateId)
      if (!id) return capabilityFail('E_INVALID_ARGS', 'template_delete 需要 id')
      await deleteStickyTemplate(id)
      result = capabilityOk({ ok: true, deleted: id })
    } else {
      return capabilityFail('E_INVALID_ARGS', `不支持的工作台操作：${actionOp}`)
    }
  } catch (error) {
    result = capabilityFail(errorCode(error) ?? 'E_WORKSPACE_FAILED', error instanceof Error ? error.message : String(error))
  }

  auditUnifiedCall(ctx, startedAt, {
    actionId: `${toolId}.${actionOp}`,
    packId: 'workspace.board',
    title: isRemove ? '移除工作台条目' : '更新工作台条目',
    summary: `${toolId}(${actionOp})`,
    effects: isRemove ? ['delete'] : ['write'],
    policyFloor: isRemove ? 'approval' : 'auto',
    target: 'main',
    approved: gate.approved,
    result,
  })
  return result
}

async function executeSkillOperation(
  toolId: string,
  op: string,
  args: Record<string, unknown>,
  ctx: UnifiedExecutionContext,
  dispatcher: MainCapabilityDispatcher,
): Promise<CapabilityResult> {
  const startedAt = Date.now()
  if (toolId === 'skill.read') {
    const view = asString(args.view) ?? op
    if (view === 'guide') {
      const { view: _v, ...rest } = args
      void _v
      const raw = await dispatcher.execute({
        name: 'system.guide.read',
        arguments: rest,
        source: ctx.source,
        conversationId: ctx.conversationId,
        readOnly: true,
        signal: ctx.signal,
      })
      return fromLegacyAiToolResult('system.guide.read', raw)
    }
    if (view === 'list') {
      const skills = listMossBotSkills(dispatcher).map(({ slug, name, description, enabled, builtin, source }) => ({
        slug,
        name,
        description,
        enabled,
        builtin,
        source,
      }))
      return capabilityOk({ skills })
    }
    if (view === 'get') {
      const slug = asString(args.slug)
      if (!slug) return capabilityFail('E_INVALID_ARGS', 'skill.read(view="get") 需要 slug')
      const skill = readMossBotSkill(slug, dispatcher)
      if (!skill) return capabilityFail('E_NOT_FOUND', `找不到技能 ${slug}`)
      if (!skill.enabled) return capabilityFail('E_FEATURE_OFF', `技能「${skill.name}」当前已停用`)
      return capabilityOk({ skill })
    }
    return capabilityFail('E_INVALID_ARGS', `未知 skill.read view：${view}`)
  }

  const actionOp = asString(args.op) ?? op
  const isMaintenance = toolId === 'skill.manage' || toolId === 'skill.delete'
  const gate = await enforcePermissionAndApproval(ctx, {
    actionId: `${toolId}.${actionOp}`,
    packId: 'skills.library',
    title: toolId === 'skill.delete' ? '删除自定义技能' : isMaintenance ? '管理技能状态' : '保存技能草稿',
    summary: `${toolId}(${actionOp})`,
    isSideEffect: true,
    policyFloor: isMaintenance ? 'approval' : 'auto',
    alwaysApprove: isMaintenance,
    argsPreview: JSON.stringify({ op: actionOp, slug: args.slug, name: args.name }),
  })
  if (gate.blocked) return gate.blocked

  let result: CapabilityResult
  try {
    if (toolId === 'skill.draft' && actionOp === 'distill') {
      const { op: _op, ...fields } = args
      void _op
      const parsed = schemas.mossBotSkillDistill.parse(fields)
      const saved = await saveDistilledSkill(parsed, dispatcher)
      result = capabilityOk({ ok: true, draft: true, skill: saved.skill })
    } else if (toolId === 'skill.draft') {
      const { op: _op, ...fields } = args
      void _op
      const parsed = schemas.mossBotSkillSave.parse({ ...fields, enabled: false })
      const saved = await saveMossBotSkill(parsed, dispatcher)
      result = capabilityOk({ ok: true, draft: true, skill: saved.skill })
    } else if (toolId === 'skill.manage') {
      if (actionOp === 'toggle' || typeof args.enabled === 'boolean') {
        const slug = asString(args.slug)
        if (!slug) return capabilityFail('E_INVALID_ARGS', '启停技能需要 slug')
        const skills = await toggleMossBotSkill(slug, Boolean(args.enabled), dispatcher)
        result = capabilityOk({ ok: true, slug, enabled: Boolean(args.enabled), count: skills.length })
      } else {
        const { op: _op, ...fields } = args
        void _op
        const parsed = schemas.mossBotSkillSave.parse(fields)
        const saved = await saveMossBotSkill(parsed, dispatcher)
        result = capabilityOk({ ok: true, skill: saved.skill })
      }
    } else if (toolId === 'skill.delete') {
      const slug = asString(args.slug)
      if (!slug) return capabilityFail('E_INVALID_ARGS', '删除技能需要 slug')
      await deleteMossBotSkill(slug, dispatcher)
      result = capabilityOk({ ok: true, deleted: slug })
    } else {
      return capabilityFail('E_INVALID_ARGS', `未知技能操作：${toolId}.${actionOp}`)
    }
  } catch (error) {
    result = capabilityFail(errorCode(error) ?? 'E_SKILL_FAILED', error instanceof Error ? error.message : String(error))
  }

  auditUnifiedCall(ctx, startedAt, {
    actionId: `${toolId}.${actionOp}`,
    packId: 'skills.library',
    title: '技能管理',
    summary: `${toolId}(${actionOp})`,
    effects: toolId === 'skill.delete' ? ['delete'] : ['write'],
    policyFloor: isMaintenance ? 'approval' : 'auto',
    target: 'main',
    approved: gate.approved,
    result,
  })
  return result
}

async function executeSettingsOperation(
  toolId: string,
  args: Record<string, unknown>,
  ctx: UnifiedExecutionContext,
): Promise<CapabilityResult> {
  const startedAt = Date.now()
  if (toolId === 'system.inspect') {
    const current = getSettings()
    const safe: Record<string, unknown> = {}
    for (const key of SAFE_READ_SETTING_KEYS) {
      safe[key] = current[key]
    }
    return capabilityOk({ settings: safe })
  }
  const patch: Partial<Settings> = {}
  for (const [key, value] of Object.entries(args)) {
    if (key === 'op') continue
    if (!SAFE_EDIT_SETTING_KEYS.has(key as keyof Settings)) {
      return capabilityFail('E_POLICY_DENIED', `设置项「${key}」不允许通过 Agent 修改`)
    }
    ;(patch as Record<string, unknown>)[key] = value
  }
  if (Object.keys(patch).length === 0) {
    return capabilityFail('E_INVALID_ARGS', 'settings.edit 需要至少一个合法的非敏感设置字段')
  }
  const gate = await enforcePermissionAndApproval(ctx, {
    actionId: 'settings.edit',
    packId: 'system.runtime',
    title: '修改非敏感系统配置',
    summary: `修改配置：${Object.keys(patch).join(', ')}`,
    isSideEffect: true,
    policyFloor: 'approval',
    alwaysApprove: true,
    argsPreview: JSON.stringify(patch),
  })
  if (gate.blocked) return gate.blocked
  const updated = updateSettings(patch)
  const safe: Record<string, unknown> = {}
  for (const key of Object.keys(patch)) safe[key] = updated[key as keyof Settings]
  const result = capabilityOk({ ok: true, updated: safe })
  auditUnifiedCall(ctx, startedAt, {
    actionId: 'settings.edit',
    packId: 'system.runtime',
    title: '修改非敏感系统配置',
    summary: `修改配置：${Object.keys(patch).join(', ')}`,
    effects: ['configure'],
    policyFloor: 'approval',
    target: 'main',
    approved: gate.approved,
    result,
  })
  return result
}

async function executeLeafViaDispatcher(
  operation: UnifiedOperationSpec,
  args: Record<string, unknown>,
  ctx: UnifiedExecutionContext,
  dispatcher: MainCapabilityDispatcher,
): Promise<CapabilityResult> {
  if (!ctx.allowedOriginalIds.has(operation.originalId)) {
    return capabilityFail('E_PACK_DISABLED', `操作「${operation.title}」(${operation.originalId}) 未在当前工具域中开启`)
  }
  if (ctx.permissionMode === 'readonly' && operation.isSideEffect) {
    return capabilityFail('E_POLICY_DENIED', `当前为「只读规划」模式，已拦截「${operation.title}」`)
  }
  if (ctx.permissionMode === 'plan' && operation.isSideEffect) {
    return capabilityOk(
      {
        proposed: true,
        actionId: operation.originalId,
        title: operation.title,
        args,
        mode: 'plan',
      },
      { proposed: true },
    )
  }
  // In `confirm` mode, require explicit approval before running side-effecting ops whose policyFloor is `auto`.
  if (ctx.permissionMode === 'confirm' && operation.isSideEffect && operation.policyFloor === 'auto') {
    const gate = await enforcePermissionAndApproval(ctx, {
      actionId: operation.originalId,
      packId: operation.packId,
      title: operation.title,
      summary: `${operation.title}`,
      isSideEffect: true,
      policyFloor: 'approval',
      alwaysApprove: true,
      argsPreview: JSON.stringify(args),
    })
    if (gate.blocked) return gate.blocked
  }

  const raw = await dispatcher.execute({
    name: operation.originalId,
    arguments: args,
    mode: 'auto',
    source: ctx.source,
    conversationId: ctx.conversationId,
    allowed: ctx.allowedOriginalIds,
    readOnly: ctx.permissionMode === 'readonly',
    unattended: ctx.unattended,
    signal: ctx.signal,
    runInRenderer: ctx.runInRenderer,
  })
  const unified = fromLegacyAiToolResult(operation.originalId, raw)
  if (ctx.source === 'external-agent' && ctx.sessionRef) {
    externalSessionRegistry.recordActivity(ctx.sessionRef, {
      toolId: operation.originalId,
      summary: operation.title,
      ok: unified.ok,
      at: new Date().toISOString(),
    })
  }
  return unified
}

/**
 * Execute ANY unified canonical tool (`memory.read`, `board.inspect`,
 * `sampling.configure`, `tools.describe/read/apply/maintain`, …) or ANY legacy
 * alias (`studio_*`, `moss_bot_*`, `moss_pack_*`, dotted legacy action id)
 * through ONE shared security, permission, memory & audit pipeline.
 */
export async function executeUnifiedTool(
  rawName: string,
  rawArgs: Record<string, unknown> | undefined,
  ctx: UnifiedExecutionContext,
  dispatcher: MainCapabilityDispatcher,
  internal?: { viaGateway?: GatewayChannelId },
): Promise<CapabilityResult> {
  const args = isRecord(rawArgs) ? rawArgs : {}
  const cleanName = rawName.trim()
  const decoded = fromWireName(cleanName)

  // ---- 1. Meta Gateways (tools.describe / tools.read / tools.apply / tools.maintain + legacy moss_pack_*) ----
  if (decoded === 'tools.describe' || cleanName === 'moss_pack_describe' || cleanName === 'moss_bot_pack_describe') {
    if (internal?.viaGateway) {
      return capabilityFail('E_GATEWAY_CHANNEL', '禁止在网关内递归调用元网关')
    }
    const projected = projectUnifiedCatalog({
      caller: ctx.source,
      delivery: 'direct',
      permissionMode: ctx.permissionMode,
      allowedOriginalIds: ctx.allowedOriginalIds,
      botOnly: ctx.botOnly,
    })
    const targetId = asString(args.id) ?? asString(args.actionId)
    if (targetId) {
      const resolved = resolveUnifiedTarget(targetId, asString(args.op))
      if (!resolved || resolved.tool.isGateway) {
        return capabilityFail('E_NOT_FOUND', `找不到工具「${targetId}」`)
      }
      const allowedOps = resolved.tool.operations.filter((o) => projected.callableOriginalIds.has(o.originalId))
      if (allowedOps.length === 0) {
        return capabilityFail('E_PACK_DISABLED', `工具「${resolved.tool.id}」未在当前策略或权限档位下开放`)
      }
      return capabilityOk({
        id: resolved.tool.id,
        wireName: resolved.tool.wireName,
        domain: resolved.tool.domain,
        title: resolved.tool.title,
        description: resolved.tool.description,
        annotations: computeToolAnnotations(resolved.tool, projected.callableOriginalIds),
        operations: allowedOps.map((o) => ({
          op: o.op,
          originalId: o.originalId,
          title: o.title,
          via: toWireName(o.gatewayChannel),
          policyFloor: o.policyFloor,
          destructive: Boolean(o.destructive),
        })),
        inputSchema: buildConsolidatedInputSchema(resolved.tool, allowedOps),
      })
    }
    const domainFilter = asString(args.domain) ?? asString(args.packId)
    const queryFilter = asString(args.query)?.toLowerCase()
    const cursor = typeof args.cursor === 'number' && args.cursor >= 0 ? Math.floor(args.cursor) : 0
    const limit = typeof args.limit === 'number' && args.limit >= 1 ? Math.min(50, Math.floor(args.limit)) : 20
    const filtered = projected.callableTools.filter((spec) => {
      if (domainFilter && spec.domain !== domainFilter && spec.group !== domainFilter) return false
      if (queryFilter) {
        const hay =
          `${spec.id} ${spec.title} ${spec.description} ${spec.operations.map((o) => `${o.op} ${o.title}`).join(' ')}`.toLowerCase()
        if (!hay.includes(queryFilter)) return false
      }
      return true
    })
    const page = filtered.slice(cursor, cursor + limit).map((spec) => ({
      id: spec.id,
      wireName: spec.wireName,
      domain: spec.domain,
      title: spec.title,
      ops: spec.operations.map((o) => ({ op: o.op, via: toWireName(o.gatewayChannel) })),
    }))
    return capabilityOk({
      total: filtered.length,
      cursor,
      limit,
      hasMore: cursor + limit < filtered.length,
      permissionMode: ctx.permissionMode,
      items: page,
    })
  }

  if (
    decoded === 'tools.read' ||
    decoded === 'tools.apply' ||
    decoded === 'tools.maintain' ||
    cleanName === 'moss_pack_invoke' ||
    cleanName === 'moss_bot_pack_invoke'
  ) {
    if (internal?.viaGateway) {
      return capabilityFail('E_GATEWAY_CHANNEL', '禁止在网关内嵌套调用另一个网关')
    }
    const targetId = asString(args.id) ?? asString(args.actionId)
    if (!targetId) {
      return capabilityFail('E_INVALID_ARGS', '网关调用需要提供目标工具 id')
    }
    if (GATEWAY_IDS.has(fromWireName(targetId)) || targetId.startsWith('moss_pack_') || targetId.startsWith('moss_bot_pack_')) {
      return capabilityFail('E_GATEWAY_CHANNEL', '禁止通过网关调用元网关自身')
    }
    const targetArgs = isRecord(args.args) ? args.args : {}
    const opSel = asString(targetArgs.view) ?? asString(targetArgs.op) ?? asString(targetArgs.kind)
    const resolved = resolveUnifiedTarget(targetId, opSel)
    if (!resolved) {
      return capabilityFail('E_NOT_FOUND', `找不到目标工具「${targetId}」`)
    }
    const isLegacyGateway = cleanName === 'moss_pack_invoke' || cleanName === 'moss_bot_pack_invoke'
    if (!isLegacyGateway) {
      const invokedChannel = decoded as GatewayChannelId
      if (resolved.operation.gatewayChannel !== invokedChannel) {
        return capabilityFail(
          'E_GATEWAY_CHANNEL',
          `工具「${resolved.tool.id}(${resolved.operation.op})」属于 ${toWireName(resolved.operation.gatewayChannel)} 通道，不能通过 ${toWireName(invokedChannel)} 调用`,
          { expectedChannel: toWireName(resolved.operation.gatewayChannel) },
        )
      }
    }
    return executeUnifiedTool(targetId, targetArgs, ctx, dispatcher, { viaGateway: resolved.operation.gatewayChannel })
  }

  // ---- 2. Legacy `moss_bot_memory_remember` smart adapter (auto-upgrades topic collision to edit/approval) ----
  if (cleanName === 'moss_bot_memory_remember') {
    const legacyScope = asString(args.scope) === 'topic' ? 'topic' : 'profile_note'
    const memoryScope = asString(args.memoryScope) === 'project' ? 'project' : 'global'
    const mappedArgs: Record<string, unknown> = {
      kind: legacyScope,
      scope: legacyScope === 'profile_note' ? 'global' : memoryScope,
      ...(args.projectId ? { projectId: args.projectId } : {}),
      ...(args.title ? { title: args.title } : {}),
      ...(args.slug ? { slug: args.slug } : {}),
      ...(args.content ? { content: args.content } : {}),
    }
    const addRes = await executeMemoryOperation('memory.add', 'remember', mappedArgs, ctx)
    if (!addRes.ok && addRes.error?.code === 'E_ALREADY_EXISTS' && legacyScope === 'topic') {
      return executeMemoryOperation('memory.edit', 'replace_topic', { ...mappedArgs, op: 'replace_topic' }, ctx)
    }
    return addRes
  }

  // ---- 3. Resolve target in unified catalog ----
  const selector = asString(args.view) ?? asString(args.op) ?? asString(args.kind)
  const resolved = resolveUnifiedTarget(cleanName, selector)
  if (!resolved) {
    // Fallback to raw dispatcher for any external manifest or unregistered alias.
    const fallback = await dispatcher.execute({
      name: decoded,
      arguments: args,
      mode: ctx.permissionMode === 'plan' ? 'advanced' : 'auto',
      source: ctx.source,
      conversationId: ctx.conversationId,
      allowed: ctx.allowedOriginalIds,
      readOnly: ctx.permissionMode === 'readonly',
      unattended: ctx.unattended,
      signal: ctx.signal,
      runInRenderer: ctx.runInRenderer,
    })
    return fromLegacyAiToolResult(decoded, fallback)
  }

  const { tool: spec, operation } = resolved

  // Verify caller restriction & allowlist
  if (
    spec.callerRestriction === 'assistant-only' ||
    operation.callerRestriction === 'assistant-only' ||
    (spec.callerRestriction === 'moss-bot-only' && ctx.source !== 'moss-bot') ||
    (spec.callerRestriction === 'external-only' && ctx.source !== 'external-agent')
  ) {
    return capabilityFail('E_POLICY_DENIED', `当前调用方不能使用工具「${spec.id}」`)
  }
  if (!ctx.allowedOriginalIds.has(operation.originalId)) {
    return capabilityFail('E_PACK_DISABLED', `工具「${spec.id}(${operation.op})」未在当前开放域中启用`)
  }

  // ---- 4. Native business domains handled directly in unified runtime ----
  if (spec.id === 'memory.read' || spec.id === 'memory.add' || spec.id === 'memory.edit' || spec.id === 'memory.remove') {
    return executeMemoryOperation(spec.id, operation.op, args, ctx)
  }
  if (spec.id === 'workspace.read' || spec.id === 'workspace.edit' || spec.id === 'workspace.remove') {
    return executeWorkspaceOperation(spec.id, operation.op, args, ctx)
  }
  if (spec.id === 'skill.read' || spec.id === 'skill.draft' || spec.id === 'skill.manage' || spec.id === 'skill.delete') {
    return executeSkillOperation(spec.id, operation.op, args, ctx, dispatcher)
  }
  if ((spec.id === 'system.inspect' && operation.op === 'settings') || spec.id === 'settings.edit') {
    return executeSettingsOperation(spec.id, args, ctx)
  }

  // ---- 5. Composite `sampling.configure` (model -> basic -> adapters -> advanced) ----
  if (spec.id === 'sampling.configure' && resolved.matchedVia !== 'legacy-original' && resolved.matchedVia !== 'legacy-alias') {
    const canvasId = asString(args.canvasId)
    const steps: Array<{ opName: string; payload: Record<string, unknown> }> = []
    if (asString(args.modelBundleId)) {
      steps.push({ opName: 'model', payload: { ...(canvasId ? { canvasId } : {}), modelBundleId: args.modelBundleId } })
    }
    if (isRecord(args.basic)) {
      steps.push({ opName: 'basic', payload: { ...(canvasId ? { canvasId } : {}), ...args.basic } })
    }
    if (Array.isArray(args.adapters)) {
      steps.push({ opName: 'loras', payload: { ...(canvasId ? { canvasId } : {}), adapters: args.adapters } })
    }
    if (isRecord(args.advanced)) {
      steps.push({ opName: 'advanced', payload: { ...(canvasId ? { canvasId } : {}), ...args.advanced } })
    }
    if (steps.length === 0) {
      return capabilityFail('E_INVALID_ARGS', 'sampling.configure 至少需要 modelBundleId / basic / adapters / advanced 之一')
    }
    const applied: Record<string, unknown>[] = []
    for (const step of steps) {
      const subOp = spec.operations.find((o) => o.op === step.opName)
      if (!subOp) continue
      const res = await executeLeafViaDispatcher(subOp, step.payload, ctx, dispatcher)
      if (!res.ok) return res
      applied.push({ step: step.opName, ...(res.data ?? {}) })
    }
    return capabilityOk(
      { ok: true, applied },
      { handoff: [makeHandoffHint('board.inspect', 'Verify readiness before running generation', { view: 'diagnose' })] },
    )
  }

  // ---- 6. Standard Studio / App leaf dispatch via MainCapabilityDispatcher ----
  const cleanedArgs: Record<string, unknown> = { ...args }
  if (resolved.matchedVia === 'canonical' || resolved.matchedVia === 'wire') {
    delete cleanedArgs.view
    delete cleanedArgs.op
    delete cleanedArgs.kind
  }
  return executeLeafViaDispatcher(operation, cleanedArgs, ctx, dispatcher)
}

export function getUnifiedToolSpec(id: string): UnifiedToolSpec | undefined {
  return UNIFIED_TOOL_BY_ID.get(id) ?? UNIFIED_TOOL_BY_ID.get(fromWireName(id))
}

export function listUnifiedDomainsForCatalog(): readonly UnifiedToolSpec[] {
  return UNIFIED_TOOL_CATALOG
}
