import {
  UNIFIED_TOOL_CATALOG,
  capabilityFail,
  capabilityOk,
  toOmpToolResult,
  type AgentPermissionMode,
  type CapabilityResult,
  type ToolDeliveryMode,
} from '@shared/capabilities'
import { ALL_TOOL_PACK_IDS, resolveActionToolPack, NATIVE_TOOL_TO_PACK, type MossBotToolPackId } from '@shared/mossBotToolPacks'
import { buildUnifiedWireTools, executeUnifiedTool, type NativeOperationExecutor, type UnifiedExecutionContext } from '../capabilities'
import { buildMossBotTools, type BuiltMossBotTools } from './capabilityBridge'
import type { OmpHostToolDef } from './ompRpcClient'

type BuildMossBotToolsOptions = Parameters<typeof buildMossBotTools>[0]

const BRIDGE_DELEGATED_NATIVE_IDS = new Set([
  'moss_bot_remote_host_save',
  'moss_bot_remote_engine_install',
  'moss_bot_remote_models_scan',
  'moss_bot_remote_model_prepare',
  'moss_bot_delegate_task',
  'moss_bot_delegate_status',
])

function resolveAllowedOriginalIdsForMossBot(options: BuildMossBotToolsOptions): Set<string> {
  const effectivePacks = new Set<MossBotToolPackId>(
    options.getEffectivePacks ? options.getEffectivePacks() : (options.packs ?? ALL_TOOL_PACK_IDS),
  )
  const isMaintenance = options.role === 'maintenance'
  const isWorker = options.role === 'worker'
  const isGlobalScope = options.scope?.type === 'global'
  const selfEdit = isMaintenance && options.getSelfEditEnabled?.() === true
  const allowed = new Set<string>()

  for (const spec of UNIFIED_TOOL_CATALOG) {
    if (spec.isGateway) continue
    if (spec.callerRestriction === 'assistant-only' || spec.callerRestriction === 'external-only') continue

    for (const op of spec.operations) {
      if (op.callerRestriction === 'assistant-only' || op.callerRestriction === 'external-only') continue
      if (isGlobalScope && spec.domain !== 'memory' && op.scope === 'project') continue
      if (isWorker && (op.maintenance || op.originalId.startsWith('moss_bot_delegate_'))) continue
      if (op.maintenance && !selfEdit && isMaintenance) continue
      if (isMaintenance && !['system', 'models', 'compute', 'memory', 'skills', 'workspace'].includes(spec.domain)) continue

      if (op.native) {
        const mappedPack = NATIVE_TOOL_TO_PACK[op.originalId]
        if (mappedPack === 'maintenance') {
          if (selfEdit) allowed.add(op.originalId)
        } else if (!mappedPack || effectivePacks.has(mappedPack)) {
          allowed.add(op.originalId)
        }
        continue
      }

      const mappedPack = resolveActionToolPack(op.packId, op.originalId)
      if (mappedPack && effectivePacks.has(mappedPack)) {
        allowed.add(op.originalId)
      }
    }
  }
  return allowed
}

function buildNativeAdaptersFromBridge(legacyTools: readonly OmpHostToolDef[]): Record<string, NativeOperationExecutor> {
  const byName = new Map(legacyTools.map((t) => [t.name, t]))
  const adapters: Record<string, NativeOperationExecutor> = {}
  for (const id of BRIDGE_DELEGATED_NATIVE_IDS) {
    const legacy = byName.get(id)
    if (!legacy) continue
    adapters[id] = async (_op, args, ctx): Promise<CapabilityResult> => {
      const outcome = await legacy.execute(args, {
        toolCallId: `uni-omp-${Date.now()}`,
        signal: ctx.signal ?? new AbortController().signal,
        sendUpdate: () => undefined,
      })
      if (typeof outcome === 'string') {
        try {
          const parsed = JSON.parse(outcome) as Record<string, unknown>
          return capabilityOk(parsed)
        } catch {
          return capabilityOk({ text: outcome })
        }
      }
      const text = typeof outcome.content === 'string' ? outcome.content : JSON.stringify(outcome.content)
      if (outcome.isError) return capabilityFail('E_TOOL_FAILED', text)
      try {
        return capabilityOk(JSON.parse(text) as Record<string, unknown>)
      } catch {
        return capabilityOk({ text })
      }
    }
  }
  return adapters
}

/**
 * Production OMP adapter connecting Moss Bot to the exact same unified tool
 * catalog & execution runtime as External Agents (MCP), while preserving
 * thread role isolation (`concierge` / `worker` / `maintenance`), live
 * effective packs, unattended guards, self-edit isolation, and native
 * provisioning/delegation adapters.
 */
export function buildUnifiedOmpTools(
  options: BuildMossBotToolsOptions & { delivery?: ToolDeliveryMode; supportsImages?: boolean },
): BuiltMossBotTools {
  const legacyBundle = buildMossBotTools(options)
  if (options.agentMode === 'chat') {
    return legacyBundle
  }

  const delivery: ToolDeliveryMode = options.delivery ?? 'lazy'
  const nativeExecutors = buildNativeAdaptersFromBridge(legacyBundle.tools)
  const buildLiveCtx = (): UnifiedExecutionContext => {
    const permissionMode: AgentPermissionMode = options.getPermissionMode ? options.getPermissionMode() : 'auto'
    const boundProjectId =
      options.studioProjectId ?? (options.boardId && options.resolveProjectId ? options.resolveProjectId(options.boardId) : undefined)
    return {
      source: 'moss-bot',
      conversationId: options.threadId,
      conversationScope: options.scope,
      permissionMode,
      getLivePermissionMode: options.getPermissionMode,
      delivery,
      allowedOriginalIds: resolveAllowedOriginalIdsForMossBot(options),
      allowedMemoryScopes: boundProjectId ? ['project', 'global'] : ['global'],
      memoryWriteAllowed: permissionMode !== 'readonly',
      boundProjectId,
      boardId: options.boardId,
      unattended: options.unattended,
      requestApproval: options.requestApproval,
      runInRenderer: options.runInRenderer,
      nativeExecutors,
    }
  }

  const wire = buildUnifiedWireTools(options.dispatcher, buildLiveCtx())
  const tools: OmpHostToolDef[] = wire.tools.map((def) => ({
    name: def.name,
    label: def.title,
    description: `[${def.id}] ${def.description}`,
    parameters: def.inputSchema,
    execute: async (params, toolCtx) => {
      const ctx = { ...buildLiveCtx(), signal: toolCtx.signal }
      const result = await executeUnifiedTool(options.dispatcher, def.name, params, ctx)
      return toOmpToolResult(result, { supportsImages: options.supportsImages !== false })
    },
  }))
  tools.sort((a, b) => a.name.localeCompare(b.name))

  return {
    ...legacyBundle,
    policySignature: `${legacyBundle.policySignature}|unified:${delivery}:${tools.map((t) => t.name).join(',')}`,
    tools,
  }
}
