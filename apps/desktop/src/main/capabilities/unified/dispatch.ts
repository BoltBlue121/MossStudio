import {
  capabilityFail,
  fromLegacyAiToolResult,
  type ActionDescriptor,
  type CapabilityResult,
  type UnifiedOperationSpec,
  type UnifiedToolSpec,
} from '@shared/capabilities'
import type { MossBotConversationScope } from '@shared/mossBot'
import type { MainCapabilityDispatcher } from '../dispatcher'
import { enforcePermissionAndApproval, verifySessionFreshness } from './approval'
import { effectivePolicyFloor, stripRoutingDiscriminator, type UnifiedExecutionContext } from './context'

function enforceConversationScope(
  scope: MossBotConversationScope | undefined,
  action: Pick<ActionDescriptor, 'id' | 'scope'>,
  args: Record<string, unknown>,
): { allowed: true; args: Record<string, unknown> } | { allowed: false; error: string } {
  if (!scope) return { allowed: true, args }
  if (scope.type === 'global') {
    return action.scope === 'project' ? { allowed: false, error: '全局对话不能读取或修改项目内容' } : { allowed: true, args }
  }
  if (
    action.id === 'studio.projects.list' ||
    action.id === 'studio.projects.open' ||
    action.id === 'studio.projects.create' ||
    action.id === 'studio.projects.delete'
  ) {
    return { allowed: false, error: '项目范围对话不能访问其他项目' }
  }
  if (action.id === 'studio.projects.get') return { allowed: true, args: { ...args, id: scope.projectId } }
  if (typeof args.projectId === 'string' && args.projectId !== scope.projectId) {
    return { allowed: false, error: '项目范围对话只能访问绑定的项目' }
  }
  return { allowed: true, args }
}

/**
 * Execute a registry-backed leaf action through the unified safety pipeline:
 * 1. Strip ONLY the tool's declared routing discriminator (preserving business `kind`).
 * 2. Validate arguments against the exact leaf Zod/JSON schema before asking approval.
 * 3. Compute the stricter effective policy floor across catalog and registry.
 * 4. Enforce 4-tier permissions & approve exactly once, re-verifying session/policy epochs.
 * 5. Delegate to `dispatcher.execute` with `skipApproval: true` to avoid duplicate prompts.
 */
export async function dispatchRegistryLeaf(
  dispatcher: MainCapabilityDispatcher,
  tool: UnifiedToolSpec,
  operation: UnifiedOperationSpec,
  rawArgs: Record<string, unknown>,
  ctx: UnifiedExecutionContext,
): Promise<CapabilityResult> {
  const registered = dispatcher.registry.getAction(operation.originalId)
  if (!registered) {
    return capabilityFail('E_UNSUPPORTED_OPERATION', `操作「${operation.title}」(${operation.originalId}) 未在能力注册表中注册`)
  }

  const leafArgs = stripRoutingDiscriminator(tool, rawArgs)
  const validated = dispatcher.registry.validateInput(registered.descriptor.id, leafArgs)
  if (!validated.ok) {
    return capabilityFail('E_INVALID_ARGS', validated.error)
  }

  const scoped = enforceConversationScope(ctx.conversationScope, registered.descriptor, validated.data)
  if (!scoped.allowed) {
    return capabilityFail('E_SCOPE_DENIED', scoped.error)
  }

  const actionScope: 'project' | 'application' = registered.descriptor.scope === 'project' ? 'project' : 'application'
  const floor = effectivePolicyFloor(operation.policyFloor, registered.descriptor.policyFloor)
  const summary = dispatcher.registry.summarizeAction(registered.descriptor.id, scoped.args)
  const gate = await enforcePermissionAndApproval(ctx, {
    actionId: registered.descriptor.id,
    packId: registered.descriptor.packId,
    title: registered.descriptor.title,
    summary,
    isSideEffect: operation.isSideEffect,
    policyFloor: floor,
    argsPreview: JSON.stringify(scoped.args),
    scope: actionScope,
  })
  if (gate.blocked) return gate.blocked

  const preExecStale = verifySessionFreshness(ctx, actionScope, operation.isSideEffect)
  if (preExecStale) return preExecStale

  const res = await dispatcher.execute({
    name: registered.descriptor.id,
    arguments: scoped.args,
    mode: ctx.permissionMode === 'plan' ? 'advanced' : 'auto',
    source: ctx.source,
    conversationId: ctx.conversationId,
    allowed: ctx.allowedOriginalIds,
    readOnly: ctx.permissionMode === 'readonly',
    unattended: ctx.unattended,
    skipApproval: gate.approved || floor !== 'approval',
    signal: ctx.signal,
    runInRenderer: ctx.runInRenderer,
  })
  return fromLegacyAiToolResult(registered.descriptor.id, res)
}
