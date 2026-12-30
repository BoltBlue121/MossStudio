import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { AgentMode, AiToolCall, AiToolResult } from '@shared/ai'
import {
  composeOfficialGuide,
  isMutatingEffects,
  sha256Text,
  toMcpToolCallResult,
  UNIFIED_TOOL_CATALOG,
  MOSS_PROMPTCRAFT_SKILL_MD,
  MOSS_LAYOUT_DESIGN_SKILL_MD,
  MOSS_STAGE3D_SKILL_MD,
  type ActionDescriptor,
  type CapabilityId,
  type GuideTopic,
  type ToolProfileId,
} from '@shared/capabilities'
import type { Settings } from '@shared/types'
import { normalizeExternalAgentPolicy, resolveExternalAgentAllowedOperations, type ExternalAgentPolicy } from '@shared/externalAgentPolicy'
import {
  buildUnifiedWireTools,
  createBuiltinMainDispatcher,
  executeUnifiedTool,
  externalSessionRegistry,
  listCapabilityAudit,
  type ExternalSessionRegistry,
  type MainCapabilityDispatcher,
  type UnifiedExecutionContext,
} from '../capabilities'
import { buildScopedMemoryDigest } from '../mossBot/memoryStore'
import { app } from 'electron'
import { paths } from '../lib/paths'
import { getSettings } from '../services/settings'
import { attachCapabilityApproval } from '../agentHub'
import { delegationVision } from '../mossBot/protocolDelegate'

/**
 * Standard MCP (Model Context Protocol) Streamable HTTP server for MossStudio.
 *
 * Thin transport adapter over `MainCapabilityDispatcher`:
 * - Listens ONLY on loopback `127.0.0.1` with an ephemeral port and its own
 *   random 256-bit Bearer token (never reuses other bridge tokens).
 * - Exposes every active capability via `tools/list` & `tools/call` (with
 *   provider-safe `a__b__c` wire names while accepting canonical/legacy aliases).
 * - Exposes live synthesized `SKILL.md`, workbench context and audit log via
 *   MCP `resources/list` + `resources/read` and `prompts/list` + `prompts/get`
 *   (in addition to the `system.guide.read` fallback tool).
 * - Converts `library.assets.read_image` payloads into native MCP image blocks.
 * - Writes `<dataRoot>/mcp-server.json` atomically so local MCP clients and the
 *   zero-dep `tools/mcp/mossstudio-mcp-stdio.mjs` proxy auto-discover it.
 */

export const MCP_PROTOCOL_VERSION = '2025-03-26'
/** Versions this server speaks; `initialize` answers with the client's when listed, else with ours. */
export const MCP_SUPPORTED_VERSIONS: readonly string[] = ['2024-11-05', MCP_PROTOCOL_VERSION, '2025-06-18']
const MAX_BODY_BYTES = 8 * 1024 * 1024
const MAX_STANDARD_BODY_BYTES = 4 * 1024 * 1024
export function bodyLimitFor(body: unknown): number {
  const request = body as { method?: unknown; params?: { name?: unknown } } | null
  const name = request?.params?.name
  return request?.method === 'tools/call' && (name === 'bot.agent.run' || name === 'bot__agent__run')
    ? MAX_BODY_BYTES
    : MAX_STANDARD_BODY_BYTES
}

export function bodyTooLarge(limit: number): Error & { code: string; retryable: false; suggestion: string } {
  return Object.assign(new Error(`Request body exceeds the ${limit / 1024 / 1024} MiB limit.`), {
    code: 'E_BODY_TOO_LARGE',
    retryable: false as const,
    suggestion: 'Reduce the request size and retry.',
  })
}

/** Packs no MCP client is offered, whatever its profile. */
export const MCP_EXCLUDED_PACKS: readonly CapabilityId[] = ['studio.ask']

export const MCP_RESOURCE_URIS = {
  activeSkill: 'mossstudio://skill/active',
  promptcraft: 'mossstudio://skill/promptcraft',
  layout: 'mossstudio://skill/layout',
  stage3d: 'mossstudio://skill/stage3d',
  full: 'mossstudio://skill/full',
  workbenchContext: 'mossstudio://context/workbench',
  recentAudit: 'mossstudio://audit/recent',
  memoryGlobalDigest: 'mossstudio://memory/global/digest',
} as const

/** The workflow part of `initialize`'s instructions; the stdio bridge sends a copy when it answers `initialize` offline. */
export const MCP_WORKFLOW_INSTRUCTIONS = [
  `Read resource "${MCP_RESOURCE_URIS.activeSkill}" or call tool "${toMcpToolName('system.guide.read')}" for the live tool workflow guide. Read mossstudio://skill/promptcraft, mossstudio://skill/layout, and mossstudio://skill/stage3d for official MOSS creative & 3D director stage guidance, or mossstudio://skill/full for the complete guide.`,
  `Call "${toMcpToolName('studio.board.read_context')}" or "${toMcpToolName('system.context.get')}" before editing the board.`,
  `For MOSS drawing and editing tasks, use MossStudio workbench tools (${toMcpToolName('studio.cards.create')}, ${toMcpToolName('studio.board.set_prompt')}, ${toMcpToolName('studio.sampling.set_loras')}, ${toMcpToolName('studio.runs.generate')}) so cards, progress, and outputs appear live on the open canvas; avoid bypassing the canvas with standalone shell scripts, and import any externally post-processed image back with ${toMcpToolName('studio.projects.import_image')}.`,
].join(' ')

/** Added to MCP `initialize` instructions only while settings.agentProblemReportEnabled is enabled. */
export const MCP_PROBLEM_REPORT_INSTRUCTIONS = `Proactive problem reporting is enabled: if you encounter an unexpected MossStudio software bug, broken tool, or engine/model failure (not normal input validation or user cancellation), proactively report a concise, redacted summary once via "${toMcpToolName('system.feedback.report_problem')}" (never include prompts, file paths, URLs, or secrets) and briefly inform the user.`

export interface McpServerState {
  running: boolean
  url: string | null
  token: string | null
  profile: ToolProfileId
  enabledPacks?: readonly CapabilityId[]
  toolCount: number
  packCount: number
  discoveryPath: string
  stdioBridgePath: string
  protocolVersion: string
}

