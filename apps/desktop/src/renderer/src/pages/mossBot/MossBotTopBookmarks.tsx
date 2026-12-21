import { BookMarked, Bookmark, Brain, Cpu, FolderOpen, LayoutGrid, Pin, Plus, SlidersHorizontal, Box } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { MossBotBookmarkBuiltinId, MossBotBookmarkItem, MossBotStickyTone } from '@shared/mossBot'
import { Popover } from '../../components/common/Popover'
import { Button, Switch, cn } from '../../components/ui'

export interface MossBotTopBookmarksProps {
  open?: boolean
  visibleBuiltins: readonly MossBotBookmarkBuiltinId[]
  items: readonly MossBotBookmarkItem[]
  activeBuiltin: MossBotBookmarkBuiltinId | null
  activeItemId: string | null
  hostLabel: string
  hostStatus: 'ok' | 'warn' | 'error'
  modelLabel: string
  libraryCount?: number
  memoryCount: number
  enabledSkillCount: number
  visibleTemplateCount: number
  permissionShortLabel: string
  selfEditEnabled: boolean
  onToggleBuiltin: (id: MossBotBookmarkBuiltinId) => void
  onSetBuiltinVisible: (id: MossBotBookmarkBuiltinId, visible: boolean) => void
  onToggleItem: (id: string) => void
  onCreateBookmark: () => void
}

interface BuiltinDef {
  id: MossBotBookmarkBuiltinId
  ariaLabel: string
  shortLabel: string
  switchLabel: string
  ribbon: string
  activeBg: string
  Icon: typeof Brain
}

const BUILTIN_DEFS: readonly BuiltinDef[] = [
  {
    id: 'library',
    ariaLabel: '项目资料库',
    shortLabel: '资料库',
    switchLabel: '资料库',
    ribbon: 'bg-accent',
    activeBg: 'bg-accent-soft',
    Icon: FolderOpen,
  },
  {
    id: 'host',
    ariaLabel: '算力与运行机器',
    shortLabel: '算力',
    switchLabel: '算力机器',
    ribbon: 'bg-ok',
    activeBg: 'bg-ok-soft',
    Icon: Cpu,
  },
  {
    id: 'model',
    ariaLabel: '默认出图模型',
    shortLabel: '模型',
    switchLabel: '出图模型',
    ribbon: 'bg-accent',
    activeBg: 'bg-accent-soft',
    Icon: Box,
  },
  {
    id: 'memory',
    ariaLabel: '全局记忆',
    shortLabel: '记忆',
    switchLabel: '记忆',
    ribbon: 'bg-accent',
    activeBg: 'bg-accent-soft',
    Icon: Brain,
  },
  {
    id: 'skills',
    ariaLabel: '技能与规范',
    shortLabel: '技能',
    switchLabel: '技能',
    ribbon: 'bg-ok',
    activeBg: 'bg-ok-soft',
    Icon: BookMarked,
  },
  {
    id: 'templates',
    ariaLabel: '便利贴种类',
    shortLabel: '种类',
    switchLabel: '种类',
    ribbon: 'bg-warn',
    activeBg: 'bg-warn-soft',
    Icon: LayoutGrid,
  },
  {
    id: 'console',
    ariaLabel: 'Bot 控制台',
    shortLabel: '控制台',
    switchLabel: '控制台',
    ribbon: 'bg-ink-2',
    activeBg: 'bg-well',
    Icon: SlidersHorizontal,
  },
]

const TONE_RIBBON: Record<MossBotStickyTone, string> = {
  surface: 'bg-ink-2',
  accent: 'bg-accent',
  ok: 'bg-ok',
  warn: 'bg-warn',
  danger: 'bg-danger',
}

const TONE_ACTIVE_BG: Record<MossBotStickyTone, string> = {
  surface: 'bg-well',
  accent: 'bg-accent-soft',
  ok: 'bg-ok-soft',
  warn: 'bg-warn-soft',
  danger: 'bg-danger-soft',
}

type RailEntry = { kind: 'builtin'; def: BuiltinDef } | { kind: 'item'; item: MossBotBookmarkItem }

/**
 * Viewport-pinned extensible global status & reminder bookmark rail flush against
 * the top edge of the Bot notebook canvas. Uses `ResizeObserver` to overflow excess
 * bookmarks cleanly into the right-hand `+` / `+N` popover without wrapping or clipping.
 */
