import {
  Bot,
  CheckSquare,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Plus,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  StickyNote,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { MossBotBoard, MossBotStickyCard, MossBotStickyKind, MossBotStickyTemplate } from '@shared/mossBot'
import type { ProjectCanvas } from '@shared/types'
import { Popover } from '../../components/common/Popover'
import { Button, IconButton, cn } from '../../components/ui'
import { cardRect, type Rect } from '../studio/boardLayout'
import { rectLinkPath, stickyDimensions } from './boardMath'
import { getBotManagementPanel, getTemplateIcon, getTemplateToneDot } from './stickyMeta'
import { StickyCard, type StickyLiveSummary } from './StickyCard'

export interface BotBoardToolbarProps {
  open?: boolean
  stickyCount: number
  stickiesVisible: boolean
  onToggleStickies: () => void
  templates: MossBotStickyTemplate[]
  linkingFromId: string | null
  onCancelLink: () => void
  onAddQuickCard: (kind: MossBotStickyKind) => void
  onAddTemplateCard: (template: MossBotStickyTemplate) => void
  onImportImage: () => void
  onDeleteTemplate: (templateId: string) => void
  onManageTemplates?: () => void
}

/**
 * Floating bottom-center sticky-note creation dock rendered inside `<Board />`
 * in Bot mode (kept away from top-center `Toolbar` and bottom-right `Minimap`).
 */
export function BotBoardToolbar({
  open = true,
  stickyCount,
  stickiesVisible,
  onToggleStickies,
  templates,
  linkingFromId,
  onCancelLink,
  onAddQuickCard,
  onAddTemplateCard,
  onImportImage,
  onDeleteTemplate,
  onManageTemplates,
}: BotBoardToolbarProps): React.JSX.Element | null {
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false)
  const visibleTemplates = templates.filter((tpl) => !tpl.hidden)
  const studioTemplates = visibleTemplates.filter((tpl) => tpl.builtin && tpl.category !== 'bot')
  const botTemplates = visibleTemplates.filter((tpl) => tpl.builtin && tpl.category === 'bot')
  const customTemplates = visibleTemplates.filter((tpl) => !tpl.builtin)

  return (
    <div
      data-board-ui
      data-open={open ? 'true' : 'false'}
      aria-hidden={!open || undefined}
      inert={!open}
      className={
        open
          ? 'studio-bot-dock pointer-events-none absolute inset-x-0 bottom-4 z-20 flex translate-y-0 scale-100 flex-col items-center gap-2 px-4 opacity-100'
          : 'studio-bot-dock pointer-events-none absolute inset-x-0 bottom-4 z-20 flex translate-y-7 scale-[0.94] flex-col items-center gap-2 px-4 opacity-0'
      }
    >
      {linkingFromId ? (
        <div
          data-board-ui
          data-sticky-link-banner
          className="pointer-events-auto flex items-center gap-2 rounded-2xl bg-surface px-3 py-1.5 shadow-float"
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
        className="pointer-events-auto flex items-center gap-1 rounded-2xl bg-surface px-2.5 py-1.5 shadow-float"
      >
        <span aria-hidden="true" className="mr-0.5 flex size-6 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
          <Bot className="size-3.5" strokeWidth={1.7} />
        </span>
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
            <Button
              {...triggerProps}
              size="xs"
              tone="ghost"
              className="bg-accent-soft text-ink enabled:hover:bg-well"
              onClick={toggle}
              data-add-sticky="custom"
            >
              <SlidersHorizontal className="size-3.5 text-accent" strokeWidth={1.6} />
              自定义
            </Button>
          )}
        >
          {(close) => (
            <div className="flex max-h-96 w-72 flex-col gap-1 overflow-y-auto p-2">
              <span className="px-1.5 pt-0.5 text-micro font-medium text-ink-2">MossStudio 功能便签</span>
              {studioTemplates.map((tpl) => {
                const Icon = getTemplateIcon(tpl.icon)
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    data-template-item={tpl.id}
                    onClick={() => {
                      onAddTemplateCard(tpl)
                      close()
                    }}
                    className="flex items-start gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-well"
                  >
                    <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', getTemplateToneDot(tpl.tone))} aria-hidden="true" />
                    <Icon className="mt-0.5 size-3.5 shrink-0 text-ink-2" strokeWidth={1.6} aria-hidden="true" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="flex items-center justify-between gap-2 text-caption font-medium text-ink">
                        <span className="truncate">{tpl.name}</span>
                        <span className="shrink-0 text-micro font-normal text-ink-2">{tpl.badge}</span>
                      </span>
                      {tpl.description ? <span className="truncate text-micro text-ink-2">{tpl.description}</span> : null}
                    </span>
                  </button>
                )
              })}
              {botTemplates.length ? (
                <>
                  <span className="mt-1 px-1.5 pt-1 text-micro font-medium text-ink-2">Bot 管理索引页</span>
                  {botTemplates.map((tpl) => {
                    const Icon = getTemplateIcon(tpl.icon)
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        data-template-item={tpl.id}
                        onClick={() => {
                          onAddTemplateCard(tpl)
                          close()
                        }}
                        className="flex items-start gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-well"
                      >
                        <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', getTemplateToneDot(tpl.tone))} aria-hidden="true" />
                        <Icon className="mt-0.5 size-3.5 shrink-0 text-ink-2" strokeWidth={1.6} aria-hidden="true" />
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="flex items-center justify-between gap-2 text-caption font-medium text-ink">
                            <span className="truncate">{tpl.name}</span>
                            <span className="shrink-0 text-micro font-normal text-ink-2">{tpl.badge}</span>
                          </span>
                          {tpl.description ? <span className="truncate text-micro text-ink-2">{tpl.description}</span> : null}
                        </span>
                      </button>
                    )
                  })}
                </>
              ) : null}
              {customTemplates.length ? (
                <>
                  <span className="mt-1 px-1.5 pt-1 text-micro font-medium text-ink-2">自定义种类</span>
                  {customTemplates.map((tpl) => {
                    const Icon = getTemplateIcon(tpl.icon)
                    return (
                      <div key={tpl.id} className="flex items-center gap-1">
                        <button
                          type="button"
                          data-template-item={tpl.id}
                          onClick={() => {
                            onAddTemplateCard(tpl)
                            close()
                          }}
                          className="flex min-w-0 flex-1 items-start gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-well"
                        >
                          <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', getTemplateToneDot(tpl.tone))} aria-hidden="true" />
                          <Icon className="mt-0.5 size-3.5 shrink-0 text-ink-2" strokeWidth={1.6} aria-hidden="true" />
                          <span className="flex min-w-0 flex-1 flex-col">
                            <span className="flex items-center justify-between gap-2 text-caption font-medium text-ink">
                              <span className="truncate">{tpl.name}</span>
                              <span className="shrink-0 text-micro font-normal text-ink-2">{tpl.badge}</span>
                            </span>
                            {tpl.description ? <span className="truncate text-micro text-ink-2">{tpl.description}</span> : null}
                          </span>
                        </button>
                        <IconButton label={`删除模板 ${tpl.name}`} className="size-7 shrink-0" onClick={() => onDeleteTemplate(tpl.id)}>
                          <X className="size-3.5" strokeWidth={1.6} />
                        </IconButton>
                      </div>
                    )
                  })}
                </>
              ) : null}
              <Button
                size="xs"
                tone="ghost"
                className="mt-1 justify-start"
                data-add-custom-blank
                onClick={() => {
                  onAddQuickCard('custom')
                  close()
                }}
              >
                <Plus className="size-3.5" strokeWidth={1.6} />
                空白自定义便利贴
              </Button>
              {onManageTemplates ? (
                <Button
                  size="xs"
                  tone="secondary"
                  className="justify-start"
                  data-manage-templates-btn
                  onClick={() => {
                    close()
                    onManageTemplates()
                  }}
                >
                  <Settings2 className="size-3.5" strokeWidth={1.6} />
                  管理便利贴种类…
                </Button>
              ) : null}
            </div>
          )}
        </Popover>
        <Button
          size="xs"
          tone={stickiesVisible ? 'ghost' : 'secondary'}
          aria-pressed={stickiesVisible}
          title={stickiesVisible ? '隐藏便利贴图层' : '显示便利贴图层'}
          onClick={onToggleStickies}
          data-bot-toggle-stickies
        >
          {stickiesVisible ? <Eye className="size-3.5" strokeWidth={1.6} /> : <EyeOff className="size-3.5" strokeWidth={1.6} />}
          <span>{stickiesVisible ? `显隐 ${stickyCount}` : `已隐藏 ${stickyCount}`}</span>
        </Button>
      </div>
    </div>
  )
}

