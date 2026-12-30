import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { compareEngineTags, parseEngineStamp } from '@shared/engineUpdate'
import { hasGithubToken, saveGithubToken } from './githubCredentials'
import { hasHfToken } from './hfCredentials'
import { legacyAssistantProviderId, listProviders } from './ai'
import { pinSeriesProvider } from './manga'
import type { Settings } from '@shared/types'
import {
  DEFAULT_EXTERNAL_AGENT_POLICY,
  normalizeExternalAgentPolicy,
  type ExternalAgentPolicy,
  type ExternalAgentPolicyPatch,
} from '@shared/externalAgentPolicy'
import { codedError } from '../lib/codedError'
import { isInside, paths, setEngineRoot } from '../lib/paths'

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  uiAnimation: 'system',
  uiScale: 'auto',
  language: 'zh-CN',
  networkMode: 'auto',
  gitMirror: null,
  pipIndex: null,
  hfEndpoint: null,
  hasHfToken: false,
  modelDownloadConcurrency: 4,
  hfQueryHostId: null,
  modelsRoot: null,
  modelSources: [],
  onboardingModelId: null,
  onboardingReusePending: false,
  modelDirectories: {
    dit: null,
    textEncoder: null,
    vae: null,
    support: null,
    adapters: null,
  },
  pythonPath: null,
  torchBackend: 'auto',
  torchIndex: null,
  desktopNotifications: true,
  lanWebEnabled: false,
  lanWebPort: null,
  lanWebInstanceId: null,
  updateChannel: 'stable',
  nightlyUpdates: false,
  autoDownloadUpdates: true,
  skippedUpdateVersion: null,
  dismissedAnnouncements: [],
  noticedFailedUpdates: [],
  lastRunVersion: null,
  sidebarCollapsed: false,
  onboardingState: 'pending',
  onboardingHostId: 'local',
  galleryRoots: [],
  homeBackground: null,
  trainerRoot: null,
  engineRoot: null,
  gbcRoot: null,
  inferenceBackend: 'mossinfer',
  mossInferServerPath: null,
  mossInferMemoryMode: 'balanced',
  mossInferTier: 'high',
  mossInferRefreshEvery: 5,
  mossInferChannel: 'stable',
  engineDeviceOverrides: {},
  gpuSelection: 'auto',
  gpuProfileMode: 'auto',
  gpuProfileOverrides: {},
  hasGithubToken: false,
  disabledDevices: [],
  deviceLabels: {},
  remoteHostsEnabled: false,
  trainingEnabled: false,
  gbcEnabled: false,
  toolHubEnabled: false,
  externalAgentsEnabled: false,
  unifiedAgentToolsEnabled: false,
  externalAgentPolicy: DEFAULT_EXTERNAL_AGENT_POLICY,
  mossBotEnabled: true,
  externalImageEditEnabled: false,
  workerHostsEnabled: false,
  gbcProviderId: null,
  languageProviderId: null,
  mossBotProviderId: null,
  mossBotOmpPath: null,
  gbcVersionId: null,
  gbcDetector: 'owlv2',
  gbcLanguage: 'auto',
  engineAutoUpdate: true,
  diagnosticsConsentAsked: false,
  diagnosticsCaptureEnabled: false,
  diagnosticsAutoSendEnabled: false,
  usageStatsEnabled: false,
  agentProblemReportEnabled: false,
}

let cache: Settings | null = null

/**
 * A GitHub token still in settings.json as plain text: saved before tokens were encrypted, and
 * not moved yet because this system has no secure storage. It keeps working and stays in the
 * file until it can be moved or the user replaces or clears it.
 */
let plainGithubToken: string | null = null

export function legacyGithubToken(): string | null {
  return plainGithubToken
}

/** Forget the plain token (the user saved a new one or cleared it). */
export function clearLegacyGithubToken(): void {
  plainGithubToken = null
}

/** settings.json as written: the settings plus a plain token that could not be moved yet. */
function persisted(settings: Settings): Settings & { githubToken?: string } {
  return plainGithubToken ? { ...settings, githubToken: plainGithubToken } : settings
}

