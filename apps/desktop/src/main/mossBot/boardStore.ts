import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { readFile, realpath, stat, writeFile, open } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { MossBotBoard, MossBotBoardSummary, MossBotStickyCard, MossBotStickyKind, MossBotStickyTone } from '@shared/mossBot'
import { agentPicturePath } from '../capabilities/agentPaths'
import { writeFileAtomic } from '../lib/atomicWrite'
import { codedError } from '../lib/codedError'
import { isNetworkPath, pathLinksToNetwork } from '../lib/localPath'
import { paths } from '../lib/paths'
import { readImageHeader } from '../services/imageHeaders'
import { getProject } from '../services/projects'

const DEFAULT_BOARD_ID = 'board-main'
const MAX_BOARDS = 200
const MAX_IMPORT_BYTES = 40 * 1024 * 1024
const MAX_IMAGE_DIM = 16_384
const ALLOWED_IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp'])

/** Serializes every board read-modify-write transaction so writeFileAtomic never races. */
let boardWriteChain: Promise<void> = Promise.resolve()

function withBoardLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = boardWriteChain.then(fn, fn)
  boardWriteChain = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

interface BoardIndex {
  schemaVersion: 1
  activeBoardId: string
  boardIds: string[]
}

const DEFAULT_CARD_SIZE: Record<MossBotStickyKind, { w: number; h: number }> = {
  note: { w: 280, h: 180 },
  prompt: { w: 320, h: 210 },
  image: { w: 280, h: 250 },
  checklist: { w: 290, h: 200 },
  task: { w: 290, h: 165 },
  custom: { w: 310, h: 215 },
}

const VALID_TONES = new Set<MossBotStickyTone>(['surface', 'accent', 'ok', 'warn', 'danger'])
const VALID_KINDS = new Set<MossBotStickyKind>(['note', 'prompt', 'image', 'checklist', 'task', 'custom'])

function boardsDir(): string {
  const dir = paths.mossBotBoards()
  mkdirSync(dir, { recursive: true })
  return dir
}

function indexFile(): string {
  return join(boardsDir(), 'index.json')
}

function boardFile(id: string): string {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id) || id.toLowerCase() === 'index') throw codedError('E_BOARD_ID', '画板编号无效')
  return join(boardsDir(), `${id}.json`)
}

function hasCaseInsensitiveId(ids: readonly string[], candidate: string): boolean {
  const lower = candidate.toLowerCase()
  return ids.some((id) => id.toLowerCase() === lower)
}

function uniqueId(prefix: string, existing: ReadonlySet<string>): string {
  for (let i = 0; i < 8; i += 1) {
    const id = `${prefix}-${randomUUID().slice(0, 8)}`
    if (!existing.has(id.toLowerCase())) return id
  }
  return `${prefix}-${randomUUID().replace(/-/g, '')}`
}

function quarantineCorrupt(file: string): void {
  try {
    renameSync(file, `${file}.broken-${Date.now()}`)
  } catch (error) {
    console.warn('[moss-bot-board] failed to quarantine damaged file', error)
  }
}

function readJsonStrict<T>(file: string, errorCode: string, label: string): T | null {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT') return null
    throw codedError(errorCode, `无法读取${label}（${code ?? 'IO'}），已保留原文件`)
  }
  try {
    return JSON.parse(raw) as T
  } catch {
    throw codedError(errorCode, `${label}已损坏，已保留原文件以免丢失数据`)
  }
}

function readJsonSafe<T>(file: string): T | null {
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    quarantineCorrupt(file)
    return null
  }
}

function validCardItems(cards: unknown): MossBotStickyCard[] | null {
  if (!Array.isArray(cards)) return null
  if (!cards.every((c) => Boolean(c) && typeof c === 'object' && !Array.isArray(c) && typeof (c as { id?: unknown }).id === 'string')) {
    return null
  }
  return cards as MossBotStickyCard[]
}

function validLinkItems(links: unknown): MossBotBoard['links'] {
  if (!Array.isArray(links)) return []
  return links.filter(
    (l): l is MossBotBoard['links'][number] =>
      Boolean(l) &&
      typeof l === 'object' &&
      !Array.isArray(l) &&
      typeof (l as { id?: unknown }).id === 'string' &&
      typeof (l as { fromId?: unknown }).fromId === 'string' &&
      typeof (l as { toId?: unknown }).toId === 'string',
  )
}

