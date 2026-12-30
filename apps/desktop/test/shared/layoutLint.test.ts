import { describe, expect, it } from 'vitest'
import type { ProjectCanvas, ProjectLayer } from '@shared/types'
import {
  applyAllSafeLayoutFixes,
  applyLayoutLintFix,
  lintLayoutCanvas,
  normalizeVerticalChineseText,
  numberToChinese,
} from '@shared/layoutLint'
import { compileLayout } from '@renderer/lib/layout'

function makeLayout(overrides: Partial<ProjectCanvas> = {}): ProjectCanvas {
  return {
    id: 'layout-1',
    kind: 'layout',
    title: '测试画面',
    x: 0,
    y: 0,
    width: 1024,
    height: 1536,
    summary: { caption: 'A dramatic anime corridor scene.', meta: ['comic'], canvas: 'multi_panel' },
    prompt: 'A dramatic anime corridor scene.',
    negative: '',
    seed: 1,
    steps: 28,
    cfg: 3.5,
    layers: [],
    ...overrides,
  }
}

function box(index: number, top: number, locked = false): ProjectLayer {
  return {
    id: String(index).repeat(120),
    kind: 'character',
    caption: 'wearing a coat',
    bbox: [index * 200, top, index * 200 + 160, top + 120],
    visible: true,
    locked,
    opacity: 1,
  }
}

