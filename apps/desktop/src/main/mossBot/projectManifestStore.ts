import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type { MossBotProjectBoardEntry, MossBotProjectManifest, MossBotProjectToolPackHistoryEntry } from '@shared/mossBot'
import {
  ALL_TOOL_PACK_IDS,
  TOOL_PACK_PRESETS,
  inferToolPackPreset,
  normalizeToolPacks,
  resolveEffectiveToolPacks,
  type MossBotToolPackId,
  type MossBotToolPackPreset,
} from '@shared/mossBotToolPacks'
import { writeFileAtomic } from '../lib/atomicWrite'
import { codedError } from '../lib/codedError'
import { paths } from '../lib/paths'
import { tryParseProjectIdFromBoardId, validateMemoryProjectId } from './memoryStore'

const MAX_HISTORY = 20
const MAX_BOARDS_PER_PROJECT = 50
const VALID_PACK_SET = new Set<string>(ALL_TOOL_PACK_IDS)
const BOARD_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/
const SHEET_BOARD_ID_RE = /^pb-[a-zA-Z0-9_-]{1,77}$/
const PROJECT_ID_RE = /^[A-Za-z0-9_-]{1,75}$/

/** Serializes manifest writes so concurrent updates never race on atomicWrite temp files. */
let manifestWriteChain: Promise<void> = Promise.resolve()

function withManifestLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = manifestWriteChain.then(fn, fn)
  manifestWriteChain = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

function assertValidManifestProjectId(projectId: string): string {
  const safe = validateMemoryProjectId(projectId)
  if (!PROJECT_ID_RE.test(safe)) {
    throw codedError('E_PROJECT_ID', '项目编号长度不能超过 75 个字符')
  }
  return safe
}

