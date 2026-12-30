import {
  capabilityFail,
  capabilityOk,
  findUnifiedToolSpec,
  projectUnifiedCatalog,
  resolveUnifiedTarget,
  type CapabilityResult,
  type GatewayChannelId,
  type UnifiedOperationSpec,
  type UnifiedToolSpec,
} from '@shared/capabilities'
import type { MainCapabilityDispatcher } from '../dispatcher'
import { GATEWAY_IDS, asString, isRecord, type UnifiedExecutionContext } from './context'
import { buildToolInputSchema } from './schemas'

export type GatewayResolution =
  | { kind: 'immediate'; result: CapabilityResult }
  | { kind: 'invoke'; tool: UnifiedToolSpec; operation: UnifiedOperationSpec; args: Record<string, unknown> }

/**
 * Resolve a call targeting one of the 4 risk-tiered meta gateways
 * (`tools.describe`, `tools.read`, `tools.apply`, `tools.maintain`).
 *
 * Returns a pure resolution value (no recursive import of `unifiedRuntime.ts`),
 * blocks gateway recursion, enforces strict channel-to-operation risk parity,
 * and rejects omitted or unknown sub-operations on multi-op targets.
 */
export function resolveGatewayCall(
  dispatcher: MainCapabilityDispatcher,
  gatewayId: string,
  rawArgs: Record<string, unknown>,
  ctx: UnifiedExecutionContext,
): GatewayResolution {
  const projected = projectUnifiedCatalog({
    caller: ctx.source,
    delivery: 'direct',
    permissionMode: ctx.permissionMode,
    allowedOriginalIds: ctx.allowedOriginalIds,
    botOnly: ctx.botOnly,
  })

  if (gatewayId === 'tools.describe') {
    const domain = asString(rawArgs.domain)
    const toolFilter = asString(rawArgs.tool)
    const query = asString(rawArgs.query)?.toLowerCase()
    const matches = projected.callableTools.filter((spec) => {
      if (domain && spec.domain !== domain) return false
      if (toolFilter && spec.id !== toolFilter && spec.wireName !== toolFilter) return false
      if (query) {
        const hay =
          `${spec.id} ${spec.title} ${spec.description} ${spec.operations.map((o) => `${o.op} ${o.title}`).join(' ')}`.toLowerCase()
        if (!hay.includes(query)) return false
      }
      return true
    })
    return {
      kind: 'immediate',
      result: capabilityOk({
        count: matches.length,
        tools: matches.map((spec) => ({
          id: spec.id,
          wireName: spec.wireName,
          domain: spec.domain,
          title: spec.title,
          description: spec.description,
          ...(spec.routingParam ? { routingParam: spec.routingParam } : {}),
          operations: spec.operations.map((o) => ({
            op: o.op,
            originalId: o.originalId,
            title: o.title,
            policyFloor: o.policyFloor,
            gatewayChannel: o.gatewayChannel,
          })),
          ...(toolFilter ? { inputSchema: buildToolInputSchema(spec, dispatcher) } : {}),
        })),
      }),
    }
  }

  const channel = gatewayId as GatewayChannelId
  const targetName = asString(rawArgs.tool)
  if (!targetName) {
    return { kind: 'immediate', result: capabilityFail('E_INVALID_ARGS', `${gatewayId} 需要提供目标 tool 名称`) }
  }

  const targetToolSpec = findUnifiedToolSpec(targetName)
  if (targetToolSpec && GATEWAY_IDS.has(targetToolSpec.id)) {
    return { kind: 'immediate', result: capabilityFail('E_GATEWAY_RECURSION', '元网关禁止递归调用自身或其他元网关') }
  }

  const nestedArgs = isRecord(rawArgs.args) ? { ...rawArgs.args } : {}
  const explicitOp = asString(rawArgs.op) ?? (targetToolSpec?.routingParam ? asString(nestedArgs[targetToolSpec.routingParam]) : undefined)
  const resolved = resolveUnifiedTarget(targetName, explicitOp)
  if (!resolved) {
    if (targetToolSpec && targetToolSpec.operations.length > 1) {
      return {
        kind: 'immediate',
        result: capabilityFail(
          'E_INVALID_OPERATION',
          `工具「${targetToolSpec.id}」需要提供合法的子操作 op（可选：${targetToolSpec.operations.map((o) => o.op).join(', ')}）`,
        ),
      }
    }
    return { kind: 'immediate', result: capabilityFail('E_UNKNOWN_TOOL', `找不到目标工具或操作：${targetName}`) }
  }

  if (GATEWAY_IDS.has(resolved.tool.id)) {
    return { kind: 'immediate', result: capabilityFail('E_GATEWAY_RECURSION', '元网关禁止递归调用自身或其他元网关') }
  }

  if (resolved.operation.gatewayChannel !== channel) {
    return {
      kind: 'immediate',
      result: capabilityFail(
        'E_GATEWAY_CHANNEL',
        `操作「${resolved.tool.id}.${resolved.operation.op}」属于通道 ${resolved.operation.gatewayChannel}，不能通过 ${channel} 调用`,
        { expectedChannel: resolved.operation.gatewayChannel },
      ),
    }
  }

  return {
    kind: 'invoke',
    tool: resolved.tool,
    operation: resolved.operation,
    args: nestedArgs,
  }
}
