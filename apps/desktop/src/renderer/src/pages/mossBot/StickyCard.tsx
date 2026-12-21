import {
  CheckSquare,
  Image as ImageIcon,
  Link2,
  Maximize2,
  Minimize2,
  Send,
  SlidersHorizontal,
  Sparkles,
  Square,
  StickyNote,
  Workflow,
} from 'lucide-react'
import type { PointerEvent } from 'react'
import type { MossBotChecklistItem, MossBotStickyCard, MossBotStickyKind } from '@shared/mossBot'
import { openImagePreview } from '../../components/common/ImageLightbox'
import { Button, IconButton, Pill, cn } from '../../components/ui'
import { cloverUrl } from '../../lib/clover'
import { stickyDimensions } from './boardMath'
import { getBotManagementPanel, getTemplateToneBar, getTemplateToneHeader } from './stickyMeta'

const KIND_META: Record<MossBotStickyKind, { label: string; Icon: typeof StickyNote }> = {
  note: { label: '便签', Icon: StickyNote },
  prompt: { label: '配方', Icon: Sparkles },
  image: { label: '图片', Icon: ImageIcon },
  checklist: { label: '清单', Icon: CheckSquare },
  task: { label: '任务', Icon: Workflow },
  custom: { label: '自定义', Icon: SlidersHorizontal },
}

const DEFAULT_CARD_HEIGHT: Record<MossBotStickyKind, number> = {
  note: 180,
  prompt: 210,
  image: 250,
  checklist: 200,
  task: 165,
  custom: 215,
}

const TASK_PILL: Record<NonNullable<MossBotStickyCard['taskStatus']>, { tone: 'neutral' | 'accent' | 'ok' | 'danger'; label: string }> = {
  idle: { tone: 'neutral', label: '空闲' },
  running: { tone: 'accent', label: '执行中' },
  done: { tone: 'ok', label: '已完成' },
  error: { tone: 'danger', label: '失败' },
}

export interface StickyLiveSummary {
  headline: string
  lines: string[]
  status?: string
}

export interface StickyCardProps {
  card: MossBotStickyCard
  selected: boolean
  dragging?: boolean
  visible?: boolean
  linkingFrom: boolean
  recentlyUpdated?: boolean
  /** Reactive summary rendered strictly on Bot management index cards (never persisted to board JSON). */
  liveSummary?: StickyLiveSummary
  /** Live explicit height while the user drags the resize grip. */
  resizingHeight?: number
  onSelect: () => void
  onStartDrag: (event: PointerEvent<HTMLElement>) => void
  onStartResize: (event: PointerEvent<HTMLElement>) => void
  onUpdate: (patch: Partial<MossBotStickyCard>) => void
  onStartLink: () => void
  onSendToBot: (card: MossBotStickyCard) => void
  onOpenWorker?: (threadId: string) => void
}

/**
 * Calm, display-first physical stationery sticky card rendered on the open Bot
 * notebook canvas. All editing and real MossStudio actions live in the
 * auto-opening Left Sidebar inspector (`MossBotStickyInspector` / management panels).
 */
