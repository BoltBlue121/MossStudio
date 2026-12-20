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
  children,
  className,
}: {
  side: 'left' | 'right'
  label: string
  width: number
  onWidthChange: (value: number) => void
  collapsed?: boolean
  children: ReactNode
  className?: string
}): React.JSX.Element {
  const [animatingCollapse, setAnimatingCollapse] = useState(false)
  const [prevCollapsed, setPrevCollapsed] = useState(collapsed)
  if (collapsed !== prevCollapsed) {
    setPrevCollapsed(collapsed)
    setAnimatingCollapse(true)
  }
  useEffect(() => {
    if (!animatingCollapse) return
    const timer = window.setTimeout(() => setAnimatingCollapse(false), 260)
    return () => window.clearTimeout(timer)
  }, [animatingCollapse])

  return (
    <aside
      aria-label={label}
      aria-hidden={collapsed || undefined}
      inert={collapsed}
      data-side={side}
      data-collapsed={collapsed ? 'true' : undefined}
      className={cn(
        'relative flex h-full min-h-0 flex-col bg-panel',
        animatingCollapse && 'studio-sidebar-collapsible',
        collapsed ? 'pointer-events-none min-w-0 overflow-hidden opacity-0' : 'min-w-60 opacity-100',
        className,
      )}
      style={{ flex: collapsed ? '0 0 0px' : `0 1 ${width}px` }}
    >
      {children}
      {!collapsed ? (
        <StudioDivider
          label={side === 'left' ? '调整左侧面板宽度' : '调整右侧面板宽度'}
          value={width}
          direction={side === 'left' ? 1 : -1}
          onChange={onWidthChange}
          className={side === 'left' ? 'right-0 translate-x-1/2' : 'left-0 -translate-x-1/2'}
        />
      ) : null}
    </aside>
  )
}
