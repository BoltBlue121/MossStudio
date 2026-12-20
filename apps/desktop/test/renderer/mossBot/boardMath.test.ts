import { describe, expect, it } from 'vitest'
import type { MossBotStickyCard } from '@shared/mossBot'
import {
  BOT_ZOOM_MAX,
  BOT_ZOOM_MIN,
  EXPANDED_MIN_HEIGHT,
  EXPANDED_MIN_WIDTH,
  clampBotZoom,
  fitBotBoard,
  isStickyInViewport,
  rectLinkPath,
  stickyDimensions,
  stickyLinkPath,
  toBotBoardPoint,
  zoomBotBoardAround,
} from '../../../src/renderer/src/pages/mossBot/boardMath'

function card(patch: Partial<MossBotStickyCard> = {}): MossBotStickyCard {
  return {
    id: 'c1',
    kind: 'note',
    title: 'Note',
    summary: 'Summary',
    body: 'Body',
    tone: 'surface',
    x: 40,
    y: 40,
    w: 280,
    h: 180,
    expanded: false,
    createdAt: '2026-12-21T00:00:00.000Z',
    updatedAt: '2026-12-21T00:00:00.000Z',
    ...patch,
  }
}

describe('mossBot boardMath', () => {
  it('clamps zoom bounds and zooms smoothly around the cursor anchor', () => {
    expect(clampBotZoom(0.1)).toBe(BOT_ZOOM_MIN)
    expect(clampBotZoom(5)).toBe(BOT_ZOOM_MAX)

    const view = { zoom: 1, pan: { x: 40, y: 60 } }
    const before = toBotBoardPoint(view, 300, 200)
    const zoomed = zoomBotBoardAround(view, 300, 200, 1.5)
    const after = toBotBoardPoint(zoomed, 300, 200)
    expect(after.x).toBeCloseTo(before.x, 6)
    expect(after.y).toBeCloseTo(before.y, 6)
  })

  it('expands collapsed sticky dimensions to at least the expanded minimum', () => {
    expect(stickyDimensions(card({ w: 280, h: 180, expanded: false }))).toEqual({ w: 280, h: 180 })
    expect(stickyDimensions(card({ w: 280, h: 180, expanded: true }))).toEqual({
      w: EXPANDED_MIN_WIDTH,
      h: EXPANDED_MIN_HEIGHT,
    })
    expect(stickyDimensions(card({ w: 500, h: 420, expanded: true }))).toEqual({ w: 500, h: 420 })
  })

  it('fits cards inside the viewport without zooming above 100%', () => {
    const empty = fitBotBoard({ width: 900, height: 600 }, [])
    expect(empty.zoom).toBe(1)

    const wide = [card({ id: 'a', x: 0, y: 0, w: 300, h: 200 }), card({ id: 'b', x: 1400, y: 800, w: 300, h: 200 })]
    const fitted = fitBotBoard({ width: 800, height: 600 }, wide)
    expect(fitted.zoom).toBeLessThan(1)
    expect(fitted.zoom).toBeGreaterThanOrEqual(BOT_ZOOM_MIN)
    for (const c of wide) {
      expect(isStickyInViewport(c, fitted, { width: 800, height: 600 })).toBe(true)
    }
  })

  it('culls offscreen cards and builds cubic bezier link paths', () => {
    const view = { zoom: 1, pan: { x: 0, y: 0 } }
    expect(isStickyInViewport(card({ x: 2000, y: 2000 }), view, { width: 800, height: 600 })).toBe(false)
    expect(isStickyInViewport(card({ x: 100, y: 100 }), view, { width: 800, height: 600 })).toBe(true)

    const link = stickyLinkPath(card({ x: 0, y: 0, w: 200, h: 100 }), card({ x: 400, y: 200, w: 200, h: 100 }))
    expect(link.d.startsWith('M 100 50 C ')).toBe(true)
    expect(link.mx).toBe(300)
    expect(link.my).toBe(150)

    const cross = rectLinkPath({ x: 0, y: 0, w: 200, h: 200 }, { x: 400, y: 100, w: 300, h: 200 })
    expect(cross.d.startsWith('M 100 100 C ')).toBe(true)
    expect(cross.mx).toBe(325)
    expect(cross.my).toBe(150)
  })
})
