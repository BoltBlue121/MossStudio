import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import type { MossBotStickyTemplate, MossBotStickyTemplateField, MossBotStickyTone } from '@shared/mossBot'
import { writeFileAtomic } from '../lib/atomicWrite'
import { codedError } from '../lib/codedError'
import { paths } from '../lib/paths'
import { pushMossBotEvent } from './stateStore'

const MAX_CUSTOM_TEMPLATES = 40
const VALID_TONES = new Set<MossBotStickyTone>(['surface', 'accent', 'ok', 'warn', 'danger'])

/** Legacy built-in IDs mapped to their canonical replacements so older boards stay 100% readable. */
export const LEGACY_TEMPLATE_ALIASES: Readonly<Record<string, string>> = {
  'tpl-character': 'tpl-studio-gen',
  'tpl-storyboard': 'tpl-studio-regions',
  'tpl-palette': 'tpl-studio-style',
  'tpl-style-mood': 'tpl-studio-style',
  'tpl-scene-brief': 'tpl-studio-wire',
  'tpl-review-note': 'tpl-review',
}

export const BUILTIN_STICKY_TEMPLATES: readonly MossBotStickyTemplate[] = [
  // ---- 11 real MossStudio capability stickies ----
  {
    id: 'tpl-studio-gen',
    name: '画面配方',
    badge: '生成',
    tone: 'accent',
    icon: 'sparkles',
    category: 'studio',
    featureId: 'studio.board.cards',
    description: '对应画板出图卡片：描述、尺寸、步数与模型，一键新建画面或应用到选中画面',
    builtin: true,
    fields: [
      { label: '画面描述', placeholder: '主体、场景、光影与构图（建议英文）', multiline: true, fieldType: 'textarea' },
      { label: '画幅尺寸', placeholder: '如 1024×1024 或 832×1216' },
      { label: '模型 / 步数', placeholder: '如 base · 20 步' },
      { label: '避开内容', placeholder: '不希望出现的元素或备注' },
    ],
  },
  {
    id: 'tpl-studio-regions',
    name: '空间布局',
    badge: '区域',
    tone: 'warn',
    icon: 'clapperboard',
    category: 'studio',
    featureId: 'studio.board.regions',
    description: '对应区域控制与文字框：人物/物体位置与画面精确文字内容',
    builtin: true,
    fields: [
      { label: '主体站位', placeholder: '前景/中景/背景人物与动作位置', multiline: true, fieldType: 'textarea' },
      { label: '物体布局', placeholder: '关键道具或环境区块范围', multiline: true, fieldType: 'textarea' },
      { label: '画面文字', placeholder: '需要准确渲染的标题或对白' },
      { label: '景别机位', placeholder: '特写 / 中景 / 低角度仰拍' },
    ],
  },
  {
    id: 'tpl-studio-style',
    name: '风格与 LoRA',
    badge: '风格',
    tone: 'accent',
    icon: 'palette',
    category: 'studio',
    featureId: 'studio.cards.create_style',
    description: '对应风格卡片与 LoRA 列表：共享画风描述、配色与触发词权重',
    builtin: true,
    fields: [
      { label: '共享画风', placeholder: '笔触、色调与质感描述', multiline: true, fieldType: 'textarea' },
      { label: 'LoRA 与权重', placeholder: '如 cel-shade:0.8', fieldType: 'tags' },
      { label: '主辅配色', placeholder: '如冷蓝暗部 + 暖橙高光' },
      { label: '触发词', placeholder: '可选触发词列表', fieldType: 'tags' },
    ],
  },
  {
    id: 'tpl-studio-upscale',
    name: '高清放大',
    badge: '放大',
    tone: 'ok',
    icon: 'maximize',
    category: 'studio',
    featureId: 'studio.cards.create_upscale',
    description: '对应放大节点：设置 1.5x/2x 倍率、重绘幅度与源画面',
    builtin: true,
    fields: [
      { label: '放大倍率', placeholder: '1.5 或 2' },
      { label: '重绘幅度', placeholder: '0.25 贴近 / 0.4 适中 / 0.55 更多细节' },
      { label: '源画面', placeholder: '选中画板上有图的卡片' },
      { label: '细节要求', placeholder: '可选补充描述' },
    ],
  },
  {
    id: 'tpl-studio-wire',
    name: '参考与连线',
    badge: '参考',
    tone: 'surface',
    icon: 'link',
    category: 'studio',
    featureId: 'studio.board.wires',
    description: '对应输入连线与作品库选图：起始图、控制图、参考图与风格连接',
    builtin: true,
    fields: [
      { label: '连线角色', placeholder: 'init / control / reference / style' },
      { label: '控制类型', placeholder: 'depth / canny / pose（控制图用）' },
      { label: '重绘强度', placeholder: '0–1，起始图默认 0.6' },
      { label: '参考说明', placeholder: '需要借鉴构图、配色还是姿态' },
    ],
  },
  {
    id: 'tpl-image-edit',
    name: '外接重绘',
    badge: '重绘',
    tone: 'danger',
    icon: 'wand',
    category: 'studio',
    featureId: 'image.edit',
    featureFlag: 'externalImageEditEnabled',
    description: '对应外接重绘渠道：指定源图、编辑指令与重绘目标（可能产生外部费用）',
    builtin: true,
    fields: [
      { label: '修改指令', placeholder: '清晰描述要重绘或替换的局部内容', multiline: true, fieldType: 'textarea' },
      { label: '源图说明', placeholder: '项目内或作品库图片路径/标题' },
      { label: '渠道偏好', placeholder: '留空使用默认首渠道' },
    ],
  },
  {
    id: 'tpl-gbc-parse',
    name: '看图拆区域',
    badge: '解析',
    tone: 'warn',
    icon: 'scan',
    category: 'studio',
    featureId: 'studio.gbc.parse',
    featureFlag: 'gbcEnabled',
    description: '对应 KohakuGBC 拆图：选择检测器、程序与控制预设生成区域框',
    builtin: true,
    fields: [
      { label: '检测器', placeholder: 'sam3（插画）或 owlv2（照片）' },
      { label: '解析模式', placeholder: 'standard 单图 / nest 多格' },
      { label: '输出预设', placeholder: 'small / mid / large' },
      { label: '目标去向', placeholder: 'studio 画板 / training 训练集' },
    ],
  },
  {
    id: 'tpl-manga',
    name: '漫画连载',
    badge: '漫画',
    tone: 'warn',
    icon: 'book-open',
    category: 'studio',
    featureId: 'manga.series',
    description: '对应漫画页：规划连载系列、分格章节、角色锚点与对白气泡',
    builtin: true,
    fields: [
      { label: '系列 / 章节', placeholder: '如《雾港》第 1 话' },
      { label: '分格规划', placeholder: '各格景别与剧情推进', multiline: true, fieldType: 'textarea' },
      { label: '角色锚点', placeholder: '保持一致的发色与服装词', fieldType: 'tags' },
      { label: '对白气泡', placeholder: '台词与情绪标记', multiline: true, fieldType: 'textarea' },
    ],
  },
  {
    id: 'tpl-training',
    name: 'LoRA 训练',
    badge: '训练',
    tone: 'ok',
    icon: 'cpu',
    category: 'studio',
    featureId: 'training.jobs',
    featureFlag: 'trainingEnabled',
    description: '对应训练页：角色/风格/物体类型、触发词、数据集说明与运行主机',
    builtin: true,
    fields: [
      { label: '训练类型', placeholder: 'character / style / object' },
      { label: '触发词', placeholder: 'ASCII 字母、数字、_ 或 -' },
      { label: '数据集备注', placeholder: '图片数量、角度与打标要求', multiline: true, fieldType: 'textarea' },
      { label: '训练主机 / 档位', placeholder: 'local 或远端主机 · 步数档位' },
    ],
  },
  {
    id: 'tpl-remote-host',
    name: '远程算力',
    badge: '远端',
    tone: 'surface',
    icon: 'server',
    category: 'studio',
    featureId: 'remote.hosts',
    featureFlag: 'remoteHostsEnabled',
    description: '对应远程主机与 Worker 节点：目标主机、GPU 备注与远端 LoRA 清单',
    builtin: true,
    fields: [
      { label: '目标主机', placeholder: 'local 或已配置的 SSH/Worker 主机' },
      { label: '算力备注', placeholder: '显存、队列与推荐模型' },
      { label: '远端 LoRA', placeholder: '需要检查或登记的 LoRA', fieldType: 'tags' },
    ],
  },
  {
    id: 'tpl-review',
    name: '审片记录',
    badge: '审片',
    tone: 'ok',
    icon: 'check-circle',
    category: 'studio',
    featureId: 'system.reviews',
    description: '对应成图评审记录：版本/任务号、画面观察、缺陷清单与下轮改法',
    builtin: true,
    fields: [
      { label: '版本 / 任务号', placeholder: 'jobId、模型或种子编号' },
      { label: '画面观察', placeholder: '构图、光影、氛围做得好的地方', multiline: true, fieldType: 'textarea' },
      { label: '待修问题', placeholder: '手部、比例、穿模或偏题点', multiline: true, fieldType: 'textarea' },
      { label: '下轮改法', placeholder: '具体描述词、区域或参数调整' },
    ],
  },
  // ---- 4 Bot management index cards ----
  {
    id: 'tpl-bot-memory',
    name: '长期记忆页',
    badge: '记忆',
    tone: 'accent',
    icon: 'brain',
    category: 'bot',
    featureId: 'bot.memory',
    description: '跨所有项目共享的全局记忆索引卡：点开在左侧直接搜索、编辑或提升为主题',
    builtin: true,
    fields: [],
  },
  {
    id: 'tpl-bot-skills',
    name: '技能手册页',
    badge: '技能',
    tone: 'ok',
    icon: 'book-marked',
    category: 'bot',
    featureId: 'bot.skills',
    description: '内置规范、记忆提炼草稿与自定义技能索引卡：点开在左侧直接启停与管理',
    builtin: true,
    fields: [],
  },
  {
    id: 'tpl-bot-templates',
    name: '便利贴目录页',
    badge: '种类',
    tone: 'warn',
    icon: 'layout-grid',
    category: 'bot',
    featureId: 'bot.templates',
    description: '管理全部 MossStudio 功能便签、Bot 管理页与自定义模板：显隐、编辑与恢复默认',
    builtin: true,
    fields: [],
  },
  {
    id: 'tpl-bot-console',
    name: 'Bot 控制台',
    badge: '控制',
    tone: 'surface',
    icon: 'sliders',
    category: 'bot',
    featureId: 'bot.console',
    description: '查看并切换模型、操作许可模式、会话编辑模式与清空对话',
    builtin: true,
    fields: [],
  },
]

