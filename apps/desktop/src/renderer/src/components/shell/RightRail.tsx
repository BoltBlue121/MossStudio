import { Bot, Cpu } from 'lucide-react'
import type { ReactNode } from 'react'
import { useShell } from '../../lib/shell'
import { cn } from '../cn'

function ToolButton({
  label,
  description,
  active,
  onClick,
  children,
  ...rest
}: {
  label: string
  description: string
  active: boolean
  onClick: () => void
  children: ReactNode
  'data-tool'?: string
  'aria-expanded'?: boolean
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      aria-label={label}
      title={description}
      onClick={onClick}
      className={cn(
        'relative flex size-[52px] flex-col items-center justify-center gap-1 rounded-lg text-micro transition-colors',
        active ? 'bg-panel font-semibold text-ink' : 'text-ink-2 hover:bg-well hover:text-ink',
      )}
      {...rest}
    >
      {children}
      <span>{label}</span>
    </button>
  )
}

/**
 * The right tool strip: tools that open a tool window instead of replacing
 * the page. Bot is a partner panel like an IDE's AI assistant, 设备 is the
 * connected-computing device manager.
 */
export function RightRail({
  current,
  mossBotEnabled,
  onNavigate,
}: {
  current: string
  mossBotEnabled: boolean
  onNavigate: (route: string) => void
}): React.JSX.Element {
  const closeActivity = useShell((state) => state.closeActivity)
  return (
    <nav aria-label="工具条" className="flex w-16 shrink-0 flex-col items-center gap-1 bg-frame pb-3 pt-1">
      {mossBotEnabled ? (
        <ToolButton
          data-tool="bot"
          label="Bot"
          description="Moss Bot：在右侧和 AI 一起创作"
          active={current === '/moss-bot'}
          onClick={() => {
            closeActivity()
            onNavigate('/moss-bot')
          }}
        >
          <Bot className="size-5" strokeWidth={1.6} aria-hidden="true" />
        </ToolButton>
      ) : null}
      <div className="flex-1" />
      <ToolButton
        data-tool="devices"
        label="设备"
        description="连接显卡、引擎和远程主机"
        active={current === '/devices'}
        onClick={() => {
          closeActivity()
          onNavigate('/devices')
        }}
      >
        <Cpu className="size-5" strokeWidth={1.6} aria-hidden="true" />
      </ToolButton>
    </nav>
  )
}
