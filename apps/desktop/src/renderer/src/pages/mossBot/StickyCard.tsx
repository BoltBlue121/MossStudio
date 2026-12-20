import {
  BookmarkPlus,
  CheckSquare,
  Image as ImageIcon,
  Link2,
  Maximize2,
  Minimize2,
  PencilLine,
  Plus,
  Send,
  SlidersHorizontal,
  Sparkles,
  Square,
  StickyNote,
  Trash2,
  Workflow,
  X,
} from 'lucide-react'
import { useState, type PointerEvent } from 'react'
import type { MossBotChecklistItem, MossBotStickyCard, MossBotStickyField, MossBotStickyKind, MossBotStickyTone } from '@shared/mossBot'
import { openImagePreview } from '../../components/common/ImageLightbox'
import { Button, IconButton, Input, Pill, Textarea, cn } from '../../components/ui'
import { cloverUrl } from '../../lib/clover'
import { stickyDimensions } from './boardMath'

const KIND_META: Record<MossBotStickyKind, { label: string; Icon: typeof StickyNote }> = {
  note: { label: '便利贴', Icon: StickyNote },
  prompt: { label: '画面配方', Icon: Sparkles },
  image: { label: '图片', Icon: ImageIcon },
  checklist: { label: '清单', Icon: CheckSquare },
  task: { label: '后台任务', Icon: Workflow },
  custom: { label: '自定义', Icon: SlidersHorizontal },
}

const TONE_OPTIONS: Array<{ value: MossBotStickyTone; label: string; dot: string }> = [
  { value: 'surface', label: '默认', dot: 'bg-ink-3' },
  { value: 'accent', label: '强调', dot: 'bg-accent' },
  { value: 'ok', label: '完成', dot: 'bg-ok' },
  { value: 'warn', label: '待定', dot: 'bg-warn' },
  { value: 'danger', label: '问题', dot: 'bg-danger' },
]

const TONE_BAR: Record<MossBotStickyTone, string> = {
  surface: 'bg-well-strong',
  accent: 'bg-accent',
  ok: 'bg-ok',
  warn: 'bg-warn',
  danger: 'bg-danger',
}

const TONE_HEADER: Record<MossBotStickyTone, string> = {
  surface: 'bg-well',
  accent: 'bg-accent-soft',
  ok: 'bg-ok-soft',
  warn: 'bg-warn-soft',
  danger: 'bg-danger-soft',
}

const TASK_PILL: Record<NonNullable<MossBotStickyCard['taskStatus']>, { tone: 'neutral' | 'accent' | 'ok' | 'danger'; label: string }> = {
  idle: { tone: 'neutral', label: '空闲' },
  running: { tone: 'accent', label: '执行中' },
  done: { tone: 'ok', label: '已完成' },
  error: { tone: 'danger', label: '失败' },
}

export interface StickyCardProps {
  card: MossBotStickyCard
  selected: boolean
  linkingFrom: boolean
  recentlyUpdated?: boolean
  onSelect: () => void
  onStartDrag: (event: PointerEvent<HTMLElement>) => void
  onStartResize: (event: PointerEvent<HTMLElement>) => void
  onUpdate: (patch: Partial<MossBotStickyCard>) => void
  onDelete: () => void
  onStartLink: () => void
  onSendToBot: (card: MossBotStickyCard) => void
  onSaveTemplate?: (card: MossBotStickyCard) => void
  onOpenStudio?: (card: MossBotStickyCard) => void
  onOpenWorker?: (threadId: string) => void
}

