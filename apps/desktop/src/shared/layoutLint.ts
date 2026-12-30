import { withinPixelBudget, MAX_DIMENSION } from './imageGeometry'
import { sha256Text } from './capabilities/protocol'
import type { ProjectCanvas, ProjectLayer, ProjectLayerKind } from './types'

export type LayoutLintSeverity = 'error' | 'warn'

export type LayoutLintCode =
  | 'CANVAS_DIMS_NOT_16'
  | 'EMPTY_SUMMARY_CAPTION'
  | 'EMPTY_LAYER_CAPTION'
  | 'EMPTY_TEXT_CONTENT'
  | 'LAYER_OUT_OF_BOUNDS'
  | 'ROW_YMIN_MISALIGNED'
  | 'CLOSEUP_SHOULD_BE_OBJECT'
  | 'ARABIC_DIGITS_IN_BUBBLE'
  | 'LONG_BUBBLE_TOO_NARROW'
  | 'TINY_LAYER_BOX'
  | 'SEVERE_OVERLAP'

export type LayoutLintFix =
  | { type: 'SNAP_CANVAS_DIMS'; targetWidth: number; targetHeight: number }
  | { type: 'CLAMP_LAYER_BBOX'; layerId: string }
  | { type: 'SNAP_ROW_YMIN'; layerIds: string[]; targetY: number }
  | { type: 'SET_LAYER_KIND'; layerId: string; kind: ProjectLayerKind }
  | { type: 'NORMALIZE_BUBBLE_TEXT'; layerId: string }
  | { type: 'WIDEN_BUBBLE'; layerId: string; minWidth: number }
  | { type: 'EXPAND_TINY_BOX'; layerId: string; minEdge: number }

export interface LayoutLintIssue {
  id: string
  code: LayoutLintCode
  severity: LayoutLintSeverity
  title: string
  message: string
  layerId?: string
  relatedLayerIds?: string[]
  fix: LayoutLintFix | null
  /** True when a lock prevents the whole operation. */
  blockedByLock?: boolean
}

export interface LayoutLintContext {
  effectiveCaption?: string
}

export function safeAutoFix(
  fix: LayoutLintFix | null,
): fix is Exclude<LayoutLintFix, { type: 'SET_LAYER_KIND' | 'NORMALIZE_BUBBLE_TEXT' }> {
  return !!fix && fix.type !== 'SET_LAYER_KIND' && fix.type !== 'NORMALIZE_BUBBLE_TEXT'
}

function issueId(prefix: string, ...ids: string[]): string {
  return `${prefix}-${sha256Text(JSON.stringify(ids.sort())).slice(7, 31)}`
}

export interface LayoutLintReport {
  ok: boolean
  errorCount: number
  warnCount: number
  fixableCount: number
  safeAutoFixCount: number
  issues: LayoutLintIssue[]
}

export interface LayoutLintApplyResult {
  canvas: ProjectCanvas
  changed: boolean
  appliedFixIds: string[]
  skippedLockedLayerIds: string[]
  report: LayoutLintReport
}

const CN_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'] as const
const CN_UNITS = ['', '十', '百', '千'] as const
const CLOSEUP_HINT_RE =
  /眼|瞳|唇|嘴|手|指|脚|足|锁骨|耳|微距|特写|\b(?:eye|eyes|lip|lips|mouth|hand|hands|finger|fingers|foot|feet|ear|ears|close-?up)\b/i
const CJK_RE = /[\u4e00-\u9fff]/
const ROW_SNAP_THRESHOLD_PX = 18
const ROW_DISJOINT_TOLERANCE_PX = 24
const NARROW_BUBBLE_MIN_CHARS = 15
const NARROW_BUBBLE_MIN_WIDTH = 220
const NARROW_BUBBLE_TARGET_WIDTH = 228
const TINY_EDGE_PX = 32
const EXPAND_MIN_EDGE_PX = 64
const SEVERE_OVERLAP_IOU = 0.72

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.max(min, Math.min(max, value))
}

