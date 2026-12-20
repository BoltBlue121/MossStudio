import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { MOSS_LAYOUT_DESIGN_SKILL_MD, MOSS_PROMPTCRAFT_SKILL_MD } from '@shared/capabilities'
import type { MossBotSkill, MossBotSkillSource } from '@shared/mossBot'
import type { MainCapabilityDispatcher } from '../capabilities/dispatcher'
import { writeFileAtomic } from '../lib/atomicWrite'
import { codedError } from '../lib/codedError'
import { paths } from '../lib/paths'
import { getMemoryOverview } from './memoryStore'
import { pushMossBotEvent } from './stateStore'

const MAX_CUSTOM_SKILLS = 40
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const PROVENANCE_RE = /^(?:profile|topic:[a-z0-9][a-z0-9_-]{0,79}|lesson:les-[a-z0-9-]{1,32})$/

const BOARD_CRAFT_SKILL_MD = `# Moss Bot 无限便利贴画板与自定义卡片编排

1. **按信息形态选卡片类型**：
   - 自由想法/背景设定 → \`note\`
   - 完整出图提示词/负向/画幅 → \`prompt\`（把关键摘要放 \`summary\`，完整描述放 \`body\`）
   - 参考图与成品图 → \`image\`
   - 分步待办与检查项 → \`checklist\`
   - 角色设定、分镜镜头、审片记录、色板或用户自定义结构 → \`custom\`（设置清晰短标签 \`badge\` 与结构化 \`fields\`）
2. **先看模板、善用复用**：创建结构化卡片前先用 \`moss_bot_template_list\` 查看内置或用户已保存模板；如果用户反复使用某种卡片结构，可用 \`moss_bot_template_save\` 沉淀为可复用模板。
3. **用连线表达创作流**：用 \`moss_bot_sticky_link\` 把「参考图 / 角色卡 → 画面配方 → 审片卡」串起来，连线标签保持 2-6 个字。
4. **卡片保持可读**：折叠态只展示摘要或前 4 个字段，长内容放在 \`body\` 或多行 \`fields\` 供用户点开展开编辑。`

const REVIEW_LOOP_SKILL_MD = `# Moss Bot 出图评审与多轮精修闭环

1. **先读后改**：修改创作页之前先调用 \`studio__board__read_context\`（必要时配 \`models__catalog__installed\` 或 \`remote__hosts__loras_list\`）确认当前画布、模型、LoRA 触发词和运行位置。
2. **生图前必诊断**：写完提示词或区域盒子后先运行 \`studio__board__diagnose\`，清空报错再调用 \`studio__runs__generate\`。
3. **视觉审片闭环**：生成完成后可用 \`library__assets__list\` / \`library__assets__read_image\` 检查成图效果，把观察、缺陷和下轮修改方案写入 \`system__reviews__record\`，并在右侧画板贴一张「审片」自定义便利贴方便用户对照迭代。
4. **定种微调原则**：固定种子迭代时保留未出错的全局描述与区域，只修改有缺陷的局部区域或关键词。`

interface BuiltinSkillSpec {
  slug: string
  name: string
  description: string
  source: Exclude<MossBotSkillSource, 'custom'>
  content: string | ((dispatcher?: MainCapabilityDispatcher | null) => string)
}

const BUILTIN_SKILLS: readonly BuiltinSkillSpec[] = [
  {
    slug: 'moss-promptcraft',
    name: 'MOSS 提示词工艺',
    description: '标准描述模式下的宏观到微观提示词写法、可见光学/笔触细节与 LoRA 触发词规范',
    source: 'moss-studio',
    content: MOSS_PROMPTCRAFT_SKILL_MD,
  },
  {
    slug: 'moss-layout-design',
    name: 'MOSS 空间构图与区域版式',
    description: '多主体站位、海报排版、漫画气泡与 normalized 0..1 区域盒子的空间构图规范',
    source: 'moss-studio',
    content: MOSS_LAYOUT_DESIGN_SKILL_MD,
  },
  {
    slug: 'moss-studio-tools',
    name: 'MossStudio 全能力使用手册',
    description: '实时同步当前已启用 MossStudio 全部工具包的官方调用规则、参数约束与注意事项',
    source: 'moss-studio',
    content: (dispatcher) =>
      dispatcher
        ? dispatcher.skill({ profile: 'atomic', source: 'moss-bot', excludePacks: ['studio.ask'] }).markdown
        : '通过 MossStudio 全部已启用能力操作创作画板、作品库、模型库、漫画、远程主机、看图拆区域与训练。',
  },
  {
    slug: 'moss-bot-board-craft',
    name: '无限便利贴画板与自定义卡片编排',
    description: '把灵感、角色卡、分镜、配方与审片结论整理为结构化便利贴、连线与可复用模板',
    source: 'moss-bot',
    content: BOARD_CRAFT_SKILL_MD,
  },
  {
    slug: 'moss-bot-review-loop',
    name: '出图评审与多轮精修闭环',
    description: '诊断画布、生图、看图审片、记录评审与局部微调的完整迭代方法',
    source: 'moss-bot',
    content: REVIEW_LOOP_SKILL_MD,
  },
]

