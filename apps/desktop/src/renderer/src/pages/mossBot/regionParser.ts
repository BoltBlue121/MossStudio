import type { MossBotStickyCard } from '@shared/mossBot'
import type { ProjectLayerKind } from '@shared/types'
import { clampDimension } from '../studio/defaults'

export const MAX_CANVAS_REGIONS = 32

export interface ParsedStickyRegion {
  kind: ProjectLayerKind
  caption: string
  text?: string
  bbox: { x: number; y: number; w: number; h: number }
}

export type RegionParseResult = { ok: true; regions: ParsedStickyRegion[] } | { ok: false; error: string }

const EPS = 1e-6

function defaultKindForField(label: string): ProjectLayerKind {
  if (label.includes('文字') || label.toLowerCase().includes('text')) return 'text'
  if (label.includes('主体') || label.includes('人物') || label.includes('角色')) return 'character'
  return 'object'
}

/**
 * Parse a normalized `0..1` coordinate line strictly (all-or-nothing, zero clamping).
 * Accepted examples:
 * - `x=0.1 y=0.2 w=0.4 h=0.5 caption: 少女站在海边`
 * - `x:0.1, y:0.2, w:0.4, h:0.5 | text: 夏夜海风`
 * - `character: x=0.05 y=0.1 w=0.35 h=0.8 | 白衬衫少女`
 */
function parseRegionLine(
  rawLine: string,
  defaultKind: ProjectLayerKind,
  lineNo: number,
): { region?: ParsedStickyRegion; error?: string; skip?: boolean } {
  const line = rawLine.trim().replace(/^[-*•]\s*/, '')
  if (!line) return { skip: true }

  const hasCoordHint = /(?:^|[\s,;|(])x\s*[:=]/i.test(line)
  if (!hasCoordHint) return { skip: true }

  const readNum = (axis: 'x' | 'y' | 'w' | 'h'): number | 'missing' | 'ambiguous' | 'invalid' => {
    const matches = [...line.matchAll(new RegExp(`(?:^|[\\s,;|(])${axis}\\s*[:=]\\s*([^\\s,;|)]+)`, 'gi'))]
    if (matches.length === 0) return 'missing'
    if (matches.length > 1) return 'ambiguous'
    const token = matches[0]![1]!
    if (!/^-?\d+(?:\.\d+)?$/.test(token)) return 'invalid'
    const val = Number(token)
    if (!Number.isFinite(val)) return 'invalid'
    return val
  }

  const x = readNum('x')
  const y = readNum('y')
  const w = readNum('w')
  const h = readNum('h')
  if (x === 'missing' || y === 'missing' || w === 'missing' || h === 'missing') {
    return { error: `第 ${lineNo} 行坐标不完整，请写全 x / y / w / h（0..1 归一化小数）` }
  }
  if (x === 'ambiguous' || y === 'ambiguous' || w === 'ambiguous' || h === 'ambiguous') {
    return { error: `第 ${lineNo} 行存在重复坐标字段，请保留唯一 x / y / w / h` }
  }
  if (x === 'invalid' || y === 'invalid' || w === 'invalid' || h === 'invalid') {
    return { error: `第 ${lineNo} 行坐标不是有效小数，请检查格式` }
  }

  if (x < 0 || x >= 1 || y < 0 || y >= 1 || w <= 0 || w > 1 || h <= 0 || h > 1 || x + w > 1 + EPS || y + h > 1 + EPS) {
    return { error: `第 ${lineNo} 行坐标越界（需满足 0≤x,y<1，0<w,h≤1，且 x+w≤1、y+h≤1）` }
  }

  // Extract explicit kind prefix if given (`character:`, `object:`, `text:`).
  let kind: ProjectLayerKind = defaultKind
  const kindMatch = /^(character|object|text|主体|人物|角色|物体|文字)\s*[:：]/i.exec(line)
  if (kindMatch) {
    const raw = kindMatch[1]!.toLowerCase()
    if (raw === 'text' || raw === '文字') kind = 'text'
    else if (raw === 'character' || raw === '主体' || raw === '人物' || raw === '角色') kind = 'character'
    else kind = 'object'
  }

  const textMatch = /(?:text|文字)\s*[:=：]\s*(.+)$/i.exec(line)
  const captionMatch = /(?:caption|描述|内容|标题)\s*[:=：]\s*(.+)$/i.exec(line)
  const pipePart = line.includes('|') ? line.split('|').slice(1).join('|').trim() : ''

  let text: string | undefined
  let caption = ''
  if (textMatch) {
    kind = 'text'
    text = textMatch[1]!.trim().slice(0, 400)
    caption = captionMatch?.[1]?.trim().slice(0, 400) || text
  } else if (captionMatch) {
    caption = captionMatch[1]!.trim().slice(0, 400)
  } else if (pipePart) {
    const cleanedPipe = pipePart.replace(/^(?:text|caption|文字|描述|内容)\s*[:=：]\s*/i, '').trim()
    if (kind === 'text') text = cleanedPipe.slice(0, 400)
    caption = cleanedPipe.slice(0, 400)
  }

  if (!caption) {
    return { error: `第 ${lineNo} 行缺少区域描述（如 | 少女 或 caption: 少女）` }
  }

  return {
    region: {
      kind,
      caption,
      ...(kind === 'text' && text ? { text } : {}),
      bbox: { x, y, w, h },
    },
  }
}

/**
 * Strictly parse structured normalized regions from a `空间布局` sticky card.
 * Rejects the entire batch if any coordinate line is invalid, ambiguous, or out of bounds.
 */
export function parseStickyRegions(card: MossBotStickyCard, existingCount = 0): RegionParseResult {
  const sources: Array<{ label: string; text: string }> = []
  for (const field of card.fields ?? []) {
    if (field.value.trim()) sources.push({ label: field.label, text: field.value })
  }
  if (card.body.trim()) sources.push({ label: 'body', text: card.body })

  const regions: ParsedStickyRegion[] = []
  let lineNo = 0
  for (const src of sources) {
    const defaultKind = defaultKindForField(src.label)
    for (const rawLine of src.text.split(/\r?\n/)) {
      lineNo += 1
      const res = parseRegionLine(rawLine, defaultKind, lineNo)
      if (res.error) return { ok: false, error: res.error }
      if (res.region) regions.push(res.region)
    }
  }

  if (!regions.length) {
    return {
      ok: false,
      error: '未找到有效的区域坐标行（示例：x=0.1 y=0.2 w=0.4 h=0.6 | 主体描述）',
    }
  }
  if (existingCount + regions.length > MAX_CANVAS_REGIONS) {
    return {
      ok: false,
      error: `区域数量超出上限（当前 ${existingCount} + 新增 ${regions.length} > ${MAX_CANVAS_REGIONS}）`,
    }
  }
  return { ok: true, regions }
}

/** Parse a `WIDTHxHEIGHT` / `WIDTH×HEIGHT` size hint aligned to MossStudio dimension constraints. */
export function parseStickySizeHint(raw?: string): { width: number; height: number } | null {
  if (!raw) return null
  const m = /(\d{3,4})\s*[xX×*]\s*(\d{3,4})/.exec(raw)
  if (!m) return null
  const width = Number(m[1])
  const height = Number(m[2])
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null
  return { width: clampDimension(width), height: clampDimension(height) }
}