function snapDimensions(canvas: ProjectCanvas, width: number, height: number) {
  const snap = (n: number) => (Number.isFinite(n) && n > 0 ? Math.max(64, Math.min(MAX_DIMENSION, Math.round(n / 16) * 16)) : 1024)
  const target = { width: snap(width), height: snap(height) }
  const anchors: string[] = []
  for (const layer of canvas.layers) {
    if (!layer.locked) continue
    const [, , right, bottom] = layer.bbox
    if (right > snap(width) || bottom > snap(height)) anchors.push(layer.id)
    target.width = Math.max(target.width, Math.ceil(right / 16) * 16)
    target.height = Math.max(target.height, Math.ceil(bottom / 16) * 16)
  }
  const valid = target.width <= MAX_DIMENSION && target.height <= MAX_DIMENSION && withinPixelBudget(target)
  return { ...target, valid, anchors }
}

function clampBbox(box: [number, number, number, number], width: number, height: number): [number, number, number, number] {
  const [rx1, ry1, rx2, ry2] = box
  const left = clamp(Math.min(rx1, rx2), 0, Math.max(0, width - 1))
  const top = clamp(Math.min(ry1, ry2), 0, Math.max(0, height - 1))
  const right = clamp(Math.max(left + 1, Math.max(rx1, rx2)), left + 1, width)
  const bottom = clamp(Math.max(top + 1, Math.max(ry1, ry2)), top + 1, height)
  return [Math.round(left), Math.round(top), Math.round(right), Math.round(bottom)]
}

function bboxMetrics(box: [number, number, number, number]) {
  const [x1, y1, x2, y2] = box
  const w = x2 - x1
  const h = y2 - y1
  return { x1, y1, x2, y2, w, h, cx: x1 + w / 2, cy: y1 + h / 2, area: Math.max(0, w) * Math.max(0, h) }
}

function boxIoU(a: [number, number, number, number], b: [number, number, number, number]): number {
  const ix1 = Math.max(a[0], b[0])
  const iy1 = Math.max(a[1], b[1])
  const ix2 = Math.min(a[2], b[2])
  const iy2 = Math.min(a[3], b[3])
  const iw = Math.max(0, ix2 - ix1)
  const ih = Math.max(0, iy2 - iy1)
  const inter = iw * ih
  if (inter <= 0) return 0
  const areaA = Math.max(0, a[2] - a[0]) * Math.max(0, a[3] - a[1])
  const areaB = Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1])
  const union = areaA + areaB - inter
  return union > 0 ? inter / union : 0
}

export function numberToChinese(numStr: string): string {
  const clean = String(numStr).trim()
  if (!/^\d+$/.test(clean)) return clean
  const n = Number(clean)
  if (!Number.isSafeInteger(n) || clean.length > 8) {
    return clean
      .split('')
      .map((digit) => CN_DIGITS[Number(digit)] ?? digit)
      .join('')
  }
  if (n === 0) return '零'

  const sectionToChinese = (section: number): string => {
    let sec = section
    let out = ''
    let zero = false
    for (let i = 0; i < 4 && sec > 0; i++) {
      const digit = sec % 10
      if (digit === 0) {
        if (!zero && out.length > 0) {
          zero = true
          out = `零${out}`
        }
      } else {
        zero = false
        out = `${CN_DIGITS[digit]}${CN_UNITS[i]}${out}`
      }
      sec = Math.floor(sec / 10)
    }
    return out.replace(/^一十/, '十')
  }

  const wan = Math.floor(n / 10000)
  const rest = n % 10000
  if (wan === 0) return sectionToChinese(rest)
  const wanStr = `${sectionToChinese(wan)}万`
  if (rest === 0) return wanStr
  return `${wanStr}${rest < 1000 ? '零' : ''}${sectionToChinese(rest)}`
}

/**
 * Normalize Chinese speech-bubble text for MOSS rendering:
 * converts Arabic digits to Chinese numerals and trims stray CJK spaces.
 */
export function normalizeVerticalChineseText(text: string): string {
  if (!text) return ''
  const out = text
    .replace(/\d+(?:[.:：．]\d+)*/g, (token) => (/^0\d|\D/.test(token) ? token : numberToChinese(token)))
    .replace(/([\u4e00-\u9fff])[ \t]+(?=[\u4e00-\u9fff])/g, '$1')
  return out.length <= 4000 ? out : text
}

