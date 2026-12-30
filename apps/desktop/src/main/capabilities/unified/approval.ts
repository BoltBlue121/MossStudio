import { capabilityFail, capabilityOk, type CapabilityResult, type PolicyGate } from '@shared/capabilities'
import { externalSessionRegistry } from '../externalSessions'
import type { UnifiedExecutionContext } from './context'

export interface PermissionGateRequest {
  actionId: string
  packId: string
  title: string
  summary: string
  isSideEffect: boolean
  policyFloor: PolicyGate
  argsPreview: string
  alwaysApprove?: boolean
}

/**
 * Re-verify session liveness, project binding epoch (both explicit and follow
 * modes, preventing A -> B -> A races), and policy revision immediately after
 * async approval or before mutating state.
 */
export function verifySessionFreshness(ctx: UnifiedExecutionContext): CapabilityResult | null {
  if (ctx.policyRevision !== undefined && ctx.getCurrentPolicyRevision) {
    const liveRev = ctx.getCurrentPolicyRevision()
    if (liveRev !== ctx.policyRevision) {
      return capabilityFail('E_POLICY_CHANGED', '外部 Agent 权限策略已变更，本次操作已作废，请重新获取最新权限后再试')
    }
  }
  if (ctx.source === 'external-agent' && ctx.sessionRef) {
    const registry = ctx.sessionRegistry ?? externalSessionRegistry
    const live = registry.getByRef(ctx.sessionRef)
    if (!live) {
      return capabilityFail('E_SESSION_REVOKED', '当前外部 Agent 会话已被撤销或过期，本次操作已取消')
    }
    if (ctx.bindingEpoch !== undefined) {
      const currentEpoch = ctx.projectBindingMode === 'follow' ? registry.getProjectEpoch() : live.bindingEpoch
      if (currentEpoch !== ctx.bindingEpoch) {
        return capabilityFail('E_PROJECT_CHANGED', '等待审批期间会话或项目绑定已变更，本次批准已作废')
      }
    }
  }
  return null
}

/**
 * Unified 4-tier permission & approval gate shared across Moss Bot and
 * External Agents (`readonly` / `plan` / `confirm` / `auto`).
 */
export async function enforcePermissionAndApproval(
  ctx: UnifiedExecutionContext,
  info: PermissionGateRequest,
): Promise<{ blocked?: CapabilityResult; approved: boolean }> {
  const preStale = verifySessionFreshness(ctx)
  if (preStale) return { blocked: preStale, approved: false }

  if (info.policyFloor === 'human-only') {
    return { blocked: capabilityFail('E_POLICY_DENIED', `操作「${info.title}」需要你在界面中手动完成`), approved: false }
  }
  if (!info.isSideEffect) return { approved: false }

  if (ctx.permissionMode === 'readonly') {
    return { blocked: capabilityFail('E_POLICY_DENIED', `当前为「只读规划」模式，已拦截「${info.title}」`), approved: false }
  }
  if (ctx.permissionMode === 'plan') {
    return {
      blocked: capabilityOk(
        {
          proposed: true,
          actionId: info.actionId,
          title: info.title,
          summary: info.summary,
          mode: 'plan',
        },
        { proposed: true },
      ),
      approved: false,
    }
  }

  const needsApproval = Boolean(info.alwaysApprove) || info.policyFloor === 'approval' || ctx.permissionMode === 'confirm'
  if (!needsApproval) return { approved: false }

  if (ctx.unattended) {
    return {
      blocked: capabilityFail('E_UNATTENDED_APPROVAL', `无人值守任务不能执行需要确认的操作「${info.title}」`, {
        requiresApproval: true,
      }),
      approved: false,
    }
  }
  if (!ctx.requestApproval || ctx.signal?.aborted) {
    return {
      blocked: capabilityFail('E_APPROVAL_REQUIRED', `操作「${info.title}」需要你的确认后才能执行`, { requiresApproval: true }),
      approved: false,
    }
  }

  let ok = false
  try {
    ok = await ctx.requestApproval(
      {
        actionId: info.actionId as `${string}.${string}`,
        packId: info.packId as `${string}.${string}`,
        title: info.title,
        summary: info.summary,
        argsPreview: info.argsPreview.slice(0, 600),
        source: ctx.source,
        ...(ctx.conversationId ? { conversationId: ctx.conversationId } : {}),
      },
      ctx.signal,
    )
  } catch {
    ok = false
  }
  if (!ok || ctx.signal?.aborted) {
    return { blocked: capabilityFail('E_APPROVAL_DENIED', `已取消：用户拒绝了「${info.title}」`), approved: false }
  }

  const postStale = verifySessionFreshness(ctx)
  if (postStale) return { blocked: postStale, approved: false }

  return { approved: true }
}
