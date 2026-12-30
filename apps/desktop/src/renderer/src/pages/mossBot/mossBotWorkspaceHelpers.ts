import type {
  MossBotBookmarkItem,
  MossBotContextRef,
  MossBotEventEnvelope,
  MossBotPermissionMode,
  MossBotState,
  MossBotStickyCard,
  MossBotStickyKind,
  MossBotStickyTemplate,
} from '@shared/mossBot'
import type { ProjectCanvas } from '@shared/types'
import { cardRect, type Rect } from '../studio/boardLayout'
import { canvasDescription } from '../studio/prompt'
import type { Point } from '../studio/wires'
import { stickyDimensions } from './boardMath'

export const PERMISSION_SHORT_LABEL: Record<MossBotPermissionMode, string> = {
  readonly: '只读',
  plan: '方案',
  confirm: '确认',
  auto: '自主',
}

export function diffStickyCardIds(prevCards: readonly MossBotStickyCard[], nextCards: readonly MossBotStickyCard[]): string[] {
  const prevById = new Map(prevCards.map((card) => [card.id, card.updatedAt]))
  const changed: string[] = []
  for (const card of nextCards) {
    const prevUpdated = prevById.get(card.id)
    if (prevUpdated === undefined || prevUpdated !== card.updatedAt) changed.push(card.id)
  }
  return changed
}

export const DISTILL_PROMPT =
  '请整理我的长期记忆（创作画像、主题记忆与经验沉淀），把其中反复出现的审美规律、角色锚点或工作流避坑经验提炼为一个或多个「待启用草稿」技能（标注来源与提炼依据，保持默认停用），方便我在「技能与规范」里审阅后启用。'

/** Pick only fields allowed by `schemas.mossBotCardUpsert` (excluding server timestamps). */
export function cardToUpsertInput(card: MossBotStickyCard): Record<string, unknown> {
  return {
    id: card.id,
    kind: card.kind,
    title: card.title,
    summary: card.summary,
    body: card.body,
    tone: card.tone,
    x: card.x,
    y: card.y,
    w: card.w,
    h: card.h,
    expanded: card.expanded,
    ...(card.pinned !== undefined ? { pinned: card.pinned } : {}),
    ...(card.imagePath !== undefined ? { imagePath: card.imagePath } : {}),
    ...(card.studioProjectId !== undefined ? { studioProjectId: card.studioProjectId } : {}),
    ...(card.studioCanvasId !== undefined ? { studioCanvasId: card.studioCanvasId } : {}),
    ...(card.negativePrompt !== undefined ? { negativePrompt: card.negativePrompt } : {}),
    ...(card.sizeHint !== undefined ? { sizeHint: card.sizeHint } : {}),
    ...(card.checklist !== undefined ? { checklist: card.checklist } : {}),
    ...(card.badge !== undefined ? { badge: card.badge } : {}),
    ...(card.fields !== undefined ? { fields: card.fields } : {}),
    ...(card.templateId !== undefined ? { templateId: card.templateId } : {}),
    ...(card.threadId !== undefined ? { threadId: card.threadId } : {}),
    ...(card.taskStatus !== undefined ? { taskStatus: card.taskStatus } : {}),
  }
}

export function projectBoardIdOf(projectId: string): string {
  const safe = projectId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 74)
  return `proj-${safe || 'default'}`
}

