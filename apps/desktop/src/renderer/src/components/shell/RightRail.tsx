import { Bot, Cpu, ScanLine, Sparkles } from 'lucide-react'
import type { ReactNode } from 'react'
import { useShell, type StudioPanelId } from '../../lib/shell'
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
  'data-assistant-toggle'?: string
  'data-gbc-toggle'?: string
  'aria-expanded'?: boolean
  'aria-pressed'?: boolean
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
 * the page. Bot is a partner panel like an IDE's AI assistant, 助手 and 解析
 * are the Studio's right-hand panels, 设备 is the connected-computing device
 * manager.
 */
export function RightRail({
  current,
  mossBotEnabled,
  gbcEnabled,
  onNavigate,
  onStudioPanel,
}: {
  current: string
  mossBotEnabled: boolean
  gbcEnabled: boolean
  onNavigate: (route: string) => void
  onStudioPanel: (panel: StudioPanelId) => void
}): React.JSX.Element {
  const closeActivity = useShell((state) => state.closeActivity)
  const studioPanel = useShell((state) => state.studioPanel)
  const studioVisible = current === '/studio' || current === '/moss-bot'
  const botMode = current === '/moss-bot' && mossBotEnabled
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
      {!botMode ? (
        <ToolButton
          data-tool="assistant"
          data-assistant-toggle=""
          label="助手"
          description="和助手一起整理画面、修改参数"
          active={studioVisible && studioPanel === 'assistant'}
          aria-pressed={studioVisible && studioPanel === 'assistant'}
          aria-expanded={studioVisible && studioPanel === 'assistant'}
          onClick={() => {
            closeActivity()
            onStudioPanel('assistant')
          }}
        >
          <Sparkles className="size-5" strokeWidth={1.6} aria-hidden="true" />
        </ToolButton>
      ) : null}
      {gbcEnabled ? (
        <ToolButton
          data-tool="gbc"
          data-gbc-toggle=""
          label="解析"
          description="读出图片的提示词和区域"
          active={studioVisible && studioPanel === 'gbc'}
          aria-pressed={studioVisible && studioPanel === 'gbc'}
          aria-expanded={studioVisible && studioPanel === 'gbc'}
          onClick={() => {
            closeActivity()
            onStudioPanel('gbc')
          }}
        >
          <ScanLine className="size-5" strokeWidth={1.6} aria-hidden="true" />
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
