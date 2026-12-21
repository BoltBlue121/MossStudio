import { describe, expect, it } from 'vitest'
import type { MossBotStickyCard } from '@shared/mossBot'
import { parseStickyRegions, parseStickySizeHint } from '../../../src/renderer/src/pages/mossBot/regionParser'

function makeCard(patch: Partial<MossBotStickyCard> = {}): MossBotStickyCard {
  return {
    id: 's1',
    kind: 'custom',
    title: '空间布局',
    summary: '',
    body: '',
    tone: 'warn',
    x: 0,
    y: 0,
    w: 320,
    h: 220,
    expanded: true,
    createdAt: '2026-12-21T00:00:00.000Z',
    updatedAt: '2026-12-21T00:00:00.000Z',
    ...patch,
  }
}

describe('mossBot regionParser', () => {
  it('parses valid character, object, and text normalized regions', () => {
    const res = parseStickyRegions(
      makeCard({
        fields: [
          { id: '1', label: '主体站位', value: 'x=0.1 y=0.15 w=0.35 h=0.75 | 白衬衫少女' },
          { id: '2', label: '物体布局', value: 'x:0.55, y:0.4, w:0.3, h:0.4 | caption: 海边护栏与路灯' },
          { id: '3', label: '画面文字', value: 'x=0.2 y=0.05 w=0.6 h=0.1 | text: 夏夜海风' },
        ],
      }),
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.regions).toHaveLength(3)
    expect(res.regions[0]).toMatchObject({ kind: 'character', caption: '白衬衫少女', bbox: { x: 0.1, y: 0.15, w: 0.35, h: 0.75 } })
    expect(res.regions[1]).toMatchObject({ kind: 'object', caption: '海边护栏与路灯' })
    expect(res.regions[2]).toMatchObject({ kind: 'text', text: '夏夜海风' })
  })

  it('rejects out-of-bounds, ambiguous, NaN, and over-limit region batches all-or-nothing', () => {
    const oob = parseStickyRegions(
      makeCard({
        body: 'x=0.1 y=0.1 w=0.2 h=0.2 | 合法\nx=0.8 y=0.1 w=0.4 h=0.2 | 越界',
      }),
    )
    expect(oob.ok).toBe(false)

    const ambiguous = parseStickyRegions(makeCard({ body: 'x=0.1 x=0.2 y=0.1 w=0.2 h=0.2 | 歧义' }))
    expect(ambiguous.ok).toBe(false)

    const nanLine = parseStickyRegions(makeCard({ body: 'x=NaN y=0.1 w=0.2 h=0.2 | 非法' }))
    expect(nanLine.ok).toBe(false)

    const overLimit = parseStickyRegions(makeCard({ body: 'x=0.1 y=0.1 w=0.2 h=0.2 | 合法' }), 32)
    expect(overLimit.ok).toBe(false)

    // Missing `x` still triggers rejection instead of silently skipping.
    const missingX = parseStickyRegions(makeCard({ body: 'y=0.2 w=0.3 h=0.4 | 缺 x' }))
    expect(missingX.ok).toBe(false)

    // Leading `text:` prefix does not leak coordinates into rendered text.
    const prefixedText = parseStickyRegions(makeCard({ body: 'text: x=0.1 y=0.1 w=0.5 h=0.2 | 海报标题' }))
    expect(prefixedText.ok).toBe(true)
    if (prefixedText.ok) {
      expect(prefixedText.regions[0]).toMatchObject({ kind: 'text', text: '海报标题', caption: '海报标题' })
    }

    // Invalid existingCount fails closed.
    expect(parseStickyRegions(makeCard({ body: 'x=0.1 y=0.1 w=0.2 h=0.2 | 合法' }), Number.NaN).ok).toBe(false)
    expect(parseStickyRegions(makeCard({ body: 'x=0.1 y=0.1 w=0.2 h=0.2 | 合法' }), -1).ok).toBe(false)
  })

  it('parses size hints cleanly', () => {
    expect(parseStickySizeHint('1024×1536')).toEqual({ width: 1024, height: 1536 })
    expect(parseStickySizeHint('832x1216')).toEqual({ width: 832, height: 1216 })
    expect(parseStickySizeHint('auto')).toBeNull()
  })
})