export function applyBotEvent(state: MossBotState, envelope: MossBotEventEnvelope, expectedBoardId?: string | null): MossBotState {
  if (envelope.streamId !== state.streamId || envelope.seq <= state.seq) return state
  const { payload } = envelope
  switch (payload.kind) {
    case 'message-start': {
      const list = state.messages[payload.threadId] ?? []
      if (list.some((item) => item.id === payload.message.id)) return { ...state, seq: envelope.seq }
      return { ...state, seq: envelope.seq, messages: { ...state.messages, [payload.threadId]: [...list, payload.message] } }
    }
    case 'message-delta': {
      const list = state.messages[payload.threadId] ?? []
      return {
        ...state,
        seq: envelope.seq,
        messages: {
          ...state.messages,
          [payload.threadId]: list.map((item) => (item.id === payload.messageId ? { ...item, text: item.text + payload.delta } : item)),
        },
      }
    }
    case 'tool-step': {
      const list = state.messages[payload.threadId] ?? []
      return {
        ...state,
        seq: envelope.seq,
        messages: {
          ...state.messages,
          [payload.threadId]: list.map((item) => {
            if (item.id !== payload.messageId) return item
            const existing = item.tools ?? []
            const idx = existing.findIndex((s) => s.id === payload.step.id)
            const tools = idx >= 0 ? existing.map((s, i) => (i === idx ? payload.step : s)) : [...existing, payload.step]
            return { ...item, tools }
          }),
        },
      }
    }
    case 'message-done': {
      const list = state.messages[payload.threadId] ?? []
      const idx = list.findIndex((item) => item.id === payload.message.id)
      const next = idx >= 0 ? list.map((item, i) => (i === idx ? payload.message : item)) : [...list, payload.message]
      return { ...state, seq: envelope.seq, messages: { ...state.messages, [payload.threadId]: next } }
    }
    case 'thread-updated': {
      const idx = state.threads.findIndex((item) => item.id === payload.thread.id)
      const threads = idx >= 0 ? state.threads.map((item, i) => (i === idx ? payload.thread : item)) : [...state.threads, payload.thread]
      return { ...state, seq: envelope.seq, threads }
    }
    case 'board-updated': {
      // Ignore stale switchActive events targeting another project while a project board is pinned.
      const allowSwitch = payload.switchActive === true && (!expectedBoardId || payload.board.id === expectedBoardId)
      const shouldReplaceBoard = allowSwitch || payload.board.id === state.activeBoardId
      return {
        ...state,
        seq: envelope.seq,
        boards: payload.boards,
        ...(shouldReplaceBoard ? { activeBoardId: payload.board.id, board: payload.board } : {}),
      }
    }
    case 'project-updated':
      return { ...state, seq: envelope.seq, projectManifest: payload.manifest }
    case 'templates-updated':
      return { ...state, seq: envelope.seq, templates: payload.templates }
    case 'skills-updated':
      return { ...state, seq: envelope.seq, skills: payload.skills }
    case 'permission-updated':
      return { ...state, seq: envelope.seq, permissionMode: payload.permissionMode }
    case 'agent-mode-updated':
      return { ...state, seq: envelope.seq, agentMode: payload.agentMode }
    case 'thinking-updated':
      return { ...state, seq: envelope.seq, thinkingLevel: payload.thinkingLevel }
    case 'stats-updated':
      return {
        ...state,
        seq: envelope.seq,
        stats: { ...(state.stats ?? {}), [payload.stats.threadId]: payload.stats },
      }
    case 'self-edit-updated':
      return {
        ...state,
        seq: envelope.seq,
        selfEditEnabled: payload.selfEditEnabled,
        ...(payload.maintenanceStatus ? { maintenanceStatus: payload.maintenanceStatus } : {}),
      }
    case 'memory-updated':
      return { ...state, seq: envelope.seq, memory: payload.memory }
    case 'memory-invalidated':
      return { ...state, seq: envelope.seq }
    case 'bookmarks-updated':
      return { ...state, seq: envelope.seq, bookmarks: payload.bookmarks }
    case 'runtime-updated':
      return { ...state, seq: envelope.seq, runtime: payload.runtime }
    case 'omp-install-progress':
    case 'error':
      return { ...state, seq: envelope.seq }
  }
}

export function findFreeStickySpot(
  center: Point,
  canvases: readonly ProjectCanvas[],
  stickyCards: readonly MossBotStickyCard[],
  exactOrigin: boolean,
): Point {
  let x = Math.round(center.x - (exactOrigin ? 0 : 160))
  let y = Math.round(center.y - (exactOrigin ? 0 : 100))
  const occupied: Rect[] = [
    ...canvases.map(cardRect),
    ...stickyCards.map((c) => {
      const dim = stickyDimensions(c)
      return { x: c.x, y: c.y, w: dim.w, h: dim.h }
    }),
  ]
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const overlaps = occupied.some((r) => x < r.x + r.w + 16 && x + 380 + 16 > r.x && y < r.y + r.h + 16 && y + 280 + 16 > r.y)
    if (!overlaps) break
    y += 260
    if (attempt % 3 === 2) {
      x += 410
      y = Math.round(center.y - (exactOrigin ? 0 : 100))
    }
  }
  return { x, y }
}

