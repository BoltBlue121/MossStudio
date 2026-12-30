import type { AgentMode, AiToolCall, AiToolResult } from '@shared/ai'
import type {
  AgentPermissionMode,
  CapabilityResult,
  PolicyGate,
  ToolAnnotations,
  ToolDeliveryMode,
  UnifiedOperationSpec,
  UnifiedToolSpec,
} from '@shared/capabilities'
import type { ExternalProjectBindingMode } from '@shared/externalAgentPolicy'
import type { MossBotConversationScope, MossBotMemoryScope } from '@shared/mossBot'
import type { Settings } from '@shared/types'
import type { ApprovalHandler } from '../dispatcher'
import type { ExternalSessionRegistry } from '../externalSessions'

export type NativeOperationExecutor = (
  operation: UnifiedOperationSpec,
  args: Record<string, unknown>,
  ctx: UnifiedExecutionContext,
) => Promise<CapabilityResult>

export interface UnifiedExecutionContext {
  source: 'moss-bot' | 'external-agent'
  sessionRef?: string
  conversationId?: string
  /** Optional Moss Bot conversation scope isolating global threads from project canvas actions. */
  conversationScope?: MossBotConversationScope
  permissionMode: AgentPermissionMode
  /** Live permission mode getter re-checked before & after async approval to block downgrade races. */
  getLivePermissionMode?: () => AgentPermissionMode
  delivery: ToolDeliveryMode
  /** Exact authorized leaf `originalId`s computed from domain grants, profile, and flags. */
  allowedOriginalIds: ReadonlySet<string>
  /** Authorized memory scopes (`project`, `global`). Empty = memory disallowed. */
  allowedMemoryScopes: readonly MossBotMemoryScope[]
  /** True only when the caller holds explicit memory-write authorization (gates hit persistence too). */
  memoryWriteAllowed?: boolean
  /** Server-verified project binding for this session/thread. */
  boundProjectId?: string
  /** Binding strategy governing how epoch freshness is checked after approval. */
  projectBindingMode?: ExternalProjectBindingMode
  /** Monotonic binding/project epoch captured when the call started. */
  bindingEpoch?: number
  /** Policy revision captured when the call started; compared against `getCurrentPolicyRevision`. */
  policyRevision?: number
  getCurrentPolicyRevision?: () => number
  /** Injected session registry (avoids hardcoding global singleton during tests & isolation). */
  sessionRegistry?: ExternalSessionRegistry
  /** Active sticky board id (when acting on workspace stickies). */
  boardId?: string
  /** Enforce strict 3-tool bot-only delegation projection. */
  botOnly?: boolean
  unattended?: boolean
  signal?: AbortSignal
  requestApproval?: ApprovalHandler
  runInRenderer?: (call: AiToolCall, mode: AgentMode, conversationId?: string) => Promise<AiToolResult>
  /** Optional shared settings mutation hook (validated + application side effects). */
  applySettingsPatch?: (patch: Partial<Settings>) => Promise<Settings> | Settings
  /** Optional caller-aware native executors (e.g. remote provisioning / delegation adapters). */
  nativeExecutors?: Readonly<Record<string, NativeOperationExecutor>>
}

export interface UnifiedWireToolDefinition {
  id: string
  name: string
  title: string
  description: string
  inputSchema: Record<string, unknown>
  annotations: ToolAnnotations
}

export const GATEWAY_IDS = new Set(['tools.describe', 'tools.read', 'tools.apply', 'tools.maintain'])

const POLICY_RANK: Record<PolicyGate, number> = {
  auto: 0,
  approval: 1,
  'human-only': 2,
}

/** Return the stricter of two policy floors (`human-only > approval > auto`). */
export function effectivePolicyFloor(a: PolicyGate, b?: PolicyGate): PolicyGate {
  if (!b) return a
  return POLICY_RANK[a] >= POLICY_RANK[b] ? a : b
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

/**
 * Strip ONLY the tool's declared routing discriminator (e.g. `op`) before
 * passing arguments to a leaf capability action. Business fields such as
 * `kind` on downloads, model deletion, and training creation are preserved.
 */
export function stripRoutingDiscriminator(tool: UnifiedToolSpec, rawArgs: Record<string, unknown>): Record<string, unknown> {
  if (!tool.routingParam) return { ...rawArgs }
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(rawArgs)) {
    if (key === tool.routingParam) continue
    out[key] = value
  }
  return out
}
