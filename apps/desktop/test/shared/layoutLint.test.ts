import { describe, expect, it } from 'vitest'
import type { ProjectCanvas } from '@shared/types'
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

describe('P2-06 layoutLint: composition linter & safe undoable auto-fix', () => {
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
    expect(fixed.report.issues).toHaveLength(0)

    const byId = new Map(fixed.canvas.layers.map((l) => [l.id, l]))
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