export function buildQuickStickyDraft(kind: MossBotStickyKind, spot: Point): Partial<MossBotStickyCard> {
  const stamp = Date.now().toString(36)
  const defaults: Record<MossBotStickyKind, Partial<MossBotStickyCard>> = {
    note: { kind: 'note', title: '新便利贴', body: '', expanded: true },
    prompt: { kind: 'prompt', title: '画面配方', body: '', tone: 'accent', expanded: true },
    checklist: {
      kind: 'checklist',
      title: '创作清单',
      checklist: [{ id: `chk-${stamp}`, text: '确定构图与氛围', done: false }],
      expanded: true,
    },
    image: { kind: 'image', title: '参考图', body: '' },
    task: { kind: 'task', title: '任务卡', body: '' },
    custom: {
      kind: 'custom',
      badge: '自定义',
      title: '自定义便利贴',
      body: '',
      fields: [
        { id: `fld-${stamp}-1`, label: '要点', value: '' },
        { id: `fld-${stamp}-2`, label: '说明', value: '' },
      ],
      expanded: true,
    },
  }
  return { ...defaults[kind], x: spot.x, y: spot.y }
}

export function buildTemplateStickyDraft(template: MossBotStickyTemplate, spot: Point): Partial<MossBotStickyCard> {
  const stamp = Date.now().toString(36)
  return {
    kind: 'custom',
    title: template.name,
    badge: template.badge,
    tone: template.tone,
    templateId: template.id,
    body: template.defaultBody ?? '',
    fields: template.fields.map((field, index) => ({
      id: `fld-${stamp}-${index}`,
      label: field.label,
      value: '',
      ...(field.multiline ? { multiline: true } : {}),
    })),
    expanded: true,
    x: spot.x,
    y: spot.y,
  }
}

export function formatStickySnippet(card: MossBotStickyCard): string {
  const fieldLines = (card.fields ?? [])
    .filter((f) => f.label.trim() && f.value.trim())
    .map((f) => `- ${f.label.trim()}：${f.value.trim()}`)
  const labelPrefix = card.badge?.trim() ? `[${card.badge.trim()}] ` : ''
  return [
    `请参考画板便利贴「${labelPrefix}${card.title}」：`,
    ...fieldLines,
    card.body.trim() || (!fieldLines.length ? card.summary.trim() : ''),
    card.negativePrompt ? `不想出现：${card.negativePrompt}` : '',
    card.sizeHint ? `尺寸建议：${card.sizeHint}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

export function formatCanvasSnippet(canvas: ProjectCanvas, instruction?: string): string {
  const desc = canvasDescription(canvas)
  return [`${instruction ?? '请参考画布卡片'}「${canvas.title}」(${canvas.width}×${canvas.height})：`, desc ? `当前描述：${desc}` : '']
    .filter(Boolean)
    .join('\n')
}

export function buildStickyContextRef(card: MossBotStickyCard): MossBotContextRef {
  const fieldPreview = (card.fields ?? [])
    .filter((f) => f.label.trim() && f.value.trim())
    .slice(0, 3)
    .map((f) => `${f.label.trim()}：${f.value.trim()}`)
    .join(' · ')
  const preview = (card.summary.trim() || fieldPreview || card.body.trim()).slice(0, 400)
  return {
    id: `ctx-sticky-${card.id}`,
    kind: 'sticky',
    targetId: card.id,
    title: card.title.slice(0, 200),
    ...(card.badge?.trim() ? { subtitle: card.badge.trim().slice(0, 40) } : card.sizeHint ? { subtitle: card.sizeHint.slice(0, 40) } : {}),
    preview,
    payload: formatStickySnippet(card).slice(0, 16_000),
  }
}

export function buildCanvasContextRef(canvas: ProjectCanvas): MossBotContextRef {
  const desc = canvasDescription(canvas)
  return {
    id: `ctx-canvas-${canvas.id}`,
    kind: 'canvas',
    targetId: canvas.id,
    title: canvas.title.slice(0, 200),
    subtitle: `${canvas.width}×${canvas.height}`,
    preview: (desc || '无描述').slice(0, 400),
    payload: formatCanvasSnippet(canvas).slice(0, 16_000),
  }
}

export function buildBookmarkContextRef(item: MossBotBookmarkItem): MossBotContextRef {
  return {
    id: `ctx-bookmark-${item.id}`,
    kind: 'bookmark',
    targetId: item.id,
    title: item.title.slice(0, 200),
    ...(item.dueHint ? { subtitle: item.dueHint.slice(0, 40) } : {}),
    preview: item.detail.trim().slice(0, 400),
    payload: [`顶端书签「${item.title}」`, item.dueHint ? `提示：${item.dueHint}` : '', item.detail.trim()]
      .filter(Boolean)
      .join('\n')
      .slice(0, 16_000),
  }
}
