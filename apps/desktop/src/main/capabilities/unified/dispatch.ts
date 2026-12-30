import {
  capabilityFail,
  fromLegacyAiToolResult,
  type CapabilityResult,
  type UnifiedOperationSpec,
  type UnifiedToolSpec,
} from '@shared/capabilities'
import type { MainCapabilityDispatcher } from '../dispatcher'
import { enforcePermissionAndApproval, verifySessionFreshness } from './approval'
import { effectivePolicyFloor, stripRoutingDiscriminator, type UnifiedExecutionContext } from './context'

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

  const floor = effectivePolicyFloor(operation.policyFloor, registered.descriptor.policyFloor)
  const summary = dispatcher.registry.summarizeAction(registered.descriptor.id, validated.data)
  const gate = await enforcePermissionAndApproval(ctx, {
    actionId: registered.descriptor.id,
    packId: registered.descriptor.packId,
    title: registered.descriptor.title,
    summary,
    isSideEffect: operation.isSideEffect,
    policyFloor: floor,
    argsPreview: JSON.stringify(validated.data),
  })
  if (gate.blocked) return gate.blocked

  const preExecStale = verifySessionFreshness(ctx)
  if (preExecStale) return preExecStale

  const res = await dispatcher.execute({
    name: registered.descriptor.id,
    arguments: validated.data,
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
