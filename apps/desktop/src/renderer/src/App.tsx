import { useCallback, useEffect, useState } from 'react'
import { HashRouter, useLocation, useNavigate } from 'react-router-dom'
import { Events } from '@shared/channels'
import type { Diagnostic } from '@shared/types'
import { onEvent } from './lib/api'
import { useShell } from './lib/shell'
import type { WindowIntent } from './lib/windows'
import { useApp } from './store'
import { ErrorBoundary } from './components/ErrorBoundary'
import { ImageLightbox } from './components/common/ImageLightbox'
import { ModelImportHost } from './components/ModelImport'
import { ToastProvider, cn, useToast } from './components/ui'
import { ActivityPanel } from './components/shell/ActivityPanel'
import { GlobalApprovalOverlay } from './pages/studio/assistant/GlobalApprovalOverlay'
import { installExternalToolBridge } from './lib/agentTools'
import { Rail } from './components/shell/Rail'
import { LEGACY_REDIRECTS, routeRoot, visibleRoutes } from './components/shell/routes'
import { Titlebar } from './components/shell/Titlebar'
import { LibraryPage } from './pages/Library'
import { MangaPage } from './pages/Manga'
import { ModelsPage } from './pages/Models'
import { SettingsPage } from './pages/Settings'
import { SetupPage } from './pages/Setup'
import { InstallPage } from './pages/install/InstallPage'
import { UninstallPage } from './pages/install/UninstallPage'
import { StudioPage } from './pages/Studio'
import { TrainingPage } from './pages/Training'

const PAGE_COMPONENTS: Record<string, React.ComponentType> = {
  '/manga': MangaPage,
  '/library': LibraryPage,
  '/models': ModelsPage,
  '/training': TrainingPage,
  '/settings': SettingsPage,
}

/**
 * Pages stay mounted once visited (Studio is expensive to rebuild), but only the
 * current one is shown. `/studio` and `/moss-bot` share the exact same mounted
 * `StudioPage` instance so normal mode and Bot mode operate on one live board.
 */
function PageHost({
  active,
  backgroundMounted,
  mossBotEnabled,
}: {
  active: string
  backgroundMounted: ReadonlySet<string>
  mossBotEnabled: boolean
}): React.JSX.Element {
  const hostKey = active === '/moss-bot' ? '/studio' : active
  const botMode = active === '/moss-bot' && mossBotEnabled
  const [mounted, setMounted] = useState<Set<string>>(() => new Set([hostKey, ...backgroundMounted]))
  useEffect(() => {
    setMounted((previous) => {
      let changed = !previous.has(hostKey)
      for (const key of backgroundMounted) if (!previous.has(key)) changed = true
      if (!changed) return previous
      return new Set([...previous, hostKey, ...backgroundMounted])
    })
  }, [hostKey, backgroundMounted])
  return (
    <>
      {[...mounted].map((key) => {
        if (key === '/studio') {
          return (
            <div
              key={key}
              data-page={botMode ? '/moss-bot' : '/studio'}
              className={cn('h-full min-h-0', hostKey !== '/studio' && 'hidden')}
            >
              <ErrorBoundary>
                <StudioPage botMode={botMode} />
              </ErrorBoundary>
            </div>
          )
        }
        const Page = PAGE_COMPONENTS[key]
        if (!Page) return null
        return (
          <div key={key} data-page={key} className={cn('h-full min-h-0', key !== hostKey && 'hidden')}>
            <ErrorBoundary>
              <Page />
            </ErrorBoundary>
          </div>
        )
      })}
    </>
  )
}

function useWindowIntents(): void {
  const navigate = useNavigate()
  const openActivity = useShell((state) => state.openActivity)
  useEffect(() => {
    const listener = (event: Event): void => {
      const intent = (event as CustomEvent<WindowIntent>).detail
      if (intent.target === 'terminal') openActivity('jobs')
      else if (intent.target === 'management') void navigate(LEGACY_REDIRECTS[intent.route ?? ''] ?? intent.route ?? '/settings')
      else void navigate('/studio')
    }
    window.addEventListener('mossstudio:window-intent', listener)
    return () => window.removeEventListener('mossstudio:window-intent', listener)
  }, [navigate, openActivity])
}

