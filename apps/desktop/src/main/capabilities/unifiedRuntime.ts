import {
  callerMayUse,
  capabilityFail,
  findUnifiedToolSpec,
  operationPermittedByMode,
  resolveUnifiedTarget,
  type CapabilityResult,
  type UnifiedOperationSpec,
  type UnifiedToolSpec,
} from '@shared/capabilities'
import type { MainCapabilityDispatcher } from './dispatcher'
import { normalizeLegacyInvocation } from './unified/aliases'
import { verifySessionFreshness } from './unified/approval'
import { GATEWAY_IDS, asString, isRecord, type UnifiedExecutionContext } from './unified/context'
import { dispatchRegistryLeaf } from './unified/dispatch'
import { resolveGatewayCall } from './unified/gateways'
import { executeMemoryOperation } from './unified/memory'
import { executeRemoteNativeOperation } from './unified/remote'
import { executeCompositeSampling } from './unified/sampling'
import { executeSettingsOperation } from './unified/settings'
import { executeSkillOperation } from './unified/skills'
import { executeWorkspaceOperation } from './unified/workspace'

export { buildUnifiedWireTools } from './unified/schemas'
export type { NativeOperationExecutor, UnifiedExecutionContext, UnifiedWireToolDefinition } from './unified/context'

const MEMORY_OPERATION_IDS = new Set([
  'moss_bot_memory_list',
  'moss_bot_memory_recall',
  'moss_bot_memory_zoom',
  'memory.digest',
  'moss_bot_memory_remember',
  'moss_bot_memory_record_lesson',
  'moss_bot_memory_update_profile',
  'memory.update_summary',
  'memory.replace_topic',
  'memory.update_topic',
  'moss_bot_memory_update_lesson',
  'moss_bot_memory_forget',
])

const REMOTE_OPERATION_IDS = new Set(['moss_bot_remote_models_scan'])

const WORKSPACE_OPERATION_IDS = new Set([
  'moss_bot_board_inspect',
  'moss_bot_template_list',
  'moss_bot_bookmark_list',
  'moss_bot_sticky_upsert',
  'moss_bot_sticky_link',
  'moss_bot_template_save',
  'moss_bot_bookmark_pin',
  'moss_bot_sticky_delete',
  'moss_bot_bookmark_unpin',
  'moss_bot_template_delete',
])

const SKILL_OPERATION_IDS = new Set([
  'moss_bot_skill_list',
  'moss_bot_skill_read',
  'moss_bot_skill_save',
  'moss_bot_skill_distill',
  'moss_bot_skill_manage',
  'skills.delete',
])

const SETTINGS_OPERATION_IDS = new Set(['moss_bot_studio_settings_read', 'moss_bot_studio_settings_update'])

function hasCompositeSamplingSections(args: Record<string, unknown>): boolean {
  return ['model', 'basic', 'loras', 'advanced'].some((k) => isRecord(args[k]))
}

/**
 * Single Unified Execution Entrypoint shared across Moss Bot (OMP RPC) and
 * External Agents (MCP JSON-RPC).
 *
 * Strictly enforces:
 * 1. Session & policy freshness check.
 * 2. Risk-tiered meta gateway validation (no recursion, strict channel parity).
 * 3. Closed, immutable target resolution (never silently falls back to op[0]).
 * 4. Caller restriction, permission mode, and `allowedOriginalIds` allowlist
 *    (applied uniformly AFTER legacy normalization — zero bypasses).
 * 5. Exact dispatch to native handler, caller-aware native adapter, composite
 *    sampling, or registry-backed leaf action.
 */