export function MossBotTopBookmarks({
  open = true,
  visibleBuiltins,
  items,
  activeBuiltin,
  activeItemId,
  hostLabel,
  hostStatus,
  modelLabel,
  libraryCount = 1,
  memoryCount,
  enabledSkillCount,
  visibleTemplateCount,
  permissionShortLabel,
  selfEditEnabled,
  onToggleBuiltin,
  onSetBuiltinVisible,
  onToggleItem,
  onCreateBookmark,
}: MossBotTopBookmarksProps): React.JSX.Element {
  const railRef = useRef<HTMLDivElement>(null)
  const [capacity, setCapacity] = useState(6)
  const [managerOpen, setManagerOpen] = useState(false)

  useEffect(() => {
    const el = railRef.current
    if (!el) return
    const update = (width: number): void => {
      if (width <= 0) return
      // Reserve 16px horizontal padding + 44px for `+` / `+N` manager button; ~76px per compact peeking tab.
      setCapacity(Math.max(0, Math.floor((Math.floor(width) - 16 - 44) / 76)))
    }
    update(el.getBoundingClientRect().width)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) update(entry.contentRect.width)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const metaForBuiltin = (id: MossBotBookmarkBuiltinId): string => {
    switch (id) {
      case 'library':
        return String(libraryCount)
      case 'host':
        return hostLabel
      case 'model':
        return modelLabel
      case 'memory':
        return String(memoryCount)
      case 'skills':
        return String(enabledSkillCount)
      case 'templates':
        return String(visibleTemplateCount)
      case 'console':
        return permissionShortLabel
    }
  }

  const builtinEntries: RailEntry[] = BUILTIN_DEFS.filter((def) => visibleBuiltins.includes(def.id)).map((def) => ({
    kind: 'builtin',
    def,
  }))
  const itemEntries: RailEntry[] = items.map((item) => ({ kind: 'item', item }))
  const allEntries: RailEntry[] = [...builtinEntries, ...itemEntries]
  const visibleEntries = allEntries.slice(0, capacity)
  const overflowEntries = allEntries.slice(capacity)

  return (
    <div
      ref={railRef}
      data-board-ui
      data-bot-bookmarks
      data-open={open ? 'true' : 'false'}
      aria-hidden={!open || undefined}
      inert={!open}
      className={
        open
          ? 'studio-bot-bookmarks pointer-events-none absolute inset-x-0 top-0 z-20 flex translate-y-0 flex-nowrap items-start justify-center gap-1.5 px-2 opacity-100'
          : 'studio-bot-bookmarks pointer-events-none absolute inset-x-0 top-0 z-20 flex -translate-y-4 flex-nowrap items-start justify-center gap-1.5 px-2 opacity-0'
      }
    >
      {visibleEntries.map((entry) => {
        if (entry.kind === 'builtin') {
          const { def } = entry
          const active = activeBuiltin === def.id
          const Icon = def.Icon
          const meta = metaForBuiltin(def.id)
          const showMeta = meta && def.id !== 'host'
          const hostDotClass = hostStatus === 'ok' ? 'bg-ok' : hostStatus === 'error' ? 'bg-danger' : 'bg-warn'
          const title =
            def.id === 'console' && selfEditEnabled
              ? `${def.ariaLabel}（${meta} · 编辑模式已开启）`
              : meta
                ? `${def.ariaLabel} · ${meta}`
                : def.ariaLabel

          return (
            <button
              key={def.id}
              type="button"
              data-bot-bookmark={def.id}
              aria-label={def.ariaLabel}
              aria-pressed={active}
              title={title}
              onClick={() => onToggleBuiltin(def.id)}
              className={cn(
                'studio-bookmark-tab pointer-events-auto relative flex max-w-[128px] shrink-0 items-center gap-1 overflow-hidden whitespace-nowrap rounded-b-lg px-2 text-caption font-medium text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                active
                  ? cn('h-[38px] pb-1.5 pt-2 shadow-float', def.activeBg)
                  : 'h-[30px] bg-surface pb-1.5 pt-0.5 hover:h-[36px] hover:pt-1.5 hover:shadow-float',
              )}
            >
              {def.id === 'host' ? (
                <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', hostDotClass)} />
              ) : (
                <Icon className="size-3 shrink-0 text-ink" strokeWidth={1.7} aria-hidden="true" />
              )}
              <span className="truncate">{def.id === 'host' ? hostLabel : def.shortLabel}</span>
              {showMeta ? <span className="tabular shrink-0 text-micro font-normal text-ink">· {meta}</span> : null}
              {def.id === 'console' && selfEditEnabled ? (
                <span aria-hidden="true" data-bot-bookmark-edit-dot className="size-1.5 shrink-0 rounded-full bg-warn" />
              ) : null}
              <span aria-hidden="true" className={cn('pointer-events-none absolute inset-x-0 bottom-0 h-[3px]', def.ribbon)} />
            </button>
          )
        }

        const { item } = entry
        const active = activeItemId === item.id
        const ItemIcon = item.kind === 'pinned-sticky' ? Pin : Bookmark
        const tooltip = `${item.source === 'bot' ? '由 Bot 添加 · ' : ''}${item.title}${item.dueHint ? `（${item.dueHint}）` : ''}`
        return (
          <button
            key={item.id}
            type="button"
            data-bot-bookmark-item={item.id}
            data-bookmark-source={item.source}
            aria-label={item.title}
            aria-pressed={active}
            title={tooltip}
            onClick={() => onToggleItem(item.id)}
            className={cn(
              'studio-bookmark-tab pointer-events-auto relative flex max-w-[132px] shrink-0 items-center gap-1 overflow-hidden whitespace-nowrap rounded-b-lg px-2 text-caption font-medium text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
              active
                ? cn('h-[38px] pb-1.5 pt-2 shadow-float', TONE_ACTIVE_BG[item.tone])
                : 'h-[30px] bg-surface pb-1.5 pt-0.5 hover:h-[36px] hover:pt-1.5 hover:shadow-float',
            )}
          >
            {item.source === 'bot' ? (
              <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-accent" />
            ) : (
              <ItemIcon className="size-3 shrink-0 text-ink" strokeWidth={1.7} aria-hidden="true" />
            )}
            <span className="truncate">{item.title}</span>
            <span aria-hidden="true" className={cn('pointer-events-none absolute inset-x-0 bottom-0 h-[3px]', TONE_RIBBON[item.tone])} />
          </button>
        )
      })}

      <Popover
        open={managerOpen}
        onOpenChange={setManagerOpen}
        side="bottom"
        align="end"
        role="dialog"
        label="管理顶端书签"
        rootClassName="pointer-events-auto shrink-0"
        trigger={({ toggle, ...triggerProps }) => (
          <button
            {...triggerProps}
            type="button"
            data-bot-bookmarks-add
            aria-label={overflowEntries.length > 0 ? `更多书签（还有 ${overflowEntries.length} 项）` : '管理顶端书签'}
            title={overflowEntries.length > 0 ? `更多与管理（+${overflowEntries.length}）` : '管理顶端书签'}
            onClick={toggle}
            className={cn(
              'studio-bookmark-tab relative flex h-[30px] shrink-0 items-center gap-0.5 overflow-hidden whitespace-nowrap rounded-b-lg bg-surface px-2 pb-1.5 pt-0.5 text-caption font-medium text-ink hover:h-[36px] hover:pt-1.5 hover:shadow-float focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
              managerOpen && 'h-[36px] bg-well pt-1.5 shadow-float',
            )}
          >
            <Plus className="size-3.5 shrink-0 text-ink" strokeWidth={1.8} aria-hidden="true" />
            {overflowEntries.length > 0 ? (
              <span className="tabular text-micro font-medium text-ink" data-bot-bookmarks-overflow-count>
                {overflowEntries.length}
              </span>
            ) : null}
            <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-[3px] bg-ink-2" />
          </button>
        )}
      >
        {(close) => (
          <div className="flex max-h-96 w-60 flex-col gap-1.5 overflow-y-auto p-1.5">
            {overflowEntries.length > 0 ? (
              <div className="flex flex-col gap-0.5 pb-1">
                <span className="px-1.5 text-micro font-medium text-ink-2">折叠的书签</span>
                {overflowEntries.map((entry) =>
                  entry.kind === 'builtin' ? (
                    <button
                      key={entry.def.id}
                      type="button"
                      data-bot-bookmark-overflow={entry.def.id}
                      onClick={() => {
                        onToggleBuiltin(entry.def.id)
                        close()
                      }}
                      className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-caption text-ink hover:bg-well"
                    >
                      <span className="truncate font-medium">{entry.def.switchLabel}</span>
                      <span className="shrink-0 text-micro text-ink-2">{metaForBuiltin(entry.def.id)}</span>
                    </button>
                  ) : (
                    <button
                      key={entry.item.id}
                      type="button"
                      data-bot-bookmark-overflow-item={entry.item.id}
                      onClick={() => {
                        onToggleItem(entry.item.id)
                        close()
                      }}
                      className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-caption text-ink hover:bg-well"
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span aria-hidden="true" className={cn('size-2 shrink-0 rounded-full', TONE_RIBBON[entry.item.tone])} />
                        <span className="truncate font-medium">{entry.item.title}</span>
                      </span>
                      {entry.item.source === 'bot' ? <span className="shrink-0 text-micro text-ink-2">Bot</span> : null}
                    </button>
                  ),
                )}
              </div>
            ) : null}

            <div className="flex flex-col gap-1">
              <span className="px-1.5 text-micro font-medium text-ink-2">常驻状态栏位</span>
              {BUILTIN_DEFS.map((def) => {
                const checked = visibleBuiltins.includes(def.id)
                return (
                  <div key={def.id} className="flex items-center justify-between gap-2 rounded-lg px-2 py-1">
                    <span className="text-caption text-ink">{def.switchLabel}</span>
                    <Switch
                      aria-label={`显示顶端书签 ${def.switchLabel}`}
                      checked={checked}
                      onCheckedChange={(next) => onSetBuiltinVisible(def.id, next)}
                    />
                  </div>
                )
              })}
            </div>

            <Button
              size="xs"
              tone="secondary"
              className="mt-0.5 justify-start"
              data-bot-bookmark-create-btn
              onClick={() => {
                close()
                onCreateBookmark()
              }}
            >
              <Plus className="size-3.5" strokeWidth={1.6} />
              新建顶端提醒
            </Button>
          </div>
        )}
      </Popover>
    </div>
  )
}
