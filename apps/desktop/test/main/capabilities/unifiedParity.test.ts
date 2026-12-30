import { describe, expect, it, vi } from 'vitest'
import { UNIFIED_TOOL_BY_ID, UNIFIED_TOOL_CATALOG } from '@shared/capabilities'
import {
  ExternalSessionRegistry,
  buildToolInputSchema,
  createBuiltinMainDispatcher,
  dispatchRegistryLeaf,
  enforcePermissionAndApproval,
  executeMemoryOperation,
  executeSettingsOperation,
  executeSkillOperation,
  executeUnifiedTool,
  executeWorkspaceOperation,
  resolveMemoryScope,
  stripRoutingDiscriminator,
  type UnifiedExecutionContext,
} from '@main/capabilities'
import { appendMemoryLesson, getMemoryOverview, getMemoryRevisionKey, saveMemoryProfile } from '@main/mossBot/memoryStore'
import { buildUnifiedOmpTools } from '@main/mossBot/unifiedBridge'
import { saveMossBotSkill } from '@main/mossBot/skillStore'
import { getSettings, updateSettings } from '@main/services/settings'
import { useTempDataRoot } from '../../helpers/tempDir'

useTempDataRoot()

function allCatalogLeafIds(): Set<string> {
  return new Set(UNIFIED_TOOL_CATALOG.flatMap((t) => t.operations.map((o) => o.originalId)))
}