const BUILTIN_IDS = new Set(BUILTIN_STICKY_TEMPLATES.map((t) => t.id))
const PROTECTED_IDS = new Set([...BUILTIN_IDS, ...Object.keys(LEGACY_TEMPLATE_ALIASES)])

export interface BuiltinTemplateOverride {
  name?: string
  badge?: string
  tone?: MossBotStickyTone
  description?: string
  icon?: string
  hidden?: boolean
  fields?: MossBotStickyTemplateField[]
  defaultBody?: string
}

let templateWriteChain: Promise<void> = Promise.resolve()

function withTemplateLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = templateWriteChain.then(fn, fn)
  templateWriteChain = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

interface StoredTemplates {
  schemaVersion: 1
  templates: MossBotStickyTemplate[]
  builtinOverrides?: Record<string, BuiltinTemplateOverride>
}

const VALID_FIELD_TYPES = new Set(['text', 'textarea', 'tags', 'checklist'])

function sanitizeFields(fields: unknown): MossBotStickyTemplateField[] {
  if (!Array.isArray(fields)) return []
  return fields
    .filter(
      (f): f is Record<string, unknown> => Boolean(f) && typeof f === 'object' && typeof (f as { label?: unknown }).label === 'string',
    )
    .map((f) => {
      const label = (f.label as string).trim().slice(0, 60)
      const placeholder = typeof f.placeholder === 'string' ? f.placeholder.trim().slice(0, 120) : ''
      const fieldType =
        typeof f.fieldType === 'string' && VALID_FIELD_TYPES.has(f.fieldType)
          ? (f.fieldType as MossBotStickyTemplateField['fieldType'])
          : undefined
      const multiline = f.multiline === true || fieldType === 'textarea'
      return {
        label,
        ...(placeholder ? { placeholder } : {}),
        ...(multiline ? { multiline: true } : {}),
        ...(fieldType ? { fieldType } : {}),
      }
    })
    .filter((f) => f.label.length > 0)
    .slice(0, 20)
}

