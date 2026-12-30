import { UNIFIED_TOOL_BY_ID, type ResolvedUnifiedTarget } from '@shared/capabilities'
import { getMemoryOverview } from '../../mossBot/memoryStore'
import { asString, isRecord, type UnifiedExecutionContext } from './context'

/**
 * Normalize legacy Moss Bot tool arguments WITHOUT bypassing authorization,
 * allowlist, or approval gates. Every normalized call still flows through the
 * exact same permission and approval pipeline as canonical calls.
 */
export function normalizeLegacyInvocation(
  rawName: string,
  rawArgs: Record<string, unknown>,
  resolved: ResolvedUnifiedTarget,
  ctx: UnifiedExecutionContext,
): { target: ResolvedUnifiedTarget; args: Record<string, unknown> } {
  const cleanName = rawName.trim()

  // Legacy `moss_pack_describe` -> `tools.describe`
  if (cleanName === 'moss_pack_describe') {
    return {
      target: resolved,
      args: {
        ...(asString(rawArgs.pack) ? { domain: asString(rawArgs.pack) } : {}),
        ...(asString(rawArgs.tool) ? { tool: asString(rawArgs.tool) } : {}),
        ...(asString(rawArgs.query) ? { query: asString(rawArgs.query) } : {}),
      },
    }
  }

  // Legacy `moss_bot_memory_remember`: if caller targets an existing topic slug,
  // re-target to `memory.edit` (`memory.update_topic`) so it MUST pass the edit
  // allowlist + mandatory CAS + approval check independently (never bypassing).
  if (cleanName === 'moss_bot_memory_remember' && resolved.operation.originalId === 'moss_bot_memory_remember') {
    const slug = asString(rawArgs.slug)
    const title = asString(rawArgs.title)
    const content = asString(rawArgs.content)
    if (slug && title && content) {
      const scope = asString(rawArgs.scope) === 'project' ? 'project' : 'global'
      const overview = getMemoryOverview(scope === 'project' ? ctx.boundProjectId : undefined)
      const topics = scope === 'project' ? (overview.projectTopics ?? []) : overview.topics
      if (topics.some((t) => t.slug === slug)) {
        const editTool = UNIFIED_TOOL_BY_ID.get('memory.edit')
        const editOp = editTool?.operations.find((o) => o.originalId === 'memory.replace_topic' || o.originalId === 'memory.update_topic')
        if (editTool && editOp) {
          return {
            target: { tool: editTool, operation: editOp, matchedVia: 'legacy-original' },
            args: { ...rawArgs },
          }
        }
      }
    }
  }

  // Legacy `moss_pack_invoke` -> flatten `{ tool, args }`
  if (cleanName === 'moss_pack_invoke' && isRecord(rawArgs.args)) {
    return { target: resolved, args: { ...rawArgs } }
  }

  return { target: resolved, args: { ...rawArgs } }
}
