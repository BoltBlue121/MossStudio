import { UNIFIED_TOOL_BY_ID, capabilityFail, capabilityOk, type CapabilityResult } from '@shared/capabilities'
import type { MainCapabilityDispatcher } from '../dispatcher'
import { isRecord, type UnifiedExecutionContext } from './context'
import { dispatchRegistryLeaf } from './dispatch'

/**
 * Execute composite `sampling.configure` when a caller supplies multiple sub-sections
 * (`model`, `basic`, `loras`, `advanced`) in one call.
 *
 * Clearly separates `plan` proposals (`proposed: true`, `proposedSteps`, `appliedSteps: []`)
 * from real mutations, and explicitly reports partial completion (`E_PARTIAL_EXECUTION`)
 * if a later sub-step fails instead of silently masking partial writes.
 */
export async function executeCompositeSampling(
  dispatcher: MainCapabilityDispatcher,
  rawArgs: Record<string, unknown>,
  ctx: UnifiedExecutionContext,
): Promise<CapabilityResult> {
  const samplingTool = UNIFIED_TOOL_BY_ID.get('sampling.configure')
  if (!samplingTool) return capabilityFail('E_UNKNOWN_TOOL', 'sampling.configure 未注册')

  const subStepKeys: Array<{ key: string; op: string }> = [
    { key: 'model', op: 'model' },
    { key: 'basic', op: 'basic' },
    { key: 'loras', op: 'loras' },
    { key: 'advanced', op: 'advanced' },
  ]
  const planned = subStepKeys.filter(({ key }) => isRecord(rawArgs[key]))
  if (planned.length === 0) {
    return capabilityFail('E_INVALID_ARGS', 'sampling.configure 复合调用需要提供 model / basic / loras / advanced 至少一项')
  }

  const canvasId = typeof rawArgs.canvasId === 'string' ? rawArgs.canvasId : undefined
  const appliedSteps: Array<{ step: string; data?: Record<string, unknown> }> = []
  const proposedSteps: Array<{ step: string; data?: Record<string, unknown> }> = []

  for (let i = 0; i < planned.length; i += 1) {
    const { key, op } = planned[i]!
    const operation = samplingTool.operations.find((o) => o.op === op)
    if (!operation || !ctx.allowedOriginalIds.has(operation.originalId)) {
      return capabilityFail('E_POLICY_DENIED', `sampling.configure 子步骤「${key}」不在当前开放权限内`, {
        appliedSteps,
        failedStep: key,
        remainingSteps: planned.slice(i + 1).map((p) => p.key),
      })
    }
    const subPayload = {
      ...(canvasId ? { canvasId } : {}),
      ...(rawArgs[key] as Record<string, unknown>),
    }
    const res = await dispatchRegistryLeaf(dispatcher, samplingTool, operation, subPayload, ctx)
    if (!res.ok) {
      return capabilityFail(
        appliedSteps.length > 0 ? 'E_PARTIAL_EXECUTION' : (res.error?.code ?? 'E_TOOL_FAILED'),
        appliedSteps.length > 0
          ? `sampling.configure 在子步骤「${key}」失败（此前已应用 ${appliedSteps.length} 步）：${res.error?.message ?? '未知错误'}`
          : (res.error?.message ?? 'sampling.configure 执行失败'),
        {
          appliedSteps,
          failedStep: key,
          remainingSteps: planned.slice(i + 1).map((p) => p.key),
        },
      )
    }
    if (res.proposed) {
      proposedSteps.push({ step: key, data: res.data })
    } else {
      appliedSteps.push({ step: key, data: res.data })
    }
  }

  if (proposedSteps.length > 0 && appliedSteps.length === 0) {
    return capabilityOk({ proposed: true, proposedSteps, appliedSteps: [] }, { proposed: true })
  }
  return capabilityOk({ appliedSteps, ...(proposedSteps.length ? { proposedSteps } : {}) })
}
