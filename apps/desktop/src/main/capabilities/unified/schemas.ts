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

const NATIVE_TOOL_PROPERTIES: Readonly<Record<string, Record<string, unknown>>> = {
  'memory.read': {
    scope: { type: 'string', enum: ['all', 'project', 'global'], description: 'Memory scope filter.' },
    query: { type: 'string', description: 'Search query (for op="recall").' },
    limit: { type: 'integer', minimum: 1, maximum: 20, description: 'Max recall matches.' },
    target: { type: 'string', enum: ['tree', 'profile', 'summary', 'topic', 'lesson'], description: 'Zoom target (for op="zoom").' },
    slug: { type: 'string', description: 'Topic slug (for op="zoom" target="topic").' },
    id: { type: 'string', description: 'Lesson id (for op="zoom" target="lesson").' },
    ifRevision: { type: 'string', description: 'Optional revision token for conditional digest read.' },
    includeArchived: { type: 'boolean', description: 'Include archived lessons during recall.' },
  },
  'memory.add': {
    scope: { type: 'string', enum: ['project', 'global'], description: 'Target memory scope.' },
    title: { type: 'string', description: 'Topic title (for op="remember").' },
    slug: { type: 'string', description: 'Optional custom topic slug.' },
    content: { type: 'string', description: 'Topic markdown body (for op="remember").' },
    note: { type: 'string', description: 'Appendable global profile note (for op="remember" with scope="global").' },
    summary: { type: 'string', description: 'Lesson summary (for op="record_lesson").' },
    context: { type: 'string', description: 'Optional lesson context.' },
    tags: { type: 'array', items: { type: 'string' }, description: 'Optional lesson tags.' },
  },
  'memory.edit': {
    scope: { type: 'string', enum: ['project', 'global'], description: 'Target memory scope.' },
    expectedRevision: { type: 'string', description: 'Mandatory latest revision token from memory.read (CAS guard).' },
    text: { type: 'string', description: 'New global profile markdown (for op="update_profile").' },
    summary: { type: 'string', description: 'New project summary or lesson summary.' },
    context: { type: 'string', description: 'Updated lesson context.' },
    slug: { type: 'string', description: 'Topic slug (for op="replace_topic").' },
    title: { type: 'string', description: 'Topic title (for op="replace_topic").' },
    content: { type: 'string', description: 'Topic markdown body (for op="replace_topic").' },
    id: { type: 'string', description: 'Lesson id (for op="update_lesson").' },
    status: { type: 'string', enum: ['active', 'promoted', 'archived'], description: 'Lesson lifecycle status.' },
    tags: { type: 'array', items: { type: 'string' }, description: 'Updated lesson tags.' },
    clear: { type: 'boolean', description: 'Explicitly clear profile or project summary.' },
  },
  'memory.remove': {
    scope: { type: 'string', enum: ['project', 'global'], description: 'Target memory scope.' },
    slug: { type: 'string', description: 'Topic slug to remove.' },
    id: { type: 'string', description: 'Lesson id to remove.' },
  },
  'workspace.edit': {
    boardId: { type: 'string', description: 'Target sticky-note board id.' },
    card: { type: 'object', description: 'Sticky card payload (for op="sticky_upsert").', additionalProperties: true },
    fromId: { type: 'string', description: 'Source sticky id (for op="sticky_link").' },
    toId: { type: 'string', description: 'Target sticky id (for op="sticky_link").' },
    label: { type: 'string', description: 'Optional link label.' },
    name: { type: 'string', description: 'Template name (for op="template_save").' },
    title: { type: 'string', description: 'Bookmark title (for op="bookmark_pin").' },
    detail: { type: 'string', description: 'Bookmark detail text.' },
    kind: { type: 'string', enum: ['reminder', 'pinned-sticky'], description: 'Bookmark kind.' },
  },
  'workspace.remove': {
    boardId: { type: 'string', description: 'Target sticky-note board id.' },
    cardId: { type: 'string', description: 'Sticky card id (for op="sticky_delete").' },
    id: { type: 'string', description: 'Bookmark or template id.' },
  },
  'skill.read': {
    slug: { type: 'string', description: 'Skill slug (for op="read").' },
  },
  'skill.draft': {
    slug: { type: 'string', description: 'Optional custom slug.' },
    name: { type: 'string', description: 'Skill display name.' },
    description: { type: 'string', description: 'Short skill description.' },
    content: { type: 'string', description: 'Skill markdown instructions.' },
    derivedFrom: { type: 'array', items: { type: 'string' }, description: 'Memory ids/slugs (for op="distill").' },
    evidenceSummary: { type: 'string', description: 'Evidence summary (for op="distill").' },
  },
  'skill.manage': {
    slug: { type: 'string', description: 'Target custom skill slug.' },
    enabled: { type: 'boolean', description: 'Enable or disable the skill.' },
    name: { type: 'string', description: 'Updated skill name when replacing content.' },
    description: { type: 'string', description: 'Updated skill description.' },
    content: { type: 'string', description: 'Updated skill markdown content.' },
  },
  'skill.delete': {
    slug: { type: 'string', description: 'Custom skill slug to delete.' },
  },
  'host.inventory': {
    hostId: { type: 'string', description: 'Target remote host id (for op="ssh_scan" or op="loras").' },
  },
}

// The flat wire schema must accept every leaf. Dispatch still validates the chosen op's exact contract.
function unionProperty(schemas: unknown[]): unknown {
  const unique = [...new Map(schemas.map((schema) => [JSON.stringify(schema), schema])).values()]
  if (unique.length === 1) return unique[0]
  const ranges = unique as Record<string, unknown>[]
  if (
    ranges.every(
      (s) =>
        s &&
        (s.type === 'integer' || s.type === 'number') &&
        s.type === ranges[0]!.type &&
        Object.keys(s).every((key) => ['type', 'minimum', 'maximum', 'description'].includes(key)),
    )
  ) {
    const min = Math.min(...ranges.map((s) => Number(s.minimum ?? -Infinity)))
    const max = Math.max(...ranges.map((s) => Number(s.maximum ?? Infinity)))
    return {
      type: ranges[0]!.type,
      ...(Number.isFinite(min) ? { minimum: min } : {}),
      ...(Number.isFinite(max) ? { maximum: max } : {}),
      description: [...new Set(ranges.map((s) => s.description).filter(Boolean))].join(' '),
    }
  }
  return { anyOf: unique }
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
  const fields = new Map<string, unknown[]>()
  function collect(properties: Record<string, unknown>) {
    for (const [key, schema] of Object.entries(properties)) {
      if (key !== spec.routingParam) fields.set(key, [...(fields.get(key) ?? []), schema])
    }
  }
  for (const operation of spec.operations) {
    const registered = dispatcher.registry.getAction(operation.originalId)
    if (!registered) {
      hasNativeLeaf = true
      continue
    }
    const leafInput = registered.descriptor.input as unknown as { properties?: Record<string, unknown> }
    collect(leafInput.properties ?? {})
  }

  collect(NATIVE_TOOL_PROPERTIES[spec.id] ?? {})
  for (const [key, schemas] of fields) mergedProperties[key] = unionProperty(schemas)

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
