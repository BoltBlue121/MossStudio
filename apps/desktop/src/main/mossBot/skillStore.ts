import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { MOSS_LAYOUT_DESIGN_SKILL_MD, MOSS_PROMPTCRAFT_SKILL_MD, MOSS_STAGE3D_SKILL_MD } from '@shared/capabilities'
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

const BOARD_CRAFT_SKILL_MD = `# Moss Bot 无限便利贴画板与分层工作台规范

1. **三层单一事实源（SSOT）**：
   - **原生画布卡片** = 可执行真值（实际提示词、区域、尺寸、种子、模型与成图）。
   - **便利贴卡片** = 蓝图、意图、配方草稿与审片结论（绝不重复复制全量配置）。
   - **顶端常驻书签** = 全局持久状态（算力机器、模型、记忆、技能、控制台）与跨项目提醒。
2. **极简与排版纪律**：
   - 简单单图任务保持极简卡片数量；复杂创作按从左到右「参考/锚点 → 配方/区域 → 成图/审片」排列，卡片间留出呼吸间距避免遮挡。
   - 连线标签保持 2–4 字动词短语（如 \`提炼配方\`、\`关联画面\`、\`审片依据\`）。
3. **何时使用顶端提醒书签**：
   - 只有跨项目持久事项（如「导出 2× 定稿」「检查远端 LoRA」）或反复纠偏的关键提醒，才用 \`moss_bot_bookmark_pin\` 钉到顶端书签（精简标题、最多 8 条）。
4. **分层长期记忆分工**：
   - 当前项目专属角色锚点、场景与种子结论 → 写入 **L2 项目记忆**（\`scope: 'topic', memoryScope: 'project'\`）。
   - 跨项目审美偏好与通用工作流 → 写入 **L3 全局记忆**（\`scope: 'topic', memoryScope: 'global'\`）。
   - 单次审片教训与临时纠偏 → 记录为 **L4 经验沉淀**，满 15–20 条可提示用户进入「维护模式」整理提升。`

const REVIEW_LOOP_SKILL_MD = `# Moss Bot 出图评审、预检门禁与定向精修闭环

1. **先读后改**：修改创作页之前先调用 \`studio__board__read_context\`（必要时配 \`models__catalog__installed\` 或 \`remote__hosts__loras_list\`）确认当前画布、模型、LoRA 触发词和运行位置。
2. **Pre-flight 预检门禁（上 GPU 前必过）**：
   - 先运行 \`board.inspect\` (\`op: "lint"\` / \`studio__board__lint\`) 做构图体检，自动发现 16px 尺寸偏差、越界框、并排框顶部错位、中文气泡阿拉伯数字与窄框、局部微距错标 \`character\` 等隐患；如需修复，调用 \`board.compose\` (\`op: "apply_fix"\` / \`studio__board__apply_fix\`) 一键安全修复（\`locked: true\` 锁定区域自动跳过并回报，不擅自覆盖）。
   - 再运行 \`studio__board__diagnose\` 确认模型、LoRA 触发词、连线与编译零报错，然后才调用 \`studio__runs__generate\`。
3. **像素级视觉审片**：
   - 出图完成后用 \`library__assets__list\` / \`library__assets__read_image\` 实际看图检查主体结构、光影、手部/面部、文字清晰度与构图平衡。
   - 将客观观察、缺陷清单与下轮改进方案写入 \`system__reviews__record\`，并在画板贴一张「审片」便利贴。
4. **定向修订分流（Targeted Revision Triage）**：
   - **骨架/构图/多人关系错误** → 回到 **T2I** 修正提示词或 BBox 空间布局重新抽卡。
   - **95%+ 整体满意、仅局部细节需修补** → 优先走 **I2I 局部重绘 / 高清放大 (1.5×–2×) / 外接重绘 (\`image.edit.run\`)**，不盲目推翻重抽。
5. **分层记忆沉淀**：把本项目特有修正写入 L2 项目记忆，把通用避坑结论写入 L4 经验沉淀。`

