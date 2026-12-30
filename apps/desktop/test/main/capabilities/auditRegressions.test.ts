import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UNIFIED_TOOL_CATALOG, callerMayUse, type AgentPermissionMode } from '@shared/capabilities'
import { ALL_TOOL_DOMAIN_IDS, DEFAULT_EXTERNAL_AGENT_POLICY, type ExternalAgentPolicy } from '@shared/externalAgentPolicy'
import { schemas } from '@shared/schemas'
import { ExternalSessionRegistry, createBuiltinMainDispatcher, executeUnifiedTool, type UnifiedExecutionContext } from '@main/capabilities'
import { enforcePermissionAndApproval } from '@main/capabilities/unified/approval'
import { createMcpServer, type McpServerInstance } from '@main/mcp/server'
import { buildUnifiedOmpTools } from '@main/mossBot/unifiedBridge'
import { appendMemoryLesson, getMemoryRevisionKey, updateMemoryLesson } from '@main/mossBot/memoryStore'
import { listMossBotEventsSince } from '@main/mossBot/stateStore'
import { updateExternalAgentPolicy } from '@main/services/settings'
import { useTempDataRoot } from '../../helpers/tempDir'

useTempDataRoot()

function allLeafIds(): Set<string> {
  const ids = new Set<string>()
  for (const spec of UNIFIED_TOOL_CATALOG) {
    if (spec.isGateway) continue
    for (const op of spec.operations) ids.add(op.originalId)
  }
  return ids
}

