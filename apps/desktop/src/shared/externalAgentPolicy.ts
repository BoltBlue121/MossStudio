import { z } from 'zod'
import {
  TOOL_DOMAIN_DEFINITIONS,
  UNIFIED_TOOL_CATALOG,
  type AgentPermissionMode,
  type ToolDeliveryMode,
  type ToolDomainId,
} from './capabilities/unifiedCatalog'
import type { ToolProfileId } from './capabilities/profiles'

/**
 * Persisted policy for External Agents (MCP / ACP), mirroring Moss Bot's
 * 4-level permission model while keeping caller authorizations strictly
 * independent (ADR-0016 / ADR-0018 / ADR-0020).
 */

export type ExternalMemoryAccess = 'off' | 'read' | 'write'
export type ExternalMemoryScope = 'project' | 'global'
export type ExternalProjectBindingMode = 'explicit' | 'follow'

export type ExternalPolicyPresetId = ToolProfileId | 'paint' | 'manga' | 'lab' | 'custom'

export interface ExternalAgentPolicy {
  version: 1
  revision: number
  /** Same 4-tier permission mode as Moss Bot: readonly / plan / confirm / auto. */
  permissionMode: AgentPermissionMode
  /** Tiered memory access: off, read-only, or append-auto + maintenance-approval. */
  memoryAccess: ExternalMemoryAccess
  /** Authorized memory scopes when memoryAccess !== 'off'. */
  memoryScopes: ExternalMemoryScope[]
  /** Whether sessions bind explicitly to a chosen project or follow active Studio project. */
  projectBinding: ExternalProjectBindingMode
  /** Orthogonal delivery strategy: lazy (<= 9 core + 4 gateways) vs direct (all authorized). */
  delivery: ToolDeliveryMode
  /** Last selected preset template (pure UI preset; actual authorization lives in domainIds/operationIds). */
  preset: ExternalPolicyPresetId
  /** Authorized unified tool domains (fully isomorphic with Moss Bot; opt-in per domain). */
  domainIds: ToolDomainId[]
  /** Optional fine-grained leaf originalId allowlist override when customized below domain granularity. */
  operationIds?: string[]
}

export const ALL_TOOL_DOMAIN_IDS: readonly ToolDomainId[] = TOOL_DOMAIN_DEFINITIONS.map((d) => d.id)

const TOOL_DOMAIN_SET = new Set<string>(ALL_TOOL_DOMAIN_IDS)

/** Conservative default domains for new installations (opt-in for sensitive workspace/compute/skills/training). */
export const DEFAULT_EXTERNAL_DOMAINS: readonly ToolDomainId[] = [
  'board',
  'project',
  'assets',
  'memory',
  'models',
  'system',
  'delegation',
  'gateway',
]

export const DEFAULT_EXTERNAL_AGENT_POLICY: ExternalAgentPolicy = {
  version: 1,
  revision: 1,
  permissionMode: 'confirm',
  memoryAccess: 'write',
  memoryScopes: ['project'],
  projectBinding: 'explicit',
  delivery: 'lazy',
  preset: 'compact',
  domainIds: [...DEFAULT_EXTERNAL_DOMAINS],
}

export const EXTERNAL_POLICY_PRESETS: Readonly<
  Record<
    'compact' | 'paint' | 'manga' | 'lab' | 'full' | 'bot-only',
    { label: string; description: string; domainIds: readonly ToolDomainId[] }
  >
