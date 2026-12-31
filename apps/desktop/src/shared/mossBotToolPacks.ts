import type { CapabilityId } from './capabilities'
import { OFFICIAL_SKILL_CATALOG, OFFICIAL_SKILL_NAMES } from './capabilities/officialSkills'

/** Functional domains for Moss Bot's host toolset (ADR-0018 Dual-Track Project Tier). */
export type MossBotToolPackId = 'core' | 'studio' | 'manga' | 'compute' | 'review'

export type MossBotToolPackPreset = 'paint' | 'manga' | 'lab' | 'full' | 'custom'

export interface MossBotToolPackDefinition {
  id: MossBotToolPackId
  label: string
  description: string
  alwaysOn?: boolean
  requires?: readonly MossBotToolPackId[]
}

export const ALL_TOOL_PACK_IDS: readonly MossBotToolPackId[] = ['core', 'studio', 'manga', 'compute', 'review']

export const TOOL_PACK_DEFINITIONS: readonly MossBotToolPackDefinition[] = [
  {
    id: 'core',
    label: '通用基础',
    description: `便利贴、记忆、官方指南（${OFFICIAL_SKILL_NAMES}）、自定义技能、书签、项目与画板只读能力`,
    alwaysOn: true,
  },
  {
    id: 'studio',
    label: '创作画图',
    description: '画面卡片、3D 导演舞台、Layout 区域构图体检与自动修复、采样、连线、生图、作品库与外接重绘',
  },
  {
    id: 'manga',
    label: '漫画连载',
    description: '漫画章节与连载管理（依赖创作画图）',
    requires: ['studio'],
  },
  {
    id: 'compute',
    label: '模型与算力',
    description: '模型库、远程 SSH 主机、LoRA 训练、引擎特性与显卡查询',
  },
  {
    id: 'review',
    label: '审片与配方',
    description: '看图拆区域（GBC）与出图审片记录',
  },
]

export const TOOL_PACK_PRESETS: Readonly<
  Record<Exclude<MossBotToolPackPreset, 'custom'>, { label: string; description: string; packs: readonly MossBotToolPackId[] }>
> = {
  paint: {
    label: '绘画创作',
    description: '适合单图与系列概念图，前缀最轻量',
    packs: ['core', 'studio'],
  },
  manga: {
    label: '漫画连载',
    description: '创作画图 + 漫画章节 + 审片拆区域',
    packs: ['core', 'studio', 'manga', 'review'],
  },
  lab: {
    label: '模型算力',
    description: '创作画图 + 模型库、远程主机与 LoRA 训练',
    packs: ['core', 'studio', 'compute'],
  },
  full: {
    label: '全能模式',
    description: '开启全部 5 个工具集（兼容历史项目默认行为）',
    packs: ['core', 'studio', 'manga', 'compute', 'review'],
  },
}

export const EXCLUDED_CAPABILITY_PACKS: readonly CapabilityId[] = ['studio.ask', 'bot.agent']

/** Pack-level default mapping from MossStudio capability pack IDs to Moss Bot tool packs. */
export const CAPABILITY_PACK_TO_TOOL_PACK: Readonly<Record<string, MossBotToolPackId>> = {
  'studio.board.read': 'core',
  'studio.projects': 'core',
  ...Object.fromEntries(OFFICIAL_SKILL_CATALOG.map((skill) => [skill.packId, 'core'] as const)),
  'system.runtime': 'core',
  'system.feedback': 'core',
  'studio.board.cards': 'studio',
  'studio.board.regions': 'studio',
  'studio.board.sampling': 'studio',
  'studio.board.wires': 'studio',
  'studio.board.runs': 'studio',
  'library.assets': 'studio',
  'image.edit': 'studio',
  'manga.series': 'manga',
  'models.catalog': 'compute',
  'remote.hosts': 'compute',
  'training.jobs': 'compute',
  'studio.gbc.parse': 'review',
}

/** Action-level overrides for capability packs whose actions span multiple functional domains. */
export const CAPABILITY_ACTION_TO_TOOL_PACK_OVERRIDE: Readonly<Record<string, MossBotToolPackId>> = {
  'system.engine.features': 'compute',
  'system.gpu.inventory': 'compute',
  'system.reviews.record': 'review',
  'system.reviews.get': 'review',
}

/** Native Moss Bot tools strictly reserved for the isolated `th_maintenance` process. */
export const MAINTENANCE_ONLY_NATIVE_TOOLS: readonly string[] = [
  'moss_bot_memory_update_profile',
  'moss_bot_memory_forget',
  'moss_bot_memory_update_lesson',
  'moss_bot_skill_manage',
  'moss_bot_template_delete',
]