function makeEmptyBoard(id: string, title: string): MossBotBoard {
  const now = new Date().toISOString()
  return { schemaVersion: 1, id, title, revision: 1, cards: [], links: [], createdAt: now, updatedAt: now }
}

function parseIndexDoc(parsed: Partial<BoardIndex> | null): BoardIndex | null {
  if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.boardIds) || parsed.boardIds.length === 0) return null
  const foldCase = process.platform === 'win32' || process.platform === 'darwin'
  const seen = new Set<string>()
  const ids: string[] = []
  for (const rawId of parsed.boardIds) {
    if (typeof rawId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(rawId) || rawId.toLowerCase() === 'index') continue
    const key = foldCase ? rawId.toLowerCase() : rawId
    if (seen.has(key)) continue
    seen.add(key)
    ids.push(rawId)
  }
  if (!ids.length) return null
  const activeBoardId = typeof parsed.activeBoardId === 'string' && ids.includes(parsed.activeBoardId) ? parsed.activeBoardId : ids[0]!
  return { schemaVersion: 1, activeBoardId, boardIds: ids }
}

function readIndexStrict(): BoardIndex {
  const parsed = readJsonStrict<Partial<BoardIndex>>(indexFile(), 'E_BOARD_CORRUPT', '画板索引')
  if (parsed === null) return { schemaVersion: 1, activeBoardId: DEFAULT_BOARD_ID, boardIds: [DEFAULT_BOARD_ID] }
  const validated = parseIndexDoc(parsed)
  if (!validated) throw codedError('E_BOARD_CORRUPT', '画板索引结构无效，已保留原文件以免丢失数据')
  return validated
}

function readIndex(): BoardIndex {
  const validated = parseIndexDoc(readJsonSafe<Partial<BoardIndex>>(indexFile()))
  return validated ?? { schemaVersion: 1, activeBoardId: DEFAULT_BOARD_ID, boardIds: [DEFAULT_BOARD_ID] }
}

async function saveIndex(index: BoardIndex): Promise<void> {
  await writeFileAtomic(indexFile(), JSON.stringify(index, null, 2))
}

function loadBoardStrict(id: string, fallbackTitle = '主画板'): MossBotBoard {
  const parsed = readJsonStrict<Partial<MossBotBoard>>(boardFile(id), 'E_BOARD_CORRUPT', `画板「${id}」`)
  if (parsed === null) return makeEmptyBoard(id, fallbackTitle)
  const cards = validCardItems(parsed.cards)
  if (parsed.schemaVersion !== 1 || parsed.id !== id || !cards) {
    throw codedError('E_BOARD_CORRUPT', `画板「${id}」结构无效或编号不匹配，已保留原文件`)
  }
  return {
    schemaVersion: 1,
    id: parsed.id,
    title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title : fallbackTitle,
    revision: typeof parsed.revision === 'number' && parsed.revision >= 1 ? parsed.revision : 1,
    cards,
    links: validLinkItems(parsed.links),
    createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date().toISOString(),
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
  }
}

function loadBoardSync(id: string, fallbackTitle = '主画板'): MossBotBoard {
  const parsed = readJsonSafe<Partial<MossBotBoard>>(boardFile(id))
  const cards = parsed ? validCardItems(parsed.cards) : null
  if (parsed && parsed.schemaVersion === 1 && parsed.id === id && cards) {
    return {
      schemaVersion: 1,
      id: parsed.id,
      title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title : fallbackTitle,
      revision: typeof parsed.revision === 'number' && parsed.revision >= 1 ? parsed.revision : 1,
      cards,
      links: validLinkItems(parsed.links),
      createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date().toISOString(),
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    }
  }
  return makeEmptyBoard(id, fallbackTitle)
}

async function saveBoard(board: MossBotBoard): Promise<MossBotBoard> {
  const next: MossBotBoard = { ...board, revision: board.revision + 1, updatedAt: new Date().toISOString() }
  await writeFileAtomic(boardFile(next.id), JSON.stringify(next, null, 2))
  return next
}

export interface BoardObstacle {
  x: number
  y: number
  w: number
  h: number
}

const BOARD_UNIT = 0.25
const CARD_HEADER = 28
const CARD_FOOTER = 44
const COLLISION_GAP = 24

function rectsClash(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
  gap = COLLISION_GAP,
): boolean {
  return ax < bx + bw + gap && ax + aw + gap > bx && ay < by + bh + gap && ay + ah + gap > by
}

