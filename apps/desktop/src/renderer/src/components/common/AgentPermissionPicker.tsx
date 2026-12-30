import { ChevronDown, Shield } from 'lucide-react'
import type { AgentPermissionMode } from '@shared/capabilities'
import { MenuItem, Popover } from './Popover'
import { cn } from '../ui'

export interface AgentPermissionOption {
  value: AgentPermissionMode
  label: string
  shortLabel: string
  hint: string
}

export const AGENT_PERMISSION_OPTIONS: readonly AgentPermissionOption[] = [
  { value: 'readonly', label: '只读规划', shortLabel: '只读', hint: '仅查不改，拦截所有写/生图操作' },
  { value: 'plan', label: '仅提方案', shortLabel: '方案', hint: '仅返回修改预览，不直接落盘或生图' },
  { value: 'confirm', label: '逐步确认', shortLabel: '确认', hint: '每次写/跑操作均弹出确认卡' },
  { value: 'auto', label: '标准自主', shortLabel: '自主', hint: '常规创作与新增直接执行，高危与删除仍需确认' },
]

export function permissionOptionFor(mode: AgentPermissionMode): AgentPermissionOption {
  return AGENT_PERMISSION_OPTIONS.find((item) => item.value === mode) ?? AGENT_PERMISSION_OPTIONS[2]!
}

export interface AgentPermissionPickerProps {
  value: AgentPermissionMode
  onChange: (next: AgentPermissionMode) => void
  disabled?: boolean
  compact?: boolean
  label?: string
  dataTestId?: string
}

/**
 * Shared 4-tier permission mode picker reused identically across Moss Bot
 * and External Agents (Settings › Features › External Agent & CollabToolbar).
 */
export function AgentPermissionPicker({
  value,
  onChange,
  disabled = false,
  compact = false,
  label = '操作许可模式',
  dataTestId,
}: AgentPermissionPickerProps): React.JSX.Element {
  const current = permissionOptionFor(value)
  return (
    <Popover
      align="end"
      role="menu"
      label={label}
      className="w-64 gap-0.5 p-1.5"
      trigger={(menu) => (
        <button
          type="button"
          disabled={disabled}
          onClick={menu.toggle}
          aria-expanded={menu['aria-expanded']}
          aria-controls={menu['aria-controls']}
          aria-haspopup={menu['aria-haspopup']}
          title={`${label}：${current.label}（${current.hint}）`}
          data-permission-picker={dataTestId ?? 'agent'}
          className={cn(
            'inline-flex shrink-0 items-center gap-1 rounded-md transition-colors disabled:opacity-50',
            compact
              ? 'h-[26px] px-1.5 text-micro text-ink-2 hover:bg-well-strong hover:text-ink'
              : 'h-8 bg-well px-2.5 text-caption text-ink hover:bg-raised',
            menu.open && 'bg-well-strong text-ink',
          )}
        >
          <Shield className={cn('size-3.5', value !== 'auto' && 'text-accent')} strokeWidth={1.6} aria-hidden="true" />
          <span>{compact ? current.shortLabel : current.label}</span>
          <ChevronDown className="size-3 text-ink-3" strokeWidth={1.6} aria-hidden="true" />
        </button>
      )}
    >
      {(close) => (
        <>
          {AGENT_PERMISSION_OPTIONS.map((opt) => (
            <MenuItem
              key={opt.value}
              selected={value === opt.value}
              onSelect={() => {
                close()
                if (opt.value !== value) onChange(opt.value)
              }}
            >
              <div className="flex flex-col text-left">
                <span className="text-caption font-medium text-ink">{opt.label}</span>
                <span className="text-micro text-ink-2">{opt.hint}</span>
              </div>
            </MenuItem>
          ))}
        </>
      )}
    </Popover>
  )
}
