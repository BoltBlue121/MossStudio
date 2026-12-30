import { capabilityFail, capabilityOk, type CapabilityResult, type UnifiedOperationSpec } from '@shared/capabilities'
import type { MossBotMemoryLessonStatus } from '@shared/mossBot'
import { errorCode } from '../../lib/codedError'
import {
  appendMemoryLesson,
  appendMemoryProfileNote,
  buildScopedMemoryDigest,
  forgetMemoryLesson,
  forgetMemoryTopic,
  getMemoryRevisionKey,
  getScopedMemoryOverview,
  getScopedMemoryRevisionKey,
  recallMemory,
  saveMemoryProfile,
  saveMemoryTopic,
  saveProjectMemorySummary,
  updateMemoryLesson,
  zoomScopedMemory,
} from '../../mossBot/memoryStore'
import { enforcePermissionAndApproval } from './approval'
import { auditUnifiedCall } from './audit'
import { asString, type UnifiedExecutionContext } from './context'
import { resolveMemoryScope } from './scope'

/**
 * Execute an already-authorized memory leaf operation (`operation.originalId`).
 * Never re-interprets `args.op` / `args.view`: authorization and execution are
 * bound to the exact immutable `operation` selected upfront.
 */
export async function executeMemoryOperation(
  operation: UnifiedOperationSpec,
  args: Record<string, unknown>,
  ctx: UnifiedExecutionContext,
): Promise<CapabilityResult> {
  const startedAt = Date.now()

  // ---- READ OPERATIONS (no writes; hit persistence strictly gated on explicit memoryWriteAllowed) ----
  if (
    operation.originalId === 'moss_bot_memory_list' ||
    operation.originalId === 'moss_bot_memory_recall' ||
    operation.originalId === 'moss_bot_memory_zoom' ||
    operation.originalId === 'memory.digest'
  ) {
    const scopeRes = resolveMemoryScope(ctx, args, { allowAll: true, defaultScope: 'all' })
    if (!scopeRes.ok) return scopeRes.result

    if (operation.originalId === 'memory.digest') {
      const digest = buildScopedMemoryDigest({
        allowedScopes: scopeRes.allowedScopes,
        projectId: scopeRes.projectId,
        ifRevision: asString(args.ifRevision),
      })
      const result = capabilityOk(digest as unknown as Record<string, unknown>)
      auditUnifiedCall(ctx, startedAt, {
        actionId: 'memory.digest',
        packId: operation.packId,
        title: operation.title,
        summary: `读取分层记忆摘要 (${digest.scope})`,
        effects: ['read'],
        policyFloor: 'auto',
        target: 'main',
        approved: false,
        result,
      })
      return result
    }

    if (operation.originalId === 'moss_bot_memory_list') {
      const overview = getScopedMemoryOverview({ allowedScopes: scopeRes.allowedScopes, projectId: scopeRes.projectId })
      const result = capabilityOk({
        scope: scopeRes.scope,
        ...(scopeRes.projectId ? { projectId: scopeRes.projectId } : {}),
        revision: getMemoryRevisionKey(scopeRes.projectId),
        digestRevision: getScopedMemoryRevisionKey(scopeRes.allowedScopes, scopeRes.projectId),
        overview,
      })
      auditUnifiedCall(ctx, startedAt, {
        actionId: 'memory.list',
        packId: operation.packId,
        title: operation.title,
        summary: `列出分层记忆 (${scopeRes.scope})`,
        effects: ['read'],
        policyFloor: 'auto',
        target: 'main',
        approved: false,
        result,
      })
      return result
    }

    if (operation.originalId === 'moss_bot_memory_recall') {
      const query = asString(args.query) ?? ''
      const limit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.max(1, Math.min(20, Math.round(args.limit))) : 6
      const allowHits = Boolean(ctx.memoryWriteAllowed && ctx.permissionMode !== 'readonly' && ctx.permissionMode !== 'plan')
      const matches = recallMemory(query, {
        limit,
        scope: scopeRes.scope,
        projectId: scopeRes.projectId,
        allowedScopes: scopeRes.allowedScopes,
        includeArchived: args.includeArchived === true,
        trackHits: allowHits,
      })
      const result = capabilityOk({
        query,
        scope: scopeRes.scope,
        ...(scopeRes.projectId ? { projectId: scopeRes.projectId } : {}),
        revision: getMemoryRevisionKey(scopeRes.projectId),
        matches,
      })
      auditUnifiedCall(ctx, startedAt, {
        actionId: 'memory.recall',
        packId: operation.packId,
        title: operation.title,
        summary: `检索记忆「${query.slice(0, 40)}」`,
        effects: ['read'],
        policyFloor: 'auto',
        target: 'main',
        approved: false,
        result,
      })
      return result
    }

    // zoom
    const target = asString(args.target) as 'tree' | 'profile' | 'summary' | 'topic' | 'lesson' | undefined
    if (!target || !['tree', 'profile', 'summary', 'topic', 'lesson'].includes(target)) {
      return capabilityFail('E_INVALID_ARGS', 'memory.read (zoom) 需要提供合法 target（tree / profile / summary / topic / lesson）')
    }
    try {
      const zoomed = zoomScopedMemory(
        {
          target,
          scope: scopeRes.scope === 'all' ? undefined : scopeRes.scope,
          projectId: scopeRes.projectId,
          slug: asString(args.slug),
          id: asString(args.id),
        },
        scopeRes.allowedScopes,
      )
      const result = capabilityOk({
        ...(zoomed as unknown as Record<string, unknown>),
        revision: getMemoryRevisionKey(scopeRes.projectId),
      })
      auditUnifiedCall(ctx, startedAt, {
        actionId: 'memory.zoom',
        packId: operation.packId,
        title: operation.title,
        summary: `查看记忆详情 (${target})`,
        effects: ['read'],
        policyFloor: 'auto',
        target: 'main',
        approved: false,
        result,
      })
      return result
    } catch (error) {
      return capabilityFail(errorCode(error) ?? 'E_MEMORY_ZOOM', error instanceof Error ? error.message : String(error))
    }
  }

  // ---- WRITE / MAINTENANCE OPERATIONS ----
  if (ctx.memoryWriteAllowed === false) {
    return capabilityFail('E_POLICY_DENIED', '当前会话仅有分层记忆只读权限，禁止写入或修改记忆')
  }

  const scopeRes = resolveMemoryScope(ctx, args, { allowAll: false })
  if (!scopeRes.ok) return scopeRes.result
  const targetScope = scopeRes.scope === 'project' ? 'project' : 'global'
  const expectedRevision = asString(args.expectedRevision)

  // Low-risk append operations (`memory.add`)
  if (operation.originalId === 'moss_bot_memory_remember') {
    const title = asString(args.title)
    const content = asString(args.content)
    const note = asString(args.note)
    if (title && content) {
      const gate = await enforcePermissionAndApproval(ctx, {
        actionId: 'memory.add.topic',
        packId: operation.packId,
        title: '新增记忆主题',
        summary: `新增${targetScope === 'project' ? `项目(${scopeRes.projectId})` : '全局'}记忆主题「${title}」`,
        isSideEffect: true,
        policyFloor: 'auto',
        argsPreview: JSON.stringify({ scope: targetScope, slug: args.slug, title }),
        scope: targetScope,
      })
      if (gate.blocked) return gate.blocked
      try {
        const saved = await saveMemoryTopic({
          slug: asString(args.slug),
          title,
          content,
          scope: targetScope,
          projectId: scopeRes.projectId,
          createOnly: true,
          expectedRevision,
          source: ctx.source,
          sessionRef: ctx.sessionRef,
        })
        const result = capabilityOk({
          created: true,
          topic: saved.topic,
          revision: getMemoryRevisionKey(scopeRes.projectId),
        })
        auditUnifiedCall(ctx, startedAt, {
          actionId: 'memory.add.topic',
          packId: operation.packId,
          title: '新增记忆主题',
          summary: `新增记忆主题「${saved.topic.title}」`,
          effects: ['write'],
          policyFloor: 'auto',
          target: 'main',
          approved: gate.approved,
          result,
          isMemoryWrite: true,
        })
        return result
      } catch (error) {
        return capabilityFail(errorCode(error) ?? 'E_MEMORY_WRITE', error instanceof Error ? error.message : String(error))
      }
    }

    if (note) {
      if (targetScope !== 'global') {
        return capabilityFail('E_INVALID_ARGS', '追加个人画像笔记仅支持 scope="global"')
      }
      const gate = await enforcePermissionAndApproval(ctx, {
        actionId: 'memory.add.profile_note',
        packId: operation.packId,
        title: '追加个人画像笔记',
        summary: `追加全局画像：${note.slice(0, 60)}`,
        isSideEffect: true,
        policyFloor: 'auto',
        argsPreview: JSON.stringify({ note: note.slice(0, 120) }),
        scope: 'global',
      })
      if (gate.blocked) return gate.blocked
      try {
        await appendMemoryProfileNote(note, {
          source: ctx.source,
          sessionRef: ctx.sessionRef,
          expectedRevision,
          strictCapacity: true,
        })
        const result = capabilityOk({ appended: true, revision: getMemoryRevisionKey() })
        auditUnifiedCall(ctx, startedAt, {
          actionId: 'memory.add.profile_note',
          packId: operation.packId,
          title: '追加个人画像笔记',
          summary: `追加全局画像：${note.slice(0, 40)}`,
          effects: ['write'],
          policyFloor: 'auto',
          target: 'main',
          approved: gate.approved,
          result,
          isMemoryWrite: true,
        })
        return result
      } catch (error) {
        return capabilityFail(errorCode(error) ?? 'E_MEMORY_WRITE', error instanceof Error ? error.message : String(error))
      }
    }

    return capabilityFail('E_INVALID_ARGS', 'memory.add 需要提供 (title + content) 或 note')
  }

  if (operation.originalId === 'moss_bot_memory_record_lesson') {
    const summary = asString(args.summary)
    if (!summary) return capabilityFail('E_INVALID_ARGS', '记录经验教训需要提供非空 summary')
    const tags = Array.isArray(args.tags) ? args.tags.filter((t): t is string => typeof t === 'string') : undefined
    const gate = await enforcePermissionAndApproval(ctx, {
      actionId: 'memory.add.lesson',
      packId: operation.packId,
      title: '记录经验教训',
      summary: `记录${targetScope === 'project' ? `项目(${scopeRes.projectId})` : '全局'}经验：${summary.slice(0, 60)}`,
      isSideEffect: true,
      policyFloor: 'auto',
      argsPreview: JSON.stringify({ scope: targetScope, summary: summary.slice(0, 120), tags }),
      scope: targetScope,
    })
    if (gate.blocked) return gate.blocked
    try {
      const saved = await appendMemoryLesson({
        summary,
        context: asString(args.context),
        scope: targetScope,
        projectId: scopeRes.projectId,
        tags,
        strictCapacity: true,
        source: ctx.source,
        sessionRef: ctx.sessionRef,
      })
      const result = capabilityOk({
        lesson: saved.lesson,
        revision: getMemoryRevisionKey(scopeRes.projectId),
      })
      auditUnifiedCall(ctx, startedAt, {
        actionId: 'memory.add.lesson',
        packId: operation.packId,
        title: '记录经验教训',
        summary: `记录经验：${saved.lesson.summary.slice(0, 40)}`,
        effects: ['write'],
        policyFloor: 'auto',
        target: 'main',
        approved: gate.approved,
        result,
        isMemoryWrite: true,
      })
      return result
    } catch (error) {
      return capabilityFail(errorCode(error) ?? 'E_MEMORY_WRITE', error instanceof Error ? error.message : String(error))
    }
  }

  // ---- MAINTENANCE / OVERWRITE / DELETE OPERATIONS (always require approval + mandatory CAS revision) ----
  if (operation.originalId === 'moss_bot_memory_update_profile') {
    if (targetScope !== 'global') {
      return capabilityFail('E_INVALID_ARGS', '更新个人创作画像仅支持 scope="global"')
    }
    const clear = args.clear === true
    const text = asString(args.text) ?? asString(args.profile)
    if (!clear && !text) {
      return capabilityFail('E_INVALID_ARGS', '更新画像需要提供非空 text/profile；若确需清空请显式传 clear: true')
    }
    if (!expectedRevision) {
      return capabilityFail('E_MEMORY_CONFLICT', '覆写或清空全局画像必须提供最新 expectedRevision')
    }
    const nextText = clear ? '' : text!
    const gate = await enforcePermissionAndApproval(ctx, {
      actionId: 'memory.edit.profile',
      packId: operation.packId,
      title: clear ? '清空全局画像' : '覆写全局画像',
      summary: clear ? '清空全局个人创作画像' : `覆写全局画像 (${nextText.length} 字)`,
      isSideEffect: true,
      policyFloor: 'approval',
      alwaysApprove: true,
      argsPreview: JSON.stringify({ clear, length: nextText.length, expectedRevision }),
      scope: 'global',
    })
    if (gate.blocked) return gate.blocked
    try {
      await saveMemoryProfile(nextText, {
        source: ctx.source,
        sessionRef: ctx.sessionRef,
        expectedRevision,
        requireRevision: true,
      })
      const result = capabilityOk({ updated: true, cleared: clear, revision: getMemoryRevisionKey() })
      auditUnifiedCall(ctx, startedAt, {
        actionId: 'memory.edit.profile',
        packId: operation.packId,
        title: '覆写全局画像',
        summary: clear ? '清空全局画像' : '覆写全局画像',
        effects: ['write'],
        policyFloor: 'approval',
        target: 'main',
        approved: gate.approved,
        result,
        isMemoryWrite: true,
      })
      return result
    } catch (error) {
      return capabilityFail(errorCode(error) ?? 'E_MEMORY_WRITE', error instanceof Error ? error.message : String(error))
    }
  }

  if (operation.originalId === 'memory.update_summary') {
    if (targetScope !== 'project' || !scopeRes.projectId) {
      return capabilityFail('E_PROJECT_REQUIRED', '更新项目摘要必须绑定项目并使用 scope="project"')
    }
    const clear = args.clear === true
    const summaryText = asString(args.summary) ?? asString(args.text)
    if (!clear && !summaryText) {
      return capabilityFail('E_INVALID_ARGS', '更新项目摘要需要提供非空 summary；若确需清空请显式传 clear: true')
    }
    if (!expectedRevision) {
      return capabilityFail('E_MEMORY_CONFLICT', '覆写项目摘要必须提供最新 expectedRevision')
    }
    const nextSummary = clear ? '' : summaryText!
    const gate = await enforcePermissionAndApproval(ctx, {
      actionId: 'memory.edit.summary',
      packId: operation.packId,
      title: '更新项目摘要',
      summary: clear ? `清空项目(${scopeRes.projectId})摘要` : `更新项目(${scopeRes.projectId})摘要`,
      isSideEffect: true,
      policyFloor: 'approval',
      alwaysApprove: true,
      argsPreview: JSON.stringify({ projectId: scopeRes.projectId, clear, length: nextSummary.length, expectedRevision }),
      scope: 'project',
    })
    if (gate.blocked) return gate.blocked
    try {
      await saveProjectMemorySummary(scopeRes.projectId, nextSummary, {
        source: ctx.source,
        sessionRef: ctx.sessionRef,
        expectedRevision,
        requireRevision: true,
      })
      const result = capabilityOk({
        updated: true,
        cleared: clear,
        projectId: scopeRes.projectId,
        revision: getMemoryRevisionKey(scopeRes.projectId),
      })
      auditUnifiedCall(ctx, startedAt, {
        actionId: 'memory.edit.summary',
        packId: operation.packId,
        title: '更新项目摘要',
        summary: `更新项目(${scopeRes.projectId})摘要`,
        effects: ['write'],
        policyFloor: 'approval',
        target: 'main',
        approved: gate.approved,
        result,
        isMemoryWrite: true,
      })
      return result
    } catch (error) {
      return capabilityFail(errorCode(error) ?? 'E_MEMORY_WRITE', error instanceof Error ? error.message : String(error))
    }
  }

  if (operation.originalId === 'memory.replace_topic' || operation.originalId === 'memory.update_topic') {
    const slug = asString(args.slug)
    const title = asString(args.title)
    const content = asString(args.content)
    if (!title || !content) {
      return capabilityFail('E_INVALID_ARGS', '覆写记忆主题需要提供非空 title 与 content')
    }
    if (!expectedRevision) {
      return capabilityFail('E_MEMORY_CONFLICT', '覆写记忆主题必须提供最新 expectedRevision')
    }
    const gate = await enforcePermissionAndApproval(ctx, {
      actionId: 'memory.edit.topic',
      packId: operation.packId,
      title: '覆写记忆主题',
      summary: `覆写记忆主题「${title}」`,
      isSideEffect: true,
      policyFloor: 'approval',
      alwaysApprove: true,
      argsPreview: JSON.stringify({ scope: targetScope, slug, title, expectedRevision }),
      scope: targetScope,
    })
    if (gate.blocked) return gate.blocked
    try {
      const saved = await saveMemoryTopic({
        slug,
        title,
        content,
        scope: targetScope,
        projectId: scopeRes.projectId,
        createOnly: false,
        expectedRevision,
        requireRevision: true,
        source: ctx.source,
        sessionRef: ctx.sessionRef,
      })
      const result = capabilityOk({ updated: true, topic: saved.topic, revision: getMemoryRevisionKey(scopeRes.projectId) })
      auditUnifiedCall(ctx, startedAt, {
        actionId: 'memory.edit.topic',
        packId: operation.packId,
        title: '覆写记忆主题',
        summary: `覆写记忆主题「${saved.topic.title}」`,
        effects: ['write'],
        policyFloor: 'approval',
        target: 'main',
        approved: gate.approved,
        result,
        isMemoryWrite: true,
      })
      return result
    } catch (error) {
      return capabilityFail(errorCode(error) ?? 'E_MEMORY_WRITE', error instanceof Error ? error.message : String(error))
    }
  }

  if (operation.originalId === 'moss_bot_memory_update_lesson') {
    const id = asString(args.id)
    if (!id) return capabilityFail('E_INVALID_ARGS', '更新经验记录需要提供 id')
    if (!expectedRevision) {
      return capabilityFail('E_MEMORY_CONFLICT', '修改经验记录必须提供最新 expectedRevision')
    }
    const status = asString(args.status) as MossBotMemoryLessonStatus | undefined
    const tags = Array.isArray(args.tags) ? args.tags.filter((t): t is string => typeof t === 'string') : undefined
    const gate = await enforcePermissionAndApproval(ctx, {
      actionId: 'memory.edit.lesson',
      packId: operation.packId,
      title: '修改经验记录',
      summary: `修改经验记录 ${id}`,
      isSideEffect: true,
      policyFloor: 'approval',
      alwaysApprove: true,
      argsPreview: JSON.stringify({ scope: targetScope, id, status, expectedRevision }),
      scope: targetScope,
    })
    if (gate.blocked) return gate.blocked
    try {
      const updated = await updateMemoryLesson(
        {
          id,
          summary: asString(args.summary),
          context: asString(args.context),
          scope: targetScope,
          projectId: scopeRes.projectId,
          tags,
          status,
        },
        {
          source: ctx.source,
          sessionRef: ctx.sessionRef,
          expectedRevision,
          requireRevision: true,
        },
      )
      const result = capabilityOk({ lesson: updated.lesson, revision: getMemoryRevisionKey(scopeRes.projectId) })
      auditUnifiedCall(ctx, startedAt, {
        actionId: 'memory.edit.lesson',
        packId: operation.packId,
        title: '修改经验记录',
        summary: `修改经验 ${id}`,
        effects: ['write'],
        policyFloor: 'approval',
        target: 'main',
        approved: gate.approved,
        result,
        isMemoryWrite: true,
      })
      return result
    } catch (error) {
      return capabilityFail(errorCode(error) ?? 'E_MEMORY_WRITE', error instanceof Error ? error.message : String(error))
    }
  }

  if (operation.originalId === 'moss_bot_memory_forget') {
    const slug = asString(args.slug)
    const id = asString(args.id)
    if (!slug && !id) {
      return capabilityFail('E_INVALID_ARGS', '移除记忆需要提供 slug（主题）或 id（经验）')
    }
    const gate = await enforcePermissionAndApproval(ctx, {
      actionId: 'memory.remove',
      packId: operation.packId,
      title: '移除记忆条目',
      summary: slug ? `移除主题「${slug}」` : `移除经验「${id}」`,
      isSideEffect: true,
      policyFloor: 'approval',
      alwaysApprove: true,
      argsPreview: JSON.stringify({ scope: targetScope, slug, id }),
      scope: targetScope,
    })
    if (gate.blocked) return gate.blocked
    try {
      if (slug) {
        await forgetMemoryTopic(slug, {
          scope: targetScope,
          projectId: scopeRes.projectId,
          source: ctx.source,
          sessionRef: ctx.sessionRef,
        })
      } else if (id) {
        await forgetMemoryLesson(id, {
          scope: targetScope,
          projectId: scopeRes.projectId,
          source: ctx.source,
          sessionRef: ctx.sessionRef,
        })
      }
      const result = capabilityOk({
        removed: true,
        ...(slug ? { slug } : { id }),
        revision: getMemoryRevisionKey(scopeRes.projectId),
      })
      auditUnifiedCall(ctx, startedAt, {
        actionId: 'memory.remove',
        packId: operation.packId,
        title: '移除记忆条目',
        summary: slug ? `移除主题「${slug}」` : `移除经验「${id}」`,
        effects: ['delete'],
        policyFloor: 'approval',
        target: 'main',
        approved: gate.approved,
        result,
        isMemoryWrite: true,
      })
      return result
    } catch (error) {
      return capabilityFail(errorCode(error) ?? 'E_MEMORY_DELETE', error instanceof Error ? error.message : String(error))
    }
  }

  return capabilityFail('E_UNSUPPORTED_OPERATION', `不支持的记忆操作：${operation.originalId}`)
}
