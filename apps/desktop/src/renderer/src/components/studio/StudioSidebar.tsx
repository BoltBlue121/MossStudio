import { useEffect, useState, type ReactNode } from 'react'
import { cn } from '../ui'
import { StudioDivider } from './StudioDivider'

/**
 * A resizable Studio side panel on the panel tone. `width` is the chosen width;
 * in a narrow window both panels give way down to 240px before the canvas does.
 */
export function StudioSidebar({
  side,
  label,
  width,
  onWidthChange,
  collapsed = false,
  floating = false,
  children,
  className,
}: {
  side: 'left' | 'right'
  label: string
  width: number
  onWidthChange: (value: number) => void
  collapsed?: boolean
  /** Morphs the sidebar from flush `bg-panel` workbench pane into a floating rounded `bg-surface` card. */
  floating?: boolean
  children: ReactNode
  className?: string
}): React.JSX.Element {
  const [animatingMorph, setAnimatingMorph] = useState(false)
  const [prevState, setPrevState] = useState({ collapsed, floating })
  if (collapsed !== prevState.collapsed || floating !== prevState.floating) {
    setPrevState({ collapsed, floating })
    setAnimatingMorph(true)
  }
  useEffect(() => {
    if (!animatingMorph) return
    const timer = window.setTimeout(() => setAnimatingMorph(false), 420)
    return () => window.clearTimeout(timer)
  }, [animatingMorph, collapsed, floating])

  const floatingClasses =
    floating && !collapsed
      ? side === 'left'
        ? 'my-2.5 ml-2.5 h-[calc(100%-20px)] rounded-2xl bg-surface shadow-float overflow-hidden'
        : 'my-2.5 mr-2.5 h-[calc(100%-20px)] rounded-2xl bg-surface shadow-float overflow-hidden'
      : 'h-full bg-panel'

  return (
    <aside
      aria-label={label}
      aria-hidden={collapsed || undefined}
      inert={collapsed}
      data-side={side}
      data-collapsed={collapsed ? 'true' : undefined}
      data-floating={floating && !collapsed ? 'true' : undefined}
      className={cn(
        'relative flex min-h-0 flex-col',
        floatingClasses,
        animatingMorph && 'studio-sidebar-morph',
        collapsed ? 'pointer-events-none h-full min-w-0 overflow-hidden opacity-0' : 'min-w-60 opacity-100',
        className,
      )}
      style={{ flex: collapsed ? '0 0 0px' : `0 1 ${width}px` }}
    >
      {children}
      {!collapsed && !floating ? (
        <div onPointerDownCapture={() => setAnimatingMorph(false)}>
          <StudioDivider
            label={side === 'left' ? '调整左侧面板宽度' : '调整右侧面板宽度'}
            value={width}
            direction={side === 'left' ? 1 : -1}
            onChange={onWidthChange}
            className={side === 'left' ? 'right-0 translate-x-1/2' : 'left-0 -translate-x-1/2'}
          />
        </div>
      ) : !collapsed && floating ? (
        <div onPointerDownCapture={() => setAnimatingMorph(false)}>
          <StudioDivider
            label={side === 'left' ? '调整左侧面板宽度' : '调整右侧面板宽度'}
            value={width}
            direction={side === 'left' ? 1 : -1}
            onChange={onWidthChange}
            className={side === 'left' ? 'right-0' : 'left-0'}
          />
        </div>
      ) : null}
    </aside>
  )
}