/**
 * Inspect an editable MOSS `layout` canvas for compile blockers (aligned with `compileLayout`)
 * and composition craft pitfalls distilled from dsh-moss-workbench.
 */
export function lintLayoutCanvas(canvas: ProjectCanvas, context: LayoutLintContext = {}): LayoutLintReport {
  const issues: LayoutLintIssue[] = []
  const W = canvas.width
  const H = canvas.height

  // 1. Canvas dimensions must be positive multiples of 16 (matches compileLayout)
  const validW = Number.isInteger(W) && W > 0 && W % 16 === 0
  const validH = Number.isInteger(H) && H > 0 && H % 16 === 0
  if (!validW || !validH) {
    const { width: targetWidth, height: targetHeight, valid, anchors } = snapDimensions(canvas, W, H)
    issues.push({
      id: 'canvas-dims-not-16',
      code: 'CANVAS_DIMS_NOT_16',
      severity: 'error',
      title: `画面尺寸 ${W}×${H} 不是 16 的倍数`,
      message: valid
        ? `MOSS 要求宽高都为 16 的倍数，可一键对齐为 ${targetWidth}×${targetHeight}。`
        : '对齐后会超出尺寸或总像素限制，请先调整画面或锁定区域。',
      fix: valid ? { type: 'SNAP_CANVAS_DIMS', targetWidth, targetHeight } : null,
      blockedByLock: !valid && anchors.length > 0,
      relatedLayerIds: valid ? undefined : anchors,
    })
  }

  // 2. Overall description required (matches compileLayout + canvasDescription)
  const overallCaption = context.effectiveCaption?.trim() ?? (canvas.summary?.caption.trim() || canvas.prompt.trim())
  if (!overallCaption) {
    issues.push({
      id: 'empty-summary-caption',
      code: 'EMPTY_SUMMARY_CAPTION',
      severity: 'error',
      title: '画面缺少整体描述',
      message: '请先在左侧写一句整体画面描述，生成前必须填写。',
      fix: null,
    })
  }

  const visibleEntries = canvas.layers.map((layer, index) => ({ layer, index })).filter(({ layer }) => layer.visible !== false)

  // 3. Per-layer compile blockers & craft checks
  for (const { layer, index } of visibleEntries) {
    const displayNo = index + 1
    const [x1, y1, x2, y2] = layer.bbox
    const locked = Boolean(layer.locked)

    if (!layer.caption.trim()) {
      issues.push({
        id: issueId('empty-caption', layer.id),
        code: 'EMPTY_LAYER_CAPTION',
        severity: 'error',
        layerId: layer.id,
        title: `区域 #${displayNo} 还没有描述`,
        message: '请为该区域补充描述（例如人物造型、动作或物件质感），否则无法编译布局。',
        fix: null,
      })
    }

    if (layer.kind === 'text' && !layer.text?.trim()) {
      issues.push({
        id: issueId('empty-text', layer.id),
        code: 'EMPTY_TEXT_CONTENT',
        severity: 'error',
        layerId: layer.id,
        title: `文字区域 #${displayNo} 未填显示文字`,
        message: '文字区域必须填写「要显示的文字」内容。',
        fix: null,
      })
    }

    const outOfBounds =
      !Number.isFinite(x1) ||
      !Number.isFinite(y1) ||
      !Number.isFinite(x2) ||
      !Number.isFinite(y2) ||
      x1 < 0 ||
      y1 < 0 ||
      x2 > W ||
      y2 > H ||
      x1 >= x2 ||
      y1 >= y2

    if (outOfBounds) {
      issues.push({
        id: issueId('oob', layer.id),
        code: 'LAYER_OUT_OF_BOUNDS',
        severity: 'error',
        layerId: layer.id,
        title: `区域 #${displayNo} 越界或坐标倒置`,
        message: locked
          ? '该区域超出画面边界且已锁定；请解锁后再修复或手动调整。'
          : '区域框超出了当前画布范围或左右/上下倒置，可一键裁齐到画面内。',
        fix: locked ? null : { type: 'CLAMP_LAYER_BBOX', layerId: layer.id },
        blockedByLock: locked,
      })
      continue
    }

    const m = bboxMetrics(layer.bbox)
    const canvasArea = Math.max(1, W * H)
    const areaRatio = m.area / canvasArea

    if (m.w < TINY_EDGE_PX || m.h < TINY_EDGE_PX) {
      issues.push({
        id: issueId('tiny-box', layer.id),
        code: 'TINY_LAYER_BOX',
        severity: 'warn',
        layerId: layer.id,
        title: `区域 #${displayNo} 尺寸过小 (${Math.round(m.w)}×${Math.round(m.h)}px)`,
        message: locked
          ? '区域过小在 MOSS 中几乎无法生效（该区域已锁定，需解锁后调整）。'
          : `宽高不足 ${TINY_EDGE_PX}px 的区域容易被模型忽略，可一键扩展至至少 ${EXPAND_MIN_EDGE_PX}px。`,
        fix: locked ? null : { type: 'EXPAND_TINY_BOX', layerId: layer.id, minEdge: EXPAND_MIN_EDGE_PX },
        blockedByLock: locked,
      })
    }

    if (layer.kind === 'character' && areaRatio < 0.08 && CLOSEUP_HINT_RE.test(layer.caption)) {
      issues.push({
        id: issueId('closeup-object', layer.id),
        code: 'CLOSEUP_SHOULD_BE_OBJECT',
        severity: 'warn',
        layerId: layer.id,
        title: `区域 #${displayNo} 局部微距建议改为「物体」`,
        message: locked
          ? '小区域画眼/唇/手等微距用人物标签易多长头（该区域已锁定）。'
          : 'MOSS 在小框画眼/唇/手等局部微距时，用「人物」标签易多长一颗头，改为「物体」更稳。',
        fix: locked ? null : { type: 'SET_LAYER_KIND', layerId: layer.id, kind: 'object' },
        blockedByLock: locked,
      })
    }

    if (layer.kind === 'text') {
      const rawText = layer.text ?? ''
      if (CJK_RE.test(rawText) && /\d/.test(rawText) && normalizeVerticalChineseText(rawText) !== rawText) {
        const sample = rawText.match(/\d+/)?.[0] ?? ''
        issues.push({
          id: issueId('arabic-digits', layer.id),
          code: 'ARABIC_DIGITS_IN_BUBBLE',
          severity: 'warn',
          layerId: layer.id,
          title: `文字区域 #${displayNo} 含阿拉伯数字 "${sample}"`,
          message: locked
            ? '中文气泡中的阿拉伯数字渲染易扭曲（该区域已锁定）。'
            : 'MOSS 中文气泡渲染阿拉伯数字容易扭曲，可一键转为中文数字并清理字间空格。',
          fix: locked ? null : { type: 'NORMALIZE_BUBBLE_TEXT', layerId: layer.id },
          blockedByLock: locked,
        })
      }

      const charCount = Array.from(rawText.trim()).length
      if (charCount > NARROW_BUBBLE_MIN_CHARS && m.w < NARROW_BUBBLE_MIN_WIDTH && W >= NARROW_BUBBLE_MIN_WIDTH) {
        const minWidth = Math.min(NARROW_BUBBLE_TARGET_WIDTH, W)
        issues.push({
          id: issueId('narrow-bubble', layer.id),
          code: 'LONG_BUBBLE_TOO_NARROW',
          severity: 'warn',
          layerId: layer.id,
          title: `文字区域 #${displayNo} 长台词框偏窄 (${Math.round(m.w)}px)`,
          message: locked
            ? `超过 ${NARROW_BUBBLE_MIN_CHARS} 字的台词框宽不足 ${NARROW_BUBBLE_MIN_WIDTH}px 易吞字（该区域已锁定）。`
            : `超过 ${NARROW_BUBBLE_MIN_CHARS} 字的台词建议加宽至 ≥${minWidth}px，防止排版吞字。`,
          fix: locked ? null : { type: 'WIDEN_BUBBLE', layerId: layer.id, minWidth },
          blockedByLock: locked,
        })
      }
    }
  }

  // Include already aligned siblings so a third box cannot split them apart.
  const parent = visibleEntries.map((_, i) => i)
  function root(i: number): number {
    if (parent[i] !== i) parent[i] = root(parent[i]!)
    return parent[i]!
  }
  for (let i = 0; i < visibleEntries.length; i++) {
    const a = visibleEntries[i]!
    const ma = bboxMetrics(a.layer.bbox)
    if (ma.w <= 0 || ma.h <= 0) continue

    for (let j = i + 1; j < visibleEntries.length; j++) {
      const b = visibleEntries[j]!
      const mb = bboxMetrics(b.layer.bbox)
      if (mb.w <= 0 || mb.h <= 0) continue

      if (a.layer.kind !== 'text' && b.layer.kind !== 'text') {
        const horizDisjoint = ma.x2 <= mb.x1 + ROW_DISJOINT_TOLERANCE_PX || mb.x2 <= ma.x1 + ROW_DISJOINT_TOLERANCE_PX
        const yDiff = Math.abs(Math.round(ma.y1) - Math.round(mb.y1))
        if (horizDisjoint && yDiff <= ROW_SNAP_THRESHOLD_PX) parent[root(j)] = root(i)
      }

      if (a.layer.kind === b.layer.kind && (a.layer.kind === 'character' || a.layer.kind === 'text')) {
        const iou = boxIoU(a.layer.bbox, b.layer.bbox)
        if (iou >= SEVERE_OVERLAP_IOU) {
          issues.push({
            id: issueId('overlap', a.layer.id, b.layer.id),
            code: 'SEVERE_OVERLAP',
            severity: 'warn',
            layerId: a.layer.locked ? b.layer.id : a.layer.id,
            relatedLayerIds: [a.layer.id, b.layer.id],
            title: `区域 #${a.index + 1} 与 #${b.index + 1} 高度重叠 (${Math.round(iou * 100)}%)`,
            message: '两个同类型区域几乎重合，容易导致人物/文字互相串味或重复生成，请确认是否多余。',
            fix: null,
          })
        }
      }
    }
  }

  const groups = new Map<number, ProjectLayer[]>()
  visibleEntries.forEach(({ layer }, i) => {
    const key = root(i)
    const group = groups.get(key) ?? []
    group.push(layer)
    groups.set(key, group)
  })
  for (const group of groups.values()) {
    const tops = group.map((l) => l.bbox[1])
    if (new Set(tops).size < 2) continue
    const anchors = new Set(group.filter((l) => l.locked).map((l) => l.bbox[1]))
    const targetY = anchors.values().next().value ?? Math.min(...tops)
    const fits = targetY >= 0 && group.every((l) => l.locked || targetY + (l.bbox[3] - l.bbox[1]) <= H)
    const blockedByLock = anchors.size > 1 || (!fits && anchors.size > 0)
    const layerIds = group.map((l) => l.id)
    issues.push({
      id: issueId('row-ymin', ...layerIds),
      code: 'ROW_YMIN_MISALIGNED',
      severity: 'warn',
      layerId: group.find((l) => !l.locked)?.id ?? layerIds[0],
      relatedLayerIds: layerIds,
      title: `${group.length} 个并排区域顶部错位`,
      message: blockedByLock
        ? '锁定位置冲突或对齐后会越界，请先解锁并调整。'
        : !fits
          ? '请先调整越界区域。'
          : `保持高度，将顶部对齐到 y=${targetY}px。`,
      fix: blockedByLock || !fits ? null : { type: 'SNAP_ROW_YMIN', layerIds, targetY },
      blockedByLock,
    })
  }
  const errorCount = issues.filter((item) => item.severity === 'error').length
  const warnCount = issues.filter((item) => item.severity === 'warn').length
  const fixableCount = issues.filter((item) => item.fix !== null).length
  return {
    ok: errorCount === 0,
    errorCount,
    warnCount,
    fixableCount,
    safeAutoFixCount: issues.filter((item) => safeAutoFix(item.fix)).length,
    issues,
  }
}

