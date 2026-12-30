import { assertUniqueWireNames, fromWireName, toWireName } from '../wire'
import { UNIFIED_TOOL_CATALOG } from './catalog'
import type { UnifiedOperationSpec, UnifiedToolSpec } from './spec'

/** Fast indexed lookups built once at module load with collision assertions. */
export const UNIFIED_TOOL_BY_ID: ReadonlyMap<string, UnifiedToolSpec> = new Map(UNIFIED_TOOL_CATALOG.map((spec) => [spec.id, spec]))

export const UNIFIED_TOOL_BY_WIRE: ReadonlyMap<string, UnifiedToolSpec> = new Map(UNIFIED_TOOL_CATALOG.map((spec) => [spec.wireName, spec]))

export interface ResolvedUnifiedTarget {
  tool: UnifiedToolSpec
  operation: UnifiedOperationSpec
  matchedVia: 'canonical' | 'wire' | 'legacy-original' | 'legacy-alias'
}

const LEGACY_LOOKUP = new Map<string, ResolvedUnifiedTarget>()

// Validate zero wire/alias collisions across all canonical tools at module load.
assertUniqueWireNames(
  UNIFIED_TOOL_CATALOG.map((spec) => ({
    id: spec.id,
    aliases: spec.operations.flatMap((operation) => [
      operation.originalId,
      toWireName(operation.originalId),
      ...(operation.legacyAliases ?? []),
      ...(operation.legacyAliases ?? []).map(toWireName),
    ]),
  })),
)

for (const spec of UNIFIED_TOOL_CATALOG) {
  for (const operation of spec.operations) {
    const keys: Array<{ key: string; via: ResolvedUnifiedTarget['matchedVia'] }> = [
      { key: operation.originalId, via: 'legacy-original' },
      { key: toWireName(operation.originalId), via: 'legacy-original' },
      ...(operation.legacyAliases ?? []).flatMap((alias) => [
        { key: alias, via: 'legacy-alias' as const },
        { key: toWireName(alias), via: 'legacy-alias' as const },
      ]),
    ]
    for (const { key, via } of keys) {
      if (!LEGACY_LOOKUP.has(key)) {
        LEGACY_LOOKUP.set(key, { tool: spec, operation, matchedVia: via })
      }
    }
  }
}

export const LEGACY_ENTRY_TO_UNIFIED: ReadonlyMap<string, ResolvedUnifiedTarget> = LEGACY_LOOKUP

/** Look up a canonical tool spec by canonical id or wire name without selecting a sub-operation. */
export function findUnifiedToolSpec(nameOrWire: string): UnifiedToolSpec | undefined {
  const clean = nameOrWire.trim()
  if (!clean) return undefined
  return UNIFIED_TOOL_BY_ID.get(clean) ?? UNIFIED_TOOL_BY_WIRE.get(clean) ?? UNIFIED_TOOL_BY_ID.get(fromWireName(clean))
}

/**
 * Strictly resolve a canonical tool id, double-underscore wire name, legacy
 * dotted capability id, `studio_*` alias, or `moss_bot_*` / `moss_pack_*`
 * native name to a single authorized tool & operation.
 *
 * Never silently falls back to `operations[0]` when a multi-operation tool is
 * called without an explicit valid `opSelector`, or when a caller passes an
 * unknown `opSelector` for any tool.
 */
export function resolveUnifiedTarget(nameOrAlias: string, opSelector?: string): ResolvedUnifiedTarget | undefined {
  const clean = nameOrAlias.trim()
  if (!clean) return undefined

  const direct = findUnifiedToolSpec(clean)
  if (direct) {
    const cleanOp = opSelector?.trim()
    let operation: UnifiedOperationSpec | undefined
    if (cleanOp) {
      operation = direct.operations.find((candidate) => candidate.op === cleanOp)
    } else if (direct.operations.length === 1) {
      operation = direct.operations[0]
    } else {
      return undefined
    }
    if (!operation) return undefined
    return {
      tool: direct,
      operation,
      matchedVia: clean === direct.id ? 'canonical' : 'wire',
    }
  }

  const legacy = LEGACY_LOOKUP.get(clean) ?? LEGACY_LOOKUP.get(fromWireName(clean))
  if (!legacy) return undefined
  const cleanOp = opSelector?.trim()
  if (cleanOp && cleanOp !== legacy.operation.op) {
    return undefined
  }
  return legacy
}