const BUILTIN_SLUGS = new Set(BUILTIN_SKILLS.map((s) => s.slug))

interface CustomSkillEntry {
  slug: string
  name: string
  description: string
  enabled: boolean
  source?: 'custom' | 'distilled'
  derivedFrom?: string[]
  evidenceSummary?: string
  updatedAt: string
}

interface SkillIndexFile {
  schemaVersion: 1
  disabledBuiltins: string[]
  custom: CustomSkillEntry[]
}

let skillWriteChain: Promise<void> = Promise.resolve()

function withSkillLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = skillWriteChain.then(fn, fn)
  skillWriteChain = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

function skillsDir(): string {
  const dir = paths.mossBotSkills()
  mkdirSync(dir, { recursive: true })
  return dir
}

function indexPath(): string {
  return join(skillsDir(), 'index.json')
}

function skillFile(slug: string): string {
  if (!SLUG_RE.test(slug)) throw codedError('E_SKILL_SLUG', '技能标识只能包含小写字母、数字和短横线')
  return join(skillsDir(), `${slug}.md`)
}

function slugifySkill(name: string, explicit?: string): string {
  if (explicit?.trim()) {
    const clean = explicit
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64)
    if (clean && SLUG_RE.test(clean)) return clean
  }
  const ascii = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36)
  const hash = createHash('sha1').update(name.trim()).digest('hex').slice(0, 8)
  return ascii ? `${ascii}-${hash}` : `skill-${hash}`
}

function readIndex(): SkillIndexFile {
  const file = indexPath()
  if (!existsSync(file)) return { schemaVersion: 1, disabledBuiltins: [], custom: [] }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<SkillIndexFile>
    if (parsed.schemaVersion === 1) {
      return {
        schemaVersion: 1,
        disabledBuiltins: Array.isArray(parsed.disabledBuiltins)
          ? parsed.disabledBuiltins.filter((s): s is string => typeof s === 'string' && BUILTIN_SLUGS.has(s))
          : [],
        custom: Array.isArray(parsed.custom)
          ? parsed.custom.filter(
              (item): item is CustomSkillEntry =>
                Boolean(item) &&
                typeof item.slug === 'string' &&
                SLUG_RE.test(item.slug) &&
                !BUILTIN_SLUGS.has(item.slug) &&
                typeof item.name === 'string' &&
                typeof item.description === 'string',
            )
          : [],
      }
    }
  } catch {
    try {
      renameSync(file, `${file}.broken-${Date.now()}`)
    } catch {
      // ignore if locked
    }
  }
  return { schemaVersion: 1, disabledBuiltins: [], custom: [] }
}

async function writeIndex(index: SkillIndexFile): Promise<void> {
  await writeFileAtomic(indexPath(), JSON.stringify(index, null, 2))
}

export function listMossBotSkills(dispatcher?: MainCapabilityDispatcher | null): MossBotSkill[] {
  const index = readIndex()
  const disabled = new Set(index.disabledBuiltins)
  const builtin: MossBotSkill[] = BUILTIN_SKILLS.map((spec) => ({
    slug: spec.slug,
    name: spec.name,
    description: spec.description,
    content: typeof spec.content === 'function' ? spec.content(dispatcher) : spec.content,
    enabled: !disabled.has(spec.slug),
    builtin: true,
    source: spec.source,
    updatedAt: '',
  }))
  const custom: MossBotSkill[] = index.custom.map((entry) => {
    const mdFile = skillFile(entry.slug)
    const content = existsSync(mdFile) ? readFileSync(mdFile, 'utf8') : ''
    const source: 'custom' | 'distilled' = entry.source === 'distilled' ? 'distilled' : 'custom'
    return {
      slug: entry.slug,
      name: entry.name,
      description: entry.description,
      content,
      enabled: entry.enabled !== false,
      builtin: false,
      source,
      ...(Array.isArray(entry.derivedFrom) && entry.derivedFrom.length ? { derivedFrom: entry.derivedFrom } : {}),
      ...(typeof entry.evidenceSummary === 'string' && entry.evidenceSummary.trim()
        ? { evidenceSummary: entry.evidenceSummary.trim() }
        : {}),
      updatedAt: entry.updatedAt || '',
    }
  })
  return [...builtin, ...custom]
}