function applySingleFix(canvas: ProjectCanvas, fix: LayoutLintFix): { canvas: ProjectCanvas; changed: boolean; skippedLocked: string[] } {
  const skippedLocked: string[] = []
  const W = canvas.width
  const H = canvas.height

  const updateLayer = (layerId: string, updater: (layer: ProjectLayer) => ProjectLayer): { canvas: ProjectCanvas; changed: boolean } => {
    let changed = false
    const layers = canvas.layers.map((layer) => {
      if (layer.id !== layerId || layer.visible === false) return layer
      if (layer.locked) {
        skippedLocked.push(layer.id)
        return layer
      }
      const next = updater(layer)
      if (next !== layer) changed = true
      return next
    })
    return { canvas: changed ? { ...canvas, layers } : canvas, changed }
  }

  switch (fix.type) {
    case 'SNAP_CANVAS_DIMS': {
      const { width: nextW, height: nextH, valid, anchors } = snapDimensions(canvas, fix.targetWidth, fix.targetHeight)
      if (!valid) return { canvas, changed: false, skippedLocked: anchors }
      if (nextW === W && nextH === H) return { canvas, changed: false, skippedLocked }
      const layers = canvas.layers.map((layer) => {
        if (layer.locked || layer.visible === false) return layer
        return { ...layer, bbox: clampBbox(layer.bbox, nextW, nextH) }
      })
      return { canvas: { ...canvas, width: nextW, height: nextH, layers }, changed: true, skippedLocked }
    }
    case 'CLAMP_LAYER_BBOX': {
      const res = updateLayer(fix.layerId, (layer) => {
        const nextBox = clampBbox(layer.bbox, W, H)
        if (nextBox.every((v, idx) => v === layer.bbox[idx])) return layer
        return { ...layer, bbox: nextBox }
      })
      return { ...res, skippedLocked }
    }
    case 'SET_LAYER_KIND': {
      const res = updateLayer(fix.layerId, (layer) => (layer.kind === fix.kind ? layer : { ...layer, kind: fix.kind }))
      return { ...res, skippedLocked }
    }
    case 'NORMALIZE_BUBBLE_TEXT': {
      const res = updateLayer(fix.layerId, (layer) => {
        const normalized = normalizeVerticalChineseText(layer.text ?? '')
        if (normalized === (layer.text ?? '')) return layer
        return { ...layer, text: normalized }
      })
      return { ...res, skippedLocked }
    }
    case 'WIDEN_BUBBLE': {
      const targetW = Math.min(Math.max(16, Math.round(fix.minWidth)), W)
      const res = updateLayer(fix.layerId, (layer) => {
        const m = bboxMetrics(layer.bbox)
        if (m.w >= targetW) return layer
        const x1 = Math.round(clamp(m.cx - targetW / 2, 0, Math.max(0, W - targetW)))
        const x2 = Math.min(W, x1 + targetW)
        return { ...layer, bbox: [x1, Math.round(m.y1), x2, Math.round(m.y2)] }
      })
      return { ...res, skippedLocked }
    }
    case 'EXPAND_TINY_BOX': {
      const minEdge = Math.min(Math.max(16, Math.round(fix.minEdge)), Math.min(W, H))
      const res = updateLayer(fix.layerId, (layer) => {
        const m = bboxMetrics(layer.bbox)
        const nextW = Math.max(Math.round(m.w), minEdge)
        const nextH = Math.max(Math.round(m.h), minEdge)
        if (nextW === Math.round(m.w) && nextH === Math.round(m.h)) return layer
        const x1 = Math.round(clamp(m.cx - nextW / 2, 0, Math.max(0, W - nextW)))
        const y1 = Math.round(clamp(m.cy - nextH / 2, 0, Math.max(0, H - nextH)))
        return { ...layer, bbox: [x1, y1, Math.min(W, x1 + nextW), Math.min(H, y1 + nextH)] }
      })
      return { ...res, skippedLocked }
    }
    case 'SNAP_ROW_YMIN': {
      const targetIds = new Set(fix.layerIds)
      const { targetY } = fix
      let changed = false
      const layers = canvas.layers.map((layer) => {
        if (!targetIds.has(layer.id) || layer.visible === false) return layer
        if (layer.locked) {
          skippedLocked.push(layer.id)
          return layer
        }
        const [x1, y1, x2, y2] = layer.bbox
        const nextY2 = targetY + (y2 - y1)
        if (y1 === targetY || targetY < 0 || nextY2 > H) return layer
        changed = true
        return { ...layer, bbox: [x1, targetY, x2, nextY2] as ProjectLayer['bbox'] }
      })
      return { canvas: changed ? { ...canvas, layers } : canvas, changed, skippedLocked }
    }
  }
}