export function getSettings(): Settings {
  if (cache) return cache
  try {
    const raw = readFileSync(paths.settings(), 'utf8')
    const parsed = JSON.parse(raw) as Partial<Settings>
    cache = {
      ...DEFAULT_SETTINGS,
      ...parsed,
      toolHubEnabled: parsed.toolHubEnabled === true,
      externalAgentPolicy: normalizeExternalAgentPolicy(parsed.externalAgentPolicy),
      mossBotEnabled: typeof parsed.mossBotEnabled === 'boolean' ? parsed.mossBotEnabled : DEFAULT_SETTINGS.mossBotEnabled,
      modelDirectories: { ...DEFAULT_SETTINGS.modelDirectories, ...parsed.modelDirectories },
      modelSources: Array.isArray(parsed.modelSources)
        ? parsed.modelSources.filter(
            (source) =>
              source &&
              typeof source.id === 'string' &&
              typeof source.path === 'string' &&
              ['comfyui', 'webui', 'forge', 'custom'].includes(source.kind),
          )
        : [],
      gpuProfileOverrides: parsed.gpuProfileOverrides ?? DEFAULT_SETTINGS.gpuProfileOverrides,
    }
    if (
      typeof cache.gpuSelection !== 'object' ||
      cache.gpuSelection === null ||
      typeof cache.gpuSelection.uuid !== 'string' ||
      cache.gpuSelection.uuid.startsWith('cuda:')
    ) {
      cache.gpuSelection = 'auto'
    }
    if (!Array.isArray(cache.dismissedAnnouncements)) cache.dismissedAnnouncements = []
    if (!Array.isArray(cache.noticedFailedUpdates)) cache.noticedFailedUpdates = []
    if (typeof cache.lastRunVersion !== 'string') cache.lastRunVersion = null
    // Optional features arrived after users had already configured them: keep
    // them visible for anyone who was using them before the switch existed.
    if (parsed.remoteHostsEnabled === undefined) cache.remoteHostsEnabled = hasConfiguredRemoteHosts()
    if (parsed.trainingEnabled === undefined) cache.trainingEnabled = hasTrainerInstall(parsed.trainerRoot ?? null)
    // Before 设置 › 语言模型, the assistant and training captions used the provider of the most
    // recent conversation, else the newest saved one; that becomes the stored choice. A 漫画
    // series without its own model used the newest saved one; it is pinned on the series. Both
    // happen once: the choice is added to the file straight away, and nothing else in it changes.
    if (parsed.languageProviderId === undefined) {
      cache.languageProviderId = legacyAssistantProviderId()
      const newest = listProviders()[0]
      if (newest) pinSeriesProvider(newest.id)
      try {
        atomicWriteJson(paths.settings(), { ...parsed, languageProviderId: cache.languageProviderId })
      } catch (error) {
        console.warn('[settings] language model migration', error)
      }
    }
    cache.externalImageEditEnabled = parsed.externalImageEditEnabled === true
    cache.diagnosticsConsentAsked = parsed.diagnosticsConsentAsked === true
    cache.diagnosticsCaptureEnabled = parsed.diagnosticsCaptureEnabled === true
    cache.diagnosticsAutoSendEnabled = cache.diagnosticsCaptureEnabled && parsed.diagnosticsAutoSendEnabled === true
    cache.usageStatsEnabled = parsed.usageStatsEnabled === true
    cache.agentProblemReportEnabled = parsed.agentProblemReportEnabled === true
    migrateLegacyEngineSettings(cache, parsed as Record<string, unknown>)
    // MossInfer 2.0 (server protocol 2) removed the auto tier: load requires
    // reference | high | turbo. Map legacy configs to the recommended default.
    if ((cache.mossInferTier as string) === 'auto') cache.mossInferTier = 'high'
    if (
      typeof cache.mossInferRefreshEvery !== 'number' ||
      !Number.isFinite(cache.mossInferRefreshEvery) ||
      cache.mossInferRefreshEvery < 0
    ) {
      cache.mossInferRefreshEvery = DEFAULT_SETTINGS.mossInferRefreshEvery
    }
    if (!['auto', 'zh', 'en'].includes(cache.gbcLanguage as string)) cache.gbcLanguage = DEFAULT_SETTINGS.gbcLanguage
  } catch {
    cache = { ...DEFAULT_SETTINGS }
  }
  cache.hasHfToken = hasHfToken()
  migratePlainGithubToken(cache)
  setEngineRoot(cache.engineRoot)
  if (legacyEnginePin(cache)) cache.mossInferServerPath = null
  if (legacyBundledPending) {
    legacyBundledPending = false
    writeLegacyEngineVariant(paths.mossinfer(), 'bundled')
  }
  return cache
}