export interface BotBoardWorldProps {
  zoom: number
  board: MossBotBoard
  canvases: readonly ProjectCanvas[]
  selectedCardId: string | null
  linkingFromId: string | null
  stickiesVisible?: boolean
  recentlyUpdatedIds?: ReadonlySet<string>
  /** Live reactive summaries for the 4 Bot management index cards. */
  liveSummaries?: Partial<Record<'memory' | 'skills' | 'templates' | 'console', StickyLiveSummary>>
  onSelectCard: (id: string | null) => void
  onStartOrToggleLink: (cardId: string) => void
  onUpsertCard: (card: Partial<MossBotStickyCard>) => void
  onSendToBot: (card: MossBotStickyCard) => void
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
  stickiesVisible = true,
  recentlyUpdatedIds,
  liveSummaries,
  onSelectCard,
  onStartOrToggleLink,
  onUpsertCard,
  onSendToBot,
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
    <div
      data-sticky-layer
      data-visible={stickiesVisible ? 'true' : 'false'}
      aria-hidden={!stickiesVisible || undefined}
      inert={!stickiesVisible}
      className={stickiesVisible ? 'studio-bot-world scale-100 opacity-100' : 'studio-bot-world pointer-events-none scale-[0.96] opacity-0'}
    >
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

      {renderedCards.map((card) => {
        const panel = getBotManagementPanel(card.templateId)
        return (
          <StickyCard
            key={card.id}
            card={card}
            selected={selectedCardId === card.id}
            linkingFrom={linkingFromId === card.id}
            recentlyUpdated={recentlyUpdatedIds?.has(card.id)}
            liveSummary={panel ? liveSummaries?.[panel] : undefined}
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
            onStartLink={() => onStartOrToggleLink(card.id)}
            onSendToBot={onSendToBot}
            onOpenWorker={onOpenWorker}
          />
        )
      })}
    </div>
  )
}
