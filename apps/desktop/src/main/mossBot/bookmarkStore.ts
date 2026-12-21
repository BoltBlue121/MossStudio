import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import {
  DEFAULT_VISIBLE_BOOKMARK_BUILTINS,
  MAX_BOOKMARK_ITEMS,
  MAX_BOT_BOOKMARK_ITEMS,
  type MossBotBookmarkBuiltinId,
  type MossBotBookmarkItem,
  type MossBotBookmarkKind,
  type MossBotBookmarksState,
  type MossBotStickyTone,
} from '@shared/mossBot'
import { writeFileAtomic } from '../lib/atomicWrite'
import { codedError } from '../lib/codedError'
import { paths } from '../lib/paths'
import { pushMossBotEvent } from './stateStore'

const VALID_BUILTINS = new Set<MossBotBookmarkBuiltinId>(['library', 'host', 'model', 'memory', 'skills', 'templates', 'console'])
const VALID_KINDS = new Set<MossBotBookmarkKind>(['reminder', 'status', 'note', 'pinned-sticky'])
const VALID_TONES = new Set<MossBotStickyTone>(['surface', 'accent', 'ok', 'warn', 'danger'])
const ID_PATTERN = /^bmk-[a-z0-9-]{1,32}$/

const MAX_TITLE = 24
const MAX_DETAIL = 1000
const MAX_DUE_HINT = 16
const MAX_REF_ID = 160

let bookmarkWriteChain: Promise<void> = Promise.resolve()

function withBookmarkLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = bookmarkWriteChain.then(fn, fn)
  bookmarkWriteChain = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

interface StoredBookmarks {
  schemaVersion: 1
  visibleBuiltins: MossBotBookmarkBuiltinId[]
  items: MossBotBookmarkItem[]
}

