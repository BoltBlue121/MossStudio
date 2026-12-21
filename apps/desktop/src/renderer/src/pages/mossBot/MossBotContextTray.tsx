import { Bookmark, ChevronDown, Crosshair, Image as ImageIcon, StickyNote, X } from 'lucide-react'
import { useState } from 'react'
import type { MossBotContextRef, MossBotContextRefKind } from '@shared/mossBot'
import { Collapse } from '../../components/motion'
import { Button, IconButton, cn } from '../../components/ui'

function ContextKindIcon({ kind }: { kind: MossBotContextRefKind }): React.JSX.Element {
  if (kind === 'canvas') return <ImageIcon className="size-3.5 shrink-0 text-accent" strokeWidth={1.6} aria-hidden="true" />
  if (kind === 'bookmark') return <Bookmark className="size-3.5 shrink-0 text-warn" strokeWidth={1.6} aria-hidden="true" />
  return <StickyNote className="size-3.5 shrink-0 text-ink-2" strokeWidth={1.6} aria-hidden="true" />
}

/**
 * AGY-style collapsible context reference tray rendered inside the composer
 * above the textarea so cards/stickies/bookmarks never dump raw text into drafts.
 */
export function MossBotContextTray({
  refs,
  onFocusRef,
  onRemove,
  onClear,
}: {
  refs: readonly MossBotContextRef[]
  onFocusRef: (ref: MossBotContextRef) => void
  onRemove: (id: string) => void
  onClear: () => void
}): React.JSX.Element | null {
  const [trayOpen, setTrayOpen] = useState(true)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  if (!refs.length) return null

  return (
    <div data-moss-bot-context-tray className="flex flex-col gap-1 rounded-lg bg-surface p-1.5">
      <div className="flex items-center gap-1 px-1">
        <button
          type="button"
          aria-expanded={trayOpen}
          data-moss-bot-context-tray-toggle
          onClick={() => setTrayOpen((value) => !value)}
          className="flex min-w-0 flex-1 items-center gap-1 text-left text-caption font-medium text-ink"
        >
          <ChevronDown className={cn('size-3.5 shrink-0 text-ink-2 transition-transform', !trayOpen && '-rotate-90')} strokeWidth={1.6} />
          <span className="truncate">已引用 {refs.length} 项</span>
        </button>
        <Button size="xs" tone="ghost" data-moss-bot-context-clear onClick={onClear}>
          清空
        </Button>
      </div>
      <Collapse open={trayOpen}>
        <div className="flex max-h-48 flex-col gap-1 overflow-y-auto pt-0.5">
          {refs.map((ref) => {
            const open = expandedId === ref.id
            return (
              <div key={ref.id} data-moss-bot-context-item={ref.targetId} className="rounded-md bg-well px-2 py-1">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setExpandedId((cur) => (cur === ref.id ? null : ref.id))}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    <ContextKindIcon kind={ref.kind} />
                    <span className="min-w-0 truncate text-caption font-medium text-ink">{ref.title}</span>
                    {ref.subtitle ? <span className="shrink-0 text-micro text-ink-2">{ref.subtitle}</span> : null}
                  </button>
                  <IconButton label={`定位 ${ref.title}`} className="size-7 shrink-0" onClick={() => onFocusRef(ref)}>
                    <Crosshair className="size-3.5" strokeWidth={1.6} />
                  </IconButton>
                  <IconButton
                    label={`移除引用 ${ref.title}`}
                    className="size-7 shrink-0"
                    data-moss-bot-context-remove={ref.targetId}
                    onClick={() => onRemove(ref.id)}
                  >
                    <X className="size-3.5" strokeWidth={1.6} />
                  </IconButton>
                </div>
                <Collapse open={open}>
                  <p className="mt-1 max-h-24 overflow-y-auto whitespace-pre-wrap rounded bg-surface px-2 py-1 text-micro text-ink-2 [overflow-wrap:anywhere]">
                    {ref.preview || ref.payload}
                  </p>
                </Collapse>
              </div>
            )
          })}
        </div>
      </Collapse>
    </div>
  )
}

/** Compact clickable context chips rendered inside sent user bubbles. */
export function MossBotMessageContextRefs({
  refs,
  onFocusRef,
}: {
  refs: readonly MossBotContextRef[]
  onFocusRef: (ref: MossBotContextRef) => void
}): React.JSX.Element | null {
  const [openId, setOpenId] = useState<string | null>(null)
  if (!refs.length) return null

  return (
    <div data-moss-bot-sent-refs className="flex flex-col gap-1">
      <div className="flex flex-wrap gap-1">
        {refs.map((ref) => {
          const active = openId === ref.id
          return (
            <button
              key={ref.id}
              type="button"
              aria-expanded={active}
              data-moss-bot-sent-ref={ref.targetId}
              onClick={() => setOpenId((cur) => (cur === ref.id ? null : ref.id))}
              className="flex max-w-full items-center gap-1 rounded-md bg-surface px-2 py-0.5 text-left text-caption text-ink transition-colors hover:bg-well"
            >
              <ContextKindIcon kind={ref.kind} />
              <span className="max-w-[160px] truncate">{ref.title}</span>
              {ref.subtitle ? <span className="shrink-0 text-micro text-ink-2">{ref.subtitle}</span> : null}
            </button>
          )
        })}
      </div>
      {openId
        ? (() => {
            const active = refs.find((r) => r.id === openId)
            if (!active) return null
            return (
              <div className="flex flex-col gap-1 rounded-md bg-surface px-2 py-1.5">
                <p className="max-h-24 overflow-y-auto whitespace-pre-wrap text-micro text-ink-2 [overflow-wrap:anywhere]">
                  {active.preview || active.payload}
                </p>
                <div className="flex justify-end">
                  <Button size="xs" tone="ghost" onClick={() => onFocusRef(active)}>
                    <Crosshair className="size-3" strokeWidth={1.6} />
                    定位
                  </Button>
                </div>
              </div>
            )
          })()
        : null}
    </div>
  )
}