function stickyObstacles(cards: readonly MossBotStickyCard[]): BoardObstacle[] {
  return cards.map((c) => ({
    x: c.x,
    y: c.y,
    w: c.expanded ? Math.max(c.w, 380) : c.w,
    h: c.expanded ? Math.max(c.h, 440) : c.h,
  }))
}

/** Read visible native canvas bounds for a project-scoped board so Bot stickies avoid native artwork. */
export function projectCanvasObstacles(boardId: string): BoardObstacle[] {
  if (!boardId.startsWith('proj-')) return []
  const projectId = boardId.slice(5)
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(projectId)) return []
  try {
    const project = getProject(projectId)
    if (!project) return []
    const layoutIds = new Set(project.canvases.filter((c) => c.kind === 'layout').map((c) => c.id))
    return project.canvases
      .filter((c) => !(c.kind === 'result' && !c.pinned && c.sourceCanvasId && layoutIds.has(c.sourceCanvasId)))
      .map((c) => ({
        x: c.x,
        y: c.y,
        w: Math.round(c.width * BOARD_UNIT),
        h: CARD_HEADER + Math.round(c.height * BOARD_UNIT) + CARD_FOOTER,
      }))
  } catch {
    return []
  }
}

/** Pick the first uncluttered grid slot on the infinite canvas for a new sticky card. */
export function nextStickySpot(
  cards: readonly MossBotStickyCard[],
  w: number,
  h: number,
  obstacles: readonly BoardObstacle[] = [],
): { x: number; y: number } {
  const all = [...stickyObstacles(cards), ...obstacles]
  const gap = 36
  const colW = 410
  const rowH = 260
  const cols = obstacles.length > 0 ? 4 : 3
  for (let row = 0; row < 200; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const x = 36 + col * (colW + gap)
      const y = 36 + row * (rowH + gap)
      if (!all.some((r) => rectsClash(x, y, w, h, r.x, r.y, r.w, r.h, 16))) return { x, y }
    }
  }
  const maxBottom = all.reduce((max, r) => Math.max(max, r.y + r.h), 0)
  return { x: 36, y: maxBottom + gap }
}

/** Nudge an explicit Bot-supplied coordinate to the nearest free spot when it collides with stickies or native cards. */
export function findFreeSpotNear(
  origin: { x: number; y: number },
  cards: readonly MossBotStickyCard[],
  w: number,
  h: number,
  obstacles: readonly BoardObstacle[] = [],
): { x: number; y: number } {
  const all = [...stickyObstacles(cards), ...obstacles]
  const ox = Math.max(0, Math.round(origin.x))
  const oy = Math.max(0, Math.round(origin.y))
  if (!all.some((r) => rectsClash(ox, oy, w, h, r.x, r.y, r.w, r.h))) return { x: ox, y: oy }
  const step = 60
  for (let ring = 1; ring <= 40; ring += 1) {
    const d = ring * step
    const candidates: Array<{ x: number; y: number }> = []
    for (let k = -ring; k <= ring; k += 1) {
      candidates.push({ x: ox + d, y: oy + k * step })
      candidates.push({ x: ox + k * step, y: oy + d })
      candidates.push({ x: ox - d, y: oy + k * step })
      candidates.push({ x: ox + k * step, y: oy - d })
    }
    for (const c of candidates) {
      if (c.x < 0 || c.y < 0) continue
      if (!all.some((r) => rectsClash(c.x, c.y, w, h, r.x, r.y, r.w, r.h))) return c
    }
  }
  return nextStickySpot(cards, w, h, obstacles)
}

export function listBoards(): { activeBoardId: string; boards: MossBotBoardSummary[]; board: MossBotBoard } {
  const index = readIndex()
  const loaded = index.boardIds.map((id) => loadBoardSync(id, id === DEFAULT_BOARD_ID ? '主画板' : '未命名画板'))
  const active = loaded.find((item) => item.id === index.activeBoardId) ?? loaded[0]!
  return {
    activeBoardId: active.id,
    boards: loaded.map((b) => ({ id: b.id, title: b.title, cardCount: b.cards.length, updatedAt: b.updatedAt })),
    board: active,
  }
}

