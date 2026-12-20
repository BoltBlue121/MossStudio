import { CheckSquare, Image as ImageIcon, Plus, SlidersHorizontal, Sparkles, StickyNote, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { MossBotBoard, MossBotStickyCard, MossBotStickyKind, MossBotStickyTemplate } from '@shared/mossBot'
import type { ProjectCanvas } from '@shared/types'
import { Popover } from '../../components/common/Popover'
import { Button, IconButton } from '../../components/ui'
import { cardRect, type Rect } from '../studio/boardLayout'
import { rectLinkPath, stickyDimensions } from './boardMath'
import { StickyCard } from './StickyCard'

export interface BotBoardToolbarProps {
  templates: MossBotStickyTemplate[]
  linkingFromId: string | null
  onCancelLink: () => void
  onAddQuickCard: (kind: MossBotStickyKind) => void
  onAddTemplateCard: (template: MossBotStickyTemplate) => void
  onImportImage: () => void
  onDeleteTemplate: (templateId: string) => void
}

/**
 * Floating bottom-left sticky-note quick-add toolbar rendered inside `<Board />`
 * in Bot mode (kept away from top-center `Toolbar` and bottom-right `Minimap`).
 */
export function BotBoardToolbar({
  templates,
  linkingFromId,
  onCancelLink,
  onAddQuickCard,
  onAddTemplateCard,
  onImportImage,
  onDeleteTemplate,
}: BotBoardToolbarProps): React.JSX.Element {
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false)

  return (
    <>
      {linkingFromId ? (
        <div
          data-board-ui
          data-sticky-link-banner
          className="absolute bottom-16 left-4 z-20 flex items-center gap-2 rounded-xl bg-panel px-3 py-1.5 shadow-float"
        >
          <span className="text-caption text-ink">点击另一张便利贴或画布卡片即可建立或断开连线</span>
          <Button size="xs" tone="ghost" onClick={onCancelLink}>
            取消
          </Button>
        </div>
      ) : null}

      <div
        role="toolbar"
        aria-label="便利贴工具"
        data-board-ui
        data-bot-board-toolbar
        className="absolute bottom-4 left-4 z-20 flex items-center gap-1 rounded-xl bg-panel px-2 py-1.5 shadow-float"
      >
        <Button size="xs" tone="ghost" onClick={() => onAddQuickCard('note')} data-add-sticky="note">
          <StickyNote className="size-3.5" strokeWidth={1.6} />
          便利贴
        </Button>
        <Button size="xs" tone="ghost" onClick={() => onAddQuickCard('prompt')} data-add-sticky="prompt">
          <Sparkles className="size-3.5" strokeWidth={1.6} />
          配方卡
        </Button>
        <Button size="xs" tone="ghost" onClick={() => onAddQuickCard('checklist')} data-add-sticky="checklist">
          <CheckSquare className="size-3.5" strokeWidth={1.6} />
          清单
        </Button>
        <Button size="xs" tone="ghost" onClick={onImportImage} data-add-sticky="image">
          <ImageIcon className="size-3.5" strokeWidth={1.6} />
          图片
        </Button>
        <Popover
          open={templateMenuOpen}
          onOpenChange={setTemplateMenuOpen}
          role="dialog"
          label="自定义便利贴模板"
          trigger={({ toggle, ...triggerProps }) => (
            <Button {...triggerProps} size="xs" tone="ghost" onClick={toggle} data-add-sticky="custom">
              <SlidersHorizontal className="size-3.5" strokeWidth={1.6} />
              自定义
            </Button>
          )}
        >
          {(close) => (
            <div className="flex w-60 flex-col gap-1 p-1.5">
              {templates.map((tpl) => (
                <div key={tpl.id} className="flex items-center gap-1">
                  <button
                    type="button"
                    data-template-item={tpl.id}
                    onClick={() => {
                      onAddTemplateCard(tpl)
                      close()
                    }}
                    className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-caption text-ink transition-colors hover:bg-well"
                  >
                    <span className="truncate">{tpl.name}</span>
                    <span className="shrink-0 text-micro text-ink-2">{tpl.badge}</span>
                  </button>
                  {!tpl.builtin ? (
                    <IconButton label={`删除模板 ${tpl.name}`} className="size-7 shrink-0" onClick={() => onDeleteTemplate(tpl.id)}>
                      <X className="size-3.5" strokeWidth={1.6} />
                    </IconButton>
                  ) : null}
                </div>
              ))}
              <Button
                size="xs"
                tone="ghost"
                className="justify-start"
                data-add-custom-blank
                onClick={() => {
                  onAddQuickCard('custom')
                  close()
                }}
              >
                <Plus className="size-3.5" strokeWidth={1.6} />
                空白自定义便利贴
              </Button>
            </div>
          )}
        </Popover>
      </div>
    </>
  )
}