export interface McpServerOptions {
  dispatcher?: MainCapabilityDispatcher
  runInRenderer?: (call: AiToolCall, mode: AgentMode, conversationId?: string) => Promise<AiToolResult>
  initialProfile?: ToolProfileId
  initialPacks?: readonly CapabilityId[]
  discoveryPath?: string
  port?: number
  /** Enable the unified 65-tool catalog, 4-tier permission mode, lazy gateway and shared L2/L3/L4 memory. */
  useUnifiedCatalog?: boolean
  /** Live policy reader (defaults to `getSettings().externalAgentPolicy`). */
  getPolicy?: () => ExternalAgentPolicy
  /** Trusted external session registry (defaults to shared `externalSessionRegistry`). */
  sessions?: ExternalSessionRegistry
  /** Called whenever a session is explicitly terminated via DELETE /mcp so pending approvals are cancelled. */
  onSessionRevoked?: (sessionRef: string) => void
  /** Optional validated settings mutation service for `settings.edit`. */
  applySettingsPatch?: (patch: Partial<Settings>) => Promise<Settings> | Settings
}

interface JsonRpcRequest {
  jsonrpc?: unknown
  id?: string | number | null
  method?: unknown
  params?: unknown
}

export interface McpServerInstance {
  readonly url: string
  readonly token: string
  readonly port: number
  readonly discoveryPath: string
  getState(includeToken?: boolean): McpServerState
  refreshDiscovery(): void
  setProfile(profile: ToolProfileId, enabledPacks?: readonly CapabilityId[]): McpServerState
  stop(): Promise<void>
}

/** Provider-safe MCP tool wire name (`a.b.c` → `a__b__c`, matches `^[a-zA-Z0-9_-]+$`). */
export function toMcpToolName(id: CapabilityId): string {
  return id.replace(/\./g, '__')
}

/** Resolve wire name (`a__b__c`), canonical id (`a.b.c`), or legacy alias (`studio_*`). */
export function fromMcpToolName(name: string): string {
  return name.includes('__') ? name.replace(/__/g, '.') : name
}

function mcpAnnotationsFor(action: ActionDescriptor): Record<string, boolean> {
  const mutating = isMutatingEffects(action.effects)
  const interactive = action.effects.includes('interact')
  const destructive = action.effects.includes('delete')
  return {
    readOnlyHint: !mutating && !interactive,
    destructiveHint: destructive,
    idempotentHint: !mutating && !interactive,
    openWorldHint: (action.scope === 'application' && action.effects.includes('install')) || action.id === 'system.feedback.report_problem',
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(payload)
}

function rpcOk(id: string | number | null, result: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id, result }
}

function rpcError(id: string | number | null, code: number, message: string, data?: unknown): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    id,
    error: data !== undefined ? { code, message, data } : { code, message },
  }
}

function constantTimeBearerMatch(header: string | undefined, expectedToken: string): boolean {
  if (!header || !header.startsWith('Bearer ')) return false
  const received = Buffer.from(header.slice('Bearer '.length).trim(), 'utf8')
  const expected = Buffer.from(expectedToken, 'utf8')
  return received.length === expected.length && timingSafeEqual(received, expected)
}

/** Whether a Host header names this server on loopback (`127.0.0.1:<port>` or `localhost:<port>`). */
export function isLoopbackHost(host: string | undefined, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buf.length
    if (size > MAX_BODY_BYTES) throw bodyTooLarge(MAX_BODY_BYTES)
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {}
  const body = JSON.parse(text)
  const limit = bodyLimitFor(body)
  if (size > limit) throw bodyTooLarge(limit)
  return body
}

function bundledStdioBridgeSource(): string | null {
  const candidates = [
    ...(process.resourcesPath ? [join(process.resourcesPath, 'tools', 'mcp', 'mossstudio-mcp-stdio.mjs')] : []),
    resolve(process.cwd(), 'tools', 'mcp', 'mossstudio-mcp-stdio.mjs'),
    resolve(process.cwd(), '..', '..', 'tools', 'mcp', 'mossstudio-mcp-stdio.mjs'),
    join(__dirname, '..', '..', '..', '..', 'tools', 'mcp', 'mossstudio-mcp-stdio.mjs'),
  ]
  return candidates.find((candidate) => existsSync(candidate)) ?? null
}

/** Sync the bundled stdio bridge into version-independent `<dataRoot>/mcp/` so app self-updates never break external Agent configs. */
function syncStableStdioBridge(): string | null {
  const source = bundledStdioBridgeSource()
  if (!source) return null
  try {
    const stableDir = paths.mcpDir()
    const stablePath = join(stableDir, 'mossstudio-mcp-stdio.mjs')
    mkdirSync(stableDir, { recursive: true })
    const tmp = `${stablePath}.${process.pid}.tmp`
    copyFileSync(source, tmp)
    renameSync(tmp, stablePath)
    return stablePath
  } catch {
    return source
  }
}

function resolveStdioBridgePath(): string {
  const stablePath = join(paths.mcpDir(), 'mossstudio-mcp-stdio.mjs')
  if (existsSync(stablePath)) return stablePath
  return bundledStdioBridgeSource() ?? stablePath
}

export function structuredToolError(code: string, message: string) {
  const retryable = code === 'E_MOSS_BOT_BUSY' || code === 'E_TIMEOUT'
  const suggestion =
    code === 'E_FEATURE_OFF'
      ? 'Enable Moss Bot and external agents, then check bot__agent__status.'
      : code === 'E_MOSS_BOT_BUSY'
        ? 'Poll bot__agent__status and retry after the active task finishes.'
        : code === 'E_UNATTENDED_APPROVAL'
          ? 'Use an unattended-safe tool or complete the approval in the desktop app.'
          : code === 'E_TIMEOUT'
            ? 'Check bot__agent__status and active jobs before starting another task.'
            : code === 'E_BODY_TOO_LARGE'
              ? 'Reduce the request size and retry.'
              : code === 'E_AGENT_PATH'
                ? 'Use an accessible local image in a supported format.'
                : 'Check the error details, arguments and available tools before retrying.'
  return { code, message, retryable, suggestion }
}