export function createBoard(title: string): Promise<{ activeBoardId: string; boards: MossBotBoardSummary[]; board: MossBotBoard }> {
  return withBoardLock(async () => {
    const index = readIndexStrict()
    if (index.boardIds.length >= MAX_BOARDS) throw codedError('E_BOARD_LIMIT', `画板数量已达上限（${MAX_BOARDS}）`)
    const existing = new Set(index.boardIds.map((id) => id.toLowerCase()))
    const id = uniqueId('board', existing)
    const board = makeEmptyBoard(id, title.trim().slice(0, 120) || '新画板')
    await writeFileAtomic(boardFile(id), JSON.stringify(board, null, 2))
    index.boardIds.push(id)
    index.activeBoardId = id
    await saveIndex(index)
    return listBoards()
  })
}

async function writeExclusiveBoard(id: string, title: string): Promise<MossBotBoard> {
  const file = boardFile(id)
  const board = makeEmptyBoard(id, title)
  const handle = await open(file, 'wx')
  try {
    await handle.writeFile(JSON.stringify(board, null, 2), 'utf8')
  } catch (error) {
    await handle.close().catch(() => undefined)
    rmSync(file, { force: true })
    throw error
  }
  await handle.close()
  return board
}

/**
 * Exclusively create a new board JSON file with a collision-free ID (`open(..., 'wx')`),
 * unlinking any partial file on write failure and leaving global `activeBoardId` untouched.
 */
export function createExclusiveBoardFile(prefix: string, title: string): Promise<MossBotBoard> {
  return withBoardLock(async () => {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const id = `${prefix}-${randomUUID().slice(0, 8)}`
      try {
        return await writeExclusiveBoard(id, title)
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') continue
        throw error
      }
    }
    return writeExclusiveBoard(`${prefix}-${randomUUID().replace(/-/g, '')}`, title)
  })
}

export function deleteBoardFileIfExists(id: string): void {
  try {
    rmSync(boardFile(id), { force: true })
  } catch {
    // Best-effort cleanup of unpublished board files.
  }
}

/** Ensure a board JSON file exists on disk without changing global `activeBoardId` or `index.json`. */
export function ensureBoardFile(id: string, title = '主画板'): Promise<MossBotBoard> {
  return withBoardLock(async () => {
    const file = boardFile(id)
    if (existsSync(file)) return loadBoardStrict(id, title)
    const board = makeEmptyBoard(id, title)
    await writeFileAtomic(file, JSON.stringify(board, null, 2))
    return board
  })
}

export function selectBoard(
  boardId: string,
  autoCreateTitle?: string,
): Promise<{ activeBoardId: string; boards: MossBotBoardSummary[]; board: MossBotBoard }> {
  return withBoardLock(async () => {
    const file = boardFile(boardId)
    const index = readIndexStrict()
    if (!index.boardIds.includes(boardId)) {
      if (hasCaseInsensitiveId(index.boardIds, boardId)) {
        throw codedError('E_BOARD_ID', '存在仅大小写不同的同名画板编号')
      }
      if (!autoCreateTitle) throw codedError('E_BOARD_NOT_FOUND', '找不到这个画板')
      if (index.boardIds.length >= MAX_BOARDS) throw codedError('E_BOARD_LIMIT', `画板数量已达上限（${MAX_BOARDS}）`)
      if (existsSync(file)) {
        // Adopt an existing valid board file without overwriting user data; reject corrupt/mismatched files.
        loadBoardStrict(boardId, autoCreateTitle.trim().slice(0, 120) || '项目便利贴')
      } else {
        const board = makeEmptyBoard(boardId, autoCreateTitle.trim().slice(0, 120) || '项目便利贴')
        await writeFileAtomic(file, JSON.stringify(board, null, 2))
      }
      index.boardIds.push(boardId)
    }
    index.activeBoardId = boardId
    await saveIndex(index)
    return listBoards()
  })
}

export function deleteBoard(boardId: string): Promise<{ activeBoardId: string; boards: MossBotBoardSummary[]; board: MossBotBoard }> {
  return withBoardLock(async () => {
    const index = readIndexStrict()
    if (index.boardIds.length <= 1) throw codedError('E_BOARD_LAST', '至少保留一个画板')
    if (!index.boardIds.includes(boardId)) throw codedError('E_BOARD_NOT_FOUND', '找不到这个画板')
    index.boardIds = index.boardIds.filter((id) => id !== boardId)
    if (index.activeBoardId === boardId) index.activeBoardId = index.boardIds[0]!
    // Commit the updated index BEFORE removing the board file so a failed index write never loses data.
    await saveIndex(index)
    try {
      rmSync(boardFile(boardId), { force: true })
    } catch (error) {
      console.warn(`[moss-bot-board] failed to remove unindexed board file ${boardId}`, error)
    }
    return listBoards()
  })
}

