import { Bot, PencilLine } from 'lucide-react'
import { useEffect } from 'react'

export type BotModeTransitionDirection = 'to-bot' | 'to-studio'

export interface BotModeTransitionProps {
  direction: BotModeTransitionDirection
  onDone: () => void
}

/**
 * Zero-blocking (~540ms) whole-workspace mode-switch cutscene rendered above
 * the unified workbench when switching between `/studio` and `/moss-bot`.
 * Always `pointer-events-none` and automatically unmounts on completion.
 */
export function BotModeTransition({ direction, onDone }: BotModeTransitionProps): React.JSX.Element {
  useEffect(() => {
    const timer = window.setTimeout(onDone, 560)
    return () => window.clearTimeout(timer)
  }, [onDone])

  const toBot = direction === 'to-bot'

  return (
    <div
      aria-hidden="true"
      data-mode-transition={direction}
      className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center overflow-hidden"
    >
      <div className={toBot ? 'studio-iris-to-bot absolute inset-0' : 'studio-iris-to-studio absolute inset-0'} />
      <div className="studio-cutscene-emblem relative flex items-center gap-3 rounded-2xl bg-surface px-5 py-3.5 shadow-float">
        <span
          className={
            toBot
              ? 'flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent text-on-accent'
              : 'flex size-9 shrink-0 items-center justify-center rounded-xl bg-well-strong text-ink'
          }
        >
          {toBot ? <Bot className="size-5" strokeWidth={1.7} /> : <PencilLine className="size-5" strokeWidth={1.7} />}
        </span>
        <div className="flex flex-col">
          <span className="text-title font-semibold leading-tight text-ink">{toBot ? 'Moss Bot 共创模式' : '创作工作台'}</span>
          <span className="text-caption leading-tight text-ink-2">{toBot ? '蓝图白板 · 全量工具 · 记忆与技能' : '标准节点画板'}</span>
        </div>
      </div>
    </div>
  )
}