export interface BotBoardWorldProps {
  zoom: number
  board: MossBotBoard
  canvases: readonly ProjectCanvas[]
  selectedCardId: string | null
  linkingFromId: string | null
  onSelectCard: (id: string | null) => void
  onStartOrToggleLink: (cardId: string) => void
  onUpsertCard: (card: Partial<MossBotStickyCard>) => void
  onDeleteCard: (cardId: string) => void
  onSendToBot: (card: MossBotStickyCard) => void
  onSaveTemplate: (card: MossBotStickyCard) => void
  onOpenStudioCanvas: (canvasId: string) => void
  onOpenWorker: (threadId: string) => void
}

/**
 * Sticky-note and cross-layer link world rendered INSIDE `<Board />`'s transformed
 * world container, so sticky notes share the exact same coordinate space, pan, and
 * zoom as native Studio `CanvasCard`s.
 */
export function BotBoardWorld({
  zoom,
  board,
  canvases,
  selectedCardId,
  linkingFromId,
  onSelectCard,
  onStartOrToggleLink,
  onUpsertCard,
  onDeleteCard,
  onSendToBot,
  onSaveTemplate,
  onOpenStudioCanvas,
  onOpenWorker,
}: BotBoardWorldProps): React.JSX.Element {
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom

  const [dragState, setDragState] = useState<{
    mode: 'move' | 'resize'
    pointerId: number
    cardId: string
    startX: number
    startY: number
    origX: number
    origY: number
    origW: number
    origH: number
  } | null>(null)
  const [liveOverride, setLiveOverride] = useState<Record<string, { x: number; y: number; w: number; h: number }>>({})
  const liveOverrideRef = useRef(liveOverride)
  liveOverrideRef.current = liveOverride

  useEffect(() => {
    if (!dragState) return
    const clearOverride = (): void => {
      setLiveOverride((prev) => {
        const next = { ...prev }
        delete next[dragState.cardId]
        return next
      })
    }
    const onMove = (event: PointerEvent): void => {
      if (event.pointerId !== dragState.pointerId) return
      const z = Math.max(0.05, zoomRef.current)
      const dx = event.clientX - dragState.startX
      const dy = event.clientY - dragState.startY
      if (dragState.mode === 'move') {
        const x = Math.round(dragState.origX + dx / z)
        const y = Math.round(dragState.origY + dy / z)
        setLiveOverride((prev) => ({
          ...prev,
          [dragState.cardId]: { x, y, w: dragState.origW, h: dragState.origH },
        }))
      } else {
        const w = Math.max(220, Math.min(900, Math.round(dragState.origW + dx / z)))
        const h = Math.max(130, Math.min(900, Math.round(dragState.origH + dy / z)))
        setLiveOverride((prev) => ({
          ...prev,
          [dragState.cardId]: { x: dragState.origX, y: dragState.origY, w, h },
        }))
      }
    }
    const onUp = (event: PointerEvent): void => {
      if (event.pointerId !== dragState.pointerId) return
      const patch = liveOverrideRef.current[dragState.cardId]
      if (patch) onUpsertCard({ id: dragState.cardId, x: patch.x, y: patch.y, w: patch.w, h: patch.h })
      clearOverride()
      setDragState(null)
    }
    const onCancel = (event: PointerEvent): void => {
      if (event.pointerId !== dragState.pointerId) return
      clearOverride()
      setDragState(null)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
    }
  }, [dragState, onUpsertCard])

  const renderedCards = useMemo(
    () =>
      board.cards.map((card) => {
        const ov = liveOverride[card.id]
        return ov ? { ...card, ...ov } : card
      }),
    [board.cards, liveOverride],
  )

  const stickyById = useMemo(() => new Map(renderedCards.map((c) => [c.id, c])), [renderedCards])
  const canvasById = useMemo(() => new Map(canvases.map((c) => [c.id, c])), [canvases])

  const endpointRect = (id: string): { rect: Rect; isCanvas: boolean } | null => {
    const sticky = stickyById.get(id)
    if (sticky) {
      const dim = stickyDimensions(sticky)
      return { rect: { x: sticky.x, y: sticky.y, w: dim.w, h: dim.h }, isCanvas: false }
    }
    const canvas = canvasById.get(id)
    if (canvas) return { rect: cardRect(canvas), isCanvas: true }
    return null
  }

  return (
    <>
      <svg className="pointer-events-none absolute left-0 top-0 z-0 overflow-visible" width={1} height={1} aria-hidden="true">
        {board.links.map((link) => {
          const from = endpointRect(link.fromId)
          const to = endpointRect(link.toId)
          if (!from || !to) return null
          const crossLayer = from.isCanvas !== to.isCanvas
          const { d, mx, my } = rectLinkPath(from.rect, to.rect)
          return (
            <g key={link.id} data-sticky-link={link.id} data-cross-layer={crossLayer || undefined}>
              <path
                d={d}
                fill="none"
                stroke={crossLayer ? 'var(--accent)' : 'var(--ink-3)'}
                strokeWidth={2}
                strokeLinecap="round"
                strokeDasharray={crossLayer ? '6 4' : undefined}
              />
              {link.label ? (
                <text x={mx} y={my - 6} textAnchor="middle" fill={crossLayer ? 'var(--accent)' : 'var(--ink-2)'} fontSize={12}>
                  {link.label}
                </text>
              ) : null}
            </g>
          )
        })}
      </svg>

      {renderedCards.map((card) => (
        <StickyCard
          key={card.id}
          card={card}
          selected={selectedCardId === card.id}
          linkingFrom={linkingFromId === card.id}
          onSelect={() => {
            if (linkingFromId && linkingFromId !== card.id) {
              onStartOrToggleLink(card.id)
              return
            }
            onSelectCard(card.id)
          }}
          onStartDrag={(event) => {
            if (event.button !== 0) return
            event.stopPropagation()
            onSelectCard(card.id)
            setDragState({
              mode: 'move',
              pointerId: event.pointerId,
              cardId: card.id,
              startX: event.clientX,
              startY: event.clientY,
              origX: card.x,
              origY: card.y,
              origW: card.w,
              origH: card.h,
            })
          }}
          onStartResize={(event) => {
            if (event.button !== 0) return
            event.stopPropagation()
            setDragState({
              mode: 'resize',
              pointerId: event.pointerId,
              cardId: card.id,
              startX: event.clientX,
              startY: event.clientY,
              origX: card.x,
              origY: card.y,
              origW: card.w,
              origH: card.h,
            })
          }}
          onUpdate={(patch) => onUpsertCard({ id: card.id, ...patch })}
          onDelete={() => onDeleteCard(card.id)}
          onStartLink={() => onStartOrToggleLink(card.id)}
          onSendToBot={onSendToBot}
          onSaveTemplate={onSaveTemplate}
          onOpenStudio={(c) => {
            if (c.studioCanvasId) onOpenStudioCanvas(c.studioCanvasId)
          }}
          onOpenWorker={onOpenWorker}
        />
      ))}
    </>
  )
}
