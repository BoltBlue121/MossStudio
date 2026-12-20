import type { MossBotStickyCard } from '@shared/mossBot'

export interface BotBoardView {
  zoom: number
  pan: { x: number; y: number }
}

export const BOT_ZOOM_MIN = 0.35
export const BOT_ZOOM_MAX = 2.0
export const EXPANDED_MIN_WIDTH = 380
export const EXPANDED_MIN_HEIGHT = 280

export function clampBotZoom(zoom: number): number {
  return Math.min(BOT_ZOOM_MAX, Math.max(BOT_ZOOM_MIN, zoom))
}

/** Effective unscaled dimensions of a sticky card, accounting for its expanded state. */
export function stickyDimensions(
  card: Pick<MossBotStickyCard, 'w' | 'h' | 'expanded'> & Partial<Pick<MossBotStickyCard, 'kind' | 'fields'>>,
): { w: number; h: number } {
  if (!card.expanded) return { w: card.w, h: card.h }
  const minH = card.fields?.length ? 460 : card.kind === 'prompt' ? 380 : EXPANDED_MIN_HEIGHT
  return {
    w: Math.max(card.w, EXPANDED_MIN_WIDTH),
    h: Math.max(card.h, minH),
  }
}

export function zoomBotBoardAround(view: BotBoardView, px: number, py: number, factor: number): BotBoardView {
  const zoom = clampBotZoom(view.zoom * factor)
  if (zoom === view.zoom) return view
  const ratio = zoom / view.zoom
  return {
    zoom,
    pan: {
      x: px - (px - view.pan.x) * ratio,
      y: py - (py - view.pan.y) * ratio,
    },
  }
}

export function toBotBoardPoint(view: BotBoardView, viewportX: number, viewportY: number): { x: number; y: number } {
  return {
    x: (viewportX - view.pan.x) / view.zoom,
    y: (viewportY - view.pan.y) / view.zoom,
  }
}

/** Fit every sticky card inside the viewport with comfortable margins, never zooming above 100%. */
export function fitBotBoard(
  viewport: { width: number; height: number },
  cards: readonly MossBotStickyCard[],
  padding = { top: 72, side: 32, bottom: 32 },
): BotBoardView {
  if (!cards.length || viewport.width <= 0 || viewport.height <= 0) {
    return { zoom: 1, pan: { x: padding.side, y: padding.top } }
  }
  const boxes = cards.map((card) => {
    const { w, h } = stickyDimensions(card)
    return { left: card.x, top: card.y, right: card.x + w, bottom: card.y + h }
  })
  const left = Math.min(...boxes.map((b) => b.left))
  const top = Math.min(...boxes.map((b) => b.top))
  const right = Math.max(...boxes.map((b) => b.right))
  const bottom = Math.max(...boxes.map((b) => b.bottom))
  const bw = Math.max(1, right - left)
  const bh = Math.max(1, bottom - top)
  const availW = Math.max(1, viewport.width - padding.side * 2)
  const availH = Math.max(1, viewport.height - padding.top - padding.bottom)
  const zoom = clampBotZoom(Math.min(1, availW / bw, availH / bh))
  return {
    zoom,
    pan: {
      x: Math.round(padding.side + (availW - bw * zoom) / 2 - left * zoom),
      y: Math.round(padding.top + (availH - bh * zoom) / 2 - top * zoom),
    },
  }
}

/** True when a sticky card overlaps the visible board viewport (used for viewport culling). */
export function isStickyInViewport(
  card: MossBotStickyCard,
  view: BotBoardView,
  viewport: { width: number; height: number },
  margin = 40,
): boolean {
  if (viewport.width <= 0 || viewport.height <= 0) return true
  const { w, h } = stickyDimensions(card)
  const left = card.x * view.zoom + view.pan.x
  const top = card.y * view.zoom + view.pan.y
  const right = left + w * view.zoom
  const bottom = top + h * view.zoom
  return right >= -margin && left <= viewport.width + margin && bottom >= -margin && top <= viewport.height + margin
}

export interface BoardRect {
  x: number
  y: number
  w: number
  h: number
}

/** Smooth cubic Bezier path between the centres of two board rectangles (sticky or native canvas). */
export function rectLinkPath(from: BoardRect, to: BoardRect): { d: string; mx: number; my: number } {
  const x1 = from.x + from.w / 2
  const y1 = from.y + from.h / 2
  const x2 = to.x + to.w / 2
  const y2 = to.y + to.h / 2
  const dx = Math.max(48, Math.abs(x2 - x1) * 0.4)
  const d = `M ${x1} ${y1} C ${x1 + (x2 >= x1 ? dx : -dx)} ${y1}, ${x2 - (x2 >= x1 ? dx : -dx)} ${y2}, ${x2} ${y2}`
  return { d, mx: (x1 + x2) / 2, my: (y1 + y2) / 2 }
}

/** Smooth cubic Bezier path between the centres of two sticky cards in board coordinates. */
export function stickyLinkPath(from: MossBotStickyCard, to: MossBotStickyCard): { d: string; mx: number; my: number } {
  const a = stickyDimensions(from)
  const b = stickyDimensions(to)
  return rectLinkPath({ x: from.x, y: from.y, w: a.w, h: a.h }, { x: to.x, y: to.y, w: b.w, h: b.h })
}