let legacyPinPending = false
let legacyBundledPending = false

/**
 * The old global 「内置 CUDA」 choice, kept until the machine probe knows the
 * NVIDIA GPUs and turns it into their engineDeviceOverrides (enginePlan.ts).
 */
const LEGACY_VARIANT_FILE = 'legacy-engine-variant.json'

export function writeLegacyEngineVariant(root: string, variant: 'bundled'): void {
  try {
    mkdirSync(root, { recursive: true })
    writeFileSync(join(root, LEGACY_VARIANT_FILE), JSON.stringify({ variant }), 'utf8')
  } catch (error) {
    console.warn('[settings] legacy engine variant', error)
  }
}

/** The pending old 「内置 CUDA」 choice, if any; `take` removes it. */
export function legacyEngineVariant(root: string, take = false): 'bundled' | null {
  const file = join(root, LEGACY_VARIANT_FILE)
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { variant?: unknown }
    if (take) rmSync(file, { force: true })
    return raw.variant === 'bundled' ? 'bundled' : null
  } catch {
    return null
  }
}

/**
 * Engine packages are chosen per GPU now (engineDeviceOverrides). The old
 * global package type / architecture are dropped: the installed packages keep
 * them (a bundled or SM75 install stays the one that GPU runs, and auto-update
 * keeps the same package current). The old downloader also wrote every
 * managed install into mossInferServerPath; that pin is released once so each
 * GPU uses its own package, but only when it is the newest install of its
 * package: an older one was a deliberate rollback and stays. A custom
 * (external) moss-server stays pinned. An explicit 「内置 CUDA」 becomes a
 * per-GPU override once the GPUs are known.
 */
export function migrateLegacyEngineSettings(settings: Settings, parsed: Record<string, unknown>): void {
  const legacy = settings as Settings & { mossInferVariant?: unknown; mossInferArchitecture?: unknown }
  const hadLegacy = 'mossInferVariant' in parsed || 'mossInferArchitecture' in parsed
  delete legacy.mossInferVariant
  delete legacy.mossInferArchitecture
  if (
    !settings.engineDeviceOverrides ||
    typeof settings.engineDeviceOverrides !== 'object' ||
    Array.isArray(settings.engineDeviceOverrides)
  ) {
    settings.engineDeviceOverrides = {}
  }
  legacyPinPending = hadLegacy
  legacyBundledPending = parsed['mossInferVariant'] === 'bundled'
}

function legacyEnginePin(settings: Settings): boolean {
  if (!legacyPinPending) return false
  legacyPinPending = false
  const pinned = settings.mossInferServerPath
  if (!pinned || !isInside(paths.mossinfer(), pinned)) return false
  return isNewestManagedInstall(paths.mossinfer(), pinned)
}

/** Whether `<root>/<stamp>/bin/moss-server` is the newest stable install of its package (no newer tag next to it). */
export function isNewestManagedInstall(root: string, serverPath: string): boolean {
  const name = relative(root, serverPath).split(/[\\/]/)[0] ?? ''
  const stamp = parseEngineStamp(name)
  if (!stamp) return true
  if (stamp.channel !== 'stable') return true
  let siblings: string[] = []
  try {
    siblings = readdirSync(root)
  } catch {
    return true
  }
  return !siblings.some((other) => {
    const candidate = parseEngineStamp(other)
    return candidate?.channel === 'stable' && candidate.packageId === stamp.packageId && compareEngineTags(candidate.tag, stamp.tag) > 0
  })
}

/**
 * Whether this user really trained before the switch existed. The trainer
 * folder alone says nothing: ensureDirs creates trainer/git, versions and
 * runtimes on every launch. A created version (a non-empty folder under
 * versions/) or a past training job counts.
 */
