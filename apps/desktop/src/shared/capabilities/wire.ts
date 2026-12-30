/**
 * Canonical capability wire-name codec shared across Moss Bot (OMP RPC) and
 * External Agents (MCP JSON-RPC).
 *
 * Dotted capability / unified tool ids (`studio.cards.create`, `memory.read`)
 * encode deterministically to double-underscore wire names
 * (`studio__cards__create`, `memory__read`). Legacy snake_case tool names
 * (`studio_set_prompt`, `moss_bot_memory_recall`, `moss_pack_invoke`) contain
 * no double underscores and pass through untouched for explicit alias lookup.
 */

export const WIRE_SEPARATOR = '__' as const

/** Encode a dotted canonical id (`a.b.c`) into a safe wire name (`a__b__c`). */
export function toWireName(id: string): string {
  return id.includes('.') ? id.replace(/\./g, WIRE_SEPARATOR) : id
}

/** Decode a double-underscore wire name (`a__b__c`) back to dotted form (`a.b.c`). */
export function fromWireName(wireName: string): string {
  return wireName.includes(WIRE_SEPARATOR) ? wireName.replace(/__/g, '.') : wireName
}

/**
 * Validate that a set of canonical ids and optional aliases encode without
 * wire-name collisions or self-referential loops.
 */
export function assertUniqueWireNames(entries: readonly { id: string; aliases?: readonly string[] }[]): {
  byWire: Map<string, string>
  byAlias: Map<string, string>
} {
  const byWire = new Map<string, string>()
  const byAlias = new Map<string, string>()
  const allIds = new Set<string>()

  for (const entry of entries) {
    if (allIds.has(entry.id)) {
      throw new Error(`Duplicate canonical tool id: ${entry.id}`)
    }
    allIds.add(entry.id)
    const wire = toWireName(entry.id)
    const existingWireOwner = byWire.get(wire)
    if (existingWireOwner && existingWireOwner !== entry.id) {
      throw new Error(`Wire name collision: ${entry.id} and ${existingWireOwner} both encode to ${wire}`)
    }
    byWire.set(wire, entry.id)
  }

  for (const entry of entries) {
    for (const rawAlias of entry.aliases ?? []) {
      const alias = rawAlias.trim()
      if (!alias || alias === entry.id || alias === toWireName(entry.id)) continue
      const existing = byAlias.get(alias)
      if (existing && existing !== entry.id) {
        throw new Error(`Alias collision: ${alias} maps to both ${existing} and ${entry.id}`)
      }
      if (allIds.has(alias) || byWire.has(alias)) {
        const owner = byWire.get(alias) ?? alias
        if (owner !== entry.id) {
          throw new Error(`Alias ${alias} for ${entry.id} collides with canonical tool ${owner}`)
        }
      }
      byAlias.set(alias, entry.id)
    }
  }

  return { byWire, byAlias }
}
