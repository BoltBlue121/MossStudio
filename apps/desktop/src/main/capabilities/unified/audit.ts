import { randomUUID } from 'node:crypto'
import type { ActionEffect, ActionTarget, CapabilityCallSource, CapabilityResult, PolicyGate } from '@shared/capabilities'
import { recordCapabilityAudit } from '../audit'
import { externalSessionRegistry } from '../externalSessions'
import type { UnifiedExecutionContext } from './context'

export function auditUnifiedCall(
  ctx: UnifiedExecutionContext,
  startedAt: number,
  info: {
    actionId: string
    packId: string
    title: string
    summary: string
    effects: readonly ActionEffect[]
    policyFloor: PolicyGate
    target: ActionTarget
    approved: boolean
    result: CapabilityResult
    isMemoryWrite?: boolean
  },
): void {
  const nowIso = new Date().toISOString()
  recordCapabilityAudit({
    id: `uni-${randomUUID().slice(0, 8)}`,
    timestamp: nowIso,
    source: ctx.source as CapabilityCallSource,
    ...(ctx.conversationId ? { conversationId: ctx.conversationId } : {}),
    actionId: (info.actionId.includes('.') ? info.actionId : `unified.${info.actionId}`) as `${string}.${string}`,
    packId: (info.packId.includes('.') ? info.packId : `unified.${info.packId}`) as `${string}.${string}`,
    target: info.target,
    effects: info.effects,
    policyFloor: info.policyFloor,
    mode: ctx.permissionMode === 'plan' ? 'advanced' : 'auto',
    approved: info.approved,
    summary: info.summary.slice(0, 180),
    ok: info.result.ok,
    durationMs: Math.max(0, Date.now() - startedAt),
    ...(info.result.ok ? {} : { error: info.result.error?.message?.slice(0, 180) }),
  })
  if (ctx.source === 'external-agent' && ctx.sessionRef) {
    const registry = ctx.sessionRegistry ?? externalSessionRegistry
    registry.recordActivity(ctx.sessionRef, {
      toolId: info.actionId,
      summary: info.summary,
      ok: info.result.ok,
      at: nowIso,
      isMemoryWrite: info.isMemoryWrite,
    })
  }
}
