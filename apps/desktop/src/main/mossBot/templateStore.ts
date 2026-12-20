import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import type { MossBotStickyTemplate, MossBotStickyTemplateField, MossBotStickyTone } from '@shared/mossBot'
import { writeFileAtomic } from '../lib/atomicWrite'
import { codedError } from '../lib/codedError'
import { paths } from '../lib/paths'
import { pushMossBotEvent } from './stateStore'

const MAX_CUSTOM_TEMPLATES = 40
const VALID_TONES = new Set<MossBotStickyTone>(['surface', 'accent', 'ok', 'warn', 'danger'])

export const BUILTIN_STICKY_TEMPLATES: readonly MossBotStickyTemplate[] = [
  {
    id: 'tpl-character',
    name: '角色设定',
    badge: '角色卡',
    tone: 'accent',
    builtin: true,
    fields: [
      { label: '外貌特征', placeholder: '发型、瞳色、体型、标志性细节' },
      { label: '服装配饰', placeholder: '主服装、配色、道具与材质' },
      { label: '气质氛围', placeholder: '表情、情绪、画面风格倾向' },
      { label: '触发词 / LoRA', placeholder: '可选触发词或常用权重' },
    ],
  },
  {
    id: 'tpl-storyboard',
    name: '分镜镜头',
    badge: '分镜',
    tone: 'warn',
    builtin: true,
    fields: [
      { label: '景别机位', placeholder: '如特写、低角度仰拍、35mm' },
      { label: '主体动作', placeholder: '角色姿态、视线方向、互动' },
      { label: '光影环境', placeholder: '时间段、光源、色温与天气' },
      { label: '镜头备注', placeholder: '情绪节拍或衔接要求', multiline: true },
    ],
  },
  {
    id: 'tpl-review',
    name: '审片对比',
    badge: '审片',
    tone: 'ok',
    builtin: true,
    fields: [
      { label: '版本 / 种子', placeholder: '模型、LoRA 或 seed 编号' },
      { label: '满意之处', placeholder: '需要保留的构图、配色或细节' },
      { label: '待修正问题', placeholder: '手部、比例、穿模或偏题点', multiline: true },
      { label: '下一轮改法', placeholder: '具体提示词或参数调整' },
    ],
  },
  {
    id: 'tpl-palette',
    name: '色板氛围',
    badge: '色板',
    tone: 'surface',
    builtin: true,
    fields: [
      { label: '主色调', placeholder: '如黄昏暖金、雨夜霓虹蓝' },
      { label: '辅色点缀', placeholder: '高光与局部对比色' },
      { label: '材质笔触', placeholder: '赛璐璐平涂、厚涂或胶片颗粒' },
      { label: '参考关键词', placeholder: '风格与渲染描述词' },
    ],
  },
]

const BUILTIN_IDS = new Set(BUILTIN_STICKY_TEMPLATES.map((t) => t.id))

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
}

function readCustomTemplates(): MossBotStickyTemplate[] {
  const file = paths.mossBotTemplates()
  if (!existsSync(file)) return []
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<StoredTemplates>
    if (parsed.schemaVersion === 1 && Array.isArray(parsed.templates)) {
      return parsed.templates.filter(
        (t): t is MossBotStickyTemplate =>
          Boolean(t) &&
          typeof t.id === 'string' &&
          !BUILTIN_IDS.has(t.id) &&
          typeof t.name === 'string' &&
          typeof t.badge === 'string' &&
          Array.isArray(t.fields),
      )
    }
  } catch {
    try {
      renameSync(file, `${file}.broken-${Date.now()}`)
    } catch {
      // ignore if locked
    }
  }
  return []
}

async function writeCustomTemplates(templates: readonly MossBotStickyTemplate[]): Promise<void> {
  mkdirSync(paths.mossBot(), { recursive: true })
  const payload: StoredTemplates = { schemaVersion: 1, templates: [...templates] }
  await writeFileAtomic(paths.mossBotTemplates(), JSON.stringify(payload, null, 2))
}

export function listStickyTemplates(): MossBotStickyTemplate[] {
  return [...BUILTIN_STICKY_TEMPLATES.map((t) => ({ ...t, fields: t.fields.map((f) => ({ ...f })) })), ...readCustomTemplates()]
}

export function saveStickyTemplate(input: {
  id?: string
  name: string
  badge: string
  tone?: MossBotStickyTone
  fields: MossBotStickyTemplateField[]
  defaultBody?: string
}): Promise<{ template: MossBotStickyTemplate; templates: MossBotStickyTemplate[] }> {
  return withTemplateLock(async () => {
    const custom = readCustomTemplates()
    const requestedId = input.id?.trim()
    if (requestedId && BUILTIN_IDS.has(requestedId)) {
      throw codedError('E_TEMPLATE_BUILTIN', '内置模板不能直接覆盖，请另存为新模板')
    }
    const id = requestedId && /^[a-zA-Z0-9_-]{1,80}$/.test(requestedId) ? requestedId : `tpl-${randomUUID().slice(0, 8)}`
    const idx = custom.findIndex((t) => t.id === id)
    if (idx < 0 && custom.length >= MAX_CUSTOM_TEMPLATES) {
      throw codedError('E_TEMPLATE_LIMIT', `自定义模板最多保留 ${MAX_CUSTOM_TEMPLATES} 个`)
    }
    const template: MossBotStickyTemplate = {
      id,
      name: input.name.trim().slice(0, 60) || '自定义模板',
      badge: input.badge.trim().slice(0, 32) || '自定义',
      tone: input.tone && VALID_TONES.has(input.tone) ? input.tone : 'surface',
      fields: input.fields
        .map((f) => ({
          label: f.label.trim().slice(0, 60),
          ...(f.placeholder?.trim() ? { placeholder: f.placeholder.trim().slice(0, 120) } : {}),
          ...(f.multiline ? { multiline: true } : {}),
        }))
        .filter((f) => f.label.length > 0)
        .slice(0, 20),
      ...(input.defaultBody?.trim() ? { defaultBody: input.defaultBody.slice(0, 10_000) } : {}),
    }
    const next = idx >= 0 ? custom.map((t, i) => (i === idx ? template : t)) : [template, ...custom]
    await writeCustomTemplates(next)
    return { template, templates: listStickyTemplates() }
  })
}

export function deleteStickyTemplate(id: string): Promise<MossBotStickyTemplate[]> {
  return withTemplateLock(async () => {
    if (BUILTIN_IDS.has(id)) throw codedError('E_TEMPLATE_BUILTIN', '内置模板不能删除')
    const next = readCustomTemplates().filter((t) => t.id !== id)
    await writeCustomTemplates(next)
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
}