const WORKFLOW_T2I_SKILL_MD = `# 文生图工作流：快抽与空间布局（workflow-t2i）

适用场景：从零文字生成单张画面、海报或复杂多主体场景。**每次仅加载本剧本，不与其他 workflow-* 混用。**

1. **路线选择**：
   - **快抽路线（单主体/简单氛围）**：保持最少画布卡片，优先清晰宏观主体 + 光影光学 + 质感词，快速多 seed 对比。
   - **空间布局路线（多主体/海报/精确文字）**：先对齐蓝图与主次关系，使用 \`0..1\` 归一化 BBox 明确前景/中景/背景边界以防串色串脸，确保物体接触地面/支撑面符合重力透视。
   - **3D 导演舞台路线（低高仰俯角/纵深透视/面对面对峙/多机位复拍）**：用 \`card.create\` (\`op: "stage3d"\`) 搭建无损母版 3D 舞台（记住 \`yaw > 0\` 面向画面右侧、\`yaw < 0\` 面向画面左侧；面对面摆法为左 \`+75°\` 对右 \`-75°\`），通过 \`stage.edit\`（携带 \`expectedRevision\`）调机位与人偶姿态，\`stage.capture\`（携带 \`requestId\`）切出独立可编辑 \`layout\` 卡片。
2. **文字排版与构图体检**：准确渲染的标题/招牌放在 \`text\` 区域框，纯画面内容放在 \`caption\` 描述；上 GPU 前先跑 \`board.inspect\` (\`op: "lint"\`) 与 \`board.compose\` (\`op: "apply_fix"\`) 自动修好中文气泡数字、窄框、越界与并排对齐（锁定区域自动保护）。
3. **预检与迭代**：执行 \`studio__board__diagnose\` 确认零报错后生图；若构图跑偏优先改 3D 舞台/BBox 或主描述，若细节出色只微调关键词并锁定 seed。`

const WORKFLOW_I2I_SKILL_MD = `# 图生图与精修工作流（workflow-i2i）

适用场景：已有起始图、参考图、草图或成图需要精修、改图、放大或风格迁移。**每次仅加载本剧本，不与其他 workflow-* 混用。**

1. **输入连线角色分工**：
   - \`init\`（起始图）：控制重绘幅度（\`0.25–0.35\` 轻度润色保结构 / \`0.45–0.6\` 平衡重绘 / \`0.7+\` 大幅重构）。
   - \`reference\`（参考图）：锁定角色特征、服装或配色氛围。
   - \`control\`（控制图）：绑定 \`depth\` / \`canny\` / \`pose\` 约束轮廓与姿态。
2. **看图拆区域与局部修补**：
   - 复杂参考图可借助 KohakuGBC（\`studio.gbc.*\`）拆解为结构化区域框；如开关关闭则引导用户在「设置 › 功能」开启。
   - 大体满意、只需局部提细节或提分辨率 → 新建 **高清放大（1.5× / 2×）** 节点。
   - 仅局部文字、手部、小物件或局部换装需精准修改 → 走 **外接重绘（\`image.edit.run\`）**，调用前说明可能产生的外部费用。`

const WORKFLOW_MANGA_SKILL_MD = `# 漫画连载制作工作流（workflow-manga）

适用场景：系列漫画分镜、角色一致性维护、对白气泡与章节推进。**每次仅加载本剧本，不与其他 workflow-* 混用。**

1. **角色锚点进 L2 项目记忆**：将本连载主要角色的发色、瞳色、服装、标志道具固定写入当前项目 L2 记忆（\`scope: 'topic', memoryScope: 'project'\`），必要时把当前章节检查项钉到顶端提醒书签。
2. **分格节奏与留白**：合理交替远景建立、中景动作与特写情绪格；提前为对白气泡预留干净安全边距，避免遮挡眼睛与关键动作。
3. **跨页协同**：规划阶段用画板「漫画连载」便利贴梳理分格，确认后同步至 \`/manga\` 漫画页；重要主视觉封面或关键跨页可回到 Studio 画板做区域精细化出图与审片。`