> = {
  compact: {
    label: '精简全能',
    description: '画板创作、项目、作品库、模型、系统、记忆与委派',
    domainIds: ['board', 'project', 'assets', 'memory', 'models', 'system', 'delegation', 'gateway'],
  },
  paint: {
    label: '绘画创作',
    description: '画板创作、项目、作品库、记忆与技能指南',
    domainIds: ['board', 'project', 'assets', 'memory', 'skills', 'gateway'],
  },
  manga: {
    label: '漫画连载',
    description: '画板创作、审片拆区域、漫画连载、项目、作品库、记忆与技能',
    domainIds: ['board', 'review', 'manga', 'project', 'assets', 'memory', 'skills', 'gateway'],
  },
  lab: {
    label: '模型与算力',
    description: '画板创作、模型库、远端算力与 LoRA 训练',
    domainIds: ['board', 'project', 'assets', 'models', 'compute', 'training', 'system', 'gateway'],
  },
  full: {
    label: '全同构开放',
    description: '开放全部常规创作、工作台便利贴、记忆与技能（高危项仍需逐次审批）',
    domainIds: [
      'board',
      'review',
      'workspace',
      'project',
      'assets',
      'memory',
      'skills',
      'models',
      'compute',
      'manga',
      'training',
      'system',
      'delegation',
      'gateway',
    ],
  },
  'bot-only': {
    label: '仅 Bot 委派',
    description: '仅开放 3 个 Moss Bot 委派入口，不直接触碰画板或记忆',
    domainIds: ['delegation'],
  },
}

export const externalAgentPolicySchema = z.strictObject({
  version: z.literal(1),
  revision: z.number().int().min(1),
  permissionMode: z.enum(['readonly', 'plan', 'confirm', 'auto']),
  memoryAccess: z.enum(['off', 'read', 'write']),
  memoryScopes: z.array(z.enum(['project', 'global'])).max(2),
  projectBinding: z.enum(['explicit', 'follow']),
  delivery: z.enum(['lazy', 'direct']),
  preset: z.enum([
    'bot-only',
    'compact',
    'moss-standard',
    'moss-layout',
    'atomic',
    'full',
    'proposal-only',
    'paint',
    'manga',
    'lab',
    'custom',
  ]),
  domainIds: z.array(z.enum(ALL_TOOL_DOMAIN_IDS as [ToolDomainId, ...ToolDomainId[]])).max(ALL_TOOL_DOMAIN_IDS.length),
  operationIds: z.array(z.string().min(1).max(120)).max(256).optional(),
})

export const externalAgentPolicyPatchSchema = z.strictObject({
  permissionMode: z.enum(['readonly', 'plan', 'confirm', 'auto']).optional(),
  memoryAccess: z.enum(['off', 'read', 'write']).optional(),
  memoryScopes: z
    .array(z.enum(['project', 'global']))
    .max(2)
    .optional(),
  projectBinding: z.enum(['explicit', 'follow']).optional(),
  delivery: z.enum(['lazy', 'direct']).optional(),
  preset: z
    .enum(['bot-only', 'compact', 'moss-standard', 'moss-layout', 'atomic', 'full', 'proposal-only', 'paint', 'manga', 'lab', 'custom'])
    .optional(),
  domainIds: z
    .array(z.enum(ALL_TOOL_DOMAIN_IDS as [ToolDomainId, ...ToolDomainId[]]))
    .max(ALL_TOOL_DOMAIN_IDS.length)
    .optional(),
  operationIds: z.array(z.string().min(1).max(120)).max(256).nullable().optional(),
})

export type ExternalAgentPolicyPatch = z.infer<typeof externalAgentPolicyPatchSchema>