/**
 * Apply one specific lint issue fix by id (or direct fix payload), preserving locked layers.
 */
export function applyLayoutLintFix(
  canvas: ProjectCanvas,
  issueIdOrFix: string | LayoutLintFix,
  context: LayoutLintContext = {},
): LayoutLintApplyResult {
  const skipped = new Set<string>()
  let fix: LayoutLintFix | null = null
  let fixId = 'direct'

  if (typeof issueIdOrFix === 'string') {
    fixId = issueIdOrFix
    const initial = lintLayoutCanvas(canvas, context)
    const found = initial.issues.find((item) => item.id === issueIdOrFix)
    if (!found) {
      return { canvas, changed: false, appliedFixIds: [], skippedLockedLayerIds: [], report: initial }
    }
    if (!found.fix) {
      if (found.blockedByLock) {
        if (found.relatedLayerIds?.length) found.relatedLayerIds.forEach((id) => skipped.add(id))
        else if (found.layerId) skipped.add(found.layerId)
      }
      return {
        canvas,
        changed: false,
        appliedFixIds: [],
        skippedLockedLayerIds: canvas.layers.filter((l) => l.locked && skipped.has(l.id)).map((l) => l.id),
        report: initial,
      }
    }
    fix = found.fix
  } else {
    fix = issueIdOrFix
    fixId = fix.type
  }

  const res = applySingleFix(canvas, fix)
  res.skippedLocked.forEach((id) => skipped.add(id))
  return {
    canvas: res.canvas,
    changed: res.changed,
    appliedFixIds: res.changed ? [fixId] : [],
    skippedLockedLayerIds: [...skipped],
    report: lintLayoutCanvas(res.canvas, context),
  }
}

