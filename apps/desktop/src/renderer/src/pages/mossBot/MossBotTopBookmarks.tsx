import { BookMarked, Brain, LayoutGrid, SlidersHorizontal } from 'lucide-react'
import type { MossBotManagementPanel } from '@shared/mossBot'
import { cn } from '../../components/ui'

export interface MossBotTopBookmarksProps {
  open?: boolean
  activePanel: MossBotManagementPanel | null
  memoryCount: number
  enabledSkillCount: number
  visibleTemplateCount: number
  permissionShortLabel: string
  selfEditEnabled: boolean
  onTogglePanel: (panel: MossBotManagementPanel) => void
}

interface BookmarkDef {
  panel: MossBotManagementPanel
  ariaLabel: string
  shortLabel: string
  ribbon: string
  activeBg: string
  Icon: typeof Brain
}

const BOOKMARKS: readonly BookmarkDef[] = [
  {
    panel: 'memory',
    ariaLabel: '全局记忆',
    shortLabel: '记忆',
    ribbon: 'bg-accent',
    activeBg: 'bg-accent-soft',
    Icon: Brain,
  },
  {
    panel: 'skills',
    ariaLabel: '技能与规范',
    shortLabel: '技能',
    ribbon: 'bg-ok',
    activeBg: 'bg-ok-soft',
    Icon: BookMarked,
  },
  {
    panel: 'templates',
    ariaLabel: '便利贴种类',
    shortLabel: '种类',
    ribbon: 'bg-warn',
    activeBg: 'bg-warn-soft',
    Icon: LayoutGrid,
  },
  {
    panel: 'console',
    ariaLabel: 'Bot 控制台',
    shortLabel: '控制台',
    ribbon: 'bg-ink-2',
    activeBg: 'bg-well',
    Icon: SlidersHorizontal,
  },
]

/**
 * Viewport-pinned peeking notebook bookmark tabs flush against the top edge
 * of the Bot notebook canvas. Rendered outside the pan/zoom world transform so
 * they remain fixed regardless of canvas panning, zooming, or stretching.
 */
export function MossBotTopBookmarks({
  open = true,
  activePanel,
  memoryCount,
  enabledSkillCount,
  visibleTemplateCount,
  permissionShortLabel,
  selfEditEnabled,
  onTogglePanel,
}: MossBotTopBookmarksProps): React.JSX.Element {
  const valueFor = (panel: MossBotManagementPanel): string => {
    switch (panel) {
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

  return (
    <div
      data-board-ui
      data-bot-bookmarks
      data-open={open ? 'true' : 'false'}
      aria-hidden={!open || undefined}
      inert={!open}
      className={
        open
          ? 'studio-bot-bookmarks pointer-events-none absolute inset-x-0 top-0 z-20 flex translate-y-0 items-start justify-center gap-1.5 px-4 opacity-100'
          : 'studio-bot-bookmarks pointer-events-none absolute inset-x-0 top-0 z-20 flex -translate-y-4 items-start justify-center gap-1.5 px-4 opacity-0'
      }
    >
      {BOOKMARKS.map((tab) => {
        const active = activePanel === tab.panel
        const Icon = tab.Icon
        const meta = valueFor(tab.panel)
        const title =
          tab.panel === 'console' && selfEditEnabled
            ? `${tab.ariaLabel}（${meta} · 编辑模式已开启）`
            : meta
              ? `${tab.ariaLabel} · ${meta}`
              : tab.ariaLabel

        return (
          <button
            key={tab.panel}
            type="button"
            data-bot-bookmark={tab.panel}
            aria-label={tab.ariaLabel}
            aria-pressed={active}
            title={title}
            onClick={() => onTogglePanel(tab.panel)}
            className={cn(
              'studio-bookmark-tab pointer-events-auto relative flex shrink-0 items-center gap-1 overflow-hidden whitespace-nowrap rounded-b-lg px-2.5 text-caption font-medium text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
              active
                ? cn('h-[38px] pt-2 pb-1.5 shadow-float', tab.activeBg)
                : 'h-[30px] pt-0.5 pb-1.5 bg-surface hover:h-[36px] hover:pt-1.5 hover:shadow-float',
            )}
          >
            <Icon className="size-3 shrink-0 text-ink" strokeWidth={1.7} aria-hidden="true" />
            <span>{tab.shortLabel}</span>
            {meta ? <span className="tabular text-micro font-normal text-ink">· {meta}</span> : null}
            {tab.panel === 'console' && selfEditEnabled ? (
              <span aria-hidden="true" data-bot-bookmark-edit-dot className="size-1.5 shrink-0 rounded-full bg-warn" />
            ) : null}
            <span aria-hidden="true" className={cn('pointer-events-none absolute inset-x-0 bottom-0 h-[3px]', tab.ribbon)} />
          </button>
        )
      })}
    </div>
  )
}
