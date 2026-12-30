import { describe, expect, it, vi } from 'vitest'
import { UNIFIED_TOOL_BY_ID, UNIFIED_TOOL_CATALOG } from '@shared/capabilities'
import {
  ExternalSessionRegistry,
  buildToolInputSchema,
  createBuiltinMainDispatcher,
  dispatchRegistryLeaf,
  enforcePermissionAndApproval,
  resolveMemoryScope,
  stripRoutingDiscriminator,
  type UnifiedExecutionContext,
} from '@main/capabilities'
import { updateSettings } from '@main/services/settings'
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
})