/** Resolve geometry in dependency order, committing only a fixed point for one-step undo. */
export function applyAllSafeLayoutFixes(canvas: ProjectCanvas, context: LayoutLintContext = {}): LayoutLintApplyResult {
  let current = canvas
  const applied = new Set<string>()
  const skipped = new Set<string>()
  const locked = new Set(canvas.layers.filter((l) => l.locked).map((l) => l.id))
  const initial = lintLayoutCanvas(canvas, context)
  let report = initial

  // After resizing, clamping and growing, rows can only merge: translations preserve
  // horizontal adjacency and every member of an aligned group shares the same top.
  for (let pass = 0; pass <= canvas.layers.length + 3; pass++) {
    const resize = report.issues.some((i) => i.fix?.type === 'SNAP_CANVAS_DIMS')
    const adjustBoxes = report.issues.some((i) => safeAutoFix(i.fix) && i.fix.type !== 'SNAP_ROW_YMIN')
    let passChanged = false
    for (const issue of report.issues) {
      if (issue.blockedByLock) {
        for (const id of issue.relatedLayerIds ?? [issue.layerId]) if (id && locked.has(id)) skipped.add(id)
      }
      if (!safeAutoFix(issue.fix)) continue
      if (resize && issue.fix.type !== 'SNAP_CANVAS_DIMS') continue
      if (adjustBoxes && issue.fix.type === 'SNAP_ROW_YMIN') continue
      const res = applySingleFix(current, issue.fix)
      res.skippedLocked.forEach((id) => skipped.add(id))
      if (res.changed) {
        current = res.canvas
        applied.add(issue.id)
        passChanged = true
      }
    }
    if (!passChanged) {
      const changed =
        current.width !== canvas.width ||
        current.height !== canvas.height ||
        current.layers.some((layer, i) => layer.bbox.some((n, j) => n !== canvas.layers[i]!.bbox[j]))
      return {
        canvas: changed ? current : canvas,
        changed,
        appliedFixIds: changed ? [...applied] : [],
        skippedLockedLayerIds: [...skipped],
        report,
      }
    }
    report = lintLayoutCanvas(current, context)
  }
  // Malformed inputs (e.g. duplicate layer ids) must not commit a partial cycle.
  return { canvas, changed: false, appliedFixIds: [], skippedLockedLayerIds: [...skipped], report: initial }
}