export function StickyCard({
  card,
  selected,
  linkingFrom,
  recentlyUpdated = false,
  onSelect,
  onStartDrag,
  onStartResize,
  onUpdate,
  onDelete,
  onStartLink,
  onSendToBot,
  onSaveTemplate,
  onOpenStudio,
  onOpenWorker,
}: StickyCardProps): React.JSX.Element {
  const [draftTitle, setDraftTitle] = useState(card.title)
  const [draftBody, setDraftBody] = useState(card.body)
  const [draftBadge, setDraftBadge] = useState(card.badge ?? '')
  const [draftFields, setDraftFields] = useState<MossBotStickyField[]>(card.fields ?? [])
  const [draftNeg, setDraftNeg] = useState(card.negativePrompt ?? '')
  const [draftSize, setDraftSize] = useState(card.sizeHint ?? '')
  const [newCheckText, setNewCheckText] = useState('')

  // Keep draft inputs aligned when the card is updated externally (e.g., by Moss Bot).
  const [syncedAt, setSyncedAt] = useState(card.updatedAt)
  if (card.updatedAt !== syncedAt) {
    setSyncedAt(card.updatedAt)
    setDraftTitle(card.title)
    setDraftBody(card.body)
    setDraftBadge(card.badge ?? '')
    setDraftFields(card.fields ?? [])
    setDraftNeg(card.negativePrompt ?? '')
    setDraftSize(card.sizeHint ?? '')
  }

  const { w, h } = stickyDimensions(card)
  const { label, Icon } = KIND_META[card.kind]
  const displayBadge = card.badge?.trim() || label
  const isStructured = card.kind === 'custom' || Boolean(card.badge?.trim()) || (card.fields?.length ?? 0) > 0
  const checklist = card.checklist ?? []
  const doneCount = checklist.filter((item) => item.done).length
  const pictureUrl = card.imagePath ? cloverUrl(card.imagePath) : null

  const stopInteractive = (event: PointerEvent): void => {
    event.stopPropagation()
  }

  const buildFieldSummary = (fields: readonly MossBotStickyField[], body: string): string => {
    const preview = fields
      .filter((f) => f.label.trim() && f.value.trim())
      .slice(0, 2)
      .map((f) => `${f.label.trim()}：${f.value.trim()}`)
      .join(' · ')
    return (preview || body.trim().split(/\r?\n/)[0] || card.summary).slice(0, 180)
  }

  const commitText = (nextFields = draftFields): void => {
    const title = draftTitle.trim() || card.title
    const body = draftBody
    const badge = draftBadge.trim()
    const fieldsChanged = JSON.stringify(nextFields) !== JSON.stringify(card.fields ?? [])
    const summary = isStructured ? buildFieldSummary(nextFields, body) : (body.trim().split(/\r?\n/)[0]?.slice(0, 180) ?? card.summary)
    if (
      title !== card.title ||
      body !== card.body ||
      badge !== (card.badge ?? '') ||
      fieldsChanged ||
      draftNeg !== (card.negativePrompt ?? '') ||
      draftSize !== (card.sizeHint ?? '')
    ) {
      onUpdate({
        title,
        body,
        summary,
        ...(isStructured ? { badge, fields: nextFields } : {}),
        ...(card.kind === 'prompt' ? { negativePrompt: draftNeg, sizeHint: draftSize } : {}),
      })
    }
  }

  const updateField = (id: string, patch: Partial<MossBotStickyField>): void => {
    setDraftFields((prev) => prev.map((field) => (field.id === id ? { ...field, ...patch } : field)))
  }

  const addCustomField = (): void => {
    const next: MossBotStickyField[] = [...draftFields, { id: `fld-${Date.now().toString(36)}`, label: '新字段', value: '' }]
    setDraftFields(next)
    commitText(next)
  }

  const removeCustomField = (id: string): void => {
    const next = draftFields.filter((field) => field.id !== id)
    setDraftFields(next)
    commitText(next)
  }

  const toggleCheck = (id: string): void => {
    const next: MossBotChecklistItem[] = checklist.map((item) => (item.id === id ? { ...item, done: !item.done } : item))
    const completed = next.filter((item) => item.done).length
    onUpdate({ checklist: next, summary: `已完成 ${completed}/${next.length} 项` })
  }

  const addCheckItem = (): void => {
    const text = newCheckText.trim()
    if (!text) return
    const next: MossBotChecklistItem[] = [...checklist, { id: `chk-${Date.now().toString(36)}`, text, done: false }]
    setNewCheckText('')
    onUpdate({ checklist: next, summary: `已完成 ${doneCount}/${next.length} 项` })
  }

  const removeCheckItem = (id: string): void => {
    const next = checklist.filter((item) => item.id !== id)
    const completed = next.filter((item) => item.done).length
    onUpdate({ checklist: next, summary: next.length ? `已完成 ${completed}/${next.length} 项` : '空清单' })
  }

  return (
    <article
      data-sticky-card={card.id}
      data-sticky-expanded={card.expanded ? 'true' : 'false'}
      data-sticky-pulse={recentlyUpdated ? 'true' : undefined}
      onPointerDown={(event) => {
        event.stopPropagation()
        onSelect()
      }}
      style={{ transform: `translate3d(${card.x}px, ${card.y}px, 0)`, width: `${w}px`, minHeight: `${h}px` }}
      className={cn(
        'studio-sticky-note absolute left-0 top-0 flex flex-col overflow-hidden rounded-xl bg-surface transition-shadow',
        selected ? 'z-30 shadow-float' : card.expanded ? 'z-20 shadow-float' : 'z-10',
        (selected || linkingFrom || recentlyUpdated) && 'ring-2 ring-accent',
        recentlyUpdated && 'studio-bot-pulse',
      )}
    >
      <div className={cn('h-1.5 w-full shrink-0', TONE_BAR[card.tone])} aria-hidden="true" />

      {/* Drag handle header — subtle tonal paper tape tint */}
      <header
        onPointerDown={onStartDrag}
        className={cn('flex cursor-grab items-center gap-1.5 px-3 py-2 active:cursor-grabbing', TONE_HEADER[card.tone])}
      >
        <Icon className="size-3.5 shrink-0 text-ink-2" strokeWidth={1.6} aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-ui font-medium text-ink">{card.title}</span>
        <span className="inline-flex h-[18px] shrink-0 items-center rounded bg-surface px-1.5 text-micro font-medium text-ink">
          {displayBadge}
        </span>
        {card.kind === 'task' && card.taskStatus ? (
          <Pill tone={TASK_PILL[card.taskStatus].tone}>{TASK_PILL[card.taskStatus].label}</Pill>
        ) : null}
        <IconButton
          label={card.expanded ? '收起便利贴' : '展开便利贴'}
          className="size-7"
          data-sticky-toggle-expand
          onPointerDown={stopInteractive}
          onClick={() => onUpdate({ expanded: !card.expanded })}
        >
          {card.expanded ? <Minimize2 className="size-3.5" strokeWidth={1.6} /> : <Maximize2 className="size-3.5" strokeWidth={1.6} />}
        </IconButton>
      </header>

      {/* Body: collapsed summary vs expanded interactive editor */}
      <div className="flex min-h-0 flex-1 flex-col gap-2 px-3 pb-2.5 pt-2">
        {!card.expanded ? (
          <>
            {pictureUrl ? (
              <button
                type="button"
                onClick={() => openImagePreview({ path: card.imagePath!, title: card.title })}
                className="overflow-hidden rounded-lg bg-image-placeholder text-left"
              >
                <img src={pictureUrl} alt={card.title} className="h-32 w-full object-cover" />
              </button>
            ) : null}
            {card.kind === 'checklist' && checklist.length > 0 ? (
              <div className="flex flex-col gap-1">
                {checklist.slice(0, 3).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => toggleCheck(item.id)}
                    className="flex items-center gap-1.5 rounded-md px-1 py-0.5 text-left text-caption text-ink hover:bg-well"
                  >
                    {item.done ? (
                      <CheckSquare className="size-3.5 shrink-0 text-ok" strokeWidth={1.6} />
                    ) : (
                      <Square className="size-3.5 shrink-0 text-ink-3" strokeWidth={1.6} />
                    )}
                    <span className={cn('min-w-0 truncate', item.done && 'text-ink-3 line-through')}>{item.text}</span>
                  </button>
                ))}
                {checklist.length > 3 ? <span className="text-micro text-ink-2">还有 {checklist.length - 3} 项…</span> : null}
              </div>
            ) : card.fields && card.fields.length > 0 ? (
              <dl className="flex flex-col gap-1">
                {card.fields.slice(0, 4).map((field) => (
                  <div key={field.id} className="flex items-baseline gap-1.5 text-caption">
                    <dt className="shrink-0 text-micro text-ink-2">{field.label}</dt>
                    <dd className="min-w-0 truncate text-ink">{field.value.trim() || '—'}</dd>
                  </div>
                ))}
                {card.fields.length > 4 ? <span className="text-micro text-ink-2">还有 {card.fields.length - 4} 项字段…</span> : null}
              </dl>
            ) : (
              <p className="line-clamp-4 whitespace-pre-wrap text-caption text-ink-2 [overflow-wrap:anywhere]">
                {card.summary || card.body || '点右上角展开编辑内容'}
              </p>
            )}
          </>
        ) : (
          <div className="flex flex-col gap-2">
            <Input
              aria-label="便利贴标题"
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
              onBlur={() => commitText()}
              placeholder="标题"
            />
            {isStructured ? (
              <Input
                aria-label="卡片类型标签"
                value={draftBadge}
                onChange={(e) => setDraftBadge(e.target.value)}
                onBlur={() => commitText()}
                placeholder="自定义标签，如 角色卡、分镜、色板"
              />
            ) : null}
            {pictureUrl ? (
              <button
                type="button"
                onClick={() => openImagePreview({ path: card.imagePath!, title: card.title })}
                className="overflow-hidden rounded-lg bg-image-placeholder"
              >
                <img src={pictureUrl} alt={card.title} className="max-h-52 w-full object-contain" />
              </button>
            ) : null}
            {card.kind === 'checklist' ? (
              <div className="flex flex-col gap-1.5">
                {checklist.map((item) => (
                  <div key={item.id} className="flex items-center gap-1.5 rounded-md bg-well px-2 py-1">
                    <button
                      type="button"
                      onClick={() => toggleCheck(item.id)}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    >
                      {item.done ? (
                        <CheckSquare className="size-3.5 shrink-0 text-ok" strokeWidth={1.6} />
                      ) : (
                        <Square className="size-3.5 shrink-0 text-ink-3" strokeWidth={1.6} />
                      )}
                      <span
                        className={cn(
                          'min-w-0 flex-1 text-caption text-ink [overflow-wrap:anywhere]',
                          item.done && 'text-ink-3 line-through',
                        )}
                      >
                        {item.text}
                      </span>
                    </button>
                    <IconButton label="移除条目" className="size-7" onClick={() => removeCheckItem(item.id)}>
                      <X className="size-3.5" strokeWidth={1.6} />
                    </IconButton>
                  </div>
                ))}
                <div className="flex items-center gap-1.5">
                  <Input
                    aria-label="新增清单项"
                    value={newCheckText}
                    onChange={(e) => setNewCheckText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        addCheckItem()
                      }
                    }}
                    placeholder="添加待办项并按回车…"
                  />
                  <Button size="xs" onClick={addCheckItem}>
                    <Plus className="size-3.5" strokeWidth={1.6} />
                    添加
                  </Button>
                </div>
              </div>
            ) : isStructured ? (
              <div className="flex flex-col gap-1.5">
                {draftFields.map((field) => (
                  <div key={field.id} className="flex items-start gap-1.5">
                    <Input
                      aria-label="字段名"
                      className="w-24 shrink-0"
                      value={field.label}
                      onChange={(e) => updateField(field.id, { label: e.target.value })}
                      onBlur={() => commitText()}
                      placeholder="字段名"
                    />
                    {field.multiline ? (
                      <Textarea
                        aria-label={field.label || '字段内容'}
                        rows={2}
                        className="min-w-0 flex-1"
                        value={field.value}
                        onChange={(e) => updateField(field.id, { value: e.target.value })}
                        onBlur={() => commitText()}
                        placeholder="填写内容…"
                      />
                    ) : (
                      <Input
                        aria-label={field.label || '字段内容'}
                        className="min-w-0 flex-1"
                        value={field.value}
                        onChange={(e) => updateField(field.id, { value: e.target.value })}
                        onBlur={() => commitText()}
                        placeholder="填写内容…"
                      />
                    )}
                    <IconButton label="移除字段" className="size-7 shrink-0" onClick={() => removeCustomField(field.id)}>
                      <X className="size-3.5" strokeWidth={1.6} />
                    </IconButton>
                  </div>
                ))}
                <div className="flex items-center gap-1.5">
                  <Button size="xs" tone="ghost" onClick={addCustomField} data-sticky-add-field>
                    <Plus className="size-3.5" strokeWidth={1.6} />
                    添加字段
                  </Button>
                </div>
                <Textarea
                  aria-label="便利贴内容"
                  rows={2}
                  value={draftBody}
                  onChange={(e) => setDraftBody(e.target.value)}
                  onBlur={() => commitText()}
                  placeholder="补充备注（可选）…"
                />
              </div>
            ) : (
              <Textarea
                aria-label="便利贴内容"
                rows={card.kind === 'prompt' ? 4 : 5}
                value={draftBody}
                onChange={(e) => setDraftBody(e.target.value)}
                onBlur={() => commitText()}
                placeholder={card.kind === 'prompt' ? '输入画面描述或提示词…' : '写下灵感、设定或备注…'}
              />
            )}
            {card.kind === 'prompt' ? (
              <div className="grid grid-cols-2 gap-2">
                <Input
                  aria-label="不想出现的内容"
                  value={draftNeg}
                  onChange={(e) => setDraftNeg(e.target.value)}
                  onBlur={() => commitText()}
                  placeholder="不想出现的内容（可选）"
                />
                <Input
                  aria-label="画幅与尺寸"
                  value={draftSize}
                  onChange={(e) => setDraftSize(e.target.value)}
                  onBlur={() => commitText()}
                  placeholder="尺寸如 1024×1536"
                />
              </div>
            ) : null}
            <div className="flex items-center gap-1 pt-0.5">
              {TONE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  title={opt.label}
                  aria-label={`色调：${opt.label}`}
                  onClick={() => onUpdate({ tone: opt.value })}
                  className={cn(
                    'flex size-6 items-center justify-center rounded-full bg-well transition-colors hover:bg-well-hover',
                    card.tone === opt.value && 'ring-2 ring-accent',
                  )}
                >
                  <span className={cn('size-2.5 rounded-full', opt.dot)} />
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Footer actions */}
      <footer className="flex items-center gap-1 bg-well px-2.5 py-1.5">
        <Button size="xs" tone="ghost" onClick={() => onSendToBot(card)}>
          <Send className="size-3.5" strokeWidth={1.6} />
          发给 Bot
        </Button>
        {card.expanded && isStructured && onSaveTemplate ? (
          <Button
            size="xs"
            tone="ghost"
            data-sticky-save-template
            onClick={() => {
              commitText()
              onSaveTemplate({
                ...card,
                title: draftTitle.trim() || card.title,
                badge: draftBadge.trim() || card.badge,
                fields: draftFields,
                body: draftBody,
              })
            }}
          >
            <BookmarkPlus className="size-3.5" strokeWidth={1.6} />
            存为模板
          </Button>
        ) : null}
        {card.kind === 'task' && card.threadId && onOpenWorker ? (
          <Button size="xs" tone="ghost" onClick={() => onOpenWorker(card.threadId!)}>
            查看详情
          </Button>
        ) : null}
        {card.studioCanvasId && onOpenStudio ? (
          <Button size="xs" tone="ghost" onClick={() => onOpenStudio(card)}>
            <PencilLine className="size-3.5" strokeWidth={1.6} />
            创作页
          </Button>
        ) : null}
        <div className="flex-1" />
        <IconButton label={linkingFrom ? '取消连线' : '连线到便利贴或画面'} className="size-7" onClick={onStartLink}>
          <Link2 className={cn('size-3.5', linkingFrom && 'text-accent')} strokeWidth={1.6} />
        </IconButton>
        <IconButton label="删除便利贴" className="size-7" onClick={onDelete}>
          <Trash2 className="size-3.5" strokeWidth={1.6} />
        </IconButton>
      </footer>

      {/* Bottom-right resize grip */}
      <div
        role="separator"
        aria-label="调整便利贴尺寸"
        onPointerDown={onStartResize}
        className="absolute bottom-0 right-0 size-4 cursor-nwse-resize"
      />
    </article>
  )
}
