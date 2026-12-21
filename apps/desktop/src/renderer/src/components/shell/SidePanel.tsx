import { useEffect, type ReactNode } from 'react'
import { cn } from '../cn'

/**
 * A floating tool-window card docked against the left or right edge of the main
 * area. Content owns its header so each panel can put its own actions there;
 * Escape closes it unless a dialog is already on top.
 */
export function SidePanel({
  id,
  side,
  label,
  onClose,
  children,
  className,
}: {
  id: string
  side: 'left' | 'right'
  label: string
  onClose: () => void
  children: ReactNode
  className?: string
}): React.JSX.Element {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <aside
      role="complementary"
      aria-label={label}
      data-panel={id}
      data-side={side}
      className={cn(
        'absolute inset-y-2 z-40 flex flex-col overflow-hidden rounded-2xl bg-surface shadow-float',
        side === 'left' ? 'side-panel-left left-2' : 'side-panel-right right-2',
        side === 'left' ? 'w-[clamp(520px,50%,900px)] max-w-[calc(100%-16px)]' : 'w-[clamp(380px,34%,520px)] max-w-[calc(100%-16px)]',
        className,
      )}
    >
      {children}
    </aside>
  )
}