/** Strip ASCII control chars and Unicode bidi overrides/isolates; collapse newlines for single-line fields. */
export function sanitizeBookmarkText(raw: string, maxLen: number, multiline = false): string {
  // Remove bidi controls and C0/C1 control chars (preserving \n and \t only for multiline plain text).
  const withoutBidi = raw.replace(/[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g, '')
  let cleaned = ''
  for (let i = 0; i < withoutBidi.length; i += 1) {
    const code = withoutBidi.charCodeAt(i)
    const isCtrl = code < 0x20 || (code >= 0x7f && code <= 0x9f)
    if (isCtrl) {
      if (multiline && (code === 0x0a || code === 0x09)) cleaned += withoutBidi[i]
      else if (!multiline && (code === 0x0a || code === 0x0d || code === 0x09)) cleaned += ' '
      continue
    }
    cleaned += withoutBidi[i]
  }
  const normalized = multiline ? cleaned.trim() : cleaned.replace(/\s+/g, ' ').trim()
  return normalized.slice(0, maxLen)
}

function defaultState(): MossBotBookmarksState {
  return {
    visibleBuiltins: [...DEFAULT_VISIBLE_BOOKMARK_BUILTINS],
    items: [],
  }
}

function dedupeBuiltins(input: readonly MossBotBookmarkBuiltinId[]): MossBotBookmarkBuiltinId[] {
  const seen = new Set<MossBotBookmarkBuiltinId>()
  const out: MossBotBookmarkBuiltinId[] = []
  for (const id of input) {
    if (!VALID_BUILTINS.has(id) || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

function parseStoredItem(raw: unknown): MossBotBookmarkItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !ID_PATTERN.test(r.id)) return null
  if (typeof r.kind !== 'string' || !VALID_KINDS.has(r.kind as MossBotBookmarkKind)) return null
  if (typeof r.title !== 'string') return null
  const title = sanitizeBookmarkText(r.title, MAX_TITLE, false)
  if (!title) return null
  if (typeof r.detail !== 'string') return null
  if (typeof r.tone !== 'string' || !VALID_TONES.has(r.tone as MossBotStickyTone)) return null
  if (r.source !== 'bot' && r.source !== 'user') return null
  if (typeof r.createdAt !== 'string' || typeof r.updatedAt !== 'string') return null
  const kind = r.kind as MossBotBookmarkKind
  const stickyId = typeof r.stickyId === 'string' && r.stickyId.trim() ? sanitizeBookmarkText(r.stickyId, MAX_REF_ID, false) : undefined
  const boardId = typeof r.boardId === 'string' && r.boardId.trim() ? sanitizeBookmarkText(r.boardId, MAX_REF_ID, false) : undefined
  if (kind === 'pinned-sticky' && (!stickyId || !boardId)) return null
  if (r.dueHint !== undefined && typeof r.dueHint !== 'string') return null
  const dueHint = typeof r.dueHint === 'string' ? sanitizeBookmarkText(r.dueHint, MAX_DUE_HINT, false) : ''
  return {
    id: r.id,
    kind,
    title,
    detail: sanitizeBookmarkText(r.detail, MAX_DETAIL, true),
    tone: r.tone as MossBotStickyTone,
    source: r.source,
    ...(dueHint ? { dueHint } : {}),
    ...(kind === 'pinned-sticky' ? { stickyId, boardId } : {}),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }
}

/**
 * Strictly read the global bookmarks file.
 * - Missing file (`ENOENT`) yields defaults cleanly (persisted on first mutation).
 * - Corrupt JSON, invalid schema, or I/O errors throw a coded error so we NEVER
 *   silently overwrite existing bytes on disk.
 */
function readStrict(): MossBotBookmarksState {
  const file = paths.mossBotBookmarks()
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT') return defaultState()
    throw codedError('BOOKMARKS_READ_FAILED', `无法读取顶端书签配置（${code ?? 'IO'}），已保留原文件。`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw codedError('BOOKMARKS_CORRUPT', '顶端书签文件已损坏，已保留原文件以免丢失数据。')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw codedError('BOOKMARKS_CORRUPT', '顶端书签文件结构无效，已保留原文件以免丢失数据。')
  }
  const doc = parsed as Partial<StoredBookmarks>
  if (doc.schemaVersion !== 1 || !Array.isArray(doc.visibleBuiltins) || !Array.isArray(doc.items)) {
    throw codedError('BOOKMARKS_CORRUPT', '顶端书签文件版本或字段无效，已保留原文件以免丢失数据。')
  }
  const visibleBuiltins: MossBotBookmarkBuiltinId[] = []
  for (const id of doc.visibleBuiltins) {
    if (typeof id !== 'string' || !VALID_BUILTINS.has(id as MossBotBookmarkBuiltinId)) {
      throw codedError('BOOKMARKS_CORRUPT', '顶端书签内置项配置无效，已保留原文件以免丢失数据。')
    }
    if (!visibleBuiltins.includes(id as MossBotBookmarkBuiltinId)) visibleBuiltins.push(id as MossBotBookmarkBuiltinId)
  }
  const items: MossBotBookmarkItem[] = []
  const seenIds = new Set<string>()
  for (const rawItem of doc.items) {
    const item = parseStoredItem(rawItem)
    if (!item || seenIds.has(item.id)) {
      throw codedError('BOOKMARKS_CORRUPT', '顶端书签条目校验失败，已保留原文件以免丢失数据。')
    }
    seenIds.add(item.id)
    items.push(item)
  }
  return { visibleBuiltins, items }
}

async function writeAndBroadcast(state: MossBotBookmarksState): Promise<MossBotBookmarksState> {
  const dir = paths.mossBot()
  mkdirSync(dir, { recursive: true })
  const payload: StoredBookmarks = {
    schemaVersion: 1,
    visibleBuiltins: state.visibleBuiltins,
    items: state.items,
  }
  await writeFileAtomic(paths.mossBotBookmarks(), JSON.stringify(payload, null, 2))
  pushMossBotEvent({ kind: 'bookmarks-updated', bookmarks: state })
  return state
}

function makeBookmarkId(existing: ReadonlySet<string>): string {
  for (let i = 0; i < 8; i += 1) {
    const id = `bmk-${randomUUID().replace(/-/g, '').slice(0, 8)}`
    if (!existing.has(id)) return id
  }
  return `bmk-${randomUUID().replace(/-/g, '')}`
}

export interface UpsertBookmarkInput {
  id?: string
  kind: MossBotBookmarkKind
  title: string
  detail?: string
  tone?: MossBotStickyTone
  dueHint?: string
  stickyId?: string
  boardId?: string
}

export function listBookmarks(): MossBotBookmarksState {
  try {
    return readStrict()
  } catch {
    // Non-destructive read fallback so Moss Bot startup stays usable; mutations still throw and preserve bytes.
    return defaultState()
  }
}

export function setVisibleBookmarkBuiltins(visibleBuiltins: readonly MossBotBookmarkBuiltinId[]): Promise<MossBotBookmarksState> {
  return withBookmarkLock(async () => {
    const current = readStrict()
    const next: MossBotBookmarksState = {
      ...current,
      visibleBuiltins: dedupeBuiltins(visibleBuiltins),
    }
    return writeAndBroadcast(next)
  })
}

export interface BookmarkMutationOptions {
  /** Re-evaluated inside the serialized write lock immediately before persisting to disk. */
  beforeWrite?: () => void
}

export function upsertBookmark(
  input: UpsertBookmarkInput,
  actor: 'user' | 'bot',
  options?: BookmarkMutationOptions,
): Promise<{ item: MossBotBookmarkItem; bookmarks: MossBotBookmarksState; created: boolean }> {
  return withBookmarkLock(async () => {
    const current = readStrict()
    const title = sanitizeBookmarkText(input.title, MAX_TITLE, false)
    if (!title) throw codedError('BOOKMARK_INVALID', '书签标题不能为空。')
    const detail = sanitizeBookmarkText(input.detail ?? '', MAX_DETAIL, true)
    const dueHint = input.dueHint ? sanitizeBookmarkText(input.dueHint, MAX_DUE_HINT, false) : ''
    const tone: MossBotStickyTone = input.tone && VALID_TONES.has(input.tone) ? input.tone : actor === 'bot' ? 'accent' : 'warn'
    const now = new Date().toISOString()

    if (actor === 'bot' && input.kind === 'pinned-sticky') {
      throw codedError('BOOKMARK_FORBIDDEN', 'Bot 不能创建或修改便利贴钉选书签。')
    }

    const stickyId = input.kind === 'pinned-sticky' && input.stickyId ? sanitizeBookmarkText(input.stickyId, MAX_REF_ID, false) : undefined
    const boardId = input.kind === 'pinned-sticky' && input.boardId ? sanitizeBookmarkText(input.boardId, MAX_REF_ID, false) : undefined
    if (input.kind === 'pinned-sticky' && (!stickyId || !boardId)) {
      throw codedError('BOOKMARK_INVALID', '钉选便利贴需要指定便利贴与画板编号。')
    }

    // Locate an existing target by explicit ID, or dedupe user-owned `pinned-sticky` by (boardId, stickyId).
    let existingIdx = input.id ? current.items.findIndex((it) => it.id === input.id) : -1
    if (existingIdx < 0 && input.kind === 'pinned-sticky' && stickyId && boardId) {
      existingIdx = current.items.findIndex((it) => it.kind === 'pinned-sticky' && it.boardId === boardId && it.stickyId === stickyId)
    }

    if (input.id && existingIdx < 0 && actor === 'bot') {
      throw codedError('BOOKMARK_NOT_FOUND', '未找到要更新的 Bot 书签。')
    }

    if (existingIdx >= 0) {
      const existing = current.items[existingIdx]!
      if (actor === 'bot' && (existing.source !== 'bot' || existing.kind === 'pinned-sticky')) {
        throw codedError('BOOKMARK_FORBIDDEN', 'Bot 只能更新自己添加的顶端书签。')
      }
      if (input.kind === 'pinned-sticky' && stickyId && boardId) {
        const duplicate = current.items.some(
          (it, idx) => idx !== existingIdx && it.kind === 'pinned-sticky' && it.boardId === boardId && it.stickyId === stickyId,
        )
        if (duplicate) {
          throw codedError('BOOKMARK_DUPLICATE', '该便利贴已钉选在顶端书签栏。')
        }
      }
      const updated: MossBotBookmarkItem = {
        ...existing,
        kind: actor === 'bot' ? (input.kind as 'reminder' | 'status' | 'note') : input.kind,
        title,
        detail,
        tone,
        ...(dueHint ? { dueHint } : {}),
        ...(input.kind === 'pinned-sticky' ? { stickyId, boardId } : {}),
        updatedAt: now,
      }
      if (!dueHint) delete updated.dueHint
      if (input.kind !== 'pinned-sticky') {
        delete updated.stickyId
        delete updated.boardId
      }
      const items = current.items.map((it, i) => (i === existingIdx ? updated : it))
      options?.beforeWrite?.()
      const bookmarks = await writeAndBroadcast({ ...current, items })
      return { item: updated, bookmarks, created: false }
    }

    // Enforce global caps strictly without silently evicting existing bookmarks.
    if (current.items.length >= MAX_BOOKMARK_ITEMS) {
      throw codedError('BOOKMARK_LIMIT', `顶端书签已达上限（${MAX_BOOKMARK_ITEMS} 个），请先移除不需要的书签。`)
    }
    if (actor === 'bot') {
      const botCount = current.items.filter((it) => it.source === 'bot').length
      if (botCount >= MAX_BOT_BOOKMARK_ITEMS) {
        throw codedError('BOOKMARK_BOT_LIMIT', `Bot 添加的顶端书签已达上限（${MAX_BOT_BOOKMARK_ITEMS} 个），请先清理旧提醒。`)
      }
    }

    const existingIds = new Set(current.items.map((it) => it.id))
    const createdItem: MossBotBookmarkItem = {
      id: makeBookmarkId(existingIds),
      kind: input.kind,
      title,
      detail,
      tone,
      source: actor,
      ...(dueHint ? { dueHint } : {}),
      ...(input.kind === 'pinned-sticky' ? { stickyId, boardId } : {}),
      createdAt: now,
      updatedAt: now,
    }
    options?.beforeWrite?.()
    const bookmarks = await writeAndBroadcast({ ...current, items: [...current.items, createdItem] })
    return { item: createdItem, bookmarks, created: true }
  })
}

export function removeBookmark(
  id: string,
  actor: 'user' | 'bot',
  options?: BookmarkMutationOptions,
): Promise<{ removed: boolean; bookmarks: MossBotBookmarksState }> {
  return withBookmarkLock(async () => {
    const current = readStrict()
    const target = current.items.find((it) => it.id === id)
    if (!target) {
      return { removed: false, bookmarks: current }
    }
    if (actor === 'bot' && (target.source !== 'bot' || target.kind === 'pinned-sticky')) {
      throw codedError('BOOKMARK_FORBIDDEN', 'Bot 只能移除自己添加的顶端书签，不能删除用户书签。')
    }
    const items = current.items.filter((it) => it.id !== id)
    options?.beforeWrite?.()
    const bookmarks = await writeAndBroadcast({ ...current, items })
    return { removed: true, bookmarks }
  })
}

export const mossBotBookmarks = {
  list: listBookmarks,
  setVisibleBuiltins: setVisibleBookmarkBuiltins,
  upsert: upsertBookmark,
  remove: removeBookmark,
}