function sanitizeOverride(raw: unknown): BuiltinTemplateOverride | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const out: BuiltinTemplateOverride = {}
  if (typeof r.name === 'string' && r.name.trim()) out.name = r.name.trim().slice(0, 60)
  if (typeof r.badge === 'string' && r.badge.trim()) out.badge = r.badge.trim().slice(0, 32)
  if (typeof r.tone === 'string' && VALID_TONES.has(r.tone as MossBotStickyTone)) out.tone = r.tone as MossBotStickyTone
  if (typeof r.description === 'string') out.description = r.description.trim().slice(0, 160)
  if (typeof r.icon === 'string' && r.icon.trim()) out.icon = r.icon.trim().slice(0, 40)
  if (typeof r.hidden === 'boolean') out.hidden = r.hidden
  if (Array.isArray(r.fields)) out.fields = sanitizeFields(r.fields)
  if (typeof r.defaultBody === 'string') out.defaultBody = r.defaultBody.slice(0, 10_000)
  return Object.keys(out).length ? out : null
}

function migratedCustomId(originalId: string): string {
  const digest = createHash('sha1').update(originalId).digest('hex').slice(0, 8)
  return `tpl-custom-${digest}`
}

function parseStoredTemplates(parsed: unknown): {
  templates: MossBotStickyTemplate[]
  builtinOverrides: Record<string, BuiltinTemplateOverride>
} | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const doc = parsed as Partial<StoredTemplates>
  if (doc.schemaVersion !== 1) return null
  const templates: MossBotStickyTemplate[] = []
  const seenIds = new Set<string>()
  const rawList = Array.isArray(doc.templates) ? doc.templates : []
  // Reserve non-protected custom IDs first so migrating a colliding legacy ID can never drop a real custom template.
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue
    const t = raw as Partial<MossBotStickyTemplate>
    if (typeof t.id === 'string' && !PROTECTED_IDS.has(t.id)) seenIds.add(t.id)
  }
  const emittedIds = new Set<string>()
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue
    const t = raw as Partial<MossBotStickyTemplate>
    if (typeof t.id !== 'string' || typeof t.name !== 'string' || typeof t.badge !== 'string' || !Array.isArray(t.fields)) continue
    let id = t.id
    if (PROTECTED_IDS.has(t.id)) {
      id = migratedCustomId(t.id)
      let suffix = 1
      while (seenIds.has(id) || emittedIds.has(id)) {
        id = `${migratedCustomId(t.id)}-${suffix}`
        suffix += 1
      }
    }
    if (emittedIds.has(id)) continue
    emittedIds.add(id)
    templates.push({
      ...t,
      id,
      name: t.name,
      badge: t.badge,
      tone: typeof t.tone === 'string' && VALID_TONES.has(t.tone as MossBotStickyTone) ? (t.tone as MossBotStickyTone) : 'surface',
      fields: sanitizeFields(t.fields),
      category: 'custom',
      builtin: false,
    })
  }
  const builtinOverrides: Record<string, BuiltinTemplateOverride> = {}
  if (doc.builtinOverrides && typeof doc.builtinOverrides === 'object' && !Array.isArray(doc.builtinOverrides)) {
    for (const [id, raw] of Object.entries(doc.builtinOverrides)) {
      if (!BUILTIN_IDS.has(id)) continue
      const safe = sanitizeOverride(raw)
      if (safe) builtinOverrides[id] = safe
    }
  }
  return { templates, builtinOverrides }
}

