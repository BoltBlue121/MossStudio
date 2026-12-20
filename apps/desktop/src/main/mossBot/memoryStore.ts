import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { MossBotMemoryOverview, MossBotMemoryTopic } from '@shared/mossBot'
import { writeFileAtomic } from '../lib/atomicWrite'
import { codedError } from '../lib/codedError'
import { paths } from '../lib/paths'

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,79}$/

/** Serializes memory writes so concurrent turns never race on atomicWrite temp files. */
let memoryWriteChain: Promise<void> = Promise.resolve()

function withMemoryLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = memoryWriteChain.then(fn, fn)
  memoryWriteChain = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

function memoryDir(): string {
  const dir = paths.mossBotMemory()
  mkdirSync(dir, { recursive: true })
  return dir
}

function topicsDir(): string {
  const dir = join(memoryDir(), 'topics')
  mkdirSync(dir, { recursive: true })
  return dir
}

function profileFile(): string {
  return join(memoryDir(), 'profile.md')
}

function validateExplicitSlug(input: string): string {
  const clean = input.trim().toLowerCase()
  if (!SLUG_RE.test(clean)) throw codedError('E_MEMORY_SLUG', '记忆主题标识无效')
  return clean
}

/** Collision-resistant slug for a new topic: keeps ASCII readability while hashing the full title. */
function generateTopicSlug(title: string): string {
  const hash = createHash('sha256').update(title.trim().toLowerCase()).digest('hex').slice(0, 8)
  const prefix = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  const base = prefix && /^[a-z0-9]/.test(prefix) ? `${prefix}-${hash}` : `topic-${hash}`
  return base.slice(0, 79)
}

function topicFile(slug: string): string {
  if (!SLUG_RE.test(slug)) throw codedError('E_MEMORY_SLUG', '记忆主题标识无效')
  return join(topicsDir(), `${slug}.json`)
}

export function getMemoryOverview(): MossBotMemoryOverview {
  const profile = existsSync(profileFile()) ? readFileSync(profileFile(), 'utf8') : ''
  const dir = topicsDir()
  const topics: MossBotMemoryTopic[] = []
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue
    const file = join(dir, name)
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<MossBotMemoryTopic>
      if (typeof parsed.slug === 'string' && typeof parsed.title === 'string' && typeof parsed.content === 'string') {
        topics.push({
          slug: parsed.slug,
          title: parsed.title,
          content: parsed.content,
          updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
        })
      }
    } catch {
      try {
        renameSync(file, `${file}.broken-${Date.now()}`)
      } catch {
        // ignore if locked
      }
    }
  }
  topics.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return { profile, topics }
}

export function saveMemoryProfile(profile: string): Promise<MossBotMemoryOverview> {
  return withMemoryLock(async () => {
    memoryDir()
    await writeFileAtomic(profileFile(), profile.slice(0, 20_000))
    return getMemoryOverview()
  })
}

/**
 * Append a model-learned note without erasing user-authored profile lines,
 * preventing prompt injection from silently wiping personal preferences.
 */
export function appendMemoryProfileNote(note: string): Promise<MossBotMemoryOverview> {
  return withMemoryLock(async () => {
    memoryDir()
    const clean = note.trim().slice(0, 1200)
    if (!clean) return getMemoryOverview()
    const existing = existsSync(profileFile()) ? readFileSync(profileFile(), 'utf8').trim() : ''
    if (existing.includes(clean)) return getMemoryOverview()
    const next = existing ? `${existing}\n- ${clean}` : `- ${clean}`
    await writeFileAtomic(profileFile(), next.slice(0, 20_000))
    return getMemoryOverview()
  })
}

export function saveMemoryTopic(input: { slug?: string; title: string; content: string }): Promise<{
  topic: MossBotMemoryTopic
  overview: MossBotMemoryOverview
}> {
  return withMemoryLock(async () => {
    const title = input.title.trim().slice(0, 120)
    if (!title) throw codedError('E_MEMORY_TITLE', '记忆主题标题不能为空')
    const slug = input.slug ? validateExplicitSlug(input.slug) : generateTopicSlug(title)
    const topic: MossBotMemoryTopic = {
      slug,
      title,
      content: input.content.slice(0, 40_000),
      updatedAt: new Date().toISOString(),
    }
    await writeFileAtomic(topicFile(slug), JSON.stringify(topic, null, 2))
    return { topic, overview: getMemoryOverview() }
  })
}

export function forgetMemoryTopic(slug: string): Promise<MossBotMemoryOverview> {
  return withMemoryLock(async () => {
    const safe = validateExplicitSlug(slug)
    rmSync(topicFile(safe), { force: true })
    return getMemoryOverview()
  })
}

export function recallMemory(query: string, limit = 6): Array<{ source: string; title: string; excerpt: string }> {
  const overview = getMemoryOverview()
  const terms = query
    .trim()
    .toLowerCase()
    .split(/[\s,，、。;；]+/)
    .filter((t) => t.length > 0)
  const candidates: Array<{ source: string; title: string; content: string }> = []
  if (overview.profile.trim()) {
    candidates.push({ source: 'profile', title: '个人创作档案与偏好', content: overview.profile })
  }
  for (const topic of overview.topics) {
    candidates.push({ source: `topic:${topic.slug}`, title: topic.title, content: topic.content })
  }
  if (!terms.length) {
    return candidates.slice(0, limit).map((c) => ({ source: c.source, title: c.title, excerpt: c.content.slice(0, 400) }))
  }
  return candidates
    .map((item) => {
      const hay = `${item.title}\n${item.content}`.toLowerCase()
      const score = terms.reduce((sum, term) => sum + (hay.includes(term) ? (item.title.toLowerCase().includes(term) ? 3 : 1) : 0), 0)
      return { item, score }
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ item }) => ({ source: item.source, title: item.title, excerpt: item.content.slice(0, 500) }))
}

export function formatMemoryDigest(): string {
  const overview = getMemoryOverview()
  const parts: string[] = []
  if (overview.profile.trim()) parts.push(`【个人创作偏好】\n${overview.profile.trim().slice(0, 1200)}`)
  if (overview.topics.length) {
    const names = overview.topics
      .slice(0, 12)
      .map((t) => `- ${t.title} (${t.slug})`)
      .join('\n')
    parts.push(`【已记录主题记忆（需要细节时调用 moss_bot_memory_recall）】\n${names}`)
  }
  return parts.join('\n\n')
}