describe('P2-06 layoutLint: composition linter & safe undoable auto-fix', () => {
  it('preserves newlines, codes, prices and clock times and refuses overflow', () => {
    expect(normalizeVerticalChineseText('编号007，时间10:05，价格3.14元\n第 15 章\n你\t好\n')).toBe(
      '编号007，时间10:05，价格3.14元\n第十五章\n你好\n',
    )
    const text = '字'.repeat(3997) + '720'
    expect(normalizeVerticalChineseText(text)).toBe(text)
    const canvas = makeLayout({ layers: [{ ...box(0, 0), kind: 'text', text }] })
    expect(applyLayoutLintFix(canvas, { type: 'NORMALIZE_BUBBLE_TEXT', layerId: canvas.layers[0]!.id }).changed).toBe(false)
    expect(lintLayoutCanvas(makeLayout({ layers: [box(0, 0)] })).issues).toEqual([])
    for (const caption of ['eyes', 'ears', 'feet', 'close-up', 'hands', 'lips', 'fingers'])
      expect(lintLayoutCanvas(makeLayout({ layers: [{ ...box(0, 0), caption }] })).issues[0]?.code).toBe('CLOSEUP_SHOULD_BE_OBJECT')
  })

  it('reads effective descriptions without writing them into the local card', () => {
    const canvas = makeLayout({ summary: { caption: '  ', meta: [], canvas: 'single' } })
    expect(lintLayoutCanvas(canvas).ok).toBe(true)
    const local = { ...canvas, prompt: '', width: 1025 }
    expect(lintLayoutCanvas(local).issues.some((i) => i.code === 'EMPTY_SUMMARY_CAPTION')).toBe(true)
    const res = applyAllSafeLayoutFixes(local, { effectiveCaption: 'wired style' })
    expect(res.report.ok).toBe(true)
    expect(res.canvas.prompt).toBe('')
    expect(res.canvas.summary.caption).toBe('  ')
  })

  it('rounds up for locked extents without touching hidden layers and blocks over-budget snaps', () => {
    const locked: ProjectLayer = { ...box(0, 0, true), bbox: [800, 0, 1025, 1025] }
    const hidden: ProjectLayer = { ...box(1, 0), visible: false, bbox: [-5, 0, 1600, 1800] }
    const canvas = makeLayout({ width: 1025, height: 1025, layers: [locked, hidden] })
    const fixed = applyAllSafeLayoutFixes(canvas)
    expect(fixed.canvas).toMatchObject({ width: 1040, height: 1040, layers: [locked, hidden] })
    expect(fixed.report.ok).toBe(true)
    expect(applyLayoutLintFix(canvas, { type: 'CLAMP_LAYER_BBOX', layerId: hidden.id }).changed).toBe(false)
    const huge = applyAllSafeLayoutFixes({ ...canvas, height: 4096 })
    expect(huge.changed).toBe(false)
    expect(huge.report.issues[0]).toMatchObject({ fix: null, blockedByLock: true })
    expect(huge.skippedLockedLayerIds).toEqual([locked.id])
  })

  it.each([
    [false, false],
    [true, false],
    [true, true],
  ])('groups [0,9,18] once, with locked ends %s and %s', (left, right) => {
    const canvas = makeLayout({ layers: [box(0, 0, left), box(1, 9), box(2, 18, right)] })
    const issues = lintLayoutCanvas(canvas).issues
    expect(issues).toHaveLength(1)
    const row = issues[0]!
    expect(row.id.length).toBeLessThanOrEqual(64)
    expect(lintLayoutCanvas({ ...canvas, layers: [...canvas.layers].reverse() }).issues[0]?.id).toBe(row.id)
    expect(row.layerId).toBe(canvas.layers[left ? 1 : 0]!.id)
    const fixed = applyAllSafeLayoutFixes(canvas)
    if (left && right) {
      expect(row).toMatchObject({ fix: null, blockedByLock: true })
      expect(fixed.canvas).toBe(canvas)
      expect(fixed.skippedLockedLayerIds).toEqual([canvas.layers[0]!.id, canvas.layers[2]!.id])
    } else {
      expect(fixed.appliedFixIds).toEqual([row.id])
      expect(fixed.canvas.layers.map((l) => l.bbox[1])).toEqual([0, 0, 0])
      expect(fixed.canvas.layers.map((l) => l.bbox[3])).toEqual([120, 120, 120])
      expect(applyLayoutLintFix(canvas, row.id).canvas).toEqual(fixed.canvas)
    }
    const again = applyAllSafeLayoutFixes(fixed.canvas)
    expect(again.changed).toBe(false)
    expect(again.canvas).toBe(fixed.canvas)
    expect(again.appliedFixIds).toEqual([])
  })
  it('converts Arabic numerals and trims CJK spaces for Chinese bubbles', () => {
    expect(numberToChinese('0')).toBe('零')
    expect(numberToChinese('15')).toBe('十五')
    expect(numberToChinese('720')).toBe('七百二十')
    expect(numberToChinese('10050')).toBe('一万零五十')
    expect(normalizeVerticalChineseText('第 720 号 警报！')).toBe('第七百二十号警报！')
  })

  it('catches compile blockers and aligns 100% with compileLayout after auto-fix', () => {
    const broken = makeLayout({
      width: 1020,
      height: 1530,
      summary: { caption: 'A clean test scene.', meta: [], canvas: 'single' },
      layers: [
        {
          id: 'l-oob',
          kind: 'character',
          caption: 'silver-haired saintess standing on the left',
          bbox: [-20, 40, 500, 1600],
          visible: true,
          locked: false,
          opacity: 1,
        },
      ],
    })

    const before = lintLayoutCanvas(broken)
    expect(before.ok).toBe(false)
    expect(before.issues.map((i) => i.code)).toEqual(expect.arrayContaining(['CANVAS_DIMS_NOT_16', 'LAYER_OUT_OF_BOUNDS']))

    const fixed = applyAllSafeLayoutFixes(broken)
    expect(fixed.changed).toBe(true)
    expect(fixed.canvas.width % 16).toBe(0)
    expect(fixed.canvas.height % 16).toBe(0)
    expect(fixed.report.ok).toBe(true)
    expect(fixed.report.errorCount).toBe(0)

    const compiled = compileLayout({
      width: fixed.canvas.width,
      height: fixed.canvas.height,
      summary: fixed.canvas.summary,
      items: fixed.canvas.layers.map((layer) => ({
        id: layer.id,
        label: layer.kind,
        caption: layer.caption,
        text: layer.text,
        bbox: layer.bbox,
        visible: layer.visible,
        locked: layer.locked,
      })),
    })
    expect(compiled.ok, compiled.errors.join('; ')).toBe(true)
  })

  it('detects and fixes row y1 misalignment, closeup character tag, narrow bubble, Chinese bubble digits, and tiny box', () => {
    const canvas = makeLayout({
      layers: [
        {
          id: 'panel-left',
          kind: 'character',
          caption: 'left character upper body',
          bbox: [32, 100, 480, 620],
          visible: true,
          locked: false,
          opacity: 1,
        },
        {
          id: 'panel-right',
          kind: 'character',
          caption: 'right character upper body',
          bbox: [520, 112, 980, 620],
          visible: true,
          locked: false,
          opacity: 1,
        },
        {
          id: 'eye-closeup',
          kind: 'character',
          caption: '眼部微距特写，金色瞳孔收缩',
          bbox: [40, 700, 260, 860],
          visible: true,
          locked: false,
          opacity: 1,
        },
        {
          id: 'cn-bubble',
          kind: 'text',
          caption: 'vertical Chinese dialogue bubble',
          text: '第 15 章的最后防线绝对不能退后半步！',
          bbox: [760, 700, 910, 1040],
          visible: true,
          locked: false,
          opacity: 1,
        },
        {
          id: 'en-title',
          kind: 'text',
          caption: 'English poster title',
          text: 'CHAPTER 2026',
          bbox: [40, 1200, 400, 1300],
          visible: true,
          locked: false,
          opacity: 1,
        },
        {
          id: 'tiny-prop',
          kind: 'object',
          caption: 'small glowing ruby gem',
          bbox: [500, 1200, 520, 1220],
          visible: true,
          locked: false,
          opacity: 1,
        },
      ],
    })

    const report = lintLayoutCanvas(canvas)
    const codes = report.issues.map((i) => i.code)
    expect(codes).toEqual(
      expect.arrayContaining([
        'ROW_YMIN_MISALIGNED',
        'CLOSEUP_SHOULD_BE_OBJECT',
        'ARABIC_DIGITS_IN_BUBBLE',
        'LONG_BUBBLE_TOO_NARROW',
        'TINY_LAYER_BOX',
      ]),
    )
    // English title "CHAPTER 2026" must NOT be flagged for Chinese numeral conversion
    expect(report.issues.some((i) => i.layerId === 'en-title')).toBe(false)

    const fixed = applyAllSafeLayoutFixes(canvas)
    expect(fixed.changed).toBe(true)
    expect(fixed.report.issues.map((i) => i.code)).toEqual(['CLOSEUP_SHOULD_BE_OBJECT', 'ARABIC_DIGITS_IN_BUBBLE'])
    expect(fixed.report.safeAutoFixCount).toBe(0)
    expect(fixed.canvas.layers[2]!.kind).toBe('character')
    expect(fixed.canvas.layers[3]!.text).toBe(canvas.layers[3]!.text)
    const retyped = applyLayoutLintFix(fixed.canvas, fixed.report.issues[0]!.id)
    const normalized = applyLayoutLintFix(retyped.canvas, fixed.report.issues[1]!.id)
    expect(normalized.report.issues).toHaveLength(0)
    const byId = new Map(normalized.canvas.layers.map((l) => [l.id, l]))
    expect(byId.get('panel-left')!.bbox[1]).toBe(byId.get('panel-right')!.bbox[1])
    expect(byId.get('eye-closeup')!.kind).toBe('object')
    expect(byId.get('cn-bubble')!.text).toBe('第十五章的最后防线绝对不能退后半步！')
    expect(byId.get('cn-bubble')!.bbox[2] - byId.get('cn-bubble')!.bbox[0]).toBeGreaterThanOrEqual(220)
    expect(byId.get('tiny-prop')!.bbox[2] - byId.get('tiny-prop')!.bbox[0]).toBeGreaterThanOrEqual(64)
  })

  it('strictly preserves locked layers across single and bulk auto-fix and reports them as skipped', () => {
    const lockedBox: [number, number, number, number] = [-10, 100, 200, 300]
    const canvas = makeLayout({
      layers: [
        {
          id: 'locked-oob',
          kind: 'character',
          caption: 'locked character box',
          bbox: [...lockedBox],
          visible: true,
          locked: true,
          opacity: 1,
        },
        {
          id: 'locked-bubble',
          kind: 'text',
          caption: 'locked Chinese bubble',
          text: '倒计时 3 秒！',
          bbox: [700, 100, 960, 360],
          visible: true,
          locked: true,
          opacity: 1,
        },
        {
          id: 'unlocked-row-mate',
          kind: 'character',
          caption: 'unlocked side character',
          bbox: [500, 110, 900, 500],
          visible: true,
          locked: false,
          opacity: 1,
        },
      ],
    })

    const report = lintLayoutCanvas(canvas)
    const oobIssue = report.issues.find((i) => i.layerId === 'locked-oob')!
    expect(oobIssue.blockedByLock).toBe(true)
    expect(oobIssue.fix).toBeNull()

    // Even direct fix invocation must refuse to mutate a locked layer
    const directAttempt = applyLayoutLintFix(canvas, { type: 'CLAMP_LAYER_BBOX', layerId: 'locked-oob' })
    expect(directAttempt.changed).toBe(false)
    expect(directAttempt.skippedLockedLayerIds).toContain('locked-oob')
    expect(directAttempt.canvas.layers[0]!.bbox).toEqual(lockedBox)

    const bulk = applyAllSafeLayoutFixes(canvas)
    expect(bulk.skippedLockedLayerIds).toEqual(expect.arrayContaining(['locked-oob', 'locked-bubble']))
    expect(bulk.canvas.layers[0]!.bbox).toEqual(lockedBox)
    expect(bulk.canvas.layers[1]!.text).toBe('倒计时 3 秒！')
    // Unlocked row mate should snap to locked-oob's y1=100 while locked-oob stays untouched
    expect(bulk.canvas.layers[2]!.bbox[1]).toBe(100)
  })

  it('flags severe overlap between same-kind character layers without auto-deleting them', () => {
    const canvas = makeLayout({
      layers: [
        {
          id: 'c1',
          kind: 'character',
          caption: 'heroine front',
          bbox: [100, 100, 600, 900],
          visible: true,
          locked: false,
          opacity: 1,
        },
        {
          id: 'c2',
          kind: 'character',
          caption: 'duplicate heroine',
          bbox: [110, 110, 595, 895],
          visible: true,
          locked: false,
          opacity: 1,
        },
      ],
    })

    const report = lintLayoutCanvas(canvas)
    const overlap = report.issues.find((i) => i.code === 'SEVERE_OVERLAP')
    expect(overlap).toBeDefined()
    expect(overlap?.fix).toBeNull()

    const fixed = applyAllSafeLayoutFixes(canvas)
    expect(fixed.canvas.layers).toHaveLength(2)
  })
})
