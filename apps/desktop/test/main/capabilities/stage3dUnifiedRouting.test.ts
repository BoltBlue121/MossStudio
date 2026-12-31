import { describe, expect, it, vi } from 'vitest'
import { UNIFIED_TOOL_CATALOG } from '@shared/capabilities'
import { buildToolInputSchema, createBuiltinMainDispatcher, executeUnifiedTool, type UnifiedExecutionContext } from '@main/capabilities'
import { buildUnifiedOmpTools } from '@main/mossBot/unifiedBridge'

function allLeafIds(): Set<string> {
  const ids = new Set<string>()
  for (const spec of UNIFIED_TOOL_CATALOG) {
    if (spec.isGateway) continue
    for (const op of spec.operations) ids.add(op.originalId)
  }
  return ids
}

describe('Phase 2 P2-04: unified stage3d routing, permissions, and Bot/External isomorphism', () => {
  it('publishes both create sizes, validates the exact leaf and requires approval for removal even in auto', async () => {
    const dispatcher = createBuiltinMainDispatcher()
    const runInRenderer = vi.fn(async () => ({ ok: true, content: '{}' }))
    const ctx: UnifiedExecutionContext = {
      source: 'external-agent',
      permissionMode: 'auto',
      delivery: 'lazy',
      allowedOriginalIds: allLeafIds(),
      allowedMemoryScopes: ['project', 'global'],
      runInRenderer,
    }
    const create = UNIFIED_TOOL_CATALOG.find((t) => t.id === 'card.create')!
    expect(buildToolInputSchema(create, dispatcher)).toMatchObject({ properties: { width: { maximum: 4096 }, height: { maximum: 4096 } } })
    const call = (name: string, args: Record<string, unknown>) => executeUnifiedTool(dispatcher, name, args, ctx)
    const size = { width: 4096, height: 4096 }
    expect((await call('card__create', { op: 'canvas', ...size })).ok).toBe(false)
    expect((await call('card__create', { op: 'stage3d', ...size })).ok).toBe(true)
    expect((await call('stage__inspect', { canvasId: 's' })).ok).toBe(true)
    expect((await call('stage__capture', { canvasId: 's', requestId: 'r' })).ok).toBe(true)
    runInRenderer.mockClear()
    const args = { canvasId: 's', entityId: 'hero', expectedRevision: 2 }
    const op = 'remove_entity'
    const gateway = { tool: 'stage.edit', op, args }
    expect((await call('stage__edit', { op, ...args, expectedRevision: undefined })).error?.code).toBe('E_INVALID_ARGS')
    expect((await call('stage__edit', { op, ...args })).error?.code).toBe('E_APPROVAL_REQUIRED')
    expect((await call('tools__apply', gateway)).error?.code).toBe('E_GATEWAY_CHANNEL')
    expect(runInRenderer).not.toHaveBeenCalled()
    ctx.requestApproval = vi.fn(async () => true)
    expect((await call('tools__maintain', gateway)).ok).toBe(true)
    expect(ctx.requestApproval).toHaveBeenCalledWith(
      expect.objectContaining({ actionId: 'studio.stage3d.remove_entity', packId: 'studio.board.cards' }),
      undefined,
    )
    expect(runInRenderer).toHaveBeenCalledTimes(1)
  })

  it('routes card.create(stage3d), stage.inspect, stage.edit, and stage.capture identically and enforces readonly/plan/global-scope guards', async () => {
    const dispatcher = createBuiltinMainDispatcher()
    const runInRenderer = vi.fn(async (call: { name: string; arguments: string }) => ({
      ok: true,
      content: JSON.stringify({ routed: call.name, args: JSON.parse(call.arguments || '{}') }),
    }))

    const extCtx: UnifiedExecutionContext = {
      source: 'external-agent',
      permissionMode: 'auto',
      delivery: 'lazy',
      allowedOriginalIds: allLeafIds(),
      allowedMemoryScopes: ['project', 'global'],
      runInRenderer,
    }

    // 1. External agent discovers stage tools via tools__describe(domain="board")
    const described = await executeUnifiedTool(dispatcher, 'tools__describe', { domain: 'board' }, extCtx)
    expect(described.ok).toBe(true)
    const ids = ((described.data as { tools: Array<{ id: string }> }).tools ?? []).map((t) => t.id)
    expect(ids).toEqual(expect.arrayContaining(['stage.inspect', 'stage.edit', 'stage.capture']))

    // 2. External agent invokes stage.inspect via tools__read and stage.capture via tools__apply
    const readRes = await executeUnifiedTool(
      dispatcher,
      'tools__read',
      { tool: 'stage.inspect', op: 'scene', args: { canvasId: 'stage-1' } },
      extCtx,
    )
    expect(readRes.ok).toBe(true)
    expect(readRes.data).toEqual({ routed: 'studio.stage3d.inspect', args: { canvasId: 'stage-1' } })

    const capRes = await executeUnifiedTool(
      dispatcher,
      'tools__apply',
      { tool: 'stage.capture', op: 'layout', args: { canvasId: 'stage-1', requestId: 'r1' } },
      extCtx,
    )
    expect(capRes.ok).toBe(true)
    expect(capRes.data).toEqual({ routed: 'studio.stage3d.capture', args: { canvasId: 'stage-1', requestId: 'r1' } })

    // 3. readonly blocks stage.edit, plan proposes without invoking renderer
    runInRenderer.mockClear()
    const roRes = await executeUnifiedTool(
      dispatcher,
      'tools__apply',
      { tool: 'stage.edit', op: 'camera', args: { canvasId: 'stage-1', orbit: 30 } },
      { ...extCtx, permissionMode: 'readonly' },
    )
    expect(roRes.ok).toBe(false)
    expect(roRes.error?.code).toBe('E_POLICY_DENIED')

    const planRes = await executeUnifiedTool(
      dispatcher,
      'tools__apply',
      { tool: 'stage.edit', op: 'camera', args: { canvasId: 'stage-1', orbit: 30 } },
      { ...extCtx, permissionMode: 'plan' },
    )
    expect(planRes.ok).toBe(true)
    expect(planRes.proposed).toBe(true)
    expect(runInRenderer).not.toHaveBeenCalled()

    // 4. Moss Bot global scope blocks project-scoped stage.inspect; project scope allows it identically
    const globalBot = buildUnifiedOmpTools({
      dispatcher,
      scope: { type: 'global' },
      threadId: 'global-1',
      role: 'concierge',
      getPermissionMode: () => 'auto',
      runInRenderer,
      onBoardChanged: () => undefined,
      onMemoryChanged: () => undefined,
    })
    const globalRead = globalBot.tools.find((t) => t.name === 'tools__read')!
    const blocked = await globalRead.execute(
      { tool: 'stage.inspect', op: 'scene', args: { canvasId: 'stage-1' } },
      { toolCallId: 'b1', signal: new AbortController().signal, sendUpdate: () => undefined },
    )
    expect(typeof blocked === 'string' ? false : blocked.isError).toBe(true)

    const projBot = buildUnifiedOmpTools({
      dispatcher,
      scope: { type: 'project', projectId: 'proj-1' },
      threadId: 'proj-t1',
      role: 'concierge',
      getPermissionMode: () => 'auto',
      runInRenderer,
      onBoardChanged: () => undefined,
      onMemoryChanged: () => undefined,
    })
    const projRead = projBot.tools.find((t) => t.name === 'tools__read')!
    const allowed = await projRead.execute(
      { tool: 'stage.inspect', op: 'scene', args: { canvasId: 'stage-1' } },
      { toolCallId: 'b2', signal: new AbortController().signal, sendUpdate: () => undefined },
    )
    expect(typeof allowed === 'string' ? false : allowed.isError).not.toBe(true)

    // 5. P2-06 unified board.inspect(op="lint") and board.compose(op="apply_fix") routing
    const lintRes = await executeUnifiedTool(
      dispatcher,
      'tools__read',
      { tool: 'board.inspect', op: 'lint', args: { canvasId: 'layout-1' } },
      extCtx,
    )
    expect(lintRes.ok).toBe(true)
    expect(lintRes.data).toEqual({ routed: 'studio.board.lint', args: { canvasId: 'layout-1' } })

    const fixRes = await executeUnifiedTool(
      dispatcher,
      'tools__apply',
      { tool: 'board.compose', op: 'apply_fix', args: { canvasId: 'layout-1', fixAll: true } },
      extCtx,
    )
    expect(fixRes.ok).toBe(true)
    expect(fixRes.data).toEqual({ routed: 'studio.board.apply_fix', args: { canvasId: 'layout-1', fixAll: true } })

    const fixRo = await executeUnifiedTool(
      dispatcher,
      'tools__apply',
      { tool: 'board.compose', op: 'apply_fix', args: { canvasId: 'layout-1', fixAll: true } },
      { ...extCtx, permissionMode: 'readonly' },
    )
    expect(fixRo.ok).toBe(false)
    expect(fixRo.error?.code).toBe('E_POLICY_DENIED')
  })
})