export function upsertStickyCard(
  patch: Partial<MossBotStickyCard>,
  boardId?: string,
  options?: { onlyIfExists?: boolean; avoidCollisions?: boolean; source?: 'moss-bot' | 'external-agent' | 'assistant' | 'ipc' | 'system' },
): Promise<{ card: MossBotStickyCard | null; board: MossBotBoard; boards: MossBotBoardSummary[] }> {
  return withBoardLock(async () => {
    const index = readIndexStrict()
    if (boardId && !index.boardIds.includes(boardId)) throw codedError('E_BOARD_NOT_FOUND', '找不到这个画板')
    const targetId = boardId ?? index.activeBoardId
    const board = loadBoardStrict(targetId)
    const now = new Date().toISOString()
    const verifiedImagePath = patch.imagePath ? await agentPicturePath(patch.imagePath, options?.source ?? 'moss-bot') : undefined
    const existing = patch.id ? board.cards.find((item) => item.id === patch.id) : undefined

    if (!existing && options?.onlyIfExists) {
      return { card: null, board, boards: listBoards().boards }
    }

    let card: MossBotStickyCard
    if (existing) {
      const nextW = typeof patch.w === 'number' ? Math.round(patch.w) : existing.w
      const nextH = typeof patch.h === 'number' ? Math.round(patch.h) : existing.h
      const nextExpanded = typeof patch.expanded === 'boolean' ? patch.expanded : existing.expanded
      const footprintW = nextExpanded ? Math.max(nextW, 380) : nextW
      const footprintH = nextExpanded ? Math.max(nextH, 440) : nextH
      const footprintChanged =
        typeof patch.x === 'number' ||
        typeof patch.y === 'number' ||
        typeof patch.w === 'number' ||
        typeof patch.h === 'number' ||
        typeof patch.expanded === 'boolean'
      const movedSpot =
        options?.avoidCollisions && footprintChanged
          ? findFreeSpotNear(
              { x: typeof patch.x === 'number' ? patch.x : existing.x, y: typeof patch.y === 'number' ? patch.y : existing.y },
              board.cards.filter((item) => item.id !== existing.id),
              footprintW,
              footprintH,
              projectCanvasObstacles(targetId),
            )
          : null
      card = {
        ...existing,
        ...(patch.kind && VALID_KINDS.has(patch.kind) ? { kind: patch.kind } : {}),
        ...(patch.title !== undefined ? { title: patch.title.slice(0, 200) } : {}),
        ...(patch.summary !== undefined ? { summary: patch.summary.slice(0, 1000) } : {}),
        ...(patch.body !== undefined ? { body: patch.body.slice(0, 40_000) } : {}),
        ...(patch.tone && VALID_TONES.has(patch.tone) ? { tone: patch.tone } : {}),
        ...(movedSpot ? { x: movedSpot.x, y: movedSpot.y } : {}),
        ...(!movedSpot && typeof patch.x === 'number' ? { x: Math.round(patch.x) } : {}),
        ...(!movedSpot && typeof patch.y === 'number' ? { y: Math.round(patch.y) } : {}),
        ...(typeof patch.w === 'number' ? { w: nextW } : {}),
        ...(typeof patch.h === 'number' ? { h: nextH } : {}),
        ...(typeof patch.expanded === 'boolean' ? { expanded: patch.expanded } : {}),
        ...(typeof patch.pinned === 'boolean' ? { pinned: patch.pinned } : {}),
        ...(patch.imagePath !== undefined ? { imagePath: verifiedImagePath } : {}),
        ...(patch.studioProjectId !== undefined ? { studioProjectId: patch.studioProjectId || undefined } : {}),
        ...(patch.studioCanvasId !== undefined ? { studioCanvasId: patch.studioCanvasId || undefined } : {}),
        ...(patch.negativePrompt !== undefined ? { negativePrompt: patch.negativePrompt } : {}),
        ...(patch.sizeHint !== undefined ? { sizeHint: patch.sizeHint } : {}),
        ...(patch.checklist !== undefined ? { checklist: patch.checklist } : {}),
        ...(patch.badge !== undefined ? { badge: patch.badge.trim().slice(0, 40) || undefined } : {}),
        ...(patch.fields !== undefined ? { fields: patch.fields } : {}),
        ...(patch.templateId !== undefined ? { templateId: patch.templateId || undefined } : {}),
        ...(patch.threadId !== undefined ? { threadId: patch.threadId || undefined } : {}),
        ...(patch.taskStatus !== undefined ? { taskStatus: patch.taskStatus } : {}),
        updatedAt: now,
      }
      board.cards = board.cards.map((item) => (item.id === existing.id ? card : item))
    } else {
      const kind: MossBotStickyKind = patch.kind && VALID_KINDS.has(patch.kind) ? patch.kind : 'note'
      const size = DEFAULT_CARD_SIZE[kind]
      const w = typeof patch.w === 'number' ? Math.round(patch.w) : size.w
      const h = typeof patch.h === 'number' ? Math.round(patch.h) : size.h
      const expanded = patch.expanded === true
      const footprintW = expanded ? Math.max(w, 380) : w
      const footprintH = expanded ? Math.max(h, 440) : h
      const obstacles = projectCanvasObstacles(targetId)
      const spot =
        typeof patch.x === 'number' && typeof patch.y === 'number'
          ? options?.avoidCollisions
            ? findFreeSpotNear({ x: patch.x, y: patch.y }, board.cards, footprintW, footprintH, obstacles)
            : { x: Math.round(patch.x), y: Math.round(patch.y) }
          : nextStickySpot(board.cards, footprintW, footprintH, obstacles)
      const body = (patch.body ?? '').slice(0, 40_000)
      const fieldPreview = patch.fields
        ?.filter((f) => f.label.trim() && f.value.trim())
        .slice(0, 2)
        .map((f) => `${f.label}：${f.value.trim()}`)
        .join(' · ')
      const summary = (patch.summary ?? (fieldPreview || body.split(/\r?\n/)[0] || '')).slice(0, 240)
      const existingCardIds = new Set(board.cards.map((c) => c.id.toLowerCase()))
      card = {
        id: patch.id || uniqueId('sticky', existingCardIds),
        kind,
        title: (
          patch.title?.trim() ||
          (kind === 'prompt'
            ? '新画面配方'
            : kind === 'image'
              ? '参考图'
              : kind === 'checklist'
                ? '创作清单'
                : kind === 'custom'
                  ? patch.badge?.trim() || '自定义便利贴'
                  : '便利贴')
        ).slice(0, 200),
        summary,
        body,
        tone: patch.tone && VALID_TONES.has(patch.tone) ? patch.tone : kind === 'prompt' ? 'accent' : 'surface',
        x: spot.x,
        y: spot.y,
        w,
        h,
        expanded: patch.expanded === true,
        ...(patch.pinned ? { pinned: true } : {}),
        ...(verifiedImagePath ? { imagePath: verifiedImagePath } : {}),
        ...(patch.studioProjectId ? { studioProjectId: patch.studioProjectId } : {}),
        ...(patch.studioCanvasId ? { studioCanvasId: patch.studioCanvasId } : {}),
        ...(patch.negativePrompt ? { negativePrompt: patch.negativePrompt } : {}),
        ...(patch.sizeHint ? { sizeHint: patch.sizeHint } : {}),
        ...(patch.checklist ? { checklist: patch.checklist } : {}),
        ...(patch.badge?.trim() ? { badge: patch.badge.trim().slice(0, 40) } : {}),
        ...(patch.fields ? { fields: patch.fields } : {}),
        ...(patch.templateId ? { templateId: patch.templateId } : {}),
        ...(patch.threadId ? { threadId: patch.threadId } : {}),
        ...(patch.taskStatus ? { taskStatus: patch.taskStatus } : {}),
        createdAt: now,
        updatedAt: now,
      }
      board.cards = [...board.cards, card]
    }

    const saved = await saveBoard(board)
    if (!index.boardIds.includes(saved.id)) {
      index.boardIds.push(saved.id)
      await saveIndex(index)
    }
    const overview = listBoards()
    return { card, board: saved, boards: overview.boards }
  })
}