/** External Agents open `/studio`; Moss Bot mounts it silently in the background without navigating away. */
function useExternalAgentBridge(enabled: boolean, mountStudio: () => void): void {
  const navigate = useNavigate()
  useEffect(
    () => (enabled ? installExternalToolBridge({ openStudio: () => void navigate('/studio'), mountStudio }) : undefined),
    [enabled, mountStudio, navigate],
  )
}

function useDiagnosticToasts(): void {
  const toast = useToast()
  useEffect(
    () =>
      onEvent<Diagnostic>(Events.diagnostic, (diagnostic) => {
        if (diagnostic.toast) toast.push(diagnostic.title, diagnostic.severity === 'warning' ? 'info' : 'error')
      }),
    [toast],
  )
}

function StudioShell(): React.JSX.Element {
  const location = useLocation()
  const navigate = useNavigate()
  const settings = useApp((state) => state.settings)
  const openActivity = useShell((state) => state.openActivity)
  const [backgroundMounted, setBackgroundMounted] = useState<ReadonlySet<string>>(() => new Set())
  const mountStudio = useCallback(() => {
    setBackgroundMounted((previous) => (previous.has('/studio') ? previous : new Set([...previous, '/studio'])))
  }, [])
  useWindowIntents()
  useDiagnosticToasts()
  const externalAgentsEnabled = settings?.externalAgentsEnabled === true
  const mossBotEnabled = settings?.mossBotEnabled === true
  useExternalAgentBridge(externalAgentsEnabled || mossBotEnabled, mountStudio)

  const pathname = location.pathname
  const root = routeRoot(pathname)

  // Old links keep working: send them to where that feature lives now.
  useEffect(() => {
    const target = LEGACY_REDIRECTS[root]
    if (!target) return
    if (root === '/diagnostics') openActivity('problems')
    void navigate(target, { replace: true })
  }, [root, navigate, openActivity])

  // First run: nothing works until the computer is prepared, so start there.
  useEffect(() => {
    if (settings?.onboardingState === 'pending' && root !== '/setup') void navigate('/setup', { replace: true })
  }, [settings?.onboardingState, root, navigate])

  if (root === '/setup') {
    return (
      <div className="flex h-full flex-col bg-frame text-ink">
        <Titlebar monitor={false} />
        <main className="min-h-0 flex-1 overflow-hidden">
          <ErrorBoundary>
            <SetupPage />
          </ErrorBoundary>
        </main>
      </div>
    )
  }

  const routes = visibleRoutes(settings)
  const known = root === '/settings' || routes.some((route) => route.to === root)
  const active = known ? root : '/studio'

  return (
    <div className="flex h-full flex-col bg-frame text-ink">
      <Titlebar />
      <div className="flex min-h-0 flex-1">
        <Rail current={active} onNavigate={navigate} />
        <main className="relative min-w-0 flex-1 overflow-hidden rounded-tl-xl">
          <PageHost active={active} backgroundMounted={backgroundMounted} mossBotEnabled={mossBotEnabled} />
          <ActivityPanel />
          {externalAgentsEnabled || mossBotEnabled ? (
            <GlobalApprovalOverlay externalAgentsEnabled={externalAgentsEnabled} mossBotEnabled={mossBotEnabled} />
          ) : null}
        </main>
      </div>
      <ModelImportHost />
      <ImageLightbox key={pathname} />
    </div>
  )
}

/**
 * The setup and uninstall windows run outside the installed app (from the
 * installer's temporary folder, or while removing it), so they get their own
 * frame and never load settings, models or jobs.
 */
const STANDALONE: Record<string, () => React.JSX.Element> = {
  '/install': InstallPage,
  '/uninstall': UninstallPage,
}

function standaloneRoute(): (() => React.JSX.Element) | undefined {
  return STANDALONE[window.location.hash.replace(/^#/, '').split('?')[0]!.replace(/\/+$/, '')]
}

function MainApp(): React.JSX.Element {
  const init = useApp((state) => state.init)
  useEffect(() => {
    void init()
  }, [init])
  return (
    <ToastProvider>
      <HashRouter>
        <StudioShell />
      </HashRouter>
    </ToastProvider>
  )
}

export function App(): React.JSX.Element {
  const Standalone = standaloneRoute()
  if (Standalone) {
    return (
      <ToastProvider>
        <ErrorBoundary>
          <Standalone />
        </ErrorBoundary>
      </ToastProvider>
    )
  }
  return <MainApp />
}
