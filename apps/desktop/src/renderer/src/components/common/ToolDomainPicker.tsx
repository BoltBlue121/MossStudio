import { TOOL_DOMAIN_DEFINITIONS, type ToolDomainDescriptor, type ToolDomainId } from '@shared/capabilities'
import { Checkbox } from './Checkbox'
import { Pill, cn } from '../ui'

export interface ToolDomainPickerProps {
  selectedDomains: readonly ToolDomainId[]
  onToggleDomain: (domainId: ToolDomainId) => void
  /** Live feature flags to show disabled states for optional domains (e.g. training, remote hosts). */
  enabledFlags?: Readonly<Record<string, boolean>>
  disabled?: boolean
  columns?: 1 | 2
}

/**
 * Unified categorized tool-domain picker shared between External Agents and
 * Moss Bot. Displays the same clean domain cards with dependency & sensitive
 * annotations so both callers configure identical capabilities.
 */
export function ToolDomainPicker({
  selectedDomains,
  onToggleDomain,
  enabledFlags = {},
  disabled = false,
  columns = 2,
}: ToolDomainPickerProps): React.JSX.Element {
  const selected = new Set<ToolDomainId>(selectedDomains)
  const visibleDomains = TOOL_DOMAIN_DEFINITIONS.filter((def) => !def.alwaysOn)

  const groups: Array<{ group: string; items: ToolDomainDescriptor[] }> = []
  for (const def of visibleDomains) {
    let bucket = groups.find((g) => g.group === def.group)
    if (!bucket) {
      bucket = { group: def.group, items: [] }
      groups.push(bucket)
    }
    bucket.items.push(def)
  }

  return (
    <div className="flex flex-col gap-3" data-tool-domain-picker>
      {groups.map(({ group, items }) => (
        <div key={group} className="flex flex-col gap-1.5">
          <span className="text-micro font-medium text-ink-2">{group}</span>
          <div className={cn('grid gap-1.5', columns === 2 ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1')}>
            {items.map((def) => {
              const checked = selected.has(def.id)
              const flagOff = Boolean(def.featureFlag && enabledFlags[def.featureFlag] !== true)
              const rowDisabled = disabled || flagOff
              return (
                <div
                  key={def.id}
                  data-domain-card={def.id}
                  className={cn(
                    'rounded-xl transition-colors',
                    checked && !flagOff ? 'bg-accent-soft/70 text-ink' : 'bg-well text-ink-2',
                    flagOff && 'opacity-55',
                  )}
                >
                  <Checkbox
                    checked={checked && !flagOff}
                    disabled={rowDisabled}
                    onCheckedChange={() => onToggleDomain(def.id)}
                    className="gap-2.5 rounded-xl px-2.5 py-2"
                    label={
                      <span className="flex flex-wrap items-center gap-1">
                        <span className="text-caption font-medium text-ink">{def.label}</span>
                        {def.sensitive ? <Pill tone="warn">敏感</Pill> : null}
                        {def.requiresDomains?.length ? <Pill tone="neutral">依赖画板</Pill> : null}
                        {flagOff ? <Pill tone="neutral">未开开关</Pill> : null}
                      </span>
                    }
                    description={<span className="text-micro text-ink-2">{def.description}</span>}
                  />
                </div>
              )
            })}
          </div>
        </div>
      ))}
    </div>
  )
}