function readStoreStrict(): { templates: MossBotStickyTemplate[]; builtinOverrides: Record<string, BuiltinTemplateOverride> } {
  const file = paths.mossBotTemplates()
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT') return { templates: [], builtinOverrides: {} }
    throw codedError('E_TEMPLATE_READ_FAILED', `无法读取便利贴种类配置（${code ?? 'IO'}），已保留原文件`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw codedError('E_TEMPLATE_CORRUPT', '便利贴种类文件已损坏，已保留原文件以免丢失数据')
  }
  const validated = parseStoredTemplates(parsed)
  if (!validated) throw codedError('E_TEMPLATE_CORRUPT', '便利贴种类文件版本或结构无效，已保留原文件')
  return validated
}

function readStore(): { templates: MossBotStickyTemplate[]; builtinOverrides: Record<string, BuiltinTemplateOverride> } {
  const file = paths.mossBotTemplates()
  if (!existsSync(file)) return { templates: [], builtinOverrides: {} }
  try {
    const validated = parseStoredTemplates(JSON.parse(readFileSync(file, 'utf8')) as unknown)
    if (validated) return validated
  } catch {
    try {
      renameSync(file, `${file}.broken-${Date.now()}`)
    } catch {
      // ignore if locked
    }
  }
  return { templates: [], builtinOverrides: {} }
}