export function deleteStickyCard(cardId: string, boardId?: string): Promise<{ board: MossBotBoard; boards: MossBotBoardSummary[] }> {
  return withBoardLock(async () => {
    const index = readIndexStrict()
    if (boardId && !index.boardIds.includes(boardId)) throw codedError('E_BOARD_NOT_FOUND', '找不到这个画板')
    const targetId = boardId ?? index.activeBoardId
    const board = loadBoardStrict(targetId)
    board.cards = board.cards.filter((item) => item.id !== cardId)
    board.links = board.links.filter((link) => link.fromId !== cardId && link.toId !== cardId)
    const saved = await saveBoard(board)
    return { board: saved, boards: listBoards().boards }
  })
}

export function toggleStickyLink(
  fromId: string,
  toId: string,
  label?: string,
  boardId?: string,
): Promise<{ connected: boolean; board: MossBotBoard; boards: MossBotBoardSummary[] }> {
  return withBoardLock(async () => {
    if (fromId === toId) throw codedError('E_BOARD_LINK', '不能把便利贴连到自己')
    const index = readIndexStrict()
    if (boardId && !index.boardIds.includes(boardId)) throw codedError('E_BOARD_NOT_FOUND', '找不到这个画板')
    const targetId = boardId ?? index.activeBoardId
    const board = loadBoardStrict(targetId)
    const existing = board.links.find((l) => (l.fromId === fromId && l.toId === toId) || (l.fromId === toId && l.toId === fromId))
    let connected: boolean
    if (existing) {
      board.links = board.links.filter((l) => l.id !== existing.id)
      connected = false
    } else {
      // Allow sticky<->sticky links as well as sticky<->native Studio canvas links.
      // At least one endpoint must be a sticky card on this board, and the peer must be a valid id.
      const hasFrom = board.cards.some((c) => c.id === fromId)
      const hasTo = board.cards.some((c) => c.id === toId)
      const idOk = (id: string): boolean => /^[a-zA-Z0-9_-]{1,120}$/.test(id)
      if ((!hasFrom && !hasTo) || !idOk(fromId) || !idOk(toId)) {
        throw codedError('E_BOARD_LINK', '找不到要连接的便利贴或画面卡片')
      }
      const existingLinkIds = new Set(board.links.map((l) => l.id.toLowerCase()))
      board.links = [...board.links, { id: uniqueId('link', existingLinkIds), fromId, toId, ...(label ? { label } : {}) }]
      connected = true
    }
    const saved = await saveBoard(board)
    return { connected, board: saved, boards: listBoards().boards }
  })
}