function handoff(
  actionId: string,
  result: AiToolResult,
  allowed: Set<string>,
  profile: ToolProfileId,
  profileCounts: Record<string, number>,
) {
  let value: Record<string, unknown>
  try {
    value = JSON.parse(result.content)
  } catch {
    value = { message: result.content }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...result, hints: ['Inspect content before continuing.'] }
  const follow: Record<string, string[]> = {
    'studio.projects.import_image': ['studio.wires.connect'],
    'studio.wires.connect': ['studio.wires.configure_init', 'studio.wires.configure_references'],
    'studio.wires.configure_init': ['studio.board.diagnose'],
    'studio.wires.configure_references': ['studio.board.diagnose'],
    'studio.board.diagnose': ['studio.runs.generate'],
    'studio.runs.generate': ['system.jobs.get'],
    'library.assets.list': ['library.assets.read_image'],
    'models.catalog.installed': ['system.engine.features'],
    'system.engine.status': ['system.engine.features'],
    'system.engine.features': ['studio.board.diagnose'],
  }
  const hints = (follow[actionId] ?? [])
    .filter((name) => allowed.has(name))
    .map((name) => toMcpToolName(name as Parameters<typeof toMcpToolName>[0]))
  if (actionId === 'bot.agent.status' && result.ok) value.capabilities = capabilities(profile, allowed, profileCounts)
  if (!result.ok || value.status === 'error') {
    const message = String(value.error ?? value.message ?? 'Tool failed')
    const code = value.code ?? message.match(/^E_[A-Z_]+/)?.[0] ?? 'E_TOOL_FAILED'
    const failure = structuredToolError(String(code), message)
    Object.assign(value, failure)
    hints.push(failure.suggestion)
  } else if (actionId.startsWith('bot.agent.')) {
    if (value.status === 'running') {
      value.next = { tool: 'bot__agent__status', args: { taskId: value.taskId }, pollAfterMs: 2000 }
      hints.push('Poll the delegation again after pollAfterMs.')
    } else if (value.status === 'completed') {
      hints.push('Read outputs and toolsUsed; completion alone does not imply a generated image.')
    } else if (value.status === 'aborted') hints.push('Stop polling. Check retained jobs if cancelJobs was false.')
    else if (value.ready && allowed.has('bot.agent.run')) hints.push('bot__agent__run')
    else hints.push('Check engine, model and profile before delegating.')
  }
  return { ...result, content: JSON.stringify({ hints, ...value }) }
}

function capabilities(profile: ToolProfileId, allowed: Set<string>, toolCounts: Record<string, number>) {
  const enabled = allowed.has('bot.agent.run')
  const visionMode = enabled ? delegationVision().mode : 'none'
  return {
    profile,
    toolCount: allowed.size,
    toolCounts,
    botAgentProtocolVersion: 2,
    referenceImages: enabled,
    intentImages: visionMode !== 'none',
    visionMode,
    refModes: enabled ? ['init', 'reference'] : [],
    maxImages: 4,
    maxImageBytes: 4194304,
    maxTotalImageBytes: 5242880,
    maxMcpRequestBytes: MAX_BODY_BYTES,
  }
}

function formatToolCallResult(actionId: string, result: AiToolResult): Record<string, unknown> {
  if (!result.ok) {
    return {
      content: [{ type: 'text', text: result.content }],
      isError: true,
    }
  }
  if (actionId === 'library.assets.read_image') {
    try {
      const parsed = JSON.parse(result.content) as {
        base64?: string
        mime?: string
        path?: string
        bytes?: number
      }
      if (typeof parsed.base64 === 'string' && parsed.base64.length > 0 && typeof parsed.mime === 'string') {
        const meta = {
          path: parsed.path,
          mime: parsed.mime,
          bytes: parsed.bytes,
          hints: ['Inspect the image block; no board changes were made.'],
        }
        return {
          content: [
            { type: 'image', data: parsed.base64, mimeType: parsed.mime },
            { type: 'text', text: JSON.stringify(meta) },
          ],
          isError: false,
        }
      }
    } catch {
      // Fall back to plain text response below.
    }
  }
  return {
    content: [{ type: 'text', text: result.content }],
    isError: false,
  }
}