async function writeStore(
  templates: readonly MossBotStickyTemplate[],
  builtinOverrides: Record<string, BuiltinTemplateOverride>,
): Promise<void> {
  mkdirSync(paths.mossBot(), { recursive: true })
  const payload: StoredTemplates = {
    schemaVersion: 1,
    templates: [...templates],
    ...(Object.keys(builtinOverrides).length ? { builtinOverrides } : {}),
  }
  await writeFileAtomic(paths.mossBotTemplates(), JSON.stringify(payload, null, 2))
}

function applyBuiltinOverride(base: MossBotStickyTemplate, override?: BuiltinTemplateOverride): MossBotStickyTemplate {
  const cloned: MossBotStickyTemplate = { ...base, fields: base.fields.map((f) => ({ ...f })) }
  const safe = sanitizeOverride(override)
  if (!safe) return cloned
  return {
    ...cloned,
    ...safe,
    hasOverride: true,
  }
}

export function listStickyTemplates(): MossBotStickyTemplate[] {
  const { templates, builtinOverrides } = readStore()
  const builtins = BUILTIN_STICKY_TEMPLATES.map((t) => applyBuiltinOverride(t, builtinOverrides[t.id]))
  const customs = templates.map((t) => ({ ...t, category: 'custom' as const, builtin: false }))
  return [...builtins, ...customs]
}

export function saveStickyTemplate(input: {
  id?: string
  name: string
  badge: string
  tone?: MossBotStickyTone
  description?: string
  icon?: string
  fields: MossBotStickyTemplateField[]
  defaultBody?: string
}): Promise<{ template: MossBotStickyTemplate; templates: MossBotStickyTemplate[] }> {
  return withTemplateLock(async () => {
    const { templates: custom, builtinOverrides } = readStoreStrict()
    const requestedId = input.id?.trim()
    if (requestedId && PROTECTED_IDS.has(requestedId)) {
      throw codedError('E_TEMPLATE_BUILTIN', '内置便利贴种类不能直接覆盖，请另存为新种类或使用种类编辑功能')
    }
    const existingIds = new Set(custom.map((t) => t.id.toLowerCase()))
    let id = requestedId && /^[a-zA-Z0-9_-]{1,80}$/.test(requestedId) ? requestedId : ''
    if (!id) {
      for (let i = 0; i < 8; i += 1) {
        const candidate = `tpl-${randomUUID().slice(0, 8)}`
        if (!existingIds.has(candidate.toLowerCase()) && !PROTECTED_IDS.has(candidate)) {
          id = candidate
          break
        }
      }
      if (!id) id = `tpl-${randomUUID().replace(/-/g, '')}`
    }
    const idx = custom.findIndex((t) => t.id === id)
    if (idx < 0 && custom.length >= MAX_CUSTOM_TEMPLATES) {
      throw codedError('E_TEMPLATE_LIMIT', `自定义模板最多保留 ${MAX_CUSTOM_TEMPLATES} 个`)
    }
    const template: MossBotStickyTemplate = {
      id,
      name: input.name.trim().slice(0, 60) || '自定义模板',
      badge: input.badge.trim().slice(0, 32) || '自定义',
      tone: input.tone && VALID_TONES.has(input.tone) ? input.tone : 'surface',
      category: 'custom',
      ...(input.description?.trim() ? { description: input.description.trim().slice(0, 160) } : {}),
      ...(input.icon?.trim() ? { icon: input.icon.trim().slice(0, 40) } : {}),
      fields: sanitizeFields(input.fields),
      ...(input.defaultBody?.trim() ? { defaultBody: input.defaultBody.slice(0, 10_000) } : {}),
    }
    const next = idx >= 0 ? custom.map((t, i) => (i === idx ? template : t)) : [template, ...custom]
    await writeStore(next, builtinOverrides)
    return { template, templates: listStickyTemplates() }
  })
}