/** Copy a verified raster image into `<dataRoot>/moss-bot/assets/` from a single bounded snapshot (no TOCTOU reopen). */
export async function importMossBotImage(sourcePath: string): Promise<{ path: string; name: string; width?: number; height?: number }> {
  if (isNetworkPath(sourcePath) || (await pathLinksToNetwork(sourcePath))) {
    throw codedError('E_AGENT_PATH', '不能导入网络位置上的图片')
  }
  const real = await realpath(sourcePath).catch(() => null)
  if (!real || isNetworkPath(real)) throw codedError('E_AGENT_PATH', '找不到这张图片')
  const ext = extname(real).toLowerCase()
  if (!ALLOWED_IMAGE_EXT.has(ext)) throw codedError('E_AGENT_PATH', '只支持 PNG、JPEG 或 WebP 图片')
  const info = await stat(real)
  if (!info.isFile() || info.size <= 0 || info.size > MAX_IMPORT_BYTES) {
    throw codedError('E_AGENT_PATH', '图片文件无效或超过 40 MB 上限')
  }
  const bytes = await readFile(real)
  if (bytes.byteLength <= 0 || bytes.byteLength > MAX_IMPORT_BYTES) {
    throw codedError('E_AGENT_PATH', '图片文件无效或超过 40 MB 上限')
  }
  // Scan the full bounded snapshot so JPEGs with large APP/EXIF segments past 64 KB still resolve cleanly.
  const header = readImageHeader(bytes)
  if (!header || header.width <= 0 || header.height <= 0 || header.width > MAX_IMAGE_DIM || header.height > MAX_IMAGE_DIM) {
    throw codedError('E_AGENT_PATH', '文件内容不是有效的图片或尺寸超出限制')
  }
  const dir = paths.mossBotAssets()
  mkdirSync(dir, { recursive: true })
  const dest = join(dir, `${randomUUID()}${ext}`)
  const realDir = await realpath(dir)
  if (!dest.startsWith(dir) || !realDir) throw codedError('E_AGENT_PATH', '目标资源目录无效')
  await writeFile(dest, bytes)
  const name = real.split(/[\\/]/).pop() ?? `image${ext}`
  return { path: dest, name, width: header.width, height: header.height }
}