describe('Functional audit P0/P1 hardening regressions', () => {
  let server: McpServerInstance | null = null
  let tmpDir: string | null = null

  afterEach(async () => {
    if (server) {
      await server.stop()
      server = null
    }
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true })
      tmpDir = null
    }
  })

  it('P0-1: legacy MCP enforces externalAgentPolicy readonly, plan, and confirm modes', async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'moss-legacy-policy-'))
    const dispatcher = createBuiltinMainDispatcher()
    const runInRenderer = vi.fn(async () => ({ ok: true, content: JSON.stringify({ created: true }) }))
    let policy: ExternalAgentPolicy = { ...DEFAULT_EXTERNAL_AGENT_POLICY, permissionMode: 'readonly' }

    server = await createMcpServer({
      dispatcher,
      useUnifiedCatalog: false,
      getPolicy: () => policy,
      discoveryPath: join(tmpDir, 'mcp-server.json'),
      runInRenderer,
    })

    const rpc = async (method: string, params: Record<string, unknown> = {}) => {
      const res = await fetch(server!.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${server!.token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      })
      return (await res.json()) as { result: { tools?: Array<{ name: string }>; isError?: boolean; content?: Array<{ text: string }> } }
    }

    // readonly: write tools hidden and write calls blocked
    const roList = await rpc('tools/list')
    expect((roList.result.tools ?? []).some((t) => t.name === 'studio__cards__create')).toBe(false)
    const roCreate = await rpc('tools/call', { name: 'studio__cards__create', arguments: { title: 'blocked' } })
    expect(roCreate.result.isError).toBe(true)
    expect(runInRenderer).not.toHaveBeenCalled()

    // plan: mutating call returns proposal without running renderer mutation
    policy = { ...policy, revision: 2, permissionMode: 'plan' }
    const planCreate = await rpc('tools/call', { name: 'studio__cards__create', arguments: { title: 'planned' } })
    expect(planCreate.result.isError).toBe(false)
    expect(planCreate.result.content?.[0]?.text).toContain('proposed')
    expect(runInRenderer).not.toHaveBeenCalled()

    // confirm: mutating call requires approval handler (denied when no approval handler approves)
    policy = { ...policy, revision: 3, permissionMode: 'confirm' }
    dispatcher.requestApproval = vi.fn(async () => false)
    const confirmCreate = await rpc('tools/call', { name: 'studio__cards__create', arguments: { title: 'denied' } })
    expect(confirmCreate.result.isError).toBe(true)
    expect(dispatcher.requestApproval).toHaveBeenCalledTimes(1)
    expect(runInRenderer).not.toHaveBeenCalled()
  })

  it('P0-2 & P1-7 & #22: Moss Bot global scope blocks project canvas, permission change updates signature, and plan proposes memory writes', async () => {
    const dispatcher = createBuiltinMainDispatcher()
    const runInRenderer = vi.fn(async () => ({ ok: true, content: JSON.stringify({ canvases: [] }) }))
    let mode: AgentPermissionMode = 'readonly'

    const makeTools = () =>
      buildUnifiedOmpTools({
        dispatcher,
        scope: { type: 'global' },
        threadId: 'thread-global',
        role: 'concierge',
        getPermissionMode: () => mode,
        runInRenderer,
        onBoardChanged: () => undefined,
        onMemoryChanged: () => undefined,
      })

    const globalRo = makeTools()

    // Global thread cannot invoke project canvas inspection directly or via tools__read
    const readTool = globalRo.tools.find((t) => t.name === 'tools__read')!
    const blockedCanvas = await readTool.execute(
      { tool: 'board.inspect', op: 'current', args: {} },
      { toolCallId: 'c1', signal: new AbortController().signal, sendUpdate: () => undefined },
    )
    expect(typeof blockedCanvas === 'string' ? false : blockedCanvas.isError).toBe(true)
    expect(runInRenderer).not.toHaveBeenCalled()

    // Switching readonly -> auto changes policySignature and adds tools__apply
    mode = 'auto'
    const globalAuto = makeTools()
    expect(globalAuto.policySignature).not.toBe(globalRo.policySignature)
    expect(globalRo.tools.some((t) => t.name === 'tools__apply')).toBe(false)
    expect(globalAuto.tools.some((t) => t.name === 'tools__apply')).toBe(true)

    // #22: Moss Bot plan mode returns proposed: true for memory.add (matching external agent)
    mode = 'plan'
    const globalPlan = makeTools()
    const applyTool = globalPlan.tools.find((t) => t.name === 'tools__apply')!
    const proposed = await applyTool.execute(
      { tool: 'memory.add', op: 'remember', args: { scope: 'global', title: 'Plan 方案测试', content: '不应直接写入' } },
      { toolCallId: 'c2', signal: new AbortController().signal, sendUpdate: () => undefined },
    )
    expect(typeof proposed === 'string' ? false : proposed.isError).not.toBe(true)
    const proposedText = typeof proposed === 'string' ? proposed : JSON.stringify(proposed.content)
    expect(proposedText).toContain('proposed')
    expect(proposedText).toContain('true')
  })

  it('P0-3: downgrading live permission mode to readonly while approval is pending blocks execution after approve', async () => {
    let liveMode: AgentPermissionMode = 'confirm'
    const ctx: UnifiedExecutionContext = {
      source: 'moss-bot',
      permissionMode: 'confirm',
      getLivePermissionMode: () => liveMode,
      delivery: 'lazy',
      allowedOriginalIds: allLeafIds(),
      allowedMemoryScopes: ['global'],
      requestApproval: async () => {
        liveMode = 'readonly'
        return true
      },
    }
    const gate = await enforcePermissionAndApproval(ctx, {
      actionId: 'studio.cards.create',
      packId: 'studio.board',
      title: '新建画布',
      summary: '新建画布',
      isSideEffect: true,
      policyFloor: 'auto',
      argsPreview: '{}',
      scope: 'project',
    })
    expect(gate.approved).toBe(false)
    expect(gate.blocked?.error?.code).toBe('E_POLICY_CHANGED')
  })

  it('P0-4 & P1-8: policy optimistic lock rejects stale revision and schemas accept 200-char project names', () => {
    const first = updateExternalAgentPolicy({ permissionMode: 'plan' })
    expect(first.policy.permissionMode).toBe('plan')
    expect(() => updateExternalAgentPolicy({ permissionMode: 'auto' }, { expectedRevision: first.policy.revision - 1 })).toThrow()

    const longName = '卡莲'.repeat(80) // 160 chars (>120, <=200)
    expect(schemas.externalSessionBind.safeParse({ sessionRef: 'ext-1', projectId: 'proj-1', projectName: longName }).success).toBe(true)
    expect(schemas.externalActiveProjectSet.safeParse({ projectId: 'proj-1', projectName: longName }).success).toBe(true)
  })

  it('P1-9, P1-10, P1-11, P1-12: replace_topic works, lesson CAS rejects stale revision, workspace/skill emit events, and all external native ops are backed', async () => {
    const dispatcher = createBuiltinMainDispatcher()
    const ctx: UnifiedExecutionContext = {
      source: 'external-agent',
      permissionMode: 'auto',
      delivery: 'direct',
      allowedOriginalIds: allLeafIds(),
      allowedMemoryScopes: ['global', 'project'],
      memoryWriteAllowed: true,
      boundProjectId: 'proj-audit',
      requestApproval: async () => true,
    }

    // P1-9: memory.add then memory.edit(op="replace_topic")
    const added = await executeUnifiedTool(
      dispatcher,
      'memory__add',
      { op: 'remember', scope: 'global', slug: 'audit-topic', title: '初始标题', content: '初始内容' },
      ctx,
    )
    expect(added.ok).toBe(true)
    const rev = getMemoryRevisionKey()
    const replaced = await executeUnifiedTool(
      dispatcher,
      'memory__edit',
      { op: 'replace_topic', scope: 'global', slug: 'audit-topic', title: '更新标题', content: '更新内容', expectedRevision: rev },
      ctx,
    )
    expect(replaced.ok).toBe(true)

    // P1-10: lesson CAS revision check
    const createdLesson = await appendMemoryLesson({ summary: '旧经验', scope: 'global' })
    const oldRev = getMemoryRevisionKey()
    await updateMemoryLesson({ id: createdLesson.lesson.id, summary: 'Agent 抢先改写', scope: 'global' })
    await expect(
      updateMemoryLesson(
        { id: createdLesson.lesson.id, summary: '用户滞后改写', scope: 'global' },
        { expectedRevision: oldRev, requireRevision: true },
      ),
    ).rejects.toThrow()

    // P1-11: unified workspace & skill writes push live Moss Bot events
    const seqBefore = listMossBotEventsSince(0).seq
    const stickyRes = await executeUnifiedTool(
      dispatcher,
      'workspace__edit',
      { op: 'sticky_upsert', card: { title: '联动便利贴', body: '实时推送' } },
      ctx,
    )
    expect(stickyRes.ok).toBe(true)
    const skillRes = await executeUnifiedTool(
      dispatcher,
      'skill__draft',
      { op: 'save', slug: 'audit-live-skill', name: '实时技能', content: '# 实时技能' },
      ctx,
    )
    expect(skillRes.ok).toBe(true)
    const eventsAfter = listMossBotEventsSince(seqBefore).events.map((e) => e.payload.kind)
    expect(eventsAfter).toContain('board-updated')
    expect(eventsAfter).toContain('skills-updated')

    // P1-12: every native catalog operation visible to external-agent is handled without E_UNSUPPORTED_OPERATION
    const externalNativeOps = UNIFIED_TOOL_CATALOG.filter(
      (spec) => !spec.isGateway && callerMayUse(spec.callerRestriction, 'external-agent'),
    ).flatMap((spec) =>
      spec.operations.filter((op) => op.native && callerMayUse(op.callerRestriction, 'external-agent')).map((op) => ({ spec, op })),
    )
    for (const { spec, op } of externalNativeOps) {
      const res = await executeUnifiedTool(dispatcher, spec.wireName, spec.routingParam ? { [spec.routingParam]: op.op } : {}, ctx)
      expect(res.error?.code, `External native op ${spec.id}.${op.op} (${op.originalId}) lacked executor`).not.toBe(
        'E_UNSUPPORTED_OPERATION',
      )
    }
  })

  it('P1-13 & #19 & #21: Session B actions do not disturb Session A global approvals, health digest tracks domain toggles, and init hint uses op=', async () => {
    const registry = new ExternalSessionRegistry()
    registry.setActiveStudioProject({ id: 'proj-a', name: '项目 A' })
    const sA = registry.createSession({ displayName: 'Agent A' })
    const sB = registry.createSession({ displayName: 'Agent B' })

    const epochBefore = registry.getProjectEpoch()
    const ctxA: UnifiedExecutionContext = {
      source: 'external-agent',
      sessionRef: sA.sessionRef,
      sessionRegistry: registry,
      projectBindingMode: 'follow',
      bindingEpoch: epochBefore,
      permissionMode: 'confirm',
      delivery: 'lazy',
      allowedOriginalIds: allLeafIds(),
      allowedMemoryScopes: ['global', 'project'],
      requestApproval: async () => {
        // Session B binds/revokes and Studio switches project while Session A waits on a GLOBAL approval.
        registry.bindProject(sB.sessionRef, 'proj-b', '项目 B')
        registry.revokeSession(sB.sessionRef)
        registry.setActiveStudioProject({ id: 'proj-c', name: '项目 C' })
        return true
      },
    }
    const gate = await enforcePermissionAndApproval(ctxA, {
      actionId: 'memory.edit.profile',
      packId: 'memory.maintenance',
      title: '覆写全局画像',
      summary: '覆写全局画像',
      isSideEffect: true,
      policyFloor: 'approval',
      alwaysApprove: true,
      argsPreview: '{}',
      scope: 'global',
    })
    expect(gate.approved).toBe(true)
    expect(gate.blocked).toBeUndefined()

    // #19 & #21: initialize hint uses op="digest" and /health skillDigest changes when a domain toggles in lazy mode
    tmpDir = mkdtempSync(join(tmpdir(), 'moss-health-digest-'))
    const dispatcher = createBuiltinMainDispatcher()
    let policy: ExternalAgentPolicy = {
      ...DEFAULT_EXTERNAL_AGENT_POLICY,
      delivery: 'lazy',
      memoryAccess: 'read',
      domainIds: [...ALL_TOOL_DOMAIN_IDS],
    }
    server = await createMcpServer({
      dispatcher,
      useUnifiedCatalog: true,
      sessions: registry,
      getPolicy: () => policy,
      discoveryPath: join(tmpDir, 'mcp-server.json'),
    })
    const initRes = await fetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${server.token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }),
    })
    const initBody = (await initRes.json()) as { result: { instructions: string } }
    expect(initBody.result.instructions).toContain('memory__read(op="digest")')
    expect(initBody.result.instructions).not.toContain('view="digest"')

    const health1 = (await (
      await fetch(new URL('/health', server.url), { headers: { authorization: `Bearer ${server.token}` } })
    ).json()) as { skillDigest: string }
    policy = {
      ...policy,
      revision: policy.revision + 1,
      domainIds: policy.domainIds.filter((d) => d !== 'workspace'),
    }
    const health2 = (await (
      await fetch(new URL('/health', server.url), { headers: { authorization: `Bearer ${server.token}` } })
    ).json()) as { skillDigest: string }
    expect(health2.skillDigest).not.toBe(health1.skillDigest)
  })
})