function deterministicSessionUuid(projectId: string): string {
  const hex = createHash('sha256').update(`moss-bot-session:${projectId}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export function projectThreadIdFor(projectId: string): string {
  const safe = assertValidManifestProjectId(projectId)
  return `thp-${createHash('sha256').update(safe).digest('hex').slice(0, 12)}`
}

export function projectPrimaryBoardIdFor(projectId: string): string {
  const safe = assertValidManifestProjectId(projectId)
  return `proj-${safe}`
}

function projectDir(projectId: string): string {
  const safe = assertValidManifestProjectId(projectId)
  const dir = join(paths.mossBotProjects(), safe)
  mkdirSync(dir, { recursive: true })
  return dir
}

function manifestFile(projectId: string): string {
  const safe = assertValidManifestProjectId(projectId)
  return join(paths.mossBotProjects(), safe, 'manifest.json')
}

function quarantineCorrupt(file: string): void {
  try {
    renameSync(file, `${file}.broken-${Date.now()}`)
  } catch (error) {
    console.warn('[moss-bot-project] failed to quarantine damaged manifest', error)
  }
}

function makeDefaultManifest(
  projectId: string,
  title = '主画板',
  packs?: readonly MossBotToolPackId[],
  preset?: MossBotToolPackPreset,
): MossBotProjectManifest {
  const safe = assertValidManifestProjectId(projectId)
  const resolvedPacks = packs
    ? normalizeToolPacks(packs)
    : preset && preset !== 'custom'
      ? normalizeToolPacks(TOOL_PACK_PRESETS[preset].packs)
      : [...ALL_TOOL_PACK_IDS]
  const resolvedPreset = preset && preset !== 'custom' ? preset : inferToolPackPreset(resolvedPacks)
  const primaryBoardId = projectPrimaryBoardIdFor(safe)
  const now = new Date().toISOString()
  return {
    schemaVersion: 1,
    projectId: safe,
    status: 'active',
    createdAt: now,
    updatedAt: now,
    toolPacks: {
      preset: resolvedPreset,
      locked: resolvedPacks,
      pending: { add: [], remove: [] },
      revision: 1,
      boundRevision: 1,
      history: [],
    },
    boards: [{ id: primaryBoardId, title: title.trim() || '主画板', kind: 'primary', createdAt: now }],
    primaryBoardId,
    activeBoardId: primaryBoardId,
    session: {
      threadId: projectThreadIdFor(safe),
      ompSessionId: deterministicSessionUuid(safe),
    },
    memory: {
      l2: `memory/projects/${safe}`,
    },
  }
}

function isValidHistoryEntry(value: unknown): value is MossBotProjectToolPackHistoryEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const h = value as Record<string, unknown>
  return typeof h.rev === 'number' && Number.isFinite(h.rev) && typeof h.at === 'string' && Array.isArray(h.add) && Array.isArray(h.remove)
}

function sanitizeManifest(raw: Partial<MossBotProjectManifest>, projectId: string): MossBotProjectManifest | null {
  if (!raw || raw.schemaVersion !== 1 || raw.projectId !== projectId) return null
  if (!raw.toolPacks || !Array.isArray(raw.toolPacks.locked)) return null
  const expectedPrimary = projectPrimaryBoardIdFor(projectId)
  if (
    raw.primaryBoardId !== undefined &&
    (typeof raw.primaryBoardId !== 'string' || !BOARD_ID_RE.test(raw.primaryBoardId) || raw.primaryBoardId !== expectedPrimary)
  ) {
    return null
  }
  const primaryBoardId = expectedPrimary
  const locked = normalizeToolPacks(raw.toolPacks.locked.filter((id): id is MossBotToolPackId => VALID_PACK_SET.has(String(id))))
  const pendingAdd = Array.isArray(raw.toolPacks.pending?.add)
    ? raw.toolPacks.pending.add.filter((id): id is MossBotToolPackId => VALID_PACK_SET.has(String(id)) && id !== 'core')
    : []
  const pendingRemove = Array.isArray(raw.toolPacks.pending?.remove)
    ? raw.toolPacks.pending.remove.filter((id): id is MossBotToolPackId => VALID_PACK_SET.has(String(id)) && id !== 'core')
    : []
  const rawBoards = Array.isArray(raw.boards) ? raw.boards : []
  const seenBoardIds = new Set<string>()
  const boards: MossBotProjectBoardEntry[] = []
  for (const b of rawBoards) {
    if (!b || typeof b !== 'object' || typeof b.id !== 'string' || typeof b.title !== 'string' || typeof b.createdAt !== 'string') {
      return null
    }
    if (seenBoardIds.has(b.id)) return null
    if (b.kind === 'primary') {
      if (b.id !== expectedPrimary) return null
    } else if (b.kind === 'sheet') {
      if (!SHEET_BOARD_ID_RE.test(b.id)) return null
    } else {
      return null
    }
    seenBoardIds.add(b.id)
    boards.push({ id: b.id, title: b.title, kind: b.kind, createdAt: b.createdAt })
  }
  const now = new Date().toISOString()
  if (!boards.some((b) => b.id === primaryBoardId)) {
    boards.unshift({
      id: primaryBoardId,
      title: '主画板',
      kind: 'primary',
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now,
    })
  }
  const activeBoardId =
    typeof raw.activeBoardId === 'string' && boards.some((b) => b.id === raw.activeBoardId) ? raw.activeBoardId : primaryBoardId
  const effective = resolveEffectiveToolPacks({ locked, pendingAdd, pendingRemove })
  const history = Array.isArray(raw.toolPacks.history) ? raw.toolPacks.history.filter(isValidHistoryEntry).slice(-MAX_HISTORY) : []
  return {
    schemaVersion: 1,
    projectId,
    status: raw.status === 'orphaned' ? 'orphaned' : 'active',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : now,
    toolPacks: {
      preset: inferToolPackPreset(effective),
      locked,
      pending: { add: pendingAdd, remove: pendingRemove },
      revision: typeof raw.toolPacks.revision === 'number' && raw.toolPacks.revision >= 1 ? raw.toolPacks.revision : 1,
      boundRevision: typeof raw.toolPacks.boundRevision === 'number' && raw.toolPacks.boundRevision >= 1 ? raw.toolPacks.boundRevision : 1,
      history,
    },
    boards,
    primaryBoardId,
    activeBoardId,
    session: {
      threadId: projectThreadIdFor(projectId),
      ompSessionId:
        typeof raw.session?.ompSessionId === 'string' && raw.session.ompSessionId
          ? raw.session.ompSessionId
          : deterministicSessionUuid(projectId),
      ...(typeof raw.session?.headHash === 'string' ? { headHash: raw.session.headHash } : {}),
      ...(typeof raw.session?.lastFoldAt === 'string' ? { lastFoldAt: raw.session.lastFoldAt } : {}),
    },
    memory: { l2: `memory/projects/${projectId}` },
  }
}

function readManifestSync(projectId: string, strict = true): MossBotProjectManifest | null {
  const safe = assertValidManifestProjectId(projectId)
  const file = manifestFile(safe)
  let rawText: string
  try {
    rawText = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null
    throw codedError('E_PROJECT_MANIFEST_READ', '读取项目清单失败，已保留原文件')
  }
  try {
    const parsed = JSON.parse(rawText) as Partial<MossBotProjectManifest>
    const clean = sanitizeManifest(parsed, safe)
    if (clean) return clean
    if (strict) throw codedError('E_PROJECT_MANIFEST_CORRUPT', '项目清单结构无效，已保留原文件')
    quarantineCorrupt(file)
    return null
  } catch (error) {
    if ((error as { code?: string })?.code === 'E_PROJECT_MANIFEST_CORRUPT') throw error
    if (strict) throw codedError('E_PROJECT_MANIFEST_CORRUPT', '项目清单已损坏，已保留原文件')
    quarantineCorrupt(file)
    return null
  }
}

async function saveManifest(manifest: MossBotProjectManifest): Promise<MossBotProjectManifest> {
  const next: MossBotProjectManifest = { ...manifest, updatedAt: new Date().toISOString() }
  projectDir(next.projectId)
  await writeFileAtomic(manifestFile(next.projectId), JSON.stringify(next, null, 2))
  return next
}

/**
 * Lazy-migrated read: returns persisted manifest or synthesizes a `full`-preset default ONLY on ENOENT.
 * Fails closed (`E_PROJECT_MANIFEST_CORRUPT` / `E_PROJECT_MANIFEST_READ`) for damaged existing manifests.
 */
export function getProjectManifest(projectId: string, fallbackTitle = '主画板'): MossBotProjectManifest {
  const safe = assertValidManifestProjectId(projectId)
  return readManifestSync(safe, true) ?? makeDefaultManifest(safe, fallbackTitle)
}

export function listPersistedProjectManifests(): MossBotProjectManifest[] {
  const root = paths.mossBotProjects()
  if (!existsSync(root)) return []
  const out: MossBotProjectManifest[] = []
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      try {
        const m = readManifestSync(entry.name, true)
        if (m) out.push(m)
      } catch {
        // Skip invalid/corrupt manifest directories during global inventory.
      }
    }
  } catch {
    return []
  }
  return out
}

export function assertCanAddProjectBoard(projectId: string, fallbackTitle = '主画板'): MossBotProjectManifest {
  const safe = assertValidManifestProjectId(projectId)
  const current = readManifestSync(safe, true) ?? makeDefaultManifest(safe, fallbackTitle)
  if (current.boards.length >= MAX_BOARDS_PER_PROJECT) {
    throw codedError('E_PROJECT_BOARD_LIMIT', `单个项目最多保留 ${MAX_BOARDS_PER_PROJECT} 张便利贴画板`)
  }
  return current
}

/** Reverse-lookup owning Studio project ID from persisted manifests, falling back to legacy `proj-` board prefix. */
export function resolveProjectIdForBoard(boardId?: string | null): string | undefined {
  if (!boardId) return undefined
  for (const manifest of listPersistedProjectManifests()) {
    if (manifest.boards.some((b) => b.id === boardId)) return manifest.projectId
  }
  return tryParseProjectIdFromBoardId(boardId)
}

export function initProjectManifest(
  projectId: string,
  options: { title?: string; preset?: MossBotToolPackPreset; packs?: readonly MossBotToolPackId[] } = {},
): Promise<MossBotProjectManifest> {
  return withManifestLock(async () => {
    const safe = validateMemoryProjectId(projectId)
    const existing = readManifestSync(safe, true)
    if (existing) return existing
    const fresh = makeDefaultManifest(safe, options.title || '主画板', options.packs, options.preset)
    return saveManifest(fresh)
  })
}

export function setProjectToolPacks(
  projectId: string,
  options: { packs?: readonly MossBotToolPackId[]; preset?: MossBotToolPackPreset; title?: string },
): Promise<{ manifest: MossBotProjectManifest; deltaText: string }> {
  return withManifestLock(async () => {
    const safe = assertValidManifestProjectId(projectId)
    const hasExplicitPacks = options.packs !== undefined
    const hasConcretePreset = options.preset !== undefined && options.preset !== 'custom'
    if (!hasExplicitPacks && !hasConcretePreset) {
      throw codedError('E_INVALID_TOOL_PACKS', '需要指定具体的工具集预设或模块列表')
    }
    const current = readManifestSync(safe, true) ?? makeDefaultManifest(safe, options.title || '主画板')
    const rawTarget = hasExplicitPacks
      ? options.packs!
      : TOOL_PACK_PRESETS[options.preset! as Exclude<MossBotToolPackPreset, 'custom'>].packs
    const target = normalizeToolPacks(rawTarget)
    const lockedSet = new Set<MossBotToolPackId>(normalizeToolPacks(current.toolPacks.locked))
    const targetSet = new Set<MossBotToolPackId>(target)
    const add = target.filter((id) => id !== 'core' && !lockedSet.has(id))
    const remove = [...lockedSet].filter((id) => id !== 'core' && !targetSet.has(id))
    const nextRev = current.toolPacks.revision + 1
    const historyEntry = { rev: nextRev, at: new Date().toISOString(), add, remove, folded: add.length === 0 && remove.length === 0 }
    const next: MossBotProjectManifest = {
      ...current,
      toolPacks: {
        preset: inferToolPackPreset(target),
        locked: current.toolPacks.locked,
        pending: { add, remove },
        revision: nextRev,
        boundRevision: current.toolPacks.boundRevision,
        history: [...current.toolPacks.history, historyEntry].slice(-MAX_HISTORY),
      },
    }
    const saved = await saveManifest(next)
    const deltaLines = [
      `工具集版本：r${saved.toolPacks.revision}（前缀已固化 r${saved.toolPacks.boundRevision}）`,
      `当前生效：${target.join(', ')}`,
      ...(add.length ? [`热挂载（请通过 moss_pack_describe / moss_pack_invoke 调用）：${add.join(', ')}`] : []),
      ...(remove.length ? [`已停用（调用将返回 E_PACK_DISABLED）：${remove.join(', ')}`] : []),
    ]
    return { manifest: saved, deltaText: deltaLines.join('\n') }
  })
}

export function foldProjectToolPacks(projectId: string, opts: { headHash?: string } = {}): Promise<MossBotProjectManifest> {
  return withManifestLock(async () => {
    const safe = validateMemoryProjectId(projectId)
    const current = readManifestSync(safe, true) ?? makeDefaultManifest(safe)
    const effective = resolveEffectiveToolPacks({
      locked: current.toolPacks.locked,
      pendingAdd: current.toolPacks.pending.add,
      pendingRemove: current.toolPacks.pending.remove,
    })
    const now = new Date().toISOString()
    const next: MossBotProjectManifest = {
      ...current,
      toolPacks: {
        preset: inferToolPackPreset(effective),
        locked: effective,
        pending: { add: [], remove: [] },
        revision: current.toolPacks.revision,
        boundRevision: current.toolPacks.revision,
        history: current.toolPacks.history.map((h) => (h.rev <= current.toolPacks.revision ? { ...h, folded: true } : h)),
      },
      session: {
        ...current.session,
        lastFoldAt: now,
        ...(opts.headHash ? { headHash: opts.headHash } : {}),
      },
    }
    return saveManifest(next)
  })
}

export function addProjectBoard(
  projectId: string,
  title: string,
  fallbackProjectTitle = '主画板',
  explicitBoardId?: string,
): Promise<{ manifest: MossBotProjectManifest; board: MossBotProjectBoardEntry }> {
  return withManifestLock(async () => {
    const safe = validateMemoryProjectId(projectId)
    const current = readManifestSync(safe, true) ?? makeDefaultManifest(safe, fallbackProjectTitle)
    if (current.boards.length >= MAX_BOARDS_PER_PROJECT) {
      throw codedError('E_PROJECT_BOARD_LIMIT', `单个项目最多保留 ${MAX_BOARDS_PER_PROJECT} 张便利贴画板`)
    }
    const cleanTitle = title.trim().slice(0, 60) || `画板 ${current.boards.length + 1}`
    const boardId = explicitBoardId && /^[a-zA-Z0-9_-]{1,80}$/.test(explicitBoardId) ? explicitBoardId : `pb-${randomUUID().slice(0, 8)}`
    const board: MossBotProjectBoardEntry = {
      id: boardId,
      title: cleanTitle,
      kind: 'sheet',
      createdAt: new Date().toISOString(),
    }
    const saved = await saveManifest({
      ...current,
      boards: [...current.boards, board],
      activeBoardId: board.id,
    })
    return { manifest: saved, board }
  })
}

export function selectProjectBoard(projectId: string, boardId: string): Promise<MossBotProjectManifest> {
  return withManifestLock(async () => {
    const safe = validateMemoryProjectId(projectId)
    const current = readManifestSync(safe, true) ?? makeDefaultManifest(safe)
    if (!current.boards.some((b) => b.id === boardId)) {
      throw codedError('E_PROJECT_BOARD_NOT_FOUND', '该画板不属于当前项目')
    }
    if (current.activeBoardId === boardId) return current
    return saveManifest({ ...current, activeBoardId: boardId })
  })
}

/** Mark deleted Studio projects as `orphaned` without deleting any Bot manifests, boards, or L2 memory. */
export function markOrphanedProjects(existingStudioProjectIds: ReadonlySet<string>): Promise<number> {
  return withManifestLock(async () => {
    let changed = 0
    for (const manifest of listPersistedProjectManifests()) {
      const nextStatus = existingStudioProjectIds.has(manifest.projectId) ? 'active' : 'orphaned'
      if (manifest.status !== nextStatus) {
        await saveManifest({ ...manifest, status: nextStatus })
        changed += 1
      }
    }
    return changed
  })
}

/** Build tail `<tool_pack_delta>` summary when a project manifest has pending hot-mount or disabled packs. */
export function buildProjectToolPackDelta(manifest: MossBotProjectManifest): { sig: string; text: string } | null {
  const { add, remove } = manifest.toolPacks.pending
  if (!add.length && !remove.length) return null
  const effective = resolveEffectiveToolPacks({
    locked: manifest.toolPacks.locked,
    pendingAdd: add,
    pendingRemove: remove,
  })
  const lines = [
    `工具集版本：r${manifest.toolPacks.revision}（前缀固化 r${manifest.toolPacks.boundRevision}）`,
    `当前生效：${effective.join(', ')}`,
    ...(add.length ? [`热挂载新增（请通过 moss_pack_describe / moss_pack_invoke 调用）：${add.join(', ')}`] : []),
    ...(add.includes('compute')
      ? ['提示：原生运维工具（moss_bot_remote_* / moss_bot_studio_settings_update）需点击「立即应用（重建缓存）」固化后可用。']
      : []),
    ...(remove.length ? [`已停用（调用将返回 E_PACK_DISABLED）：${remove.join(', ')}`] : []),
  ]
  return {
    sig: `r${manifest.toolPacks.revision}:+${add.join(',')}:-${remove.join(',')}`,
    text: lines.join('\n'),
  }
}
