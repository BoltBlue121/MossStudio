import { Check, ExternalLink, Send, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { MossBotBookmarkItem, MossBotBookmarkKind, MossBotStickyTone } from '@shared/mossBot'
import { Notice } from '../../components/common/Notice'
import { Button, Field, Input, Pill, Textarea, cn } from '../../components/ui'
import { TEMPLATE_TONES } from './stickyMeta'

const KIND_LABELS: Record<MossBotBookmarkKind, string> = {
  reminder: '提醒',
  status: '持久状态',
  note: '常驻备忘',
  'pinned-sticky': '钉选便利贴',
}

const CREATABLE_KINDS: Array<{ value: Exclude<MossBotBookmarkKind, 'pinned-sticky'>; label: string }> = [
  { value: 'reminder', label: '提醒' },
  { value: 'status', label: '状态' },
  { value: 'note', label: '备忘' },
]

export interface BookmarkDraftInput {
  id?: string
  kind: MossBotBookmarkKind
  title: string
  detail: string
  tone: MossBotStickyTone
  dueHint?: string
  stickyId?: string
  boardId?: string
}

export interface MossBotBookmarkItemPanelProps {
  /** Null when creating a new user bookmark/reminder. */
  item: MossBotBookmarkItem | null
  activeBoardId: string | null
  stickyExistsOnActiveBoard: boolean
  onSave: (input: BookmarkDraftInput) => Promise<void>
  onRemove?: (id: string) => Promise<void>
  onSendToBot?: (item: MossBotBookmarkItem) => void
  onOpenPinnedSticky?: (stickyId: string) => void
}

/** 320px-clean Left Sidebar editor for viewing, creating, editing, or completing top-rail bookmarks. */
export function MossBotBookmarkItemPanel({
  item,
  activeBoardId,
  stickyExistsOnActiveBoard,
  onSave,
  onRemove,
  onSendToBot,
  onOpenPinnedSticky,
}: MossBotBookmarkItemPanelProps): React.JSX.Element {
  const [kind, setKind] = useState<MossBotBookmarkKind>(item?.kind ?? 'reminder')
  const [title, setTitle] = useState(item?.title ?? '')
  const [detail, setDetail] = useState(item?.detail ?? '')
  const [dueHint, setDueHint] = useState(item?.dueHint ?? '')
  const [tone, setTone] = useState<MossBotStickyTone>(item?.tone ?? 'warn')
  const [saving, setSaving] = useState(false)
  const [syncedKey, setSyncedKey] = useState(item ? `${item.id}@${item.updatedAt}` : 'new')

  const currentKey = item ? `${item.id}@${item.updatedAt}` : 'new'
  if (currentKey !== syncedKey) {
    setSyncedKey(currentKey)
    setKind(item?.kind ?? 'reminder')
    setTitle(item?.title ?? '')
    setDetail(item?.detail ?? '')
    setDueHint(item?.dueHint ?? '')
    setTone(item?.tone ?? 'warn')
  }

  const trimmedTitle = title.trim()
  const isPinnedSticky = item?.kind === 'pinned-sticky'
  const isSameBoard = Boolean(item?.boardId && activeBoardId && item.boardId === activeBoardId)

  const handleSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (!trimmedTitle || saving) return
    setSaving(true)
    try {
      await onSave({
        ...(item ? { id: item.id } : {}),
        kind: item ? item.kind : kind,
        title: trimmedTitle.slice(0, 24),
        detail: detail.slice(0, 1000),
        tone,
        ...(dueHint.trim() ? { dueHint: dueHint.trim().slice(0, 16) } : {}),
        ...(isPinnedSticky && item?.stickyId && item?.boardId ? { stickyId: item.stickyId, boardId: item.boardId } : {}),
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      data-left-panel={item ? 'bookmark' : 'bookmark-create'}
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 pb-4 pt-2"
    >
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-ui font-semibold text-ink">{item ? KIND_LABELS[item.kind] : '新建顶端提醒'}</h3>
          {item ? (
            <div className="flex items-center gap-1">
              {item.source === 'bot' ? <Pill tone="accent">Bot 添加</Pill> : <Pill tone="neutral">用户</Pill>}
              {item.dueHint ? <Pill tone="warn">{item.dueHint}</Pill> : null}
            </div>
          ) : null}
        </div>
        <p className="text-caption text-ink-2">跨项目常驻在画板顶端书签栏，重启后依然保留。</p>
      </div>

      {isPinnedSticky ? (
        isSameBoard && stickyExistsOnActiveBoard && item.stickyId ? (
          <Button
            type="button"
            size="sm"
            tone="secondary"
            className="justify-start"
            onClick={() => onOpenPinnedSticky?.(item.stickyId!)}
            data-bookmark-open-sticky
          >
            <ExternalLink className="size-3.5" strokeWidth={1.6} />
            定位到对应便利贴
          </Button>
        ) : (
          <Notice tone="info" title="来自其他项目或已删除">
            该钉选便利贴不在当前画板中，不会自动切换项目。你可以在此修改说明或移除这条钉选。
          </Notice>
        )
      ) : null}

      {!item ? (
        <div className="flex items-center gap-1.5">
          {CREATABLE_KINDS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={kind === option.value}
              onClick={() => setKind(option.value)}
              className={cn(
                'rounded-lg px-2.5 py-1 text-caption font-medium transition-colors',
                kind === option.value ? 'bg-accent-soft text-ink' : 'bg-well text-ink-2 hover:text-ink',
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
      ) : null}

      <Field label="书签标题（最多 24 字）">
        <Input
          aria-label="书签标题"
          maxLength={24}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="如：导出 2× 定稿"
          required
        />
      </Field>

      <Field label="短提示标签（可选）">
        <Input
          aria-label="短提示标签"
          maxLength={16}
          value={dueHint}
          onChange={(e) => setDueHint(e.target.value)}
          placeholder="如：出图前、待复盘"
        />
      </Field>

      <div className="flex flex-col gap-1">
        <span className="text-micro font-medium text-ink-2">书签色调</span>
        <div className="flex items-center gap-1.5">
          {TEMPLATE_TONES.map((t) => (
            <button
              key={t.value}
              type="button"
              aria-label={`色调 ${t.label}`}
              aria-pressed={tone === t.value}
              onClick={() => setTone(t.value)}
              className={cn('flex size-6 items-center justify-center rounded-full bg-well', tone === t.value && 'ring-2 ring-accent')}
            >
              <span className={cn('size-3 rounded-full', t.dot)} />
            </button>
          ))}
        </div>
      </div>

      <Field label="说明正文（纯文本）">
        <Textarea
          aria-label="书签说明"
          maxLength={1000}
          rows={4}
          value={detail}
          onChange={(e) => setDetail(e.target.value)}
          placeholder="写下需要持续记住的状态、检查项或提醒内容…"
        />
      </Field>

      <div className="flex flex-wrap gap-1.5 pt-1">
        <Button
          type="submit"
          size="sm"
          tone="secondary"
          className="bg-accent-soft text-ink enabled:hover:bg-well-strong"
          disabled={!trimmedTitle || saving}
          data-bookmark-save-btn
        >
          <Check className="size-3.5" strokeWidth={1.7} />
          {item ? '保存修改' : '添加到顶端书签'}
        </Button>
        {item && onSendToBot ? (
          <Button type="button" size="sm" tone="secondary" onClick={() => onSendToBot(item)} data-bookmark-send-btn>
            <Send className="size-3.5" strokeWidth={1.6} />
            发给 Bot 处理
          </Button>
        ) : null}
      </div>

      {item && onRemove ? (
        <Button
          type="button"
          size="xs"
          tone="ghost"
          className="mt-1 justify-start text-danger hover:bg-danger-soft"
          onClick={() => void onRemove(item.id)}
          data-bookmark-remove-btn
        >
          <Trash2 className="size-3.5" strokeWidth={1.6} />
          完成并移除
        </Button>
      ) : null}
    </form>
  )
}