export async function createMcpServer(options: McpServerOptions = {}): Promise<McpServerInstance> {
  const dispatcher = options.dispatcher ?? createBuiltinMainDispatcher()
  if (!options.dispatcher) attachCapabilityApproval(dispatcher)
  const token = randomBytes(32).toString('hex')
  const discoveryPath = options.discoveryPath ?? paths.mcpDiscovery()
  const stdioBridgePath = syncStableStdioBridge() ?? resolveStdioBridgePath()
  let profile: ToolProfileId = options.initialProfile ?? 'compact'
  let enabledPacks: readonly CapabilityId[] | undefined = options.initialPacks
  let stopped = false

  const project = (selected: ToolProfileId = profile) =>
    dispatcher.list({
      profile: selected,
      enabledPacks: selected === profile ? enabledPacks : undefined,
      // 问你一句 / 等你确认 cards show only in the 助手's chat: an Agent asking there would wait for an answer nobody sees.
      excludePacks: MCP_EXCLUDED_PACKS,
      nameStyle: 'canonical',
    })

  const activeProjected = (selected = profile) => {
    const projected = project(selected)
    if (selected === profile) return projected
    const allowed = new Set(project().actions.map((action) => action.id))
    const actions = projected.actions.filter((action) => allowed.has(action.id))
    return { ...projected, actions, skill: dispatcher.registry.synthesizeSkill({ actions }) }
  }
  const toolCounts = () =>
    Object.fromEntries(
      ['bot-only', 'compact', 'moss-standard', 'moss-layout', 'atomic', 'full', 'proposal-only'].map((id) => [
        id,
        project(id as ToolProfileId).actions.length,
      ]),
    ) as Record<string, number>
  const discovery = (projected: ReturnType<typeof project>) => {
    const presets: ToolProfileId[] = [
      'bot-only',
      'compact',
      'moss-standard',
      'moss-layout',
      'atomic',
      'full',
      'proposal-only',
      ...(profile === 'custom' ? ['custom' as const] : []),
    ]
    const profiles = Object.fromEntries(presets.map((id) => [id, project(id).actions.length]))
    return {
      profiles,
      defaultProfile: profile,
      botAgentProtocolVersion: 2,
      capabilities: capabilities(projected.profile, new Set(projected.actions.map((action) => action.id)), toolCounts()),
    }
  }
  const mcpSkillMarkdown = (projected = activeProjected()): string => {
    if (projected.profile === 'bot-only')
      return 'Check bot__agent__status first. Delegate with bot__agent__run, poll status, or stop with bot__agent__cancel. Never edit the board directly.'
    const mcpNote = [
      '> **MCP Tool Naming**: In `tools/list`, dots `.` in canonical ids are encoded as `__` (e.g. `studio.board.diagnose` → `studio__board__diagnose`). Legacy aliases like `studio_read_context` map to `studio__board__read_context`, `studio_add_layer` → `studio__regions__add`, `studio_add_text_layer` → `studio__regions__add_text`, `studio_set_prompt` → `studio__board__set_prompt`, `studio_set_sampler` → `studio__sampling__set`, `studio_generate` → `studio__runs__generate`.',
      '> **Creative guides**: Read mossstudio://skill/promptcraft for official prompt enhancement, mossstudio://skill/layout for layout design & linting, mossstudio://skill/stage3d for 3D director stage blocking, or mossstudio://skill/full for all guides plus this tools workflow.',
      `> **Active Profile**: \`${profile}\` (${projected.actions.length} tools exposed).`,
      '',
    ].join('\n')
    return projected.skill.markdown.replace('# MossStudio Active Workbench Skill\n\n', `# MossStudio Active Workbench Skill\n\n${mcpNote}`)
  }

  const appInfo = () => ({ appVersion: app?.getVersion?.() || '2.1.0', mossBotEnabled: getSettings().mossBotEnabled === true })
  const writeDiscovery = (url: string): void => {
    try {
      mkdirSync(dirname(discoveryPath), { recursive: true })
      const projected = activeProjected()
      const unifiedMeta = useUnified ? buildUnifiedProjection(profile) : null
      const toolCount = unifiedMeta ? unifiedMeta.projected.visibleCount : projected.actions.length
      const skillDigest = unifiedMeta
        ? sha256Text(`${projected.skill.digest}\n${unifiedMeta.projected.tools.map((t) => `${t.name}:${t.id}`).join('\n')}`)
        : projected.skill.digest
      const payload = JSON.stringify(
        {
          protocol: 'mcp',
          ...appInfo(),
          protocolVersion: MCP_PROTOCOL_VERSION,
          transport: 'streamable-http',
          url,
          token,
          pid: process.pid,
          profile,
          ...(enabledPacks ? { enabledPacks } : {}),
          toolCount,
          ...discovery(projected),
          skillDigest,
          updatedAt: new Date().toISOString(),
        },
        null,
        2,
      )
      const tmpPath = `${discoveryPath}.${process.pid}.${Date.now()}.tmp`
      writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 })
      renameSync(tmpPath, discoveryPath)
    } catch {
      // Discovery file is a convenience; do not crash MCP server if filesystem is read-only.
    }
  }

  const useUnified = options.useUnifiedCatalog === true
  const readPolicy = (): ExternalAgentPolicy =>
    normalizeExternalAgentPolicy(options.getPolicy ? options.getPolicy() : getSettings().externalAgentPolicy)
  const sessions = options.sessions ?? externalSessionRegistry
  const NATIVE_LEAF_IDS = new Set(UNIFIED_TOOL_CATALOG.flatMap((t) => t.operations.filter((o) => o.native).map((o) => o.originalId)))
  const readFlagsForUnified = (): Record<string, boolean> => {
    const s = getSettings()
    return {
      gbcEnabled: s.gbcEnabled === true,
      trainingEnabled: s.trainingEnabled === true,
      remoteHostsEnabled: s.remoteHostsEnabled === true,
      workerHostsEnabled: s.remoteHostsEnabled === true && s.workerHostsEnabled === true,
      externalImageEditEnabled: s.externalAgentsEnabled === true && s.externalImageEditEnabled === true,
      agentProblemReportEnabled: s.agentProblemReportEnabled === true,
      mossBotDelegateEnabled: s.externalAgentsEnabled === true && s.mossBotEnabled === true,
    }
  }
  const buildUnifiedProjection = (selected: ToolProfileId, sessionRef?: string) => {
    const policy = readPolicy()
    const rawAllowed = resolveExternalAgentAllowedOperations(policy, readFlagsForUnified())
    const legacyView = activeProjected(selected)
    const legacyIds = new Set<string>(legacyView.actions.map((a) => a.id))
    const botOnly = selected === 'bot-only' || policy.preset === 'bot-only'
    const effectivePermissionMode = selected === 'proposal-only' && policy.permissionMode !== 'readonly' ? 'plan' : policy.permissionMode

    // Intersect policy allowlist with active MCP profile / custom enabledPacks for registry-backed actions.
    const allowedOriginalIds = new Set<string>()
    for (const id of rawAllowed) {
      if (NATIVE_LEAF_IDS.has(id)) {
        if (!botOnly) allowedOriginalIds.add(id)
        continue
      }
      if (selected === 'custom' && enabledPacks) {
        if (legacyIds.has(id)) allowedOriginalIds.add(id)
      } else if (selected === 'proposal-only') {
        if (legacyIds.has(id)) allowedOriginalIds.add(id)
      } else if (botOnly) {
        if (id.startsWith('bot.agent.')) allowedOriginalIds.add(id)
      } else {
        allowedOriginalIds.add(id)
      }
    }

    const effectiveProject = sessions.resolveEffectiveProject(sessionRef, policy.projectBinding)
    const allowedMemoryScopes = !botOnly && policy.memoryAccess !== 'off' ? [...policy.memoryScopes] : []
    const ctxForList: UnifiedExecutionContext = {
      source: 'external-agent',
      sessionRef,
      sessionRegistry: sessions,
      projectBindingMode: policy.projectBinding,
      boundProjectId: effectiveProject?.projectId,
      bindingEpoch: effectiveProject?.epoch,
      policyRevision: policy.revision,
      getCurrentPolicyRevision: () => readPolicy().revision,
      delivery: policy.delivery,
      permissionMode: effectivePermissionMode,
      allowedOriginalIds,
      allowedMemoryScopes,
      memoryWriteAllowed: !botOnly && policy.memoryAccess === 'write' && effectivePermissionMode !== 'readonly',
      botOnly,
    }
    const projected = buildUnifiedWireTools(dispatcher, ctxForList)
    sessions.setPolicySnapshot(
      {
        permissionMode: effectivePermissionMode,
        delivery: policy.delivery,
        visibleCount: projected.visibleCount,
        availableCount: projected.availableCount,
      },
      sessionRef,
    )
    return { policy, projected, allowedOriginalIds, effectivePermissionMode, effectiveProject, allowedMemoryScopes, botOnly, legacyView }
  }

  async function handleRpc(
    raw: JsonRpcRequest,
    signal: AbortSignal,
    selected: ToolProfileId,
    sessionHeader?: string,
  ): Promise<{ status: number; body?: unknown; headers?: Record<string, string> }> {
    const view = () => activeProjected(selected)
    const id = raw.id === undefined ? null : (raw.id as string | number | null)
    const method = typeof raw.method === 'string' ? raw.method : ''
    const params = raw.params && typeof raw.params === 'object' && !Array.isArray(raw.params) ? (raw.params as Record<string, unknown>) : {}
    const existingSession = sessions.getByToken(sessionHeader)

    if (raw.jsonrpc !== '2.0' || !method) {
      return { status: 400, body: rpcError(id, -32600, 'Invalid JSON-RPC 2.0 request') }
    }

    if (useUnified && method !== 'initialize' && sessionHeader && sessions.isTokenRevoked(sessionHeader)) {
      return { status: 404, body: rpcError(id, -32001, 'MCP session has been revoked or expired; please re-initialize.') }
    }

    // Notifications carry no id and expect 202 Accepted with no body.
    if (method.startsWith('notifications/')) {
      return { status: 202 }
    }

    if (method === 'ping') {
      return { status: 200, body: rpcOk(id, {}) }
    }

    if (method === 'initialize') {
      const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : ''
      const clientInfo = params.clientInfo && typeof params.clientInfo === 'object' ? (params.clientInfo as { name?: unknown }) : undefined
      const displayName = typeof clientInfo?.name === 'string' && clientInfo.name.trim() ? clientInfo.name.trim() : '外部 Agent'
      const issued = useUnified && !existingSession ? sessions.createSession({ displayName, verified: true }) : null
      const headers = issued ? { 'Mcp-Session-Id': issued.sessionToken } : undefined
      if (useUnified) {
        const { policy, projected } = buildUnifiedProjection(selected)
        const memoryHint =
          policy.memoryAccess !== 'off'
            ? 'Tiered memory (L2 project / L3 global / L4 lessons) is enabled: call memory__read(op="digest") when entering a project and memory__read(op="recall") before creative decisions.'
            : ''
        const lazyHint =
          policy.delivery === 'lazy'
            ? 'Lazy delivery is active: use tools__describe to browse additional authorized tools and tools__read / tools__apply / tools__maintain to invoke them by risk tier.'
            : ''
        return {
          status: 200,
          headers,
          body: rpcOk(id, {
            protocolVersion: MCP_SUPPORTED_VERSIONS.includes(requested) ? requested : MCP_PROTOCOL_VERSION,
            capabilities: {
              tools: { listChanged: true },
              resources: { listChanged: true },
              prompts: { listChanged: false },
            },
            serverInfo: {
              name: 'mossstudio',
              version: appInfo().appVersion,
            },
            instructions: [
              `MossStudio unified MCP server active (mode=${policy.permissionMode}, delivery=${policy.delivery}, visible=${projected.visibleCount}, available=${projected.availableCount}).`,
              memoryHint,
              lazyHint,
              MCP_WORKFLOW_INSTRUCTIONS,
            ]
              .filter(Boolean)
              .join(' '),
          }),
        }
      }
      const projected = view()
      return {
        status: 200,
        body: rpcOk(id, {
          protocolVersion: MCP_SUPPORTED_VERSIONS.includes(requested) ? requested : MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: true },
            resources: { listChanged: true },
            prompts: { listChanged: false },
          },
          serverInfo: {
            name: 'mossstudio',
            version: appInfo().appVersion,
          },
          instructions: [
            `MossStudio MCP server active (profile=${selected}, tools=${projected.actions.length}).`,
            selected === 'bot-only' ? mcpSkillMarkdown(projected) : MCP_WORKFLOW_INSTRUCTIONS,
            projected.actions.some((action) => action.id === 'system.feedback.report_problem') ? MCP_PROBLEM_REPORT_INSTRUCTIONS : '',
          ].join(' '),
        }),
      }
    }

    if (method === 'tools/list') {
      if (useUnified) {
        const { projected } = buildUnifiedProjection(selected)
        return {
          status: 200,
          body: rpcOk(id, {
            tools: projected.tools.map((t) => ({
              name: t.name,
              title: t.title,
              description: `[${t.id}] ${t.description}`,
              inputSchema: t.inputSchema,
              annotations: t.annotations,
            })),
          }),
        }
      }
      const projected = view()
      const legacyPolicy = readPolicy()
      const visibleActions =
        legacyPolicy.permissionMode === 'readonly'
          ? projected.actions.filter((action) => action.policyFloor === 'auto' && action.effects.every((e) => e === 'read'))
          : projected.actions
      return {
        status: 200,
        body: rpcOk(id, {
          tools: visibleActions.map((action) => ({
            name: toMcpToolName(action.id),
            title: action.title,
            description: `[${action.id}] ${action.description}`,
            inputSchema: action.input,
            annotations: mcpAnnotationsFor(action),
            _meta: { group: action.packId === 'bot.agent' ? 'bot' : action.packId.split('.')[0] },
          })),
        }),
      }
    }

    if (method === 'tools/call') {
      const wireName = typeof params.name === 'string' ? params.name.trim() : ''
      if (!wireName) {
        return { status: 200, body: rpcError(id, -32602, 'tools/call requires a non-empty tool name') }
      }
      const canonicalOrAlias = fromMcpToolName(wireName)
      const args =
        params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {}
      const meta =
        params._meta && typeof params._meta === 'object' && !Array.isArray(params._meta) ? (params._meta as Record<string, unknown>) : {}
      const conversationId = typeof meta.conversationId === 'string' ? meta.conversationId : undefined

      if (useUnified) {
        const auth = buildUnifiedProjection(selected, existingSession?.sessionRef)
        const effectiveMode =
          meta.mode === 'advanced' && auth.effectivePermissionMode !== 'readonly' ? 'plan' : auth.effectivePermissionMode
        const unifiedCtx: UnifiedExecutionContext = {
          source: 'external-agent',
          sessionRef: existingSession?.sessionRef,
          sessionRegistry: sessions,
          conversationId,
          permissionMode: effectiveMode,
          delivery: auth.policy.delivery,
          allowedOriginalIds: auth.allowedOriginalIds,
          allowedMemoryScopes: auth.allowedMemoryScopes,
          memoryWriteAllowed: !auth.botOnly && auth.policy.memoryAccess === 'write' && effectiveMode !== 'readonly',
          boundProjectId: auth.effectiveProject?.projectId,
          projectBindingMode: auth.policy.projectBinding,
          bindingEpoch: auth.effectiveProject?.epoch,
          policyRevision: auth.policy.revision,
          getCurrentPolicyRevision: () => readPolicy().revision,
          botOnly: auth.botOnly,
          signal,
          requestApproval: dispatcher.requestApproval,
          runInRenderer: options.runInRenderer,
          applySettingsPatch: options.applySettingsPatch,
        }
        const unifiedResult = await executeUnifiedTool(dispatcher, wireName, args, unifiedCtx)
        const hasImage = unifiedResult.content.some((b) => b.type === 'image')
        if (!hasImage && !unifiedResult.proposed && unifiedResult.actionId) {
          const textContent = unifiedResult.content
            .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
            .map((b) => b.text)
            .join('\n')
          const handedOff = handoff(
            unifiedResult.actionId,
            { ok: unifiedResult.ok, content: textContent },
            auth.allowedOriginalIds,
            selected,
            toolCounts(),
          )
          return {
            status: 200,
            body: rpcOk(id, {
              content: [{ type: 'text', text: handedOff.content }],
              isError: !handedOff.ok,
            }),
          }
        }
        return { status: 200, body: rpcOk(id, toMcpToolCallResult(unifiedResult)) }
      }

      const legacyPolicy = readPolicy()
      const legacyReadOnly = legacyPolicy.permissionMode === 'readonly'
      const mode: AgentMode =
        profile === 'proposal-only' || legacyPolicy.permissionMode === 'plan' || meta.mode === 'advanced' ? 'advanced' : 'auto'
      const requireApprovalOnMutating = legacyPolicy.permissionMode === 'confirm'
      // Only what tools/list offered can be called: the profile is a boundary, not a menu.
      const allowed = new Set(view().actions.map((action) => action.id))

      if (canonicalOrAlias === 'system.guide.read' && args.profile === undefined) {
        const projected = activeProjected()
        const topic: GuideTopic =
          args.topic === 'tools' || args.topic === 'promptcraft' || args.topic === 'layout' || args.topic === 'stage3d' ? args.topic : 'all'
        const markdown = composeOfficialGuide(mcpSkillMarkdown(), topic)
        // Record audit through dispatcher, then return the MCP-annotated markdown matching mossstudio://skill/*.
        const audited = await dispatcher.execute({
          callId: `mcp-${randomUUID()}`,
          name: canonicalOrAlias,
          arguments: { ...args, topic, profile, ...(enabledPacks ? { enabledPacks: [...enabledPacks] } : {}) },
          mode,
          source: 'external-agent',
          conversationId,
          allowed,
          signal,
          runInRenderer: options.runInRenderer,
        })
        if (!audited.ok) return { status: 200, body: rpcOk(id, formatToolCallResult(canonicalOrAlias, audited)) }
        return {
          status: 200,
          body: rpcOk(id, {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  topic,
                  hints: ['Use only tools offered by tools/list.'],
                  profile: projected.profile,
                  actionCount: projected.actions.length,
                  ...projected.skill,
                  markdown,
                  digest: sha256Text(markdown),
                }),
              },
            ],
            isError: false,
          }),
        }
      }

      const result = await dispatcher.execute({
        callId: `mcp-${randomUUID()}`,
        name: canonicalOrAlias,
        arguments: args,
        mode,
        source: 'external-agent',
        conversationId,
        allowed,
        readOnly: legacyReadOnly,
        requireApprovalOnMutating,
        signal,
        runInRenderer: options.runInRenderer,
      })

      const handed = handoff(canonicalOrAlias, result, allowed, selected, toolCounts())
      return { status: 200, body: rpcOk(id, formatToolCallResult(canonicalOrAlias, handed)) }
    }

    if (method === 'resources/list') {
      const baseResources: Array<{ uri: string; name: string; description?: string; mimeType: string }> = [
        { uri: MCP_RESOURCE_URIS.promptcraft, name: 'MOSS Official Promptcraft Skill', mimeType: 'text/markdown' },
        { uri: MCP_RESOURCE_URIS.layout, name: 'MOSS Official Layout Design Skill', mimeType: 'text/markdown' },
        { uri: MCP_RESOURCE_URIS.stage3d, name: 'MOSS 3D Director Stage Skill', mimeType: 'text/markdown' },
        { uri: MCP_RESOURCE_URIS.full, name: 'MossStudio Full Drawing Skill', mimeType: 'text/markdown' },
        {
          uri: MCP_RESOURCE_URIS.activeSkill,
          name: 'MossStudio Active Skill (SKILL.md)',
          description: `Dynamically synthesized Markdown Skill matching the active Tool Profile (${selected}).`,
          mimeType: 'text/markdown',
        },
        {
          uri: MCP_RESOURCE_URIS.workbenchContext,
          name: 'MossStudio Workbench Context',
          description: 'Live snapshot of projects, models, engine, jobs, and active capability summary.',
          mimeType: 'application/json',
        },
        {
          uri: MCP_RESOURCE_URIS.recentAudit,
          name: 'MossStudio Recent Audit Log',
          description: 'Recent capability execution audit records (操作留痕).',
          mimeType: 'application/json',
        },
      ]
      if (useUnified) {
        const auth = buildUnifiedProjection(selected, existingSession?.sessionRef)
        if (!auth.botOnly && auth.allowedMemoryScopes.includes('global')) {
          baseResources.push({
            uri: MCP_RESOURCE_URIS.memoryGlobalDigest,
            name: 'MossStudio Global Memory Digest (L3/L4)',
            description: 'Read-only fixed-budget digest of global creative profile, topics, and active lessons.',
            mimeType: 'application/json',
          })
        }
        const boundProj = auth.effectiveProject?.projectId
        if (!auth.botOnly && auth.allowedMemoryScopes.includes('project') && boundProj) {
          baseResources.push({
            uri: `mossstudio://memory/projects/${boundProj}/digest`,
            name: `MossStudio Project Memory Digest (${boundProj})`,
            description: 'Read-only fixed-budget L2 project memory digest for the bound project.',
            mimeType: 'application/json',
          })
        }
      }
      return {
        status: 200,
        body: rpcOk(id, { resources: baseResources }),
      }
    }

    if (method === 'resources/read') {
      const uri = typeof params.uri === 'string' ? params.uri.trim() : ''
      if (useUnified && (uri === MCP_RESOURCE_URIS.memoryGlobalDigest || uri.startsWith('mossstudio://memory/projects/'))) {
        const auth = buildUnifiedProjection(selected, existingSession?.sessionRef)
        if (auth.botOnly || auth.allowedMemoryScopes.length === 0) {
          return { status: 200, body: rpcError(id, -32002, `Memory resource disabled: ${uri}`) }
        }
        if (uri === MCP_RESOURCE_URIS.memoryGlobalDigest) {
          if (!auth.allowedMemoryScopes.includes('global')) {
            return { status: 200, body: rpcError(id, -32002, 'Global memory scope not authorized') }
          }
          const digest = buildScopedMemoryDigest({ allowedScopes: ['global'] })
          return {
            status: 200,
            body: rpcOk(id, { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(digest, null, 2) }] }),
          }
        }
        const match = uri.match(/^mossstudio:\/\/memory\/projects\/([A-Za-z0-9_-]{1,128})\/digest$/)
        if (!match || !auth.allowedMemoryScopes.includes('project')) {
          return { status: 200, body: rpcError(id, -32002, `Unauthorized or invalid memory resource URI: ${uri}`) }
        }
        const reqProject = match[1]!
        const boundProj = auth.effectiveProject?.projectId
        if (!boundProj || boundProj !== reqProject) {
          return { status: 200, body: rpcError(id, -32002, `Session is not bound to project ${reqProject}`) }
        }
        const digest = buildScopedMemoryDigest({ allowedScopes: ['project'], projectId: reqProject })
        return {
          status: 200,
          body: rpcOk(id, { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(digest, null, 2) }] }),
        }
      }
      const creative =
        uri === MCP_RESOURCE_URIS.promptcraft
          ? MOSS_PROMPTCRAFT_SKILL_MD
          : uri === MCP_RESOURCE_URIS.layout
            ? MOSS_LAYOUT_DESIGN_SKILL_MD
            : uri === MCP_RESOURCE_URIS.stage3d
              ? MOSS_STAGE3D_SKILL_MD
              : uri === MCP_RESOURCE_URIS.full
                ? composeOfficialGuide(mcpSkillMarkdown(view()))
                : undefined
      if (creative !== undefined)
        return { status: 200, body: rpcOk(id, { contents: [{ uri, mimeType: 'text/markdown', text: creative }] }) }
      if (uri === MCP_RESOURCE_URIS.activeSkill) {
        return {
          status: 200,
          body: rpcOk(id, {
            contents: [
              {
                uri,
                mimeType: 'text/markdown',
                text: mcpSkillMarkdown(view()),
              },
            ],
          }),
        }
      }
      if (uri === MCP_RESOURCE_URIS.workbenchContext) {
        const contextResult = await dispatcher.execute({
          name: 'system.context.get',
          arguments: {},
          source: 'external-agent',
          allowed: new Set(view().actions.map((action) => action.id)),
          readOnly: true,
          runInRenderer: options.runInRenderer,
        })
        return {
          status: 200,
          body: rpcOk(id, {
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: contextResult.content,
              },
            ],
          }),
        }
      }
      if (uri === MCP_RESOURCE_URIS.recentAudit) {
        // The trail is shown only to a profile that offers the tool that reads it.
        if (!view().actions.some((action) => action.id === 'system.audit.recent'))
          return { status: 200, body: rpcError(id, -32002, `Unknown MCP resource URI: ${uri}`) }
        const entries = await listCapabilityAudit({ limit: 50, source: 'external-agent' })
        return {
          status: 200,
          body: rpcOk(id, {
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: JSON.stringify({ entries }, null, 2),
              },
            ],
          }),
        }
      }
      return { status: 200, body: rpcError(id, -32002, `Unknown MCP resource URI: ${uri}`) }
    }

    if (method === 'prompts/list') {
      const prompts = [
        {
          name: 'mossstudio-prompt-enhancer',
          title: 'MOSS Official Prompt Enhancer',
          description: 'Official promptcraft and layout design guidance adapted for MossStudio.',
          arguments: [],
        },
        {
          name: 'mossstudio-drawing-skill',
          title: 'MossStudio Drawing Skill',
          description: 'Inject the active dynamically synthesized MossStudio SKILL.md into the conversation.',
          arguments: [],
        },
      ]
      if (useUnified && selected !== 'bot-only' && readPolicy().memoryAccess !== 'off') {
        prompts.push({
          name: 'mossstudio-resume-project',
          title: 'Resume Project with Tiered Memory',
          description: 'Inject the authorized L2/L3/L4 memory digest so the external agent resumes with full context.',
          arguments: [],
        })
      }
      return {
        status: 200,
        body: rpcOk(id, { prompts }),
      }
    }

    if (method === 'prompts/get') {
      const promptName = typeof params.name === 'string' ? params.name.trim() : ''
      if (useUnified && promptName === 'mossstudio-resume-project') {
        const auth = buildUnifiedProjection(selected, existingSession?.sessionRef)
        if (auth.botOnly || auth.allowedMemoryScopes.length === 0) {
          return { status: 200, body: rpcError(id, -32602, 'Memory access is disabled for external agents') }
        }
        const boundProj = auth.effectiveProject?.projectId
        const digest = buildScopedMemoryDigest({ allowedScopes: auth.allowedMemoryScopes, projectId: boundProj })
        return {
          status: 200,
          body: rpcOk(id, {
            description: 'Authorized MossStudio tiered memory digest',
            messages: [
              {
                role: 'user',
                content: {
                  type: 'text',
                  text: digest.digest || '（当前授权范围内暂无已保存的创作记忆）',
                },
              },
            ],
          }),
        }
      }
      if (!['mossstudio-drawing-skill', 'mossstudio-prompt-enhancer'].includes(promptName)) {
        return { status: 200, body: rpcError(id, -32602, `Unknown prompt: ${promptName}`) }
      }
      const projected = view()
      const promptText =
        promptName === 'mossstudio-prompt-enhancer'
          ? [MOSS_PROMPTCRAFT_SKILL_MD, MOSS_LAYOUT_DESIGN_SKILL_MD, MOSS_STAGE3D_SKILL_MD].join('\n\n')
          : composeOfficialGuide(mcpSkillMarkdown(projected), 'all')
      return {
        status: 200,
        body: rpcOk(id, {
          description:
            promptName === 'mossstudio-prompt-enhancer'
              ? 'MOSS official promptcraft and layout design skill'
              : `MossStudio dynamic skill (${profile}, ${projected.actions.length} tools)`,
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: promptText,
              },
            },
          ],
        }),
      }
    }

    return { status: 200, body: rpcError(id, -32601, `Method not found: ${method}`) }
  }

  let listeningPort = 0
  const server: Server = createServer((req, res) => {
    void (async () => {
      const { pathname: path, searchParams } = new URL(req.url ?? '/', 'http://127.0.0.1')

      // A web page can reach a loopback port: browsers send Origin, MCP clients do not, and a rebound name fails the Host check.
      if (req.headers.origin !== undefined || !isLoopbackHost(req.headers.host, listeningPort)) {
        sendJson(res, 403, { error: 'Forbidden' })
        return
      }

      if (path !== '/mcp' && path !== '/health') {
        sendJson(res, 404, { error: 'Not found' })
        return
      }

      if (!constantTimeBearerMatch(req.headers.authorization, token)) {
        sendJson(res, 401, { error: 'Unauthorized: valid Bearer token required' })
        return
      }

      const requested = searchParams.getAll('profile')
      if (requested.length > 1 || (requested.length && requested[0] !== 'bot-only' && requested[0] !== profile)) {
        sendJson(res, 400, { error: `Invalid profile "${requested.join(', ')}". Select the active profile "${profile}" or "bot-only".` })
        return
      }
      const selected: ToolProfileId = requested[0] === 'bot-only' ? 'bot-only' : profile
      if (req.method === 'GET' && path === '/health') {
        const projected = activeProjected(selected)
        const unifiedMeta = useUnified ? buildUnifiedProjection(selected) : null
        const toolCount = unifiedMeta ? unifiedMeta.projected.visibleCount : projected.actions.length
        const skillDigest = unifiedMeta
          ? sha256Text(
              [
                projected.skill.digest,
                `rev:${unifiedMeta.policy.revision}`,
                `mode:${unifiedMeta.effectivePermissionMode}`,
                `delivery:${unifiedMeta.policy.delivery}`,
                unifiedMeta.projected.tools.map((t) => `${t.name}:${t.id}`).join('\n'),
                [...unifiedMeta.allowedOriginalIds].sort().join(','),
              ].join('\n'),
            )
          : sha256Text(`${projected.skill.digest}\nlegacy:${readPolicy().permissionMode}`)
        sendJson(res, 200, {
          ok: true,
          protocol: 'mcp',
          ...appInfo(),
          protocolVersion: MCP_PROTOCOL_VERSION,
          profile: selected,
          toolCount,
          ...discovery(projected),
          skillDigest,
        })
        return
      }

      if (req.method === 'DELETE') {
        const sessionHeader = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'].trim() : undefined
        if (useUnified && sessionHeader) {
          const revokedRef = sessions.revokeByToken(sessionHeader)
          if (revokedRef) {
            options.onSessionRevoked?.(revokedRef)
            res.writeHead(204)
            res.end()
            return
          }
          sendJson(res, 404, { error: 'Session not found or already terminated' })
          return
        }
        res.writeHead(204)
        res.end()
        return
      }

      if (req.method !== 'POST') {
        sendJson(res, 405, { error: 'Method not allowed; send JSON-RPC 2.0 via POST /mcp' })
        return
      }

      // The Agent gave up (its tool timeout) or went away: a call still waiting for approval is dropped.
      const gone = new AbortController()
      res.once('close', () => {
        if (!res.writableFinished) gone.abort()
      })

      let body: unknown
      try {
        body = await readJsonBody(req)
      } catch (error) {
        const tooLarge = error instanceof Error && 'code' in error && error.code === 'E_BODY_TOO_LARGE'
        if (tooLarge && error instanceof Error) {
          sendJson(res, 413, rpcError(null, -32600, error.message, structuredToolError('E_BODY_TOO_LARGE', error.message)))
        } else sendJson(res, 400, rpcError(null, -32700, 'Invalid JSON'))
        return
      }

      const sessionHeader = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'].trim() : undefined
      if (Array.isArray(body)) {
        const responses: unknown[] = []
        for (const item of body) {
          const outcome = await handleRpc(item as JsonRpcRequest, gone.signal, selected, sessionHeader)
          if (outcome.body !== undefined) responses.push(outcome.body)
        }
        if (responses.length === 0) {
          res.writeHead(202)
          res.end()
          return
        }
        sendJson(res, 200, responses)
        return
      }

      const outcome = await handleRpc(body as JsonRpcRequest, gone.signal, selected, sessionHeader)
      if (outcome.headers) {
        for (const [k, v] of Object.entries(outcome.headers)) res.setHeader(k, v)
      }
      if (outcome.body === undefined) {
        res.writeHead(outcome.status)
        res.end()
        return
      }
      sendJson(res, outcome.status, outcome.body)
    })().catch((error) => {
      sendJson(res, 500, rpcError(null, -32603, error instanceof Error ? error.message : String(error)))
    })
  })

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      server.off('error', rejectListen)
      resolveListen()
    })
  })

  const address = server.address() as AddressInfo
  listeningPort = address.port
  const url = `http://127.0.0.1:${address.port}/mcp`
  writeDiscovery(url)

  const getState = (includeToken = false): McpServerState => {
    const projected = activeProjected()
    const unifiedMeta = useUnified ? buildUnifiedProjection(profile) : null
    const packIds = new Set(projected.actions.map((action) => action.packId))
    return {
      running: !stopped,
      url: stopped ? null : url,
      token: includeToken && !stopped ? token : null,
      profile,
      ...(enabledPacks ? { enabledPacks } : {}),
      toolCount: unifiedMeta ? unifiedMeta.projected.visibleCount : projected.actions.length,
      packCount: packIds.size,
      discoveryPath,
      stdioBridgePath,
      protocolVersion: MCP_PROTOCOL_VERSION,
    }
  }

  return {
    url,
    token,
    port: address.port,
    discoveryPath,
    getState,
    refreshDiscovery() {
      if (!stopped) writeDiscovery(url)
    },
    setProfile(nextProfile: ToolProfileId, nextPacks?: readonly CapabilityId[]): McpServerState {
      profile = nextProfile
      enabledPacks = nextPacks
      if (!stopped) writeDiscovery(url)
      return getState(false)
    },
    async stop(): Promise<void> {
      if (stopped) return
      stopped = true
      try {
        rmSync(discoveryPath, { force: true })
      } catch {
        // Ignore cleanup errors on exit.
      }
      server.closeIdleConnections?.()
      server.closeAllConnections?.()
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    },
  }
}

let activeServer: McpServerInstance | null = null
/** A start in progress: a second caller waits for it instead of starting another server. */
let starting: Promise<McpServerInstance> | null = null

export async function startMcpServer(options: McpServerOptions = {}): Promise<McpServerInstance> {
  if (activeServer) return activeServer
  starting ??= createMcpServer(options)
    .then((server) => (activeServer = server))
    .finally(() => (starting = null))
  return starting
}

export async function stopMcpServer(): Promise<void> {
  if (starting) await starting.catch(() => undefined)
  if (!activeServer) return
  const current = activeServer
  activeServer = null
  const { stopDelegations } = await import('../mossBot/protocolDelegate')
  await Promise.all([current.stop(), stopDelegations()])
}

export function getActiveMcpServer(): McpServerInstance | null {
  return activeServer
}

export function getMcpServerState(includeToken = false): McpServerState {
  if (activeServer) return activeServer.getState(includeToken)
  return {
    running: false,
    url: null,
    token: null,
    profile: 'compact',
    toolCount: 0,
    packCount: 0,
    discoveryPath: paths.mcpDiscovery(),
    stdioBridgePath: resolveStdioBridgePath(),
    protocolVersion: MCP_PROTOCOL_VERSION,
  }
}