export async function executeUnifiedTool(
  dispatcher: MainCapabilityDispatcher,
  rawName: string,
  rawArgsInput: unknown,
  ctx: UnifiedExecutionContext,
): Promise<CapabilityResult> {
  const stale = verifySessionFreshness(ctx)
  if (stale) return stale

  const rawArgs = isRecord(rawArgsInput) ? rawArgsInput : {}
  const cleanName = rawName.trim()
  if (!cleanName) return capabilityFail('E_UNKNOWN_TOOL', '工具名称不能为空')

  // 1. Meta gateway entrypoints (`tools.describe`, `tools.read`, `tools.apply`, `tools.maintain`)
  const directSpec = findUnifiedToolSpec(cleanName)
  let targetTool: UnifiedToolSpec | undefined
  let targetOp: UnifiedOperationSpec | undefined
  let targetArgs: Record<string, unknown> = rawArgs

  if (directSpec && GATEWAY_IDS.has(directSpec.id)) {
    const gw = resolveGatewayCall(dispatcher, directSpec.id, rawArgs, ctx)
    if (gw.kind === 'immediate') return gw.result
    targetTool = gw.tool
    targetOp = gw.operation
    targetArgs = gw.args
  } else if (directSpec?.id === 'sampling.configure' && !asString(rawArgs.op) && hasCompositeSamplingSections(rawArgs)) {
    // Explicit composite sampling invocation (`{ model, basic, loras, advanced }`)
    return executeCompositeSampling(dispatcher, rawArgs, ctx)
  } else {
    const selector = directSpec?.routingParam ? asString(rawArgs[directSpec.routingParam]) : asString(rawArgs.op)
    const initial = resolveUnifiedTarget(cleanName, selector)
    if (!initial) {
      if (directSpec && directSpec.operations.length > 1) {
        return capabilityFail(
          'E_INVALID_OPERATION',
          `工具「${directSpec.id}」需要提供合法的子操作 ${directSpec.routingParam ?? 'op'}（可选：${directSpec.operations.map((o) => o.op).join(', ')}）`,
        )
      }
      return capabilityFail('E_UNKNOWN_TOOL', `未知工具或操作：${cleanName}`)
    }

    // Legacy `moss_pack_describe` / `moss_pack_invoke` re-route through gateway rules
    if (initial.tool.id === 'tools.describe') {
      const normalized = normalizeLegacyInvocation(cleanName, rawArgs, initial, ctx)
      const gw = resolveGatewayCall(dispatcher, 'tools.describe', normalized.args, ctx)
      return gw.kind === 'immediate' ? gw.result : capabilityFail('E_GATEWAY_CHANNEL', 'tools.describe 不能直接执行写入')
    }
    if (GATEWAY_IDS.has(initial.tool.id)) {
      const gw = resolveGatewayCall(dispatcher, initial.tool.id, rawArgs, ctx)
      if (gw.kind === 'immediate') return gw.result
      targetTool = gw.tool
      targetOp = gw.operation
      targetArgs = gw.args
    } else {
      const normalized = normalizeLegacyInvocation(cleanName, rawArgs, initial, ctx)
      targetTool = normalized.target.tool
      targetOp = normalized.target.operation
      targetArgs = normalized.args
    }
  }

  // 2. Centralized authorization check (identical for canonical, gateway, and legacy aliases)
  if (!callerMayUse(targetTool.callerRestriction, ctx.source) || !callerMayUse(targetOp.callerRestriction, ctx.source)) {
    return capabilityFail('E_POLICY_DENIED', `操作「${targetTool.id}.${targetOp.op}」不对当前调用方 (${ctx.source}) 开放`)
  }
  if (!operationPermittedByMode(targetOp, ctx.permissionMode)) {
    return capabilityFail('E_POLICY_DENIED', `当前为「${ctx.permissionMode}」模式，禁止执行「${targetOp.title}」`)
  }
  if (!ctx.allowedOriginalIds.has(targetOp.originalId)) {
    return capabilityFail('E_PACK_DISABLED', `操作「${targetOp.title}」(${targetOp.originalId}) 不在当前开放的工具权限内`)
  }

  // 3. Closed dispatch by immutable authorized `targetOp.originalId`
  if (MEMORY_OPERATION_IDS.has(targetOp.originalId)) {
    return executeMemoryOperation(targetOp, targetArgs, ctx)
  }
  if (WORKSPACE_OPERATION_IDS.has(targetOp.originalId)) {
    return executeWorkspaceOperation(targetOp, targetArgs, ctx)
  }
  if (SKILL_OPERATION_IDS.has(targetOp.originalId)) {
    return executeSkillOperation(dispatcher, targetOp, targetArgs, ctx)
  }
  if (SETTINGS_OPERATION_IDS.has(targetOp.originalId)) {
    return executeSettingsOperation(targetOp, targetArgs, ctx)
  }
  if (targetOp.native) {
    const adapter = ctx.nativeExecutors?.[targetOp.originalId]
    if (adapter) {
      return adapter(targetOp, targetArgs, ctx)
    }
    if (REMOTE_OPERATION_IDS.has(targetOp.originalId)) {
      return executeRemoteNativeOperation(targetOp, targetArgs, ctx)
    }
    return capabilityFail(
      'E_UNSUPPORTED_OPERATION',
      `原生操作「${targetOp.title}」(${targetOp.originalId}) 未在当前调用方 (${ctx.source}) 中挂载执行器`,
    )
  }

  return dispatchRegistryLeaf(dispatcher, targetTool, targetOp, targetArgs, ctx)
}