export function readMossBotSkill(slug: string, dispatcher?: MainCapabilityDispatcher | null): MossBotSkill | null {
  return listMossBotSkills(dispatcher).find((skill) => skill.slug === slug) ?? null
}

/** Compact progressive-disclosure skill index injected into Moss Bot's system prompt. */
export function buildSkillDirectoryPrompt(dispatcher?: MainCapabilityDispatcher | null): string {
  const enabled = listMossBotSkills(dispatcher).filter((s) => s.enabled)
  if (!enabled.length) return ''
  return [
    '## Moss Bot 已启用技能（按需用 moss_bot_skill_read 加载完整规范）',
    ...enabled.map((s) => `- \`${s.slug}\` · **${s.name}**：${s.description}`),
    '- 遇到写提示词、做区域/多主体版式、画板编排、多轮审片或用户自定义规范任务时，先调用 `moss_bot_skill_read` 读取对应技能全文再执行。',
  ].join('\n')
}

export function saveMossBotSkill(
  input: { slug?: string; name: string; description: string; content: string; enabled?: boolean },
  dispatcher?: MainCapabilityDispatcher | null,
): Promise<{ skill: MossBotSkill; skills: MossBotSkill[] }> {
  return withSkillLock(async () => {
    const index = readIndex()
    const slug = slugifySkill(input.name, input.slug)
    if (BUILTIN_SLUGS.has(slug)) throw codedError('E_SKILL_BUILTIN', '内置技能不能直接覆盖，请另建新技能')
    const existingIdx = index.custom.findIndex((item) => item.slug === slug)
    if (existingIdx < 0 && index.custom.length >= MAX_CUSTOM_SKILLS) {
      throw codedError('E_SKILL_LIMIT', `自定义技能最多保留 ${MAX_CUSTOM_SKILLS} 个`)
    }
    const now = new Date().toISOString()
    const prev = existingIdx >= 0 ? index.custom[existingIdx] : undefined
    const wasDisabledDistilled = prev?.source === 'distilled' && !prev.enabled
    // Editing a distilled draft converts it to custom and clears stale provenance,
    // without letting `input.enabled: true` bypass explicit user activation.
    const nextEnabled = wasDisabledDistilled ? false : (input.enabled ?? (prev ? prev.enabled : true))
    const entry: CustomSkillEntry = {
      slug,
      name: input.name.trim().slice(0, 80) || '未命名技能',
      description: input.description.trim().slice(0, 240) || '自定义创作技能',
      enabled: nextEnabled,
      source: 'custom',
      updatedAt: now,
    }
    index.custom = existingIdx >= 0 ? index.custom.map((item, i) => (i === existingIdx ? entry : item)) : [entry, ...index.custom]
    await writeFileAtomic(skillFile(slug), input.content.trim().slice(0, 40_000))
    await writeIndex(index)
    const skills = listMossBotSkills(dispatcher)
    const skill = skills.find((item) => item.slug === slug)!
    return { skill, skills }
  })
}

/**
 * Save a skill distilled from long-term memory as a disabled draft (`enabled: false`)
 * with explicit provenance so the user reviews and explicitly enables it before activation.
 */
