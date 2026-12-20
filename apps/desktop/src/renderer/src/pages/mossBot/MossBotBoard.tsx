import {
  CheckSquare,
  Image as ImageIcon,
  Maximize,
  Minus,
  PencilLine,
  Plus,
  SlidersHorizontal,
  Sparkles,
  StickyNote,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import type { MossBotBoard, MossBotBoardSummary, MossBotStickyCard, MossBotStickyKind, MossBotStickyTemplate } from '@shared/mossBot'
import { Button, EmptyState, IconButton, Input, Select, cn } from '../../components/ui'
import { Popover } from '../../components/common/Popover'
import {
  fitBotBoard,
  isStickyInViewport,
  stickyDimensions,
  stickyLinkPath,
  toBotBoardPoint,
  zoomBotBoardAround,
  type BotBoardView,
} from './boardMath'
import { StickyCard } from './StickyCard'

export interface MossBotBoardProps {
  board: MossBotBoard
  boards: MossBotBoardSummary[]
  templates: MossBotStickyTemplate[]
  selectedCardId: string | null
  focusRequest?: { cardId: string; nonce: number } | null
  onSelectCard: (id: string | null) => void
  onSelectBoard: (boardId: string) => void
  onCreateBoard: (title: string) => void
  onUpsertCard: (card: Partial<MossBotStickyCard>) => void
  onDeleteCard: (cardId: string) => void
  onToggleLink: (fromId: string, toId: string) => void
  onImportImage: () => void
  onSaveTemplate: (card: MossBotStickyCard) => void
  onDeleteTemplate: (templateId: string) => void
  onSendToBot: (card: MossBotStickyCard) => void
  onOpenStudio: (card?: MossBotStickyCard) => void
  onOpenWorker: (threadId: string) => void
}

export function MossBotBoardView({
  board,
  boards,
  templates,
  selectedCardId,
  focusRequest,
  onSelectCard,
  onSelectBoard,
  onCreateBoard,
  onUpsertCard,
  onDeleteCard,
  onToggleLink,
  onImportImage,
  onSaveTemplate,
  onDeleteTemplate,
  onSendToBot,
  onOpenStudio,
  onOpenWorker,
}: MossBotBoardProps): React.JSX.Element {
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [view, setView] = useState<BotBoardView>({ zoom: 1, pan: { x: 32, y: 72 } })
  const viewRef = useRef(view)
  viewRef.current = view

  const [linkingFromId, setLinkingFromId] = useState<string | null>(null)
  const [newBoardOpen, setNewBoardOpen] = useState(false)
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false)
  const [newBoardTitle, setNewBoardTitle] = useState('')
  const fittedBoardRef = useRef<string | null>(null)
  const lastFocusNonceRef = useRef<number | null>(null)

  const [dragState, setDragState] = useState<{
    mode: 'pan' | 'move' | 'resize'
    cardId?: string
    startX: number
    startY: number
    origX: number
    origY: number
    origW?: number
    origH?: number
  } | null>(null)
  const [liveOverride, setLiveOverride] = useState<Record<string, { x: number; y: number; w: number; h: number }>>({})
  const liveOverrideRef = useRef(liveOverride)
  liveOverrideRef.current = liveOverride

  useLayoutEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const update = (): void => {
      const rect = el.getBoundingClientRect()
      setSize({ width: Math.round(rect.width), height: Math.round(rect.height) })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const fit = useCallback(() => {
    if (size.width <= 0 || size.height <= 0) return
    setView(fitBotBoard(size, board.cards))
  }, [size, board.cards])

  useEffect(() => {
    if (size.width <= 0 || size.height <= 0) return
    if (fittedBoardRef.current === board.id) return
    fittedBoardRef.current = board.id
    setView(fitBotBoard(size, board.cards))
  }, [board.id, board.cards, size])

  useEffect(() => {
    if (!focusRequest || size.width <= 0 || size.height <= 0) return
    if (lastFocusNonceRef.current === focusRequest.nonce) return
    const card = board.cards.find((item) => item.id === focusRequest.cardId)
    if (!card) return
    lastFocusNonceRef.current = focusRequest.nonce
    setView(fitBotBoard(size, [card]))
  }, [focusRequest, board.cards, size])

  // Smooth zoom around cursor on wheel.
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const onWheel = (event: WheelEvent): void => {
      // Allow scrollable expanded textareas/lists inside sticky cards to scroll naturally.
      const target = event.target as HTMLElement | null
      if (target?.closest('textarea, [data-sticky-expanded="true"]') && !event.ctrlKey) return
      event.preventDefault()
      const rect = el.getBoundingClientRect()
      const factor = Math.exp(-event.deltaY * 0.0014)
      setView((current) => zoomBotBoardAround(current, event.clientX - rect.left, event.clientY - rect.top, factor))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // Pointer drag for panning, moving sticky notes, or resizing sticky notes.
  useEffect(() => {
    if (!dragState) return
    const onMove = (event: globalThis.PointerEvent): void => {
      const dx = event.clientX - dragState.startX
      const dy = event.clientY - dragState.startY
      if (dragState.mode === 'pan') {
        setView((current) => ({ ...current, pan: { x: Math.round(dragState.origX + dx), y: Math.round(dragState.origY + dy) } }))
      } else if (dragState.mode === 'move' && dragState.cardId) {
        const z = viewRef.current.zoom
        const x = Math.round(dragState.origX + dx / z)
        const y = Math.round(dragState.origY + dy / z)
        setLiveOverride((prev) => ({ ...prev, [dragState.cardId!]: { x, y, w: dragState.origW ?? 280, h: dragState.origH ?? 180 } }))
      } else if (dragState.mode === 'resize' && dragState.cardId) {
        const z = viewRef.current.zoom
        const w = Math.max(220, Math.min(900, Math.round((dragState.origW ?? 280) + dx / z)))
        const h = Math.max(130, Math.min(900, Math.round((dragState.origH ?? 180) + dy / z)))
        setLiveOverride((prev) => ({ ...prev, [dragState.cardId!]: { x: dragState.origX, y: dragState.origY, w, h } }))
      }
    }
    const onUp = (): void => {
      if ((dragState.mode === 'move' || dragState.mode === 'resize') && dragState.cardId) {
        const patch = liveOverrideRef.current[dragState.cardId]
        if (patch) onUpsertCard({ id: dragState.cardId, x: patch.x, y: patch.y, w: patch.w, h: patch.h })
        setLiveOverride((prev) => {
          const next = { ...prev }
          delete next[dragState.cardId!]
          return next
        })
      }
      setDragState(null)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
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

  const visibleCards = useMemo(() => renderedCards.filter((card) => isStickyInViewport(card, view, size)), [renderedCards, view, size])

  const cardById = useMemo(() => new Map(renderedCards.map((c) => [c.id, c])), [renderedCards])

  const nextQuickSpot = (): { x: number; y: number } => {
    const center = toBotBoardPoint(view, Math.max(180, size.width / 2), Math.max(160, size.height / 2))
    let x = Math.round(center.x - 160)
    let y = Math.round(center.y - 110)
    // Shift down/right if a card already occupies this spot so newly added cards never cover existing ones.
    for (let attempt = 0; attempt < 24; attempt += 1) {
      const overlaps = renderedCards.some((c) => {
        const dim = stickyDimensions(c)
        return x < c.x + dim.w + 16 && x + 380 + 16 > c.x && y < c.y + dim.h + 16 && y + 280 + 16 > c.y
      })
      if (!overlaps) break
      y += 260
      if (attempt % 3 === 2) {
        x += 410
        y = Math.round(center.y - 110)
      }
    }
    return { x, y }
  }

  const addQuickCard = (kind: MossBotStickyKind): void => {
    const { x, y } = nextQuickSpot()
    const defaults: Record<MossBotStickyKind, Partial<MossBotStickyCard>> = {
      note: { kind: 'note', title: '新便利贴', body: '', expanded: true },
      prompt: { kind: 'prompt', title: '画面配方', body: '', tone: 'accent', expanded: true },
      checklist: {
        kind: 'checklist',
        title: '创作清单',
        checklist: [{ id: `chk-${Date.now().toString(36)}`, text: '确定构图与氛围', done: false }],
        expanded: true,
      },
      image: { kind: 'image', title: '参考图', body: '' },
      task: { kind: 'task', title: '任务卡', body: '' },
      custom: {
        kind: 'custom',
        badge: '自定义',
        title: '自定义便利贴',
        body: '',
        fields: [
          { id: `fld-${Date.now().toString(36)}-1`, label: '要点', value: '' },
          { id: `fld-${Date.now().toString(36)}-2`, label: '说明', value: '' },
        ],
        expanded: true,
      },
    }
    onUpsertCard({ ...defaults[kind], x, y })
  }

  const addTemplateCard = (template: MossBotStickyTemplate): void => {
    const { x, y } = nextQuickSpot()
    const stamp = Date.now().toString(36)
    onUpsertCard({
      kind: 'custom',
      title: template.name,
      badge: template.badge,
      tone: template.tone,
      templateId: template.id,
      body: template.defaultBody ?? '',
      fields: template.fields.map((field, index) => ({
        id: `fld-${stamp}-${index}`,
        label: field.label,
        value: '',
        ...(field.multiline ? { multiline: true } : {}),
      })),
      expanded: true,
      x,
      y,
    })
  }

  const startPan = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 && event.button !== 1) return
    onSelectCard(null)
    setLinkingFromId(null)
    setDragState({ mode: 'pan', startX: event.clientX, startY: event.clientY, origX: view.pan.x, origY: view.pan.y })
  }

  const handleLinkClick = (cardId: string): void => {
    if (!linkingFromId) {
      setLinkingFromId(cardId)
      return
    }
    if (linkingFromId === cardId) {
      setLinkingFromId(null)
      return
    }
    onToggleLink(linkingFromId, cardId)
    setLinkingFromId(null)
  }

  const zoomStep = (factor: number): void => {
    setView((current) => zoomBotBoardAround(current, size.width / 2, size.height / 2, factor))
  }

  const gridSpacing = Math.max(16, Math.round(28 * view.zoom))

  return (
    <section aria-label="Moss Bot 无限画板" data-moss-bot-board className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-board">
      {/* Floating top toolbar */}
      <div className="pointer-events-none absolute inset-x-3 top-3 z-30 flex flex-wrap items-center gap-2">
        <div className="pointer-events-auto flex items-center gap-1.5 rounded-xl bg-panel px-2 py-1.5 shadow-float">
          <Select
            aria-label="切换画板"
            className="w-36"
            value={board.id}
            options={boards.map((b) => ({ value: b.id, label: `${b.title} (${b.cardCount})` }))}
            onValueChange={onSelectBoard}
          />
          <Popover
            open={newBoardOpen}
            onOpenChange={setNewBoardOpen}
            role="dialog"
            label="新建画板"
            trigger={({ toggle, ...triggerProps }) => (
              <IconButton {...triggerProps} label="新建画板" className="size-7" onClick={toggle}>
                <Plus className="size-4" strokeWidth={1.6} />
              </IconButton>
            )}
          >
            {(close) => (
              <div className="flex w-56 flex-col gap-2 p-1.5">
                <Input
                  aria-label="新画板名称"
                  value={newBoardTitle}
                  onChange={(e) => setNewBoardTitle(e.target.value)}
                  placeholder="输入新画板名称…"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && newBoardTitle.trim()) {
                      onCreateBoard(newBoardTitle.trim())
                      setNewBoardTitle('')
                      close()
                    }
                  }}
                />
                <Button
                  size="xs"
                  onClick={() => {
                    if (!newBoardTitle.trim()) return
                    onCreateBoard(newBoardTitle.trim())
                    setNewBoardTitle('')
                    close()
                  }}
                >
                  创建画板
                </Button>
              </div>
            )}
          </Popover>
        </div>

        <div className="pointer-events-auto flex items-center gap-1 rounded-xl bg-panel px-2 py-1.5 shadow-float">
          <Button size="xs" tone="ghost" onClick={() => addQuickCard('note')} data-add-sticky="note">
            <StickyNote className="size-3.5" strokeWidth={1.6} />
            便利贴
          </Button>
          <Button size="xs" tone="ghost" onClick={() => addQuickCard('prompt')} data-add-sticky="prompt">
            <Sparkles className="size-3.5" strokeWidth={1.6} />
            配方卡
          </Button>
          <Button size="xs" tone="ghost" onClick={() => addQuickCard('checklist')} data-add-sticky="checklist">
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
                        addTemplateCard(tpl)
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
                    addQuickCard('custom')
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

        <div className="flex-1" />

        <div className="pointer-events-auto flex items-center gap-1 rounded-xl bg-panel px-2 py-1.5 shadow-float">
          <IconButton label="缩小画板" className="size-7" onClick={() => zoomStep(0.85)}>
            <Minus className="size-3.5" strokeWidth={1.6} />
          </IconButton>
          <button
            type="button"
            onClick={() => setView((v) => ({ ...v, zoom: 1 }))}
            className="min-w-[42px] rounded-md px-1 text-center text-caption text-ink-2 hover:bg-well hover:text-ink"
          >
            {Math.round(view.zoom * 100)}%
          </button>
          <IconButton label="放大画板" className="size-7" onClick={() => zoomStep(1.18)}>
            <Plus className="size-3.5" strokeWidth={1.6} />
          </IconButton>
          <IconButton label="适应全部便利贴" className="size-7" onClick={fit}>
            <Maximize className="size-3.5" strokeWidth={1.6} />
          </IconButton>
          <Button size="xs" tone="ghost" onClick={() => onOpenStudio()}>
            <PencilLine className="size-3.5" strokeWidth={1.6} />
            创作页
          </Button>
        </div>
      </div>

      {/* Infinite pan/zoom canvas */}
      <div
        ref={viewportRef}
        onPointerDown={startPan}
        className={cn('relative min-h-0 flex-1 overflow-hidden', dragState?.mode === 'pan' ? 'cursor-grabbing' : 'cursor-grab')}
      >
        {/* Subtle tonal SVG dot grid */}
        <svg className="pointer-events-none absolute inset-0 size-full" aria-hidden="true">
          <defs>
            <pattern
              id="moss-bot-dots"
              width={gridSpacing}
              height={gridSpacing}
              patternUnits="userSpaceOnUse"
              x={view.pan.x % gridSpacing}
              y={view.pan.y % gridSpacing}
            >
              <circle cx={2} cy={2} r={1.2} fill="var(--well-strong)" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#moss-bot-dots)" />
        </svg>

        {board.cards.length === 0 ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
            <div className="pointer-events-auto max-w-sm">
              <EmptyState
                size="section"
                title="画板还是空的"
                description="在左侧和 Moss Bot 聊天让它整理灵感与配方，或者直接点上方按钮贴一张便利贴。"
                action={
                  <Button onClick={() => addQuickCard('note')}>
                    <StickyNote className="size-4" strokeWidth={1.6} />
                    新建便利贴
                  </Button>
                }
              />
            </div>
          </div>
        ) : null}

        {/* Transformed world layer */}
        <div
          className="absolute left-0 top-0 origin-top-left"
          style={{ transform: `translate3d(${view.pan.x}px, ${view.pan.y}px, 0) scale(${view.zoom})` }}
        >
          {/* SVG links between sticky cards */}
          <svg className="pointer-events-none absolute left-0 top-0 overflow-visible" width={1} height={1} aria-hidden="true">
            {board.links.map((link) => {
              const from = cardById.get(link.fromId)
              const to = cardById.get(link.toId)
              if (!from || !to) return null
              const { d, mx, my } = stickyLinkPath(from, to)
              return (
                <g key={link.id}>
                  <path d={d} fill="none" stroke="var(--ink-3)" strokeWidth={2} strokeLinecap="round" />
                  {link.label ? (
                    <text x={mx} y={my - 6} textAnchor="middle" fill="var(--ink-2)" fontSize={12}>
                      {link.label}
                    </text>
                  ) : null}
                </g>
              )
            })}
          </svg>

          {visibleCards.map((card) => (
            <StickyCard
              key={card.id}
              card={card}
              selected={selectedCardId === card.id}
              linkingFrom={linkingFromId === card.id}
              onSelect={() => {
                if (linkingFromId && linkingFromId !== card.id) {
                  onToggleLink(linkingFromId, card.id)
                  setLinkingFromId(null)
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
              onStartLink={() => handleLinkClick(card.id)}
              onSendToBot={onSendToBot}
              onSaveTemplate={onSaveTemplate}
              onOpenStudio={onOpenStudio}
              onOpenWorker={onOpenWorker}
            />
          ))}
        </div>
      </div>

      {linkingFromId ? (
        <div className="absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-xl bg-panel px-3 py-1.5 shadow-float">
          <span className="text-caption text-ink">点击另一张便利贴即可建立或断开连线</span>
          <Button size="xs" tone="ghost" onClick={() => setLinkingFromId(null)}>
            取消
          </Button>
        </div>
      ) : null}
    </section>
  )
}