export function StickyCard({
  card,
  selected,
  dragging = false,
  visible = true,
  linkingFrom,
  recentlyUpdated = false,
  liveSummary,
  resizingHeight,
  onSelect,
  onStartDrag,
  onStartResize,
  onUpdate,
  onStartLink,
  onSendToBot,
  onOpenWorker,
}: StickyCardProps): React.JSX.Element {
  const { w } = stickyDimensions(card)
  const baseMinHeight = card.expanded ? 140 : 112
  const minHeightPx =
    resizingHeight !== undefined
      ? resizingHeight
      : card.h !== DEFAULT_CARD_HEIGHT[card.kind]
        ? Math.max(baseMinHeight, card.h)
        : baseMinHeight
  const { label, Icon } = KIND_META[card.kind]
  const displayBadge = card.badge?.trim() || label
  const managementPanel = getBotManagementPanel(card.templateId)
  const isIndexCard = managementPanel !== null
  const checklist = card.checklist ?? []
  const pictureUrl = card.imagePath ? cloverUrl(card.imagePath) : null
  const toneBar = getTemplateToneBar(card.tone)
  const toneHeader = getTemplateToneHeader(card.tone)

  const stopInteractive = (event: PointerEvent): void => {
    event.stopPropagation()
  }

  const toggleCheck = (id: string): void => {
    const next: MossBotChecklistItem[] = checklist.map((item) => (item.id === id ? { ...item, done: !item.done } : item))
    const completed = next.filter((item) => item.done).length
    onUpdate({ checklist: next, summary: `已完成 ${completed}/${next.length} 项` })
  }

  return (
    <article
      data-sticky-card={card.id}
      data-sticky-expanded={card.expanded ? 'true' : 'false'}
      data-sticky-index={isIndexCard ? managementPanel : undefined}
      data-sticky-pulse={recentlyUpdated ? 'true' : undefined}
      aria-hidden={!visible || undefined}
      inert={!visible}
      onPointerDown={(event) => {
        event.stopPropagation()
        onSelect()
      }}
      style={{ transform: `translate3d(${card.x}px, ${card.y}px, 0)`, width: `${w}px`, minHeight: `${minHeightPx}px` }}
      className={cn(
        'studio-sticky-note studio-bot-world group absolute left-0 top-0 flex flex-col bg-surface transition-[opacity,box-shadow]',
        isIndexCard ? 'rounded-l-sm rounded-r-xl pl-2' : 'rounded-xl',
        dragging
          ? 'z-[17] shadow-float ring-2 ring-accent'
          : selected || linkingFrom
            ? 'z-[14] shadow-float ring-2 ring-accent'
            : card.expanded
              ? 'z-[2] shadow-float'
              : 'z-[2]',
        !visible && 'pointer-events-none opacity-0',
        visible && 'opacity-100',
        recentlyUpdated && 'ring-2 ring-accent studio-bot-pulse',
      )}
    >
      {/* Distinct physical silhouette: side bookmark ribbon for Bot index cards vs top washi-tape for paper stickies */}
      {isIndexCard ? (
        <div aria-hidden="true" className={cn('pointer-events-none absolute inset-y-0 left-0 w-2 rounded-l-sm', toneBar)} />
      ) : (
        <div
          aria-hidden="true"
          className={cn(
            'studio-washi-tape pointer-events-none absolute -top-2 left-1/2 h-3.5 w-16 -translate-x-1/2 rounded-sm',
            toneHeader,
          )}
        />
      )}

      {/* Drag handle header */}
      <header
        onPointerDown={onStartDrag}
        className={cn(
          'flex cursor-grab items-center gap-1.5 px-3 pb-1.5 pt-2.5 active:cursor-grabbing',
          isIndexCard ? 'rounded-tr-xl' : 'rounded-t-xl',
        )}
      >
        <Icon className="size-3.5 shrink-0 text-ink-2" strokeWidth={1.6} aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-ui font-semibold text-ink">{card.title}</span>
        <span className={cn('inline-flex h-[18px] shrink-0 items-center rounded px-1.5 text-micro font-medium text-ink', toneHeader)}>
          {displayBadge}
        </span>
        {card.kind === 'task' && card.taskStatus ? (
          <Pill tone={TASK_PILL[card.taskStatus].tone}>{TASK_PILL[card.taskStatus].label}</Pill>
        ) : null}
      </header>

      {/* Calm, display-only content body */}
      <div className="flex min-h-0 flex-1 flex-col gap-2 px-3 pb-3 pt-0.5">
        {pictureUrl ? (
          <button
            type="button"
            onPointerDown={stopInteractive}
            onClick={() => openImagePreview({ path: card.imagePath!, title: card.title })}
            className="overflow-hidden rounded-lg bg-image-placeholder text-left"
          >
            <img src={pictureUrl} alt={card.title} className={cn('w-full object-cover', card.expanded ? 'max-h-56' : 'h-28')} />
          </button>
        ) : null}

        {isIndexCard && liveSummary ? (
          <div className="flex flex-col gap-1.5" data-sticky-live-summary>
            <div className="flex items-center justify-between gap-2 text-caption">
              <span className="min-w-0 truncate font-medium text-ink">{liveSummary.headline}</span>
              {liveSummary.status ? (
                <span className="shrink-0 rounded bg-well px-1.5 py-0.5 text-micro text-ink">{liveSummary.status}</span>
              ) : null}
            </div>
            {liveSummary.lines.map((line, index) => (
              <p key={index} className="line-clamp-2 text-caption text-ink-2 [overflow-wrap:anywhere]">
                {line}
              </p>
            ))}
          </div>
        ) : card.kind === 'checklist' && checklist.length > 0 ? (
          <div className="flex flex-col gap-1">
            {(card.expanded ? checklist : checklist.slice(0, 4)).map((item) => (
              <button
                key={item.id}
                type="button"
                onPointerDown={stopInteractive}
                onClick={() => toggleCheck(item.id)}
                className="flex items-center gap-1.5 rounded-md px-1 py-0.5 text-left text-caption text-ink hover:bg-well"
              >
                {item.done ? (
                  <CheckSquare className="size-3.5 shrink-0 text-ok" strokeWidth={1.6} />
                ) : (
                  <Square className="size-3.5 shrink-0 text-ink-3" strokeWidth={1.6} />
                )}
                <span className={cn('min-w-0', !card.expanded && 'truncate', item.done && 'text-ink-3 line-through')}>{item.text}</span>
              </button>
            ))}
            {!card.expanded && checklist.length > 4 ? (
              <span className="pl-1 text-micro text-ink-2">还有 {checklist.length - 4} 项…</span>
            ) : null}
          </div>
        ) : card.fields && card.fields.length > 0 ? (
          <dl className="flex flex-col gap-1.5">
            {(card.expanded ? card.fields : card.fields.slice(0, 4)).map((field) => (
              <div key={field.id} className="flex flex-col gap-0.5 text-caption">
                <dt className="text-micro font-medium text-ink-2">{field.label}</dt>
                <dd
                  className={cn(
                    'whitespace-pre-wrap text-ink [overflow-wrap:anywhere]',
                    !card.expanded && (field.multiline ? 'line-clamp-2' : 'truncate'),
                  )}
                >
                  {field.value.trim() || '—'}
                </dd>
              </div>
            ))}
            {!card.expanded && card.fields.length > 4 ? (
              <span className="text-micro text-ink-2">还有 {card.fields.length - 4} 项…</span>
            ) : null}
            {card.expanded && card.body.trim() ? (
              <p className="whitespace-pre-wrap rounded-lg bg-well px-2.5 py-2 text-caption text-ink-2 [overflow-wrap:anywhere]">
                {card.body.trim()}
              </p>
            ) : null}
          </dl>
        ) : (
          <div className="flex flex-col gap-1.5">
            <p className={cn('whitespace-pre-wrap text-caption text-ink-2 [overflow-wrap:anywhere]', !card.expanded && 'line-clamp-5')}>
              {card.expanded ? card.body || card.summary || '点击卡片在左侧栏编辑' : card.summary || card.body || '点击卡片在左侧栏编辑'}
            </p>
            {card.kind === 'prompt' && (card.sizeHint || card.negativePrompt) ? (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {card.sizeHint ? <span className="rounded bg-well px-1.5 py-0.5 text-micro text-ink-2">{card.sizeHint}</span> : null}
                {card.expanded && card.negativePrompt ? (
                  <span className="line-clamp-1 rounded bg-well px-1.5 py-0.5 text-micro text-ink-2">避开：{card.negativePrompt}</span>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
      </div>

      {/* Minimal unobtrusive action strip shown only on hover, focus-within, or selected */}
      <div
        onPointerDown={stopInteractive}
        data-sticky-actions
        className={cn(
          'absolute -bottom-8 right-0 flex items-center gap-0.5 rounded-lg bg-surface px-1 py-0.5 shadow-float transition-opacity',
          selected || linkingFrom
            ? 'opacity-100'
            : 'pointer-events-none opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100',
        )}
      >
        <Button size="xs" tone="ghost" onClick={() => onSendToBot(card)}>
          <Send className="size-3" strokeWidth={1.6} />
          发给 Bot
        </Button>
        {card.kind === 'task' && card.threadId && onOpenWorker ? (
          <Button size="xs" tone="ghost" onClick={() => onOpenWorker(card.threadId!)}>
            查看
          </Button>
        ) : null}
        <IconButton label={linkingFrom ? '取消连线' : '连线到便利贴或画面'} className="size-7" onClick={onStartLink}>
          <Link2 className={cn('size-3.5', linkingFrom && 'text-accent')} strokeWidth={1.6} />
        </IconButton>
        <IconButton
          label={card.expanded ? '收起便利贴' : '展开便利贴'}
          className="size-7"
          data-sticky-toggle-expand
          onClick={() => onUpdate({ expanded: !card.expanded })}
        >
          {card.expanded ? <Minimize2 className="size-3.5" strokeWidth={1.6} /> : <Maximize2 className="size-3.5" strokeWidth={1.6} />}
        </IconButton>
      </div>

      {/* Bottom-right resize grip */}
      <div
        role="separator"
        aria-label="调整便利贴尺寸"
        onPointerDown={onStartResize}
        className="absolute bottom-0 right-0 size-3.5 cursor-nwse-resize"
      />
    </article>
  )
}
