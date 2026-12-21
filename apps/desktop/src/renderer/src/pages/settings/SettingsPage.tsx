import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { X } from 'lucide-react'
import { useApp } from '../../store'
import { IconButton, LoadingRow, PageHeader, cn } from '../../components/ui'
import { AboutSection } from './AboutSection'
import { DevicesSection } from './DevicesSection'
import { FeaturesSection } from './FeaturesSection'
import { GeneralSection } from './GeneralSection'
import { LanguageModelsSection } from './LanguageModelsSection'
import { NetworkSection } from './NetworkSection'
import { StorageSection } from './StorageSection'
import { TrainingSection } from './TrainingSection'
import { UpdatesSection } from './UpdatesSection'
import { isCanonicalSectionPath, sectionFromPath, sectionLabel, sectionPath, visibleSections, type SettingsSectionId } from './sections'

const SECTION_COMPONENTS: Record<SettingsSectionId, () => React.JSX.Element> = {
  general: GeneralSection,
  devices: DevicesSection,
  storage: StorageSection,
  network: NetworkSection,
  llm: LanguageModelsSection,
  features: FeaturesSection,
  training: TrainingSection,
  updates: UpdatesSection,
  about: AboutSection,
}

/**
 * 设置: a left tool window. The section tabs sit above the open section so the
 * whole settings panel stays a handy half-width card. The section comes from
 * the URL (/settings/<section>), so links and the back button land on the
 * right place.
 */
export function SettingsPage({ onClose }: { onClose?: () => void } = {}): React.JSX.Element {
  const location = useLocation()
  const navigate = useNavigate()
  const settings = useApp((state) => state.settings)
  const scroller = useRef<HTMLDivElement>(null)
  // The page stays mounted while other pages are shown; coming back via the
  // rail (bare /settings) reopens the section that was open last.
  const last = useRef<SettingsSectionId>('general')
  const onSettings = location.pathname === '/settings' || location.pathname.startsWith('/settings/')
  const bare = location.pathname.replace(/\/+$/, '') === '/settings'
  if (onSettings && !bare) last.current = sectionFromPath(location.pathname)
  const sections = visibleSections(settings)
  // A feature's section stays away while the feature is off (an old link lands on 功能).
  const hidden = settings !== null && !sections.some((item) => item.id === last.current)
  const section = hidden ? 'features' : last.current

  // Bare `/settings` and old section names settle on one canonical address.
  useEffect(() => {
    if (onSettings && (bare || hidden || !isCanonicalSectionPath(location.pathname))) void navigate(sectionPath(section), { replace: true })
  }, [onSettings, bare, hidden, location.pathname, section, navigate])

  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 })
  }, [section])

  const Section = SECTION_COMPONENTS[section]

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="flex shrink-0 items-center justify-between gap-3 px-5 pb-1 pt-4">
        <div className="text-section font-semibold text-ink">设置</div>
        {onClose ? (
          <IconButton label="关闭设置" onClick={onClose} className="-mr-1">
            <X className="size-4" strokeWidth={1.6} />
          </IconButton>
        ) : null}
      </div>
      <nav aria-label="设置分区" className="flex shrink-0 gap-1 overflow-x-auto px-3 pb-2">
        {sections.map((item) => {
          const current = item.id === section
          return (
            <button
              key={item.id}
              type="button"
              aria-current={current ? 'page' : undefined}
              onClick={() => navigate(sectionPath(item.id))}
              className={cn(
                'flex h-8 shrink-0 items-center rounded-md px-3 text-left text-control text-ink transition-colors',
                current ? 'bg-well-strong font-semibold' : 'text-ink-2 hover:bg-well hover:text-ink',
              )}
            >
              {item.label}
            </button>
          )
        })}
      </nav>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex w-full flex-col gap-7 px-6 pb-16 pt-4">
          <PageHeader title={sectionLabel(section)} />
          {settings ? <Section /> : <LoadingRow label="正在读取设置…" />}
        </div>
      </div>
    </div>
  )
}