/** Exhaustive ownership map for every native Moss Bot tool. */
export const NATIVE_TOOL_TO_PACK: Readonly<Record<string, MossBotToolPackId | 'maintenance'>> = {
  moss_bot_board_inspect: 'core',
  moss_bot_sticky_upsert: 'core',
  moss_bot_sticky_delete: 'core',
  moss_bot_sticky_link: 'core',
  moss_bot_bookmark_list: 'core',
  moss_bot_bookmark_pin: 'core',
  moss_bot_bookmark_unpin: 'core',
  moss_bot_template_list: 'core',
  moss_bot_template_save: 'core',
  moss_bot_memory_list: 'core',
  moss_bot_memory_recall: 'core',
  moss_bot_memory_zoom: 'core',
  moss_bot_memory_remember: 'core',
  moss_bot_memory_record_lesson: 'core',
  moss_bot_skill_list: 'core',
  moss_bot_skill_read: 'core',
  moss_bot_skill_save: 'core',
  moss_bot_skill_distill: 'core',
  moss_bot_delegate_task: 'core',
  moss_bot_delegate_status: 'core',
  moss_bot_studio_settings_read: 'core',
  moss_pack_describe: 'core',
  moss_pack_invoke: 'core',
  moss_bot_pack_describe: 'core',
  moss_bot_pack_invoke: 'core',
  moss_bot_remote_models_scan: 'compute',
  moss_bot_remote_host_save: 'compute',
  moss_bot_remote_engine_install: 'compute',
  moss_bot_remote_model_prepare: 'compute',
  moss_bot_studio_settings_update: 'compute',
  moss_bot_memory_update_profile: 'maintenance',
  moss_bot_memory_forget: 'maintenance',
  moss_bot_memory_update_lesson: 'maintenance',
  moss_bot_skill_manage: 'maintenance',
  moss_bot_template_delete: 'maintenance',
}

const EXCLUDED_PACK_SET = new Set<string>(EXCLUDED_CAPABILITY_PACKS)
const PACK_ORDER = new Map<MossBotToolPackId, number>(ALL_TOOL_PACK_IDS.map((id, i) => [id, i]))

/** Resolve the owning Moss Bot tool pack for a MossStudio capability action, or `null` if excluded/unmapped. */
export function resolveActionToolPack(packId: string, actionId: string): MossBotToolPackId | null {
  if (EXCLUDED_PACK_SET.has(packId)) return null
  const override = CAPABILITY_ACTION_TO_TOOL_PACK_OVERRIDE[actionId]
  if (override) return override
  return CAPABILITY_PACK_TO_TOOL_PACK[packId] ?? null
}

/** Deduplicate, enforce `core` + dependencies (`manga` -> `studio`), and sort canonically. */
export function normalizeToolPacks(packs?: readonly MossBotToolPackId[]): MossBotToolPackId[] {
  if (packs === undefined) return [...ALL_TOOL_PACK_IDS]
  const set = new Set<MossBotToolPackId>(['core'])
  for (const id of packs) {
    if (PACK_ORDER.has(id)) set.add(id)
  }
  if (set.has('manga')) set.add('studio')
  return [...set].sort((a, b) => (PACK_ORDER.get(a) ?? 0) - (PACK_ORDER.get(b) ?? 0))
}

/** Expand disabled packs with dependency cascades (`studio` disabled also disables `manga`; `core` is never disabled). */
export function expandDisabledToolPacks(disabled: ReadonlySet<MossBotToolPackId>): ReadonlySet<MossBotToolPackId> {
  const out = new Set<MossBotToolPackId>()
  for (const id of disabled) {
    if (id !== 'core') out.add(id)
  }
  if (out.has('studio')) out.add('manga')
  return out
}

/** Compute the effective runtime pack set from locked head packs plus pending mid-project deltas. */
export function resolveEffectiveToolPacks(input: {
  locked?: readonly MossBotToolPackId[]
  pendingAdd?: readonly MossBotToolPackId[]
  pendingRemove?: readonly MossBotToolPackId[]
}): MossBotToolPackId[] {
  const effective = new Set<MossBotToolPackId>(normalizeToolPacks(input.locked))
  const removed = new Set<MossBotToolPackId>(input.pendingRemove ?? [])
  for (const id of input.pendingAdd ?? []) {
    if (PACK_ORDER.has(id)) effective.add(id)
  }
  for (const id of removed) {
    if (id === 'core') continue
    effective.delete(id)
    if (id === 'studio') effective.delete('manga')
  }
  // Removal of `studio` cascades to `manga` even if `manga` was in `pendingAdd`.
  if (removed.has('studio')) effective.delete('manga')
  return normalizeToolPacks([...effective])
}

/** Match a normalized pack list to a built-in preset name, or `'custom'` when modified. */
export function inferToolPackPreset(packs: readonly MossBotToolPackId[]): MossBotToolPackPreset {
  const sig = normalizeToolPacks(packs).join(',')
  for (const [preset, def] of Object.entries(TOOL_PACK_PRESETS) as Array<
    [Exclude<MossBotToolPackPreset, 'custom'>, { packs: readonly MossBotToolPackId[] }]
  >) {
    if (normalizeToolPacks(def.packs).join(',') === sig) return preset
  }
  return 'custom'
}

/** Purely static tool-pack description safe for `--append-system-prompt` prefix caching. */
export function buildStaticToolPackDirectory(packs?: readonly MossBotToolPackId[]): string {
  const active = new Set<MossBotToolPackId>(normalizeToolPacks(packs))
  const lines = TOOL_PACK_DEFINITIONS.map((def) => {
    const status = def.alwaysOn ? '常驻' : active.has(def.id) ? '已固化' : '未启用'
    return `- \`${def.id}\` · ${def.label}（${status}）：${def.description}`
  })
  return [
    '## 项目工具集边界（静态前缀）',
    ...lines,
    '- 如项目运行中调整工具集，请以最新 `<project_sync>` 内的 `<tool_pack_delta>` 为准；可选功能开关状态以 `<policy_sync>` 为准。',
    '- 术语区分：`remote__hosts__*` 用于远程主机 / GPU Worker；`moss_bot_delegate_task` / `moss_bot_delegate_status` 仅用于内部异步后台子助手。',
  ].join('\n')
}