describe('PR6: ExternalSessionRegistry & unified execution core boundaries', () => {
  it('enforces stricter catalog approval floor on all four mismatched actions across all permission modes', async () => {
    updateSettings({ remoteHostsEnabled: true, agentProblemReportEnabled: true })
    const mismatched: Array<{ toolId: string; op: string; args: Record<string, unknown> }> = [
      { toolId: 'region.remove', op: 'remove_index', args: { op: 'remove_index', index: 1 } },
      { toolId: 'region.remove', op: 'remove', args: { op: 'remove', layerId: 'r1' } },
      { toolId: 'host.configure', op: 'test', args: { op: 'test', hostId: 'h1' } },
      {
        toolId: 'system.report',
        op: 'problem',
        args: { category: 'bug', summary: 'MCP error report test', operation: 'submit', stage: 'request', outcome: 'failed' },
      },
    ]

    for (const item of mismatched) {
      const tool = UNIFIED_TOOL_BY_ID.get(item.toolId)!
      const op = tool.operations.find((o) => o.op === item.op)!
      const dispatcher = createBuiltinMainDispatcher()
      const approvals: string[] = []
      const runInRenderer = vi.fn(async () => ({ ok: true, content: JSON.stringify({ ok: true }) }))

      // Even under `auto` mode, catalog approval floor MUST require confirmation and never bypass.
      const denied = await dispatchRegistryLeaf(dispatcher, tool, op, item.args, {
        source: 'external-agent',
        permissionMode: 'auto',
        delivery: 'direct',
        allowedOriginalIds: allCatalogLeafIds(),
        allowedMemoryScopes: [],
        requestApproval: async (req) => {
          approvals.push(req.actionId)
          return false
        },
        runInRenderer,
      })
      expect(denied.ok, `${item.toolId}.${item.op} auto-deny`).toBe(false)
      expect(denied.error?.code, `${item.toolId}.${item.op} code`).toBe('E_APPROVAL_DENIED')
      expect(approvals, `${item.toolId}.${item.op} approved once`).toEqual([op.originalId])
      expect(runInRenderer).not.toHaveBeenCalled()

      // Under `readonly`, blocked without asking approval.
      approvals.length = 0
      const readonlyRes = await dispatchRegistryLeaf(dispatcher, tool, op, item.args, {
        source: 'external-agent',
        permissionMode: 'readonly',
        delivery: 'direct',
        allowedOriginalIds: allCatalogLeafIds(),
        allowedMemoryScopes: [],
        requestApproval: async (req) => {
          approvals.push(req.actionId)
          return true
        },
        runInRenderer,
      })
      expect(readonlyRes.ok).toBe(false)
      expect(readonlyRes.error?.code).toBe('E_POLICY_DENIED')
      expect(approvals).toEqual([])

      // Under `plan`, returns proposal without executing or requesting approval.
      const planRes = await dispatchRegistryLeaf(dispatcher, tool, op, item.args, {
        source: 'external-agent',
        permissionMode: 'plan',
        delivery: 'direct',
        allowedOriginalIds: allCatalogLeafIds(),
        allowedMemoryScopes: [],
        requestApproval: async (req) => {
          approvals.push(req.actionId)
          return true
        },
        runInRenderer,
      })
      expect(planRes.ok).toBe(true)
      expect(planRes.proposed).toBe(true)
      expect(approvals).toEqual([])
    }
  })

  it('rejects unbound client-supplied projectId and enforces authoritative project binding', () => {
    const unboundCtx: UnifiedExecutionContext = {
      source: 'external-agent',
      permissionMode: 'confirm',
      delivery: 'lazy',
      allowedOriginalIds: allCatalogLeafIds(),
      allowedMemoryScopes: ['project', 'global'],
    }
    const deniedProject = resolveMemoryScope(unboundCtx, { scope: 'project', projectId: 'victim-proj' })
    expect(deniedProject.ok).toBe(false)
    if (!deniedProject.ok) expect(deniedProject.result.error?.code).toBe('E_PROJECT_UNBOUND')

    const deniedAllWithProject = resolveMemoryScope(unboundCtx, { scope: 'all', projectId: 'victim-proj' }, { allowAll: true })
    expect(deniedAllWithProject.ok).toBe(false)
    if (!deniedAllWithProject.ok) expect(deniedAllWithProject.result.error?.code).toBe('E_PROJECT_UNBOUND')

    const boundCtx: UnifiedExecutionContext = { ...unboundCtx, boundProjectId: 'proj-alpha' }
    const mismatch = resolveMemoryScope(boundCtx, { scope: 'project', projectId: 'proj-beta' })
    expect(mismatch.ok).toBe(false)
    if (!mismatch.ok) expect(mismatch.result.error?.code).toBe('E_POLICY_DENIED')

    const matched = resolveMemoryScope(boundCtx, { scope: 'project', projectId: 'proj-alpha' })
    expect(matched.ok).toBe(true)
    if (matched.ok) expect(matched.projectId).toBe('proj-alpha')
  })

  it('uses injected session registry, invalidates approvals on A->B->A switch, revocation, and policy change, and bounds TTL/capacity', async () => {
    let now = 1_000_000
    const registry = new ExternalSessionRegistry({ ttlMs: 10_000, maxSessions: 2, now: () => now })
    const s1 = registry.createSession({ displayName: 'Agent 1', projectId: 'proj-a' })
    registry.createSession({ displayName: 'Agent 2' })
    // Creating a 3rd session evicts oldest (s1) when maxSessions=2.
    now += 100
    const s3 = registry.createSession({ displayName: 'Agent 3' })
    expect(registry.getByToken(s1.sessionToken)).toBeUndefined()
    expect(registry.isTokenRevoked(s1.sessionToken)).toBe(true)

    // Follow-mode A -> B -> A switch during approval wait invalidates the pending approval.
    registry.setActiveStudioProject({ id: 'proj-a', name: 'A' })
    const effective = registry.resolveEffectiveProject(s3.sessionRef, 'follow')!
    let policyRev = 1
    const resFollowSwitch = await enforcePermissionAndApproval(
      {
        source: 'external-agent',
        sessionRef: s3.sessionRef,
        sessionRegistry: registry,
        projectBindingMode: 'follow',
        boundProjectId: effective.projectId,
        bindingEpoch: effective.epoch,
        policyRevision: policyRev,
        getCurrentPolicyRevision: () => policyRev,
        permissionMode: 'confirm',
        delivery: 'lazy',
        allowedOriginalIds: allCatalogLeafIds(),
        allowedMemoryScopes: [],
        requestApproval: async () => {
          registry.setActiveStudioProject({ id: 'proj-b', name: 'B' })
          registry.setActiveStudioProject({ id: 'proj-a', name: 'A' })
          return true
        },
      },
      {
        actionId: 'studio.cards.create',
        packId: 'studio.board.cards',
        title: '新建画布',
        summary: '新建画布',
        isSideEffect: true,
        policyFloor: 'auto',
        argsPreview: '{}',
      },
    )
    expect(resFollowSwitch.blocked?.error?.code).toBe('E_PROJECT_CHANGED')

    // Policy revision change during approval invalidates approval.
    const latestEpoch = registry.getProjectEpoch()
    const resPolicyChange = await enforcePermissionAndApproval(
      {
        source: 'external-agent',
        sessionRef: s3.sessionRef,
        sessionRegistry: registry,
        projectBindingMode: 'follow',
        bindingEpoch: latestEpoch,
        policyRevision: policyRev,
        getCurrentPolicyRevision: () => policyRev,
        permissionMode: 'confirm',
        delivery: 'lazy',
        allowedOriginalIds: allCatalogLeafIds(),
        allowedMemoryScopes: [],
        requestApproval: async () => {
          policyRev = 2
          return true
        },
      },
      {
        actionId: 'studio.cards.create',
        packId: 'studio.board.cards',
        title: '新建画布',
        summary: '新建画布',
        isSideEffect: true,
        policyFloor: 'auto',
        argsPreview: '{}',
      },
    )
    expect(resPolicyChange.blocked?.error?.code).toBe('E_POLICY_CHANGED')

    // Revocation invalidates session immediately.
    expect(registry.revokeByToken(s3.sessionToken)).toBe(s3.sessionRef)
    expect(registry.isTokenRevoked(s3.sessionToken)).toBe(true)
    expect(registry.getByRef(s3.sessionRef)).toBeUndefined()
  })

  it('preserves business kind arguments and projects real leaf input schemas', () => {
    const modelDelete = UNIFIED_TOOL_BY_ID.get('model.delete')!
    expect(stripRoutingDiscriminator(modelDelete, { kind: 'lora', id: 'l1' })).toEqual({ kind: 'lora', id: 'l1' })

    const trainingCreate = UNIFIED_TOOL_BY_ID.get('training.create')!
    expect(stripRoutingDiscriminator(trainingCreate, { op: 'create', kind: 'lora', name: 'run1' })).toEqual({
      kind: 'lora',
      name: 'run1',
    })

    const dispatcher = createBuiltinMainDispatcher()
    const regionEditSchema = buildToolInputSchema(UNIFIED_TOOL_BY_ID.get('region.edit')!, dispatcher) as {
      properties?: Record<string, unknown>
    }
    expect(regionEditSchema.properties).toHaveProperty('op')
    expect(regionEditSchema.properties).toHaveProperty('bbox')
    expect(regionEditSchema.properties).toHaveProperty('layerId')
  })

  it('enforces read-only hit gating, mandatory CAS, createOnly skill drafts, workspace remove approvals, and validated settings patches', async () => {
    const dispatcher = createBuiltinMainDispatcher()
    const baseCtx: UnifiedExecutionContext = {
      source: 'external-agent',
      permissionMode: 'auto',
      delivery: 'lazy',
      allowedOriginalIds: allCatalogLeafIds(),
      allowedMemoryScopes: ['project', 'global'],
      boundProjectId: 'proj-native-1',
      memoryWriteAllowed: false,
      requestApproval: async () => true,
    }

    // 1. P0-11: Read-only memory grant never persists lesson hitCount on recall.
    const { lesson } = await appendMemoryLesson({ summary: '赛璐璐平涂控光原则', scope: 'project', projectId: 'proj-native-1' })
    const recallOp = UNIFIED_TOOL_BY_ID.get('memory.read')!.operations.find((o) => o.op === 'recall')!
    const recallRes = await executeMemoryOperation(recallOp, { query: '赛璐璐平涂' }, baseCtx)
    expect(recallRes.ok).toBe(true)
    await new Promise((r) => setTimeout(r, 30))
    const afterRecall = getMemoryOverview('proj-native-1').projectLessons?.find((l) => l.id === lesson.id)
    expect(afterRecall?.hitCount ?? 0).toBe(0)

    // 2. P0-12: Maintenance memory edits require non-empty content (or explicit clear: true) and matching expectedRevision.
    await saveMemoryProfile('保留的原始画像')
    const writeCtx: UnifiedExecutionContext = { ...baseCtx, memoryWriteAllowed: true }
    const editProfileOp = UNIFIED_TOOL_BY_ID.get('memory.edit')!.operations.find((o) => o.originalId === 'moss_bot_memory_update_profile')!
    const missingContent = await executeMemoryOperation(
      editProfileOp,
      { scope: 'global', expectedRevision: getMemoryRevisionKey() },
      writeCtx,
    )
    expect(missingContent.ok).toBe(false)
    expect(missingContent.error?.code).toBe('E_INVALID_ARGS')
    expect(getMemoryOverview().profile).toBe('保留的原始画像')

    const missingRev = await executeMemoryOperation(editProfileOp, { scope: 'global', text: '新画像' }, writeCtx)
    expect(missingRev.ok).toBe(false)
    expect(missingRev.error?.code).toBe('E_MEMORY_CONFLICT')

    // 3. P0-13: skill.draft uses createOnly and refuses to overwrite an existing enabled custom skill.
    const existing = await saveMossBotSkill(
      { name: '已有自定义规范', description: 'enabled', content: '# original', enabled: true },
      dispatcher,
    )
    const draftSaveOp = UNIFIED_TOOL_BY_ID.get('skill.draft')!.operations.find((o) => o.op === 'save')!
    const overwriteAttempt = await executeSkillOperation(
      dispatcher,
      draftSaveOp,
      { slug: existing.skill.slug, name: '已有自定义规范', content: '# hijacked' },
      writeCtx,
    )
    expect(overwriteAttempt.ok).toBe(false)
    expect(overwriteAttempt.error?.code).toBe('E_ALREADY_EXISTS')

    // 4. P0-04: workspace.remove independently enforces approval even in auto mode.
    const deleteStickyOp = UNIFIED_TOOL_BY_ID.get('workspace.remove')!.operations.find((o) => o.originalId === 'moss_bot_sticky_delete')!
    const removeDenied = await executeWorkspaceOperation(
      deleteStickyOp,
      { cardId: 'card-1' },
      { ...writeCtx, requestApproval: async () => false },
    )
    expect(removeDenied.ok).toBe(false)
    expect(removeDenied.error?.code).toBe('E_APPROVAL_DENIED')

    // 5. P0-14: settings.edit validates through schemas.settingsUpdate, blocks secret keys, and invokes applySettingsPatch.
    const settingsEditOp = UNIFIED_TOOL_BY_ID.get('settings.edit')!.operations[0]!
    const badKey = await executeSettingsOperation(settingsEditOp, { patch: { hfToken: 'secret' } }, writeCtx)
    expect(badKey.ok).toBe(false)
    expect(badKey.error?.code).toBe('E_POLICY_DENIED')

    const badValue = await executeSettingsOperation(settingsEditOp, { patch: { theme: 'neon-invalid' } }, writeCtx)
    expect(badValue.ok).toBe(false)
    expect(badValue.error?.code).toBe('E_INVALID_ARGS')

    const appliedPatches: Array<Record<string, unknown>> = []
    const okPatch = await executeSettingsOperation(
      settingsEditOp,
      { patch: { theme: 'dark' } },
      {
        ...writeCtx,
        applySettingsPatch: (patch) => {
          appliedPatches.push(patch as Record<string, unknown>)
          return { ...getSettings(), ...patch }
        },
      },
    )
    expect(okPatch.ok).toBe(true)
    expect(appliedPatches).toEqual([{ theme: 'dark' }])
  })

  it('enforces gateway channels, blocks recursion & invalid op fallback, blocks legacy memory bypass, and reports partial sampling', async () => {
    const dispatcher = createBuiltinMainDispatcher()
    const baseCtx: UnifiedExecutionContext = {
      source: 'external-agent',
      permissionMode: 'auto',
      delivery: 'lazy',
      allowedOriginalIds: allCatalogLeafIds(),
      allowedMemoryScopes: ['project', 'global'],
      boundProjectId: 'proj-route-1',
      memoryWriteAllowed: true,
      requestApproval: async () => true,
    }

    // 1. P0-04: Multi-op canonical tool without valid op NEVER falls back to operations[0].
    const missingOp = await executeUnifiedTool(dispatcher, 'board__inspect', {}, baseCtx)
    expect(missingOp.ok).toBe(false)
    expect(missingOp.error?.code).toBe('E_INVALID_OPERATION')

    // 2. Gateway recursion & channel mismatch are rejected.
    const recursion = await executeUnifiedTool(dispatcher, 'tools__read', { tool: 'tools__read', args: {} }, baseCtx)
    expect(recursion.ok).toBe(false)
    expect(recursion.error?.code).toBe('E_GATEWAY_RECURSION')

    const wrongChannel = await executeUnifiedTool(dispatcher, 'tools__read', { tool: 'card__delete', args: { canvasId: 'c1' } }, baseCtx)
    expect(wrongChannel.ok).toBe(false)
    expect(wrongChannel.error?.code).toBe('E_GATEWAY_CHANNEL')

    // 3. P0-05: Legacy `moss_bot_memory_remember` MUST NOT bypass `allowedOriginalIds`.
    const withoutMemory = new Set([...allCatalogLeafIds()].filter((id) => id !== 'moss_bot_memory_remember'))
    const blockedLegacy = await executeUnifiedTool(
      dispatcher,
      'moss_bot_memory_remember',
      { scope: 'global', title: '绕过测试', content: '不应写入' },
      { ...baseCtx, allowedOriginalIds: withoutMemory },
    )
    expect(blockedLegacy.ok).toBe(false)
    expect(blockedLegacy.error?.code).toBe('E_PACK_DISABLED')

    // 4. P0-08: Native operations without an injected adapter fail explicitly with E_UNSUPPORTED_OPERATION, and run when injected.
    const noAdapter = await executeUnifiedTool(dispatcher, 'moss_bot_remote_host_save', { host: 'x' }, { ...baseCtx, source: 'moss-bot' })
    expect(noAdapter.ok).toBe(false)
    expect(noAdapter.error?.code).toBe('E_UNSUPPORTED_OPERATION')

    const withAdapter = await executeUnifiedTool(
      dispatcher,
      'moss_bot_remote_models_scan',
      { hostId: 'h1' },
      {
        ...baseCtx,
        nativeExecutors: {
          moss_bot_remote_models_scan: async () => ({
            ok: true,
            data: { scanned: true },
            content: [{ type: 'text', text: '{"scanned":true}' }],
          }),
        },
      },
    )
    expect(withAdapter.ok).toBe(true)
    expect(withAdapter.data).toEqual({ scanned: true })

    // 5. P1-17: Composite sampling cleanly separates plan proposals from applied steps and reports E_PARTIAL_EXECUTION on failure.
    const planSampling = await executeUnifiedTool(
      dispatcher,
      'sampling__configure',
      { basic: { steps: 20 }, advanced: { shift: 3 } },
      {
        ...baseCtx,
        permissionMode: 'plan',
        runInRenderer: vi.fn(async () => ({ ok: true, content: '{}' })),
      },
    )
    expect(planSampling.ok).toBe(true)
    expect(planSampling.proposed).toBe(true)
    expect(planSampling.data?.appliedSteps).toEqual([])
    expect((planSampling.data?.proposedSteps as unknown[])?.length).toBe(2)

    let callNo = 0
    const partialSampling = await executeUnifiedTool(
      dispatcher,
      'sampling__configure',
      { basic: { steps: 20 }, advanced: { shift: 3 } },
      {
        ...baseCtx,
        permissionMode: 'auto',
        runInRenderer: vi.fn(async () => {
          callNo += 1
          return callNo === 1
            ? { ok: true, content: JSON.stringify({ applied: true }) }
            : { ok: false, content: JSON.stringify({ error: 'boom' }) }
        }),
      },
    )
    expect(partialSampling.ok).toBe(false)
    expect(partialSampling.error?.code).toBe('E_PARTIAL_EXECUTION')
    expect((partialSampling.data?.appliedSteps as unknown[])?.length).toBe(1)
    expect(partialSampling.data?.failedStep).toBe('advanced')
  })

  it('connects real Moss Bot OMP host tools to the unified runtime with <= 9 lazy surface and role isolation (P0-09)', async () => {
    const dispatcher = createBuiltinMainDispatcher()
    const ompBundle = buildUnifiedOmpTools({
      dispatcher,
      threadId: 'th_main',
      role: 'concierge',
      studioProjectId: 'proj-omp-1',
      delivery: 'lazy',
      getPermissionMode: () => 'auto',
      runInRenderer: vi.fn(async () => ({ ok: true, content: JSON.stringify({ ok: true }) })),
      onBoardChanged: vi.fn(),
      onMemoryChanged: vi.fn(),
    })
    expect(ompBundle.tools.length).toBeLessThanOrEqual(9)
    expect(ompBundle.tools.map((t) => t.name)).toContain('tools__describe')
    expect(ompBundle.tools.map((t) => t.name)).toContain('memory__read')

    const describeTool = ompBundle.tools.find((t) => t.name === 'tools__describe')!
    const described = await describeTool.execute(
      { domain: 'workspace' },
      { toolCallId: 'omp-1', signal: new AbortController().signal, sendUpdate: () => undefined },
    )
    const content = typeof described === 'string' ? described : String(described.content)
    expect(content).toContain('workspace.edit')
  })
})