export function normalizeExternalAgentPolicy(raw: unknown): ExternalAgentPolicy {
  if (!raw || typeof raw !== 'object')
    return { ...DEFAULT_EXTERNAL_AGENT_POLICY, domainIds: [...DEFAULT_EXTERNAL_DOMAINS], memoryScopes: ['project'] }
  const input = raw as Partial<ExternalAgentPolicy>
  const permissionMode: AgentPermissionMode =
    input.permissionMode === 'readonly' ||
    input.permissionMode === 'plan' ||
    input.permissionMode === 'confirm' ||
    input.permissionMode === 'auto'
      ? input.permissionMode
      : DEFAULT_EXTERNAL_AGENT_POLICY.permissionMode
  const memoryAccess: ExternalMemoryAccess =
    input.memoryAccess === 'off' || input.memoryAccess === 'read' || input.memoryAccess === 'write'
      ? input.memoryAccess
      : DEFAULT_EXTERNAL_AGENT_POLICY.memoryAccess
  const rawScopes = Array.isArray(input.memoryScopes)
    ? input.memoryScopes.filter((s): s is ExternalMemoryScope => s === 'project' || s === 'global')
    : [...DEFAULT_EXTERNAL_AGENT_POLICY.memoryScopes]
  const memoryScopes: ExternalMemoryScope[] = [...new Set(rawScopes)]
  if (memoryAccess !== 'off' && memoryScopes.length === 0) memoryScopes.push('project')

  const projectBinding: ExternalProjectBindingMode =
    input.projectBinding === 'follow' || input.projectBinding === 'explicit'
      ? input.projectBinding
      : DEFAULT_EXTERNAL_AGENT_POLICY.projectBinding
  const delivery: ToolDeliveryMode =
    input.delivery === 'direct' || input.delivery === 'lazy' ? input.delivery : DEFAULT_EXTERNAL_AGENT_POLICY.delivery

  const rawDomains = Array.isArray(input.domainIds)
    ? input.domainIds.filter((d): d is ToolDomainId => typeof d === 'string' && TOOL_DOMAIN_SET.has(d))
    : [...DEFAULT_EXTERNAL_DOMAINS]
  const domainSet = new Set<ToolDomainId>(rawDomains)
  // Maintain domain dependency: manga requires board.
  if (domainSet.has('manga')) domainSet.add('board')
  // Sync memory domain with memoryAccess toggle.
  if (memoryAccess === 'off') domainSet.delete('memory')
  else if (memoryAccess === 'read' || memoryAccess === 'write') {
    // Keep memory domain present when user explicitly turns on memoryAccess unless bot-only.
    if (input.preset !== 'bot-only') domainSet.add('memory')
  }
  const domainIds = ALL_TOOL_DOMAIN_IDS.filter((id) => domainSet.has(id))

  const preset: ExternalPolicyPresetId =
    typeof input.preset === 'string' &&
    ['bot-only', 'compact', 'moss-standard', 'moss-layout', 'atomic', 'full', 'proposal-only', 'paint', 'manga', 'lab', 'custom'].includes(
      input.preset,
    )
      ? (input.preset as ExternalPolicyPresetId)
      : 'custom'

  const revision = typeof input.revision === 'number' && Number.isInteger(input.revision) && input.revision >= 1 ? input.revision : 1
  const operationIds = Array.isArray(input.operationIds)
    ? [...new Set(input.operationIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))]
    : undefined

  return {
    version: 1,
    revision,
    permissionMode,
    memoryAccess,
    memoryScopes,
    projectBinding,
    delivery,
    preset,
    domainIds,
    ...(operationIds !== undefined ? { operationIds } : {}),
  }
}

/**
 * Resolve the exact set of authorized leaf `originalId`s for an External Agent
 * given its persisted `ExternalAgentPolicy` and live feature flags.
 */
export function resolveExternalAgentAllowedOperations(
  policy: ExternalAgentPolicy,
  enabledFlags: Readonly<Record<string, boolean>>,
): Set<string> {
  const allowedDomains = new Set<ToolDomainId>(policy.domainIds)
  const explicitOps = policy.operationIds !== undefined ? new Set<string>(policy.operationIds) : null
  const out = new Set<string>()

  for (const spec of UNIFIED_TOOL_CATALOG) {
    if (spec.isGateway) continue
    if (spec.callerRestriction === 'assistant-only' || spec.callerRestriction === 'moss-bot-only') continue
    if (!allowedDomains.has(spec.domain)) continue

    // Memory domain is further gated by `memoryAccess` (off / read / write).
    if (spec.domain === 'memory') {
      if (policy.memoryAccess === 'off') continue
      if (policy.memoryAccess === 'read' && spec.id !== 'memory.read') continue
    }

    for (const operation of spec.operations) {
      if (operation.callerRestriction === 'assistant-only' || operation.callerRestriction === 'moss-bot-only') continue
      if (operation.featureFlag && enabledFlags[operation.featureFlag] !== true) continue
      if (explicitOps !== null && !explicitOps.has(operation.originalId)) continue
      out.add(operation.originalId)
    }
  }
  return out
}