export function deleteStickyTemplate(id: string): Promise<MossBotStickyTemplate[]> {
  return withTemplateLock(async () => {
    if (PROTECTED_IDS.has(id)) throw codedError('E_TEMPLATE_BUILTIN', '内置便利贴种类不能删除，可在种类管理中隐藏')
    const { templates: custom, builtinOverrides } = readStoreStrict()
    const next = custom.filter((t) => t.id !== id)
    await writeStore(next, builtinOverrides)
    return listStickyTemplates()
  })
}

/** Human-only sparse override for built-in sticky presentation/default fields (immutable bindings stay intact). */
export function saveBuiltinTemplateOverride(
  id: string,
  patch: BuiltinTemplateOverride,
): Promise<{ template: MossBotStickyTemplate; templates: MossBotStickyTemplate[] }> {
  return withTemplateLock(async () => {
    if (!BUILTIN_IDS.has(id)) throw codedError('E_TEMPLATE_NOT_FOUND', '找不到这个内置便利贴种类')
    const { templates: custom, builtinOverrides } = readStoreStrict()
    const current = builtinOverrides[id] ?? {}
    const nextOverride: BuiltinTemplateOverride = {
      ...current,
      ...(patch.name !== undefined ? { name: patch.name.trim().slice(0, 60) } : {}),
      ...(patch.badge !== undefined ? { badge: patch.badge.trim().slice(0, 32) } : {}),
      ...(patch.tone !== undefined && VALID_TONES.has(patch.tone) ? { tone: patch.tone } : {}),
      ...(patch.description !== undefined ? { description: patch.description.trim().slice(0, 160) } : {}),
      ...(patch.icon !== undefined ? { icon: patch.icon.trim().slice(0, 40) } : {}),
      ...(patch.hidden !== undefined ? { hidden: Boolean(patch.hidden) } : {}),
      ...(patch.fields !== undefined ? { fields: sanitizeFields(patch.fields) } : {}),
      ...(patch.defaultBody !== undefined ? { defaultBody: patch.defaultBody.slice(0, 10_000) } : {}),
    }
    const nextOverrides = { ...builtinOverrides, [id]: nextOverride }
    await writeStore(custom, nextOverrides)
    const templates = listStickyTemplates()
    const template = templates.find((t) => t.id === id)!
    return { template, templates }
  })
}

export function resetBuiltinTemplateOverride(id: string): Promise<MossBotStickyTemplate[]> {
  return withTemplateLock(async () => {
    if (!BUILTIN_IDS.has(id)) throw codedError('E_TEMPLATE_NOT_FOUND', '找不到这个内置便利贴种类')
    const { templates: custom, builtinOverrides } = readStoreStrict()
    if (!(id in builtinOverrides)) return listStickyTemplates()
    const nextOverrides = { ...builtinOverrides }
    delete nextOverrides[id]
    await writeStore(custom, nextOverrides)
    return listStickyTemplates()
  })
}

export const mossBotTemplates = {
  async save(input: Parameters<typeof saveStickyTemplate>[0]) {
    const res = await saveStickyTemplate(input)
    pushMossBotEvent({ kind: 'templates-updated', templates: res.templates })
    return res
  },
  async remove(id: string) {
    const templates = await deleteStickyTemplate(id)
    pushMossBotEvent({ kind: 'templates-updated', templates })
    return templates
  },
  async saveOverride(id: string, patch: BuiltinTemplateOverride) {
    const res = await saveBuiltinTemplateOverride(id, patch)
    pushMossBotEvent({ kind: 'templates-updated', templates: res.templates })
    return res
  },
  async resetOverride(id: string) {
    const templates = await resetBuiltinTemplateOverride(id)
    pushMossBotEvent({ kind: 'templates-updated', templates })
    return templates
  },
}