const WORKFLOW_TRAINING_SKILL_MD = `# LoRA 训练工作流（workflow-training）

适用场景：整理训练集、审校打标、选择本地/远端算力训练 LoRA 并对比检查点。**每次仅加载本剧本，不与其他 workflow-* 混用。**

1. **数据一致性审查**：训练前确认图片清晰、无水印裁切异常、风格或主体锚点高度一致；如 \`trainingEnabled\` 未开启则引导用户前往「设置 › 功能」开启。
2. **打标规范**：保留统一触发词并剔除冲突属性标签；角色 LoRA 重点描述可变服装/动作，避免把背景噪声写死。
3. **算力与检查点对比**：先确认当前算力机器（本机 vs 远端 Worker），训练后用 \`training.runs.samples\` 对比不同步数采样图，挑选不欠拟合也不过拟合的最佳步数登记到模型库。`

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
    name: 'MOSS 空间构图、区域版式与构图体检',
    description: '多主体站位、海报排版、漫画气泡、normalized 0..1 区域盒子与构图体检一键修复（含锁定保护）规范',
    source: 'moss-studio',
    content: MOSS_LAYOUT_DESIGN_SKILL_MD,
  },
  {
    slug: 'moss-stage3d-director',
    name: 'MOSS 3D 导演舞台与镜头调度',
    description: '3D 导演舞台卡片、yaw 朝向与面对面摆法、机位书签、乐观并发与幂等切出 MOSS layout 完整规范',
    source: 'moss-studio',
    content: MOSS_STAGE3D_SKILL_MD,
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
    description: 'Pre-flight 预检门禁、像素级审片、T2I/I2I 定向修订分流与分层记忆沉淀',
    source: 'moss-bot',
    content: REVIEW_LOOP_SKILL_MD,
  },
  {
    slug: 'workflow-t2i',
    name: '文生图工作流：快抽与空间布局',
    description: '单剧本：覆盖快抽与 normalized 0..1 BBox 多主体防串色布局、文字排版与预检门禁',
    source: 'moss-bot',
    content: WORKFLOW_T2I_SKILL_MD,
  },
  {
    slug: 'workflow-i2i',
    name: '图生图与精修工作流',
    description: '单剧本：覆盖 init 重绘强度、reference/control 连线、看图拆区域、高清放大与外接重绘',
    source: 'moss-bot',
    content: WORKFLOW_I2I_SKILL_MD,
  },
  {
    slug: 'workflow-manga',
    name: '漫画连载制作工作流',
    description: '单剧本：L2 角色锚点一致性、分格节奏、对白安全边距与 /manga 跨页协同',
    source: 'moss-bot',
    content: WORKFLOW_MANGA_SKILL_MD,
  },
  {
    slug: 'workflow-training',
    name: 'LoRA 训练工作流',
    description: '单剧本：数据集一致性、打标审校、本机/远端算力选择与采样检查点对比',
    source: 'moss-bot',
    content: WORKFLOW_TRAINING_SKILL_MD,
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
    '- **场景剧本单选路由**：按任务主交付目标最多加载一个 `workflow-*` 技能（文生图 → `workflow-t2i`；参考图编辑/精修 → `workflow-i2i`；漫画连载 → `workflow-manga`；模型训练 → `workflow-training`），避免规则冲突。',
  ].join('\n')
}

export function saveMossBotSkill(
  input: { slug?: string; name: string; description: string; content: string; enabled?: boolean; createOnly?: boolean },
  dispatcher?: MainCapabilityDispatcher | null,
): Promise<{ skill: MossBotSkill; skills: MossBotSkill[] }> {
  return withSkillLock(async () => {
    const index = readIndex()
    const slug = slugifySkill(input.name, input.slug)
    if (BUILTIN_SLUGS.has(slug)) throw codedError('E_SKILL_BUILTIN', '内置技能不能直接覆盖，请另建新技能')
    const existingIdx = index.custom.findIndex((item) => item.slug === slug)
    if (input.createOnly && existingIdx >= 0) {
      throw codedError('E_ALREADY_EXISTS', `自定义技能「${slug}」已存在，请改用 skill.manage 走确认修改`)
    }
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
