import { describe, expect, it, vi } from 'vitest'
import { UNIFIED_TOOL_CATALOG } from '@shared/capabilities'
import { DEFAULT_EXTERNAL_AGENT_POLICY, resolveExternalAgentAllowedOperations } from '@shared/externalAgentPolicy'
import {
  buildUnifiedWireTools,
  createBuiltinMainDispatcher,
  executeUnifiedTool,
  ExternalSessionRegistry,
  type UnifiedExecutionContext,
} from '@main/capabilities'
import { getMemoryRevisionKey, onMemoryCommitted, saveMemoryProfile, type MemoryCommittedEvent } from '@main/mossBot/memoryStore'
import { useTempDataRoot } from '../../helpers/tempDir'

useTempDataRoot()

function fullBusinessOriginalIds(): Set<string> {
  return new Set(
    UNIFIED_TOOL_CATALOG.filter((t) => !t.isGateway && !t.callerRestriction).flatMap((t) =>
      t.operations.filter((o) => !o.callerRestriction).map((o) => o.originalId),
    ),
  )
}

describe('Unified Agent Capability Runtime (Moss Bot <-> External Agent Parity)', () => {
  it('projects identical wire tool names, schemas and annotations for Moss Bot and External Agent under identical grants', () => {
    const dispatcher = createBuiltinMainDispatcher()
    const allowed = fullBusinessOriginalIds()

    const botLazy = buildUnifiedWireTools(
      { source: 'moss-bot', delivery: 'lazy', permissionMode: 'auto', allowedOriginalIds: allowed },
      dispatcher,
    )
    const extLazy = buildUnifiedWireTools(
      { source: 'external-agent', delivery: 'lazy', permissionMode: 'auto', allowedOriginalIds: allowed },
      dispatcher,
    )
    expect(botLazy.visibleCount).toBeLessThanOrEqual(9)
    expect(botLazy.tools).toEqual(extLazy.tools)

    const botDirect = buildUnifiedWireTools(
      { source: 'moss-bot', delivery: 'direct', permissionMode: 'auto', allowedOriginalIds: allowed },
      dispatcher,
    )
    const extDirect = buildUnifiedWireTools(
      { source: 'external-agent', delivery: 'direct', permissionMode: 'auto', allowedOriginalIds: allowed },
      dispatcher,
    )
    expect(botDirect.tools).toEqual(extDirect.tools)
    expect(botDirect.visibleCount).toBe(55)
  })

  it('enforces 4-tier permission modes (readonly / plan / confirm / auto) identically across both callers', async () => {
    const dispatcher = createBuiltinMainDispatcher()
    const allowed = fullBusinessOriginalIds()

    const makeCtx = (
      source: 'moss-bot' | 'external-agent',
      permissionMode: UnifiedExecutionContext['permissionMode'],
      requestApproval?: UnifiedExecutionContext['requestApproval'],
    ): UnifiedExecutionContext => ({
      source,
      permissionMode,
      delivery: 'lazy',
      allowedOriginalIds: allowed,
      allowedMemoryScopes: ['project', 'global'],
      boundProjectId: 'proj_alpha',
      requestApproval,
    })

    for (const source of ['moss-bot', 'external-agent'] as const) {
      // readonly blocks writes even via legacy alias
      const ro = await executeUnifiedTool(
        'moss_bot_memory_record_lesson',
        { summary: 'should not write', scope: 'project' },
        makeCtx(source, 'readonly'),
        dispatcher,
      )
      expect(ro.ok, source).toBe(false)
      expect(ro.error?.code, source).toBe('E_POLICY_DENIED')

      // plan previews without mutating disk
      const planned = await executeUnifiedTool(
        'memory__add',
        { kind: 'lesson', scope: 'project', summary: 'planned lesson' },
        makeCtx(source, 'plan'),
        dispatcher,
      )
      expect(planned.ok, source).toBe(true)
      expect(planned.proposed, source).toBe(true)

      // confirm requires approval
      const approveSpy = vi.fn(async () => false)
      const denied = await executeUnifiedTool(
        'memory__add',
        { kind: 'lesson', scope: 'project', summary: 'needs confirm' },
        makeCtx(source, 'confirm', approveSpy),
        dispatcher,
      )
      expect(approveSpy).toHaveBeenCalledTimes(1)
      expect(denied.ok, source).toBe(false)
      expect(denied.error?.code, source).toBe('E_APPROVAL_DENIED')

      // auto executes genuine add without popup
      const autoApproveSpy = vi.fn(async () => true)
      const added = await executeUnifiedTool(
        'memory__add',
        { kind: 'lesson', scope: 'project', summary: `auto lesson from ${source}` },
        makeCtx(source, 'auto', autoApproveSpy),
        dispatcher,
      )
      expect(added.ok, source).toBe(true)
      expect(autoApproveSpy).toHaveBeenCalledTimes(0)
    }
  })

  it('enforces 4-channel risk-tiered meta gateway routing and blocks recursion & channel mismatches', async () => {
    const dispatcher = createBuiltinMainDispatcher()
    const allowed = fullBusinessOriginalIds()
    const ctx: UnifiedExecutionContext = {
      source: 'external-agent',
      permissionMode: 'auto',
      delivery: 'lazy',
      allowedOriginalIds: allowed,
      allowedMemoryScopes: ['project', 'global'],
      boundProjectId: 'proj_gw',
      requestApproval: async () => true,
    }

    // tools.describe lists authorized tools & detailed schema
    const dir = await executeUnifiedTool('tools__describe', { domain: 'memory' }, ctx, dispatcher)
    expect(dir.ok).toBe(true)
    expect((dir.data?.items as Array<{ id: string }>).map((i) => i.id)).toEqual([
      'memory.read',
      'memory.add',
      'memory.edit',
      'memory.remove',
    ])

    // Calling a write tool via tools.read fails with E_GATEWAY_CHANNEL
    const wrongRead = await executeUnifiedTool(
      'tools__read',
      { id: 'memory.add', args: { kind: 'lesson', scope: 'project', summary: 'nope' } },
      ctx,
      dispatcher,
    )
    expect(wrongRead.ok).toBe(false)
    expect(wrongRead.error?.code).toBe('E_GATEWAY_CHANNEL')
    expect(wrongRead.data?.expectedChannel).toBe('tools__apply')

    // Calling a destructive tool via tools.apply fails with E_GATEWAY_CHANNEL
    const wrongApply = await executeUnifiedTool(
      'tools__apply',
      { id: 'memory.remove', args: { op: 'forget_topic', scope: 'project', slug: 'x' } },
      ctx,
      dispatcher,
    )
    expect(wrongApply.ok).toBe(false)
    expect(wrongApply.error?.code).toBe('E_GATEWAY_CHANNEL')
    expect(wrongApply.data?.expectedChannel).toBe('tools__maintain')

    // Recursive gateway invocation is rejected
    const recursive = await executeUnifiedTool('tools__read', { id: 'tools.describe', args: {} }, ctx, dispatcher)
    expect(recursive.ok).toBe(false)
    expect(recursive.error?.code).toBe('E_GATEWAY_CHANNEL')

    // Valid tools.apply call succeeds
    const validApply = await executeUnifiedTool(
      'tools__apply',
      { id: 'memory.add', args: { kind: 'lesson', scope: 'project', summary: 'via apply gateway' } },
      ctx,
      dispatcher,
    )
    expect(validApply.ok).toBe(true)
  })

  it('isolates L2/L3/L4 memory scopes, blocks silent topic overwrite, enforces CAS, and emits commit events for cross-runtime sync', async () => {
    const dispatcher = createBuiltinMainDispatcher()
    const allowed = resolveExternalAgentAllowedOperations(
      { ...DEFAULT_EXTERNAL_AGENT_POLICY, permissionMode: 'auto', memoryAccess: 'write', memoryScopes: ['project'] },
      {},
    )
    await saveMemoryProfile('SECRET GLOBAL PROFILE')

    const events: MemoryCommittedEvent[] = []
    const unsub = onMemoryCommitted((ev) => events.push(ev))

    try {
      // Unbound project write fails with E_PROJECT_REQUIRED (never falls back to global)
      const unboundCtx: UnifiedExecutionContext = {
        source: 'external-agent',
        permissionMode: 'auto',
        delivery: 'lazy',
        allowedOriginalIds: allowed,
        allowedMemoryScopes: ['project'],
      }
      const noProj = await executeUnifiedTool(
        'memory__add',
        { kind: 'topic', scope: 'project', slug: 'hero', title: 'Hero', content: 'v1' },
        unboundCtx,
        dispatcher,
      )
      expect(noProj.ok).toBe(false)
      expect(noProj.error?.code).toBe('E_PROJECT_REQUIRED')

      // Project-only external session bound to proj_a cannot read global profile or proj_b
      const projACtx: UnifiedExecutionContext = {
        source: 'external-agent',
        sessionRef: 'ext-1',
        permissionMode: 'auto',
        delivery: 'lazy',
        allowedOriginalIds: allowed,
        allowedMemoryScopes: ['project'],
        boundProjectId: 'proj_a',
        requestApproval: async () => true,
      }
      const digestA = await executeUnifiedTool('memory__read', { view: 'digest', scope: 'all' }, projACtx, dispatcher)
      expect(digestA.ok).toBe(true)
      expect(String(digestA.data?.digest ?? '')).not.toContain('SECRET GLOBAL PROFILE')

      const crossProj = await executeUnifiedTool(
        'memory__read',
        { view: 'digest', scope: 'project', projectId: 'proj_b' },
        projACtx,
        dispatcher,
      )
      expect(crossProj.ok).toBe(false)
      expect(crossProj.error?.code).toBe('E_PROJECT_CHANGED')

      // Create new project topic -> succeeds & bumps revision & emits commit event
      const revBefore = getMemoryRevisionKey('proj_a')
      const created = await executeUnifiedTool(
        'memory__add',
        { kind: 'topic', scope: 'project', slug: 'kallen', title: '卡莲服设', content: '初版白金圣女服' },
        projACtx,
        dispatcher,
      )
      expect(created.ok).toBe(true)
      const revAfter = getMemoryRevisionKey('proj_a')
      expect(revAfter).not.toBe(revBefore)
      expect(
        events.some((e) => e.source === 'external-agent' && e.projectId === 'proj_a' && e.entity === 'topic' && e.change === 'add'),
      ).toBe(true)

      // Incremental digest returns changed=false when ifRevision matches
      const sameDigest = await executeUnifiedTool(
        'memory__read',
        { view: 'digest', scope: 'project', ifRevision: revAfter },
        projACtx,
        dispatcher,
      )
      expect(sameDigest.ok).toBe(true)
      expect(sameDigest.data?.changed).toBe(false)

      // Duplicate slug via memory.add fails with E_ALREADY_EXISTS (blocks silent overwrite)
      const dup = await executeUnifiedTool(
        'memory__add',
        { kind: 'topic', scope: 'project', slug: 'kallen', title: '卡莲服设', content: '覆盖内容' },
        projACtx,
        dispatcher,
      )
      expect(dup.ok).toBe(false)
      expect(dup.error?.code).toBe('E_ALREADY_EXISTS')

      // CAS mismatch on memory.edit fails with E_MEMORY_CONFLICT
      const staleEdit = await executeUnifiedTool(
        'memory__edit',
        {
          op: 'replace_topic',
          scope: 'project',
          slug: 'kallen',
          title: '卡莲服设',
          content: '新版',
          expectedRevision: revBefore,
        },
        projACtx,
        dispatcher,
      )
      expect(staleEdit.ok).toBe(false)
      expect(staleEdit.error?.code).toBe('E_MEMORY_CONFLICT')

      // Correct revision + approval succeeds
      const okEdit = await executeUnifiedTool(
        'memory__edit',
        {
          op: 'replace_topic',
          scope: 'project',
          slug: 'kallen',
          title: '卡莲服设',
          content: '新版白金圣女服',
          expectedRevision: revAfter,
        },
        projACtx,
        dispatcher,
      )
      expect(okEdit.ok).toBe(true)
    } finally {
      unsub()
    }
  })

  it('gives External Agents isomorphic access to workspace stickies/bookmarks and skills when opted-in', async () => {
    const dispatcher = createBuiltinMainDispatcher()
    const allowed = resolveExternalAgentAllowedOperations(
      {
        ...DEFAULT_EXTERNAL_AGENT_POLICY,
        permissionMode: 'auto',
        domainIds: ['workspace', 'skills', 'gateway'],
      },
      {},
    )
    const ctx: UnifiedExecutionContext = {
      source: 'external-agent',
      permissionMode: 'auto',
      delivery: 'direct',
      allowedOriginalIds: allowed,
      allowedMemoryScopes: [],
    }

    const sticky = await executeUnifiedTool(
      'workspace__edit',
      { op: 'sticky_upsert', kind: 'note', title: '外部 Agent 灵感便签', summary: '光影要点' },
      ctx,
      dispatcher,
    )
    expect(sticky.ok).toBe(true)

    const board = await executeUnifiedTool('workspace__read', { view: 'board' }, ctx, dispatcher)
    expect(board.ok).toBe(true)
    expect((board.data?.cards as Array<{ title: string }>).some((c) => c.title === '外部 Agent 灵感便签')).toBe(true)

    const skills = await executeUnifiedTool('skill__read', { view: 'list' }, ctx, dispatcher)
    expect(skills.ok).toBe(true)
    expect(Array.isArray(skills.data?.skills)).toBe(true)
  })

  it('tracks trusted external sessions and bumps bindingEpoch on project switches (A -> B -> A)', () => {
    const reg = new ExternalSessionRegistry()
    const { sessionToken, sessionRef } = reg.createSession({ displayName: 'Codex' })
    expect(reg.getByToken(sessionToken)?.sessionRef).toBe(sessionRef)

    const b1 = reg.bindProject(sessionRef, 'proj_a', 'Poster A')
    expect(b1?.projectId).toBe('proj_a')
    const e1 = b1!.bindingEpoch

    const b2 = reg.bindProject(sessionRef, 'proj_b', 'Poster B')
    expect(b2!.bindingEpoch).toBeGreaterThan(e1)

    const b3 = reg.bindProject(sessionRef, 'proj_a', 'Poster A')
    expect(b3!.bindingEpoch).toBeGreaterThan(b2!.bindingEpoch)
  })
})
