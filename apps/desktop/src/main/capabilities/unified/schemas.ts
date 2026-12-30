import { UNIFIED_TOOL_CATALOG, computeToolAnnotations, projectUnifiedCatalog, type UnifiedToolSpec } from '@shared/capabilities'
import type { MainCapabilityDispatcher } from '../dispatcher'
import type { UnifiedExecutionContext, UnifiedWireToolDefinition } from './context'

function buildGatewayInputSchema(toolId: string): Record<string, unknown> {
  if (toolId === 'tools.describe') {
    return {
      type: 'object',
      additionalProperties: false,
      properties: {
        domain: { type: 'string', description: 'Optional tool domain filter (e.g. board, memory, workspace, models).' },
        tool: { type: 'string', description: 'Optional canonical tool id or wire name to inspect full schema & operations.' },
        query: { type: 'string', description: 'Optional keyword search across tool titles, descriptions and operations.' },
      },
    }
  }
  return {
    type: 'object',
    additionalProperties: false,
    required: ['tool'],
    properties: {
      tool: { type: 'string', description: 'Canonical tool id or wire name discovered via tools__describe.' },
      op: { type: 'string', description: 'Sub-operation discriminator when invoking a multi-operation tool.' },
      args: { type: 'object', description: 'Arguments object for the target tool operation.', additionalProperties: true },
    },
  }
}

/**
 * Synthesize an accurate input schema from authorized leaf registry contracts
 * (merging real leaf properties + explicit routing enum for multi-op tools,
 * and preserving the exact closed schema for single-op registry tools).
 */
export function buildToolInputSchema(spec: UnifiedToolSpec, dispatcher: MainCapabilityDispatcher): Record<string, unknown> {
  if (spec.isGateway) return buildGatewayInputSchema(spec.id)

  if (spec.operations.length === 1) {
    const single = spec.operations[0]!
    const registered = dispatcher.registry.getAction(single.originalId)
    if (registered) {
      return registered.descriptor.input as unknown as Record<string, unknown>
    }
  }

  const mergedProperties: Record<string, unknown> = {}
  const ops = spec.operations.map((o) => o.op)
  if (spec.routingParam) {
    mergedProperties[spec.routingParam] = {
      type: 'string',
      enum: ops,
      description: `Operation to execute: ${spec.operations.map((o) => `${o.op} (${o.title})`).join(', ')}.`,
    }
  }

  let hasNativeLeaf = false
  for (const operation of spec.operations) {
    const registered = dispatcher.registry.getAction(operation.originalId)
    if (!registered) {
      hasNativeLeaf = true
      continue
    }
    const leafInput = registered.descriptor.input as unknown as { properties?: Record<string, unknown> }
    for (const [key, propSchema] of Object.entries(leafInput.properties ?? {})) {
      if (key === spec.routingParam) continue
      if (!(key in mergedProperties)) {
        mergedProperties[key] = propSchema
      }
    }
  }

  return {
    type: 'object',
    additionalProperties: hasNativeLeaf || spec.operations.length > 1,
    ...(spec.routingParam ? { required: [spec.routingParam] } : {}),
    properties: mergedProperties,
  }
}

/** Build the wire-ready unified tool list for MCP (`tools/list`) or OMP (`host_tools`). */
export function buildUnifiedWireTools(
  dispatcher: MainCapabilityDispatcher,
  ctx: UnifiedExecutionContext,
): {
  tools: UnifiedWireToolDefinition[]
  visibleCount: number
  availableCount: number
} {
  const projected = projectUnifiedCatalog({
    caller: ctx.source,
    delivery: ctx.delivery,
    permissionMode: ctx.permissionMode,
    allowedOriginalIds: ctx.allowedOriginalIds,
    botOnly: ctx.botOnly,
  })
  const tools: UnifiedWireToolDefinition[] = projected.visibleTools.map((spec) => ({
    id: spec.id,
    name: spec.wireName,
    title: spec.title,
    description: spec.description,
    inputSchema: buildToolInputSchema(spec, dispatcher),
    annotations: computeToolAnnotations(spec, projected.callableOriginalIds),
  }))
  return {
    tools,
    visibleCount: tools.length,
    availableCount: projected.callableTools.length,
  }
}

export function findUnifiedCatalogSpec(idOrWire: string): UnifiedToolSpec | undefined {
  return UNIFIED_TOOL_CATALOG.find((s) => s.id === idOrWire || s.wireName === idOrWire)
}
