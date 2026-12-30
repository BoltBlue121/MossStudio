import { capabilityFail, capabilityOk, type CapabilityResult, type UnifiedOperationSpec } from '@shared/capabilities'
import type { MossBotBookmarkKind, MossBotStickyCard } from '@shared/mossBot'
import { errorCode } from '../../lib/codedError'
import { deleteStickyCard, listBoards, toggleStickyLink, upsertStickyCard } from '../../mossBot/boardStore'
import { listBookmarks, removeBookmark, upsertBookmark } from '../../mossBot/bookmarkStore'
import { pushMossBotEvent } from '../../mossBot/stateStore'
import { deleteStickyTemplate, listStickyTemplates, saveStickyTemplate } from '../../mossBot/templateStore'
import { enforcePermissionAndApproval } from './approval'
import { auditUnifiedCall } from './audit'
import { asString, isRecord, type UnifiedExecutionContext } from './context'

/**
 * Execute an already-authorized workspace leaf operation (`operation.originalId`).
 * Read, edit, and destructive remove operations each enforce their exact own
 * policy floor without re-interpreting selectors.
 */
export async function executeWorkspaceOperation(
  operation: UnifiedOperationSpec,
  args: Record<string, unknown>,
  ctx: UnifiedExecutionContext,
): Promise<CapabilityResult> {
  const startedAt = Date.now()
  const boardId = asString(args.boardId) ?? ctx.boardId

  if (operation.originalId === 'moss_bot_board_inspect') {
    const data = listBoards()
    return capabilityOk({ boards: data })
  }
  if (operation.originalId === 'moss_bot_template_list') {
    return capabilityOk({ templates: listStickyTemplates() })
  }
  if (operation.originalId === 'moss_bot_bookmark_list') {
    return capabilityOk({ bookmarks: listBookmarks() })
  }

  // Edit operations
  if (operation.originalId === 'moss_bot_sticky_upsert') {
    const card = (isRecord(args.card) ? args.card : args) as Partial<MossBotStickyCard>
    const gate = await enforcePermissionAndApproval(ctx, {
      actionId: 'workspace.sticky.upsert',
      packId: operation.packId,
      title: '创建或更新便利贴',
      summary: `更新便利贴「${asString(card.title) ?? '未命名'}」`,
      isSideEffect: true,
      policyFloor: operation.policyFloor,
      argsPreview: JSON.stringify({ boardId, title: card.title, kind: card.kind }),
    })
    if (gate.blocked) return gate.blocked
    try {
      const saved = await upsertStickyCard(card, boardId, { source: ctx.source })
      pushMossBotEvent({ kind: 'board-updated', board: saved.board, boards: saved.boards })
      const result = capabilityOk({ card: saved.card, boardId: saved.board.id })
      auditUnifiedCall(ctx, startedAt, {
        actionId: 'workspace.sticky.upsert',
        packId: operation.packId,
        title: operation.title,
        summary: `保存便利贴「${saved.card?.title ?? '未命名'}」`,
        effects: ['write'],
        policyFloor: operation.policyFloor,
        target: 'main',
        approved: gate.approved,
        result,
      })
      return result
    } catch (error) {
      return capabilityFail(errorCode(error) ?? 'E_WORKSPACE', error instanceof Error ? error.message : String(error))
    }
  }

  if (operation.originalId === 'moss_bot_sticky_link') {
    const fromId = asString(args.fromId)
    const toId = asString(args.toId)
    if (!fromId || !toId) return capabilityFail('E_INVALID_ARGS', '便利贴连线需要提供 fromId 与 toId')
    const gate = await enforcePermissionAndApproval(ctx, {
      actionId: 'workspace.sticky.link',
      packId: operation.packId,
      title: '便利贴连线',
      summary: `切换便利贴连线 ${fromId} ↔ ${toId}`,
      isSideEffect: true,
      policyFloor: operation.policyFloor,
      argsPreview: JSON.stringify({ boardId, fromId, toId }),
    })
    if (gate.blocked) return gate.blocked
    try {
      const res = await toggleStickyLink(fromId, toId, asString(args.label), boardId)
      pushMossBotEvent({ kind: 'board-updated', board: res.board, boards: res.boards })
      return capabilityOk({ connected: res.connected, boardId: res.board.id })
    } catch (error) {
      return capabilityFail(errorCode(error) ?? 'E_WORKSPACE', error instanceof Error ? error.message : String(error))
    }
  }

  if (operation.originalId === 'moss_bot_template_save') {
    const name = asString(args.name)
    if (!name) return capabilityFail('E_INVALID_ARGS', '保存便利贴模板需要提供 name')
    const gate = await enforcePermissionAndApproval(ctx, {
      actionId: 'workspace.template.save',
      packId: operation.packId,
      title: '保存便利贴模板',
      summary: `保存自定义模板「${name}」`,
      isSideEffect: true,
      policyFloor: operation.policyFloor,
      argsPreview: JSON.stringify({ name }),
    })
    if (gate.blocked) return gate.blocked
    try {
      const saved = await saveStickyTemplate({
        id: asString(args.id),
        name,
        badge: asString(args.badge) ?? '自定义',
        description: asString(args.description),
        defaultBody: asString(args.defaultBody),
        fields: Array.isArray(args.fields) ? (args.fields as Array<{ label: string; placeholder?: string; multiline?: boolean }>) : [],
      })
      pushMossBotEvent({ kind: 'templates-updated', templates: listStickyTemplates() })
      return capabilityOk({ template: saved.template })
    } catch (error) {
      return capabilityFail(errorCode(error) ?? 'E_WORKSPACE', error instanceof Error ? error.message : String(error))
    }
  }

  if (operation.originalId === 'moss_bot_bookmark_pin') {
    const title = asString(args.title)
    if (!title) return capabilityFail('E_INVALID_ARGS', '钉住书签需要提供 title')
    const gate = await enforcePermissionAndApproval(ctx, {
      actionId: 'workspace.bookmark.pin',
      packId: operation.packId,
      title: '添加顶端书签',
      summary: `钉住顶端书签「${title}」`,
      isSideEffect: true,
      policyFloor: operation.policyFloor,
      argsPreview: JSON.stringify({ title }),
    })
    if (gate.blocked) return gate.blocked
    try {
      const kind: MossBotBookmarkKind = args.kind === 'pinned-sticky' ? 'pinned-sticky' : 'reminder'
      const saved = await upsertBookmark(
        {
          id: asString(args.id),
          kind,
          title,
          detail: asString(args.detail) ?? '',
          stickyId: asString(args.stickyId),
          boardId,
        },
        'bot',
      )
      pushMossBotEvent({ kind: 'bookmarks-updated', bookmarks: listBookmarks() })
      return capabilityOk({ bookmark: saved.item })
    } catch (error) {
      return capabilityFail(errorCode(error) ?? 'E_WORKSPACE', error instanceof Error ? error.message : String(error))
    }
  }

  // Destructive remove operations — ALWAYS enforce approval gate independently
  if (operation.originalId === 'moss_bot_sticky_delete') {
    const cardId = asString(args.cardId) ?? asString(args.id)
    if (!cardId) return capabilityFail('E_INVALID_ARGS', '删除便利贴需要提供 cardId')
    const gate = await enforcePermissionAndApproval(ctx, {
      actionId: 'workspace.sticky.delete',
      packId: operation.packId,
      title: '删除便利贴',
      summary: `删除便利贴 ${cardId}`,
      isSideEffect: true,
      policyFloor: 'approval',
      alwaysApprove: true,
      argsPreview: JSON.stringify({ boardId, cardId }),
    })
    if (gate.blocked) return gate.blocked
    try {
      const res = await deleteStickyCard(cardId, boardId)
      pushMossBotEvent({ kind: 'board-updated', board: res.board, boards: res.boards })
      return capabilityOk({ deleted: true, boardId: res.board.id })
    } catch (error) {
      return capabilityFail(errorCode(error) ?? 'E_WORKSPACE', error instanceof Error ? error.message : String(error))
    }
  }

  if (operation.originalId === 'moss_bot_bookmark_unpin') {
    const id = asString(args.id)
    if (!id) return capabilityFail('E_INVALID_ARGS', '移除书签需要提供 id')
    const gate = await enforcePermissionAndApproval(ctx, {
      actionId: 'workspace.bookmark.unpin',
      packId: operation.packId,
      title: '移除顶端书签',
      summary: `移除顶端书签 ${id}`,
      isSideEffect: true,
      policyFloor: 'approval',
      alwaysApprove: true,
      argsPreview: JSON.stringify({ id }),
    })
    if (gate.blocked) return gate.blocked
    try {
      await removeBookmark(id, 'bot')
      pushMossBotEvent({ kind: 'bookmarks-updated', bookmarks: listBookmarks() })
      return capabilityOk({ removed: true, id })
    } catch (error) {
      return capabilityFail(errorCode(error) ?? 'E_WORKSPACE', error instanceof Error ? error.message : String(error))
    }
  }

  if (operation.originalId === 'moss_bot_template_delete') {
    const id = asString(args.id)
    if (!id) return capabilityFail('E_INVALID_ARGS', '删除自定义模板需要提供 id')
    const gate = await enforcePermissionAndApproval(ctx, {
      actionId: 'workspace.template.delete',
      packId: operation.packId,
      title: '删除自定义模板',
      summary: `删除自定义模板 ${id}`,
      isSideEffect: true,
      policyFloor: 'approval',
      alwaysApprove: true,
      argsPreview: JSON.stringify({ id }),
    })
    if (gate.blocked) return gate.blocked
    try {
      await deleteStickyTemplate(id)
      pushMossBotEvent({ kind: 'templates-updated', templates: listStickyTemplates() })
      return capabilityOk({ deleted: true, id })
    } catch (error) {
      return capabilityFail(errorCode(error) ?? 'E_WORKSPACE', error instanceof Error ? error.message : String(error))
    }
  }

  return capabilityFail('E_UNSUPPORTED_OPERATION', `不支持的工作台操作：${operation.originalId}`)
}