export function hasTrainerInstall(trainerRoot: string | null): boolean {
  try {
    const versions = join(paths.trainerRoot(trainerRoot), 'versions')
    const created = readdirSync(versions, { withFileTypes: true }).some((entry) => {
      if (!entry.isDirectory()) return false
      try {
        return readdirSync(join(versions, entry.name)).length > 0
      } catch {
        return false
      }
    })
    if (created) return true
  } catch {
    // no versions folder: fall through to the job history
  }
  try {
    const jobs = JSON.parse(readFileSync(join(paths.root(), 'jobs', 'jobs.json'), 'utf8')) as unknown
    return (
      Array.isArray(jobs) && jobs.some((job) => typeof job === 'object' && job !== null && (job as { kind?: unknown }).kind === 'training')
    )
  } catch {
    return false
  }
}

function hasConfiguredRemoteHosts(): boolean {
  for (const name of ['hosts.json', 'training-hosts.json']) {
    try {
      const hosts = JSON.parse(readFileSync(join(paths.root(), name), 'utf8')) as unknown
      if (Array.isArray(hosts) && hosts.length > 0) return true
    } catch {
      // missing or unreadable: no remote hosts configured
    }
  }
  return false
}

export function updateSettings(patch: Partial<Settings>): Settings {
  const current = getSettings()
  const { externalAgentPolicy: _ignoredPolicy, ...safePatch } = patch
  void _ignoredPolicy
  const next: Settings = {
    ...current,
    ...safePatch,
    modelDirectories: { ...current.modelDirectories, ...safePatch.modelDirectories },
  }
  if (safePatch.dismissedAnnouncements) {
    next.dismissedAnnouncements = Array.from(new Set(safePatch.dismissedAnnouncements)).slice(-200)
  }
  next.hasHfToken = hasHfToken()
  next.hasGithubToken = hasGithubToken() || plainGithubToken !== null
  if (!next.diagnosticsCaptureEnabled) next.diagnosticsAutoSendEnabled = false
  delete (next as Settings & { githubToken?: unknown }).githubToken
  atomicWriteJson(paths.settings(), persisted(next))
  cache = next
  setEngineRoot(next.engineRoot)
  return next
}

/** Dedicated atomic writer for `Settings.externalAgentPolicy` with optimistic revision checking. */
export function updateExternalAgentPolicy(
  patch: ExternalAgentPolicyPatch,
  options?: { expectedRevision?: number },
): { policy: ExternalAgentPolicy; settings: Settings } {
  const current = getSettings()
  const prev = normalizeExternalAgentPolicy(current.externalAgentPolicy)
  if (options?.expectedRevision !== undefined && options.expectedRevision !== prev.revision) {
    throw codedError('E_POLICY_CONFLICT', '外部 Agent 策略已在别处更新，请刷新后重试')
  }
  const merged = normalizeExternalAgentPolicy({
    ...prev,
    ...patch,
    operationIds: patch.operationIds === null ? undefined : (patch.operationIds ?? prev.operationIds),
    revision: prev.revision + 1,
  })
  const next: Settings = {
    ...current,
    externalAgentPolicy: merged,
  }
  atomicWriteJson(paths.settings(), persisted(next))
  cache = next
  return { policy: merged, settings: next }
}

export function atomicWriteJson(file: string, value: unknown): void {
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
  renameSync(tmp, file)
}

export function readJson<T>(file: string, fallback: T): T {
  if (!existsSync(file)) return fallback
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

/**
 * settings.json used to hold the GitHub token as plain text. Move it into the encrypted store
 * once and drop it from the file; where the system has no secure storage, keep using it as it
 * is (legacyGithubToken) rather than lose it.
 */
function migratePlainGithubToken(settings: Settings): void {
  const record = settings as Settings & { githubToken?: unknown }
  const plain = typeof record.githubToken === 'string' && record.githubToken.trim() ? record.githubToken.trim() : null
  delete record.githubToken
  if (plain) {
    try {
      saveGithubToken(plain)
      plainGithubToken = null
      atomicWriteJson(paths.settings(), settings)
    } catch {
      plainGithubToken = plain
    }
  }
  settings.hasGithubToken = hasGithubToken() || plainGithubToken !== null
}