export function saveDistilledSkill(
  input: {
    slug?: string
    name: string
    description: string
    content: string
    derivedFrom: string[]
    evidenceSummary: string
  },
  dispatcher?: MainCapabilityDispatcher | null,
): Promise<{ skill: MossBotSkill; skills: MossBotSkill[] }> {
  return withSkillLock(async () => {
    const index = readIndex()
    const slug = slugifySkill(input.name, input.slug)
    if (BUILTIN_SLUGS.has(slug)) throw codedError('E_SKILL_BUILTIN', '内置技能不能直接覆盖，请另建新技能')
    const existingIdx = index.custom.findIndex((item) => item.slug === slug)
    const prev = existingIdx >= 0 ? index.custom[existingIdx] : undefined
    if (prev && (prev.source !== 'distilled' || prev.enabled)) {
      throw codedError('E_SKILL_EXISTS', '该技能已存在且已启用（或为自定义技能），请换一个名称或先停用后再重新提炼')
    }
    if (existingIdx < 0 && index.custom.length >= MAX_CUSTOM_SKILLS) {
      throw codedError('E_SKILL_LIMIT', `自定义技能最多保留 ${MAX_CUSTOM_SKILLS} 个`)
    }
    const rawDerived = [...new Set(input.derivedFrom.map((s) => s.trim().slice(0, 120)).filter(Boolean))].slice(0, 24)
    if (!rawDerived.length) throw codedError('E_SKILL_PROVENANCE', '提炼技能必须注明记忆来源')
    const memory = getMemoryOverview()
    const validSources = new Set<string>([
      ...(memory.profile.trim() ? ['profile'] : []),
      ...memory.topics.map((t) => `topic:${t.slug}`),
      ...(memory.lessons ?? []).map((l) => `lesson:${l.id}`),
    ])
    for (const ref of rawDerived) {
      if (!PROVENANCE_RE.test(ref) || !validSources.has(ref)) {
        throw codedError('E_SKILL_PROVENANCE', `提炼来源「${ref}」无效或未在当前长期记忆中找到`)
      }
    }
    const derivedFrom = rawDerived
    const evidenceSummary = input.evidenceSummary.trim().slice(0, 400)
    if (!evidenceSummary) throw codedError('E_SKILL_EVIDENCE', '提炼技能必须附带提炼依据')
    const now = new Date().toISOString()
    const entry: CustomSkillEntry = {
      slug,
      name: input.name.trim().slice(0, 80) || '提炼技能草稿',
      description: input.description.trim().slice(0, 240) || '从长期记忆提炼的创作技能草稿',
      // Always start distilled skills disabled until the user explicitly enables them.
      enabled: false,
      source: 'distilled',
      derivedFrom,
      evidenceSummary,
      updatedAt: now,
    }
    index.custom = existingIdx >= 0 ? index.custom.map((item, i) => (i === existingIdx ? entry : item)) : [entry, ...index.custom]
    // Persist the disabled draft index entry BEFORE writing Markdown so a partial failure never leaves unreviewed content active.
    await writeIndex(index)
    await writeFileAtomic(skillFile(slug), input.content.trim().slice(0, 40_000))
    const skills = listMossBotSkills(dispatcher)
    const skill = skills.find((item) => item.slug === slug)!
    return { skill, skills }
  })
}

export function toggleMossBotSkill(slug: string, enabled: boolean, dispatcher?: MainCapabilityDispatcher | null): Promise<MossBotSkill[]> {
  return withSkillLock(async () => {
    const index = readIndex()
    if (BUILTIN_SLUGS.has(slug)) {
      const next = new Set(index.disabledBuiltins)
      if (enabled) next.delete(slug)
      else next.add(slug)
      index.disabledBuiltins = [...next]
      await writeIndex(index)
      return listMossBotSkills(dispatcher)
    }
    const idx = index.custom.findIndex((item) => item.slug === slug)
    if (idx < 0) throw codedError('E_SKILL_NOT_FOUND', '找不到这个技能')
    index.custom = index.custom.map((item, i) => (i === idx ? { ...item, enabled, updatedAt: new Date().toISOString() } : item))
    await writeIndex(index)
    return listMossBotSkills(dispatcher)
  })
}

export function deleteMossBotSkill(slug: string, dispatcher?: MainCapabilityDispatcher | null): Promise<MossBotSkill[]> {
  return withSkillLock(async () => {
    if (BUILTIN_SLUGS.has(slug)) throw codedError('E_SKILL_BUILTIN', '内置技能不能删除，可点击开关停用')
    const index = readIndex()
    index.custom = index.custom.filter((item) => item.slug !== slug)
    rmSync(skillFile(slug), { force: true })
    await writeIndex(index)
    return listMossBotSkills(dispatcher)
  })
}

export const mossBotSkills = {
  async save(input: Parameters<typeof saveMossBotSkill>[0], dispatcher?: MainCapabilityDispatcher | null) {
    const res = await saveMossBotSkill(input, dispatcher)
    pushMossBotEvent({ kind: 'skills-updated', skills: res.skills })
    return res
  },
  async distill(input: Parameters<typeof saveDistilledSkill>[0], dispatcher?: MainCapabilityDispatcher | null) {
    const res = await saveDistilledSkill(input, dispatcher)
    pushMossBotEvent({ kind: 'skills-updated', skills: res.skills })
    return res
  },
  async toggle(slug: string, enabled: boolean, dispatcher?: MainCapabilityDispatcher | null) {
    const skills = await toggleMossBotSkill(slug, enabled, dispatcher)
    pushMossBotEvent({ kind: 'skills-updated', skills })
    return skills
  },
  async remove(slug: string, dispatcher?: MainCapabilityDispatcher | null) {
    const skills = await deleteMossBotSkill(slug, dispatcher)
    pushMossBotEvent({ kind: 'skills-updated', skills })
    return skills
  },
}
