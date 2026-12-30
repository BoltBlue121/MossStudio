import { UNIFIED_TOOL_CATALOG } from './catalog'
import { UNIFIED_TOOL_BY_ID } from './lookup'
import type {
  AgentPermissionMode,
  CallerRestriction,
  GatewayChannelId,
  ToolAnnotations,
  ToolDeliveryMode,
  UnifiedOperationSpec,
  UnifiedToolSpec,
} from './spec'

/**
 * Compute conservative MCP / runtime annotations strictly from the currently
 * authorized operations of a tool (never advertising readOnly if any authorized
 * branch has side effects, and always flagging destructive if any branch can
 * delete/overwrite/discard).
 */
export function computeToolAnnotations(spec: UnifiedToolSpec, allowedOriginalIds?: ReadonlySet<string>): ToolAnnotations {
  const activeOps = allowedOriginalIds
    ? spec.operations.filter((operation) => allowedOriginalIds.has(operation.originalId))
    : spec.operations
  if (activeOps.length === 0) {
    return { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  }
  return {
    readOnlyHint: activeOps.every((operation) => !operation.isSideEffect),
    destructiveHint: activeOps.some((operation) => operation.destructive === true || operation.effects.includes('delete')),
    idempotentHint: activeOps.every((operation) => operation.idempotent === true),
    openWorldHint: activeOps.some((operation) => operation.openWorld === true),
  }
}

export interface UnifiedProjectionOptions {
  caller: 'moss-bot' | 'external-agent' | 'assistant'
  delivery: ToolDeliveryMode
  permissionMode: AgentPermissionMode
  /** Allowed leaf `originalId`s after applying domain grants, feature flags & scope. */
  allowedOriginalIds: ReadonlySet<string>
  /** When true, restrict strictly to the 3 `bot.agent.*` delegation tools (`bot-only` contract). */
  botOnly?: boolean
}

export interface UnifiedProjectionResult {
  visibleTools: UnifiedToolSpec[]
  callableTools: UnifiedToolSpec[]
  callableOriginalIds: Set<string>
  activeGatewayChannels: GatewayChannelId[]
}

export function callerMayUse(restriction: CallerRestriction | undefined, caller: UnifiedProjectionOptions['caller']): boolean {
  if (!restriction) return true
  if (restriction === 'assistant-only') return caller === 'assistant'
  if (restriction === 'external-only') return caller === 'external-agent'
  if (restriction === 'moss-bot-only') return caller === 'moss-bot'
  return false
}

export function operationPermittedByMode(operation: UnifiedOperationSpec, mode: AgentPermissionMode): boolean {
  if (mode === 'readonly') return !operation.isSideEffect
  return true
}

/**
 * Project the unified catalog for a specific caller, delivery mode, permission
 * mode, and allowed leaf set. In `lazy` mode, the first-screen tool count stays
 * <= 9 (<= 5 lazyCore business tools + `tools.describe` + only the active risk
 * gateway channels that have at least one authorized operation).
 */
export function projectUnifiedCatalog(options: UnifiedProjectionOptions): UnifiedProjectionResult {
  if (options.botOnly) {
    const botTools = UNIFIED_TOOL_CATALOG.filter(
      (spec) =>
        spec.id.startsWith('bot.agent.') &&
        callerMayUse(spec.callerRestriction, options.caller) &&
        spec.operations.some(
          (operation) =>
            options.allowedOriginalIds.has(operation.originalId) && operationPermittedByMode(operation, options.permissionMode),
        ),
    )
    const callableOriginalIds = new Set(botTools.flatMap((spec) => spec.operations.map((operation) => operation.originalId)))
    return {
      visibleTools: botTools,
      callableTools: botTools,
      callableOriginalIds,
      activeGatewayChannels: [],
    }
  }

  const callableTools: UnifiedToolSpec[] = []
  const callableOriginalIds = new Set<string>()
  const channelCounts: Record<GatewayChannelId, number> = {
    'tools.read': 0,
    'tools.apply': 0,
    'tools.maintain': 0,
  }

  for (const spec of UNIFIED_TOOL_CATALOG) {
    if (spec.isGateway) continue
    if (!callerMayUse(spec.callerRestriction, options.caller)) continue
    const ops = spec.operations.filter(
      (operation) =>
        callerMayUse(operation.callerRestriction, options.caller) &&
        options.allowedOriginalIds.has(operation.originalId) &&
        operationPermittedByMode(operation, options.permissionMode),
    )
    if (ops.length === 0) continue
    callableTools.push({ ...spec, operations: ops })
    for (const operation of ops) {
      callableOriginalIds.add(operation.originalId)
      channelCounts[operation.gatewayChannel] += 1
    }
  }

  if (options.delivery === 'direct') {
    return {
      visibleTools: callableTools,
      callableTools,
      callableOriginalIds,
      activeGatewayChannels: [],
    }
  }

  const activeGatewayChannels: GatewayChannelId[] = (['tools.read', 'tools.apply', 'tools.maintain'] as const).filter(
    (ch) => channelCounts[ch] > 0 && (options.permissionMode !== 'readonly' || ch === 'tools.read'),
  )
  const visibleGateways: UnifiedToolSpec[] = []
  if (callableTools.length > 0) {
    const describe = UNIFIED_TOOL_BY_ID.get('tools.describe')
    if (describe) visibleGateways.push(describe)
    for (const channel of activeGatewayChannels) {
      const gw = UNIFIED_TOOL_BY_ID.get(channel)
      if (gw) visibleGateways.push(gw)
    }
  }

  const lazyBusiness = callableTools.filter((spec) => spec.lazyCore)
  return {
    visibleTools: [...lazyBusiness, ...visibleGateways],
    callableTools,
    callableOriginalIds,
    activeGatewayChannels,
  }
}
