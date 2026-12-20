import {
  BookMarked,
  BookOpen,
  Brain,
  CheckCircle2,
  Clapperboard,
  Cpu,
  Flag,
  LayoutGrid,
  Link2,
  MapPin,
  Maximize2,
  Palette,
  ScanLine,
  Server,
  SlidersHorizontal,
  Sparkles,
  StickyNote,
  User,
  Wand2,
} from 'lucide-react'
import type { MossBotFeatureFlag, MossBotManagementPanel, MossBotStickyTone } from '@shared/mossBot'

export const LEGACY_TEMPLATE_ALIASES: Readonly<Record<string, string>> = {
  'tpl-character': 'tpl-studio-gen',
  'tpl-storyboard': 'tpl-studio-regions',
  'tpl-palette': 'tpl-studio-style',
  'tpl-style-mood': 'tpl-studio-style',
  'tpl-scene-brief': 'tpl-studio-wire',
  'tpl-review-note': 'tpl-review',
}

export function resolveCanonicalTemplateId(templateId?: string): string | undefined {
  if (!templateId) return undefined
  return LEGACY_TEMPLATE_ALIASES[templateId] ?? templateId
}

export const BOT_INDEX_PANELS: Readonly<Record<string, MossBotManagementPanel>> = {
  'tpl-bot-memory': 'memory',
  'tpl-bot-skills': 'skills',
  'tpl-bot-templates': 'templates',
  'tpl-bot-console': 'console',
}

/** Strictly derive management panel destination from immutable built-in template ID. */
export function getBotManagementPanel(templateId?: string): MossBotManagementPanel | null {
  const canonical = resolveCanonicalTemplateId(templateId)
  if (!canonical) return null
  return BOT_INDEX_PANELS[canonical] ?? null
}

export interface StickyFeatureBinding {
  featureId: string
  label: string
  featureFlag?: MossBotFeatureFlag
  settingsSection?: 'features'
  route?: '/manga' | '/training' | '/models' | '/settings/remote' | '/settings/image-edit'
  openGbc?: boolean
}

export const FEATURE_BINDINGS: Readonly<Record<string, StickyFeatureBinding>> = {
  'tpl-studio-gen': { featureId: 'studio.board.cards', label: '画板出图卡片' },
  'tpl-studio-regions': { featureId: 'studio.board.regions', label: '空间区域布局' },
  'tpl-studio-style': { featureId: 'studio.cards.create_style', label: '风格与 LoRA', route: '/models' },
  'tpl-studio-upscale': { featureId: 'studio.cards.create_upscale', label: '高清放大节点' },
  'tpl-studio-wire': { featureId: 'studio.board.wires', label: '参考图与连线' },
  'tpl-image-edit': {
    featureId: 'image.edit',
    label: '外接重绘渠道',
    featureFlag: 'externalImageEditEnabled',
    settingsSection: 'features',
    route: '/settings/image-edit',
  },
  'tpl-gbc-parse': {
    featureId: 'studio.gbc.parse',
    label: '看图拆区域',
    featureFlag: 'gbcEnabled',
    settingsSection: 'features',
    openGbc: true,
  },
  'tpl-manga': { featureId: 'manga.series', label: '漫画连载', route: '/manga' },
  'tpl-training': {
    featureId: 'training.jobs',
    label: 'LoRA 训练',
    featureFlag: 'trainingEnabled',
    settingsSection: 'features',
    route: '/training',
  },
  'tpl-remote-host': {
    featureId: 'remote.hosts',
    label: '远程主机与算力',
    featureFlag: 'remoteHostsEnabled',
    settingsSection: 'features',
    route: '/settings/remote',
  },
  'tpl-review': { featureId: 'system.reviews', label: '成图审片记录' },
}

export function getFeatureBinding(templateId?: string): StickyFeatureBinding | null {
  const canonical = resolveCanonicalTemplateId(templateId)
  if (!canonical) return null
  return FEATURE_BINDINGS[canonical] ?? null
}

export const TEMPLATE_TONES: Array<{ value: MossBotStickyTone; label: string; dot: string; header: string; bar: string }> = [
  { value: 'surface', label: '纸白', dot: 'bg-ink-3', header: 'bg-well', bar: 'bg-well-strong' },
  { value: 'accent', label: '橘橙', dot: 'bg-accent', header: 'bg-accent-soft', bar: 'bg-accent' },
  { value: 'ok', label: '青绿', dot: 'bg-ok', header: 'bg-ok-soft', bar: 'bg-ok' },
  { value: 'warn', label: '琥珀', dot: 'bg-warn', header: 'bg-warn-soft', bar: 'bg-warn' },
  { value: 'danger', label: '朱红', dot: 'bg-danger', header: 'bg-danger-soft', bar: 'bg-danger' },
]

export const TEMPLATE_ICONS: Array<{ id: string; label: string; Icon: typeof StickyNote }> = [
  { id: 'sticky-note', label: '便签', Icon: StickyNote },
  { id: 'sparkles', label: '配方', Icon: Sparkles },
  { id: 'clapperboard', label: '区域', Icon: Clapperboard },
  { id: 'palette', label: '风格', Icon: Palette },
  { id: 'maximize', label: '放大', Icon: Maximize2 },
  { id: 'link', label: '连线', Icon: Link2 },
  { id: 'wand', label: '重绘', Icon: Wand2 },
  { id: 'scan', label: '解析', Icon: ScanLine },
  { id: 'book-open', label: '漫画', Icon: BookOpen },
  { id: 'cpu', label: '训练', Icon: Cpu },
  { id: 'server', label: '远端', Icon: Server },
  { id: 'check-circle', label: '审片', Icon: CheckCircle2 },
  { id: 'brain', label: '记忆', Icon: Brain },
  { id: 'book-marked', label: '技能', Icon: BookMarked },
  { id: 'layout-grid', label: '目录', Icon: LayoutGrid },
  { id: 'sliders', label: '控制', Icon: SlidersHorizontal },
  { id: 'user', label: '角色', Icon: User },
  { id: 'map-pin', label: '场景', Icon: MapPin },
  { id: 'flag', label: '批注', Icon: Flag },
]

export function getTemplateIcon(icon?: string): typeof StickyNote {
  return TEMPLATE_ICONS.find((item) => item.id === icon)?.Icon ?? StickyNote
}

export function getTemplateToneDot(tone: MossBotStickyTone): string {
  return TEMPLATE_TONES.find((item) => item.value === tone)?.dot ?? 'bg-ink-3'
}

export function getTemplateToneHeader(tone: MossBotStickyTone): string {
  return TEMPLATE_TONES.find((item) => item.value === tone)?.header ?? 'bg-well'
}

export function getTemplateToneBar(tone: MossBotStickyTone): string {
  return TEMPLATE_TONES.find((item) => item.value === tone)?.bar ?? 'bg-well-strong'
}

export const FEATURE_FLAG_LABEL: Record<MossBotFeatureFlag, string> = {
  externalImageEditEnabled: '外接重绘',
  gbcEnabled: '看图拆区域',
  trainingEnabled: 'LoRA 训练',
  remoteHostsEnabled: '远程主机',
}
