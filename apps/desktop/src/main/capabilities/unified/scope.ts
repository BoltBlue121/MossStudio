import { capabilityFail, type CapabilityResult } from '@shared/capabilities'
import type { MossBotMemoryScope } from '@shared/mossBot'
import { validateMemoryProjectId } from '../../mossBot/memoryStore'
import { asString, type UnifiedExecutionContext } from './context'

export type ResolvedMemoryScope =
  | {
      ok: true
      scope: 'project' | 'global' | 'all'
      projectId?: string
      allowedScopes: MossBotMemoryScope[]
    }
  | { ok: false; result: CapabilityResult }

/**
 * Authoritatively resolve memory scope & project binding.
 *
 * Explicit project binding is authoritative: an unbound session can NEVER
 * supply its own arbitrary `projectId` to access project-scoped memory, and
 * a supplied `projectId` on a bound session is strictly checked for equality.
 */
export function resolveMemoryScope(
  ctx: UnifiedExecutionContext,
  args: Record<string, unknown>,
  options: { allowAll?: boolean; defaultScope?: 'project' | 'global' | 'all' } = {},
): ResolvedMemoryScope {
  const allowed = new Set<MossBotMemoryScope>(ctx.allowedMemoryScopes)
  if (allowed.size === 0) {
    return { ok: false, result: capabilityFail('E_POLICY_DENIED', '当前会话未开启分层记忆访问权限') }
  }

  const rawScope = asString(args.scope) ?? options.defaultScope ?? (allowed.has('project') && ctx.boundProjectId ? 'project' : 'global')
  const requestedProjectId = asString(args.projectId)

  if (requestedProjectId) {
    try {
      validateMemoryProjectId(requestedProjectId)
    } catch (error) {
      return {
        ok: false,
        result: capabilityFail('E_INVALID_ARGS', error instanceof Error ? error.message : 'projectId 格式无效'),
      }
    }
  }

  if (rawScope === 'all') {
    if (!options.allowAll) {
      return { ok: false, result: capabilityFail('E_INVALID_ARGS', '写入操作必须明确指定 scope 为 project 或 global') }
    }
    const scopes: MossBotMemoryScope[] = []
    let projectId: string | undefined
    if (allowed.has('project')) {
      if (requestedProjectId) {
        if (!ctx.boundProjectId) {
          return {
            ok: false,
            result: capabilityFail('E_PROJECT_UNBOUND', '当前会话尚未绑定任何授权项目，不能通过传参访问指定项目记忆'),
          }
        }
        if (requestedProjectId !== ctx.boundProjectId) {
          return {
            ok: false,
            result: capabilityFail('E_POLICY_DENIED', `当前会话仅授权访问项目「${ctx.boundProjectId}」，拒绝跨项目访问`),
          }
        }
      }
      if (ctx.boundProjectId) {
        scopes.push('project')
        projectId = ctx.boundProjectId
      }
    } else if (requestedProjectId) {
      return { ok: false, result: capabilityFail('E_POLICY_DENIED', '当前会话未授权访问项目级记忆') }
    }
    if (allowed.has('global')) scopes.push('global')
    if (scopes.length === 0) {
      return { ok: false, result: capabilityFail('E_PROJECT_UNBOUND', '当前会话尚未绑定授权项目，无法读取项目记忆') }
    }
    return {
      ok: true,
      scope: scopes.length === 2 ? 'all' : scopes[0]!,
      ...(projectId ? { projectId } : {}),
      allowedScopes: scopes,
    }
  }

  if (rawScope === 'project') {
    if (!allowed.has('project')) {
      return { ok: false, result: capabilityFail('E_POLICY_DENIED', '当前会话未授权访问项目级记忆 (L2)') }
    }
    if (!ctx.boundProjectId) {
      return {
        ok: false,
        result: capabilityFail('E_PROJECT_UNBOUND', '当前会话尚未绑定授权项目，请先在设置中绑定项目后再访问 L2 项目记忆'),
      }
    }
    if (requestedProjectId && requestedProjectId !== ctx.boundProjectId) {
      return {
        ok: false,
        result: capabilityFail('E_POLICY_DENIED', `当前会话仅绑定项目「${ctx.boundProjectId}」，拒绝越权访问「${requestedProjectId}」`),
      }
    }
    return { ok: true, scope: 'project', projectId: ctx.boundProjectId, allowedScopes: ['project'] }
  }

  if (rawScope === 'global') {
    if (!allowed.has('global')) {
      return { ok: false, result: capabilityFail('E_POLICY_DENIED', '当前会话未授权访问全局共享记忆 (L3/L4)') }
    }
    if (requestedProjectId) {
      return { ok: false, result: capabilityFail('E_POLICY_DENIED', '全局记忆操作不能夹带 projectId') }
    }
    return { ok: true, scope: 'global', allowedScopes: ['global'] }
  }

  return { ok: false, result: capabilityFail('E_INVALID_ARGS', `未知记忆作用域：${rawScope}`) }
}
