import { app } from 'electron'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, constants, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, relative } from 'node:path'
import { languageProvider, type AiProviderInfo, type AiProviderKind } from '@shared/ai'
import type { MossBotOmpSource, MossBotThinkingLevel } from '@shared/mossBot'
import type { Settings } from '@shared/types'
import { writeFileAtomic } from '../lib/atomicWrite'
import { cliLaunch, findCli } from '../lib/cliDiscovery'
import { codedError } from '../lib/codedError'
import { contentDir } from '../lib/content'
import { isNetworkPath, pathLinksToNetwork } from '../lib/localPath'
import { paths } from '../lib/paths'
import { getProviderSecret, listProviders } from '../services/ai'

const ENV_API_KEY_NAME = 'MOSS_BOT_API_KEY'
const OMP_PROVIDER_KEY = 'mossbot'
const TRUSTED_OMP_BASENAMES = new Set(['omp', 'omp.exe', 'omp.cmd'])
const PROBE_TIMEOUT_MS = 4_000

let configWriteChain: Promise<void> = Promise.resolve()

export interface ResolvedMossBotModel {
  provider: AiProviderInfo
  apiKey: string
  followsMainModel: boolean
  signature: string
}

export interface OmpLaunchSpec {
  command: string
  prefixArgs: string[]
  displayPath: string
  source: MossBotOmpSource
}

export interface DiscoveredOmp {
  found: boolean
  path: string | null
  version: string | null
  source: MossBotOmpSource | null
  launch: OmpLaunchSpec | null
}

export interface OmpResolveOptions {
  runtimeRoot?: string
  resourcesPath?: string
}

export function ompBinaryName(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'omp.exe' : 'omp'
}

function isWithinDir(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

function pinnedOmpVersion(): string | null {
  try {
    const dir = contentDir()
    if (!dir) return null
    const raw = JSON.parse(readFileSync(join(dir, 'omp.json'), 'utf8')) as { version?: unknown }
    return typeof raw.version === 'string' && /^[A-Za-z0-9_.-]+$/.test(raw.version) ? raw.version : null
  } catch {
    return null
  }
}

export function bundledOmpCandidate(resourcesPath?: string, platform: NodeJS.Platform = process.platform): string | null {
  const base = resourcesPath ?? (app?.isPackaged ? process.resourcesPath : null)
  if (!base || !isAbsolute(base)) return null
  return join(base, 'tools', 'omp', ompBinaryName(platform))
}

export function managedOmpCandidate(
  runtimeRoot: string = paths.mossBotRuntime(),
  platform: NodeJS.Platform = process.platform,
  pinnedVersion: string | null = pinnedOmpVersion(),
): string | null {
  if (!runtimeRoot || !isAbsolute(runtimeRoot)) return null
  const bin = ompBinaryName(platform)
  const fileIn = (dir: string): string | null => {
    const file = join(dir, bin)
    return lstatSync(file, { throwIfNoEntry: false })?.isFile() ? file : null
  }
  if (pinnedVersion) {
    const hit = fileIn(join(runtimeRoot, `omp-${pinnedVersion}`))
    if (hit) return hit
  }
  let entries: string[]
  try {
    entries = readdirSync(runtimeRoot)
  } catch {
    return null
  }
  for (const name of entries
    .filter((n) => n.startsWith('omp-') && !n.includes('.broken-') && n !== `omp-${pinnedVersion}`)
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))) {
    const dir = join(runtimeRoot, name)
    if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue
    const hit = fileIn(dir)
    if (hit) return hit
  }
  return null
}

/**
 * Redact the active API key and common credential patterns before any
 * subprocess-originated error reaches persisted state, events, IPC or logs.
 */
export function redactMossBotSecrets(raw: string, secret?: string): string {
  let out = typeof raw === 'string' ? raw : String(raw)
  if (secret && secret.length >= 4) {
    out = out.split(secret).join('[REDACTED]')
    try {
      const encoded = encodeURIComponent(secret)
      if (encoded !== secret) out = out.split(encoded).join('[REDACTED]')
    } catch {
      // Ignore unpaired UTF-16 surrogates in arbitrary secret strings.
    }
  }
  out = out
    .replace(/(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [REDACTED]')
    .replace(/\b(?:sk|pk|key|pat|ghp|gho|xox[baprs])-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
    .replace(/(https?:\/\/)([^/\s@:]+(?::[^/\s@]*)?)@/gi, '$1[REDACTED]@')
    .replace(/([?&](?:api_?key|key|token|access_token|secret)=)[^&\s]+/gi, '$1[REDACTED]')
  return out
}

export function buildMinimalSafeEnv(hostEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { NO_COLOR: '1' }
  const keep = [
    'PATH',
    'Path',
    'PATHEXT',
    'SystemRoot',
    'SYSTEMROOT',
    'WINDIR',
    'ComSpec',
    'COMSPEC',
    'LANG',
    'LC_ALL',
    'SSL_CERT_FILE',
    'NODE_EXTRA_CA_CERTS',
    'NO_PROXY',
    'no_proxy',
  ]
  for (const key of keep) {
    const value = hostEnv[key]
    if (typeof value === 'string' && value.length > 0) env[key] = value
  }
  return env
}

function systemOmpFallbackPaths(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const home = homedir()
  const raw =
    platform === 'win32'
      ? [env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'omp', 'omp.exe'), join(home, 'AppData', 'Local', 'omp', 'omp.exe')]
      : [join(home, '.local', 'bin', 'omp'), '/usr/local/bin/omp']
  return raw.filter((p): p is string => Boolean(p))
}

function checkOmpPathSync(candidate: string, rootDir?: string, allowCmd = false): string | null {
  if (!isAbsolute(candidate) || isNetworkPath(candidate)) return null
  let real: string
  try {
    if (rootDir && !lstatSync(candidate).isFile()) return null
    real = realpathSync(candidate)
    if (isNetworkPath(real) || !statSync(real, { throwIfNoEntry: false })?.isFile()) return null
    if (rootDir) {
      const realRoot = realpathSync(rootDir)
      if (isNetworkPath(realRoot) || !isWithinDir(realRoot, real)) return null
    }
  } catch {
    return null
  }
  const base = basename(real).toLowerCase()
  return TRUSTED_OMP_BASENAMES.has(base) && (allowCmd || !base.endsWith('.cmd')) ? real : null
}

async function validateOmpCandidate(
  candidate: string,
  source: MossBotOmpSource,
  opts: { allowCmd: boolean; rootDir?: string; env: NodeJS.ProcessEnv; platform: NodeJS.Platform },
): Promise<OmpLaunchSpec | null> {
  if (!isAbsolute(candidate) || isNetworkPath(candidate) || (await pathLinksToNetwork(candidate))) return null
  const real = checkOmpPathSync(candidate, opts.rootDir, opts.allowCmd)
  if (!real) return null
  if (opts.platform !== 'win32') {
    try {
      accessSync(real, constants.X_OK)
    } catch {
      return null
    }
  }
  if (!opts.allowCmd) return { command: real, prefixArgs: [], displayPath: real, source }
  try {
    const launched = cliLaunch(real, [], { env: opts.env, platform: opts.platform })
    return { command: launched.command, prefixArgs: launched.args, displayPath: real, source }
  } catch {
    return null
  }
}

function ompCandidates(
  overridePath: string | null | undefined,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  opts: OmpResolveOptions,
): Array<{ path: string; source: MossBotOmpSource; rootDir?: string; allowCmd: boolean; fromPath?: boolean }> {
  const custom = overridePath?.trim()
  if (custom) return [{ path: custom, source: 'custom', allowCmd: true }]
  const list: Array<{ path: string; source: MossBotOmpSource; rootDir?: string; allowCmd: boolean; fromPath?: boolean }> = []
  const runtimeRoot = opts.runtimeRoot ?? paths.mossBotRuntime()
  const managed = managedOmpCandidate(runtimeRoot, platform)
  if (managed) list.push({ path: managed, source: 'managed', rootDir: runtimeRoot, allowCmd: false })
  const bundledBase = opts.resourcesPath ?? (app?.isPackaged ? process.resourcesPath : undefined)
  const bundled = bundledOmpCandidate(opts.resourcesPath, platform)
  if (bundled && bundledBase) list.push({ path: bundled, source: 'bundled', rootDir: join(bundledBase, 'tools', 'omp'), allowCmd: false })
  const discovered = findCli('omp', { env, platform })
  if (discovered.kind === 'ready') list.push({ path: discovered.path, source: 'system', allowCmd: true, fromPath: true })
  for (const path of systemOmpFallbackPaths(env, platform)) list.push({ path, source: 'system', allowCmd: false })
  return list
}

/** Resolve a trusted `omp` launch command: `custom > managed > bundled > system`. */
export async function resolveOmpLaunch(
  overridePath?: string | null,
  env = process.env,
  platform = process.platform,
  opts: OmpResolveOptions = {},
): Promise<OmpLaunchSpec | null> {
  for (const c of ompCandidates(overridePath, env, platform, opts)) {
    if (c.fromPath) {
      try {
        const launched = cliLaunch('omp', [], { env, platform })
        return { command: launched.command, prefixArgs: launched.args, displayPath: c.path, source: 'system' }
      } catch {
        continue
      }
    }
    const hit = await validateOmpCandidate(c.path, c.source, { allowCmd: c.allowCmd, rootDir: c.rootDir, env, platform })
    if (hit) return hit
  }
  return null
}

/** Synchronous discovery helper kept for simple path checks. */
export function findOmpBinary(
  overridePath?: string | null,
  env = process.env,
  platform = process.platform,
  opts: OmpResolveOptions = {},
): string | null {
  for (const c of ompCandidates(overridePath, env, platform, opts)) {
    if (c.fromPath) return c.path
    const hit = checkOmpPathSync(c.path, c.rootDir, c.allowCmd)
    if (hit) return hit
  }
  return null
}

/** Run `omp --version` under a strictly isolated environment and require a recognizable version string. */
export async function probeOmpFile(command: string, prefixArgs: string[] = []): Promise<string | null> {
  const probeEnv: NodeJS.ProcessEnv = {
    ...buildMinimalSafeEnv(),
    ...(command === process.execPath ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
  }
  return new Promise<string | null>((resolve) => {
    let settled = false
    const finish = (value: string | null): void => {
      if (settled) return
      settled = true
      clearTimeout(hardTimer)
      resolve(value)
    }
    const child = execFile(
      command,
      [...prefixArgs, '--version'],
      {
        env: probeEnv,
        timeout: PROBE_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 64 * 1024,
      },
      (error, stdout) => {
        if (error) {
          finish(null)
          return
        }
        const firstLine = stdout.trim().split(/\r?\n/)[0]?.trim() ?? ''
        // Require a recognizable omp version string before trusting the executable.
        finish(/\bomp\b|^\d+\.\d+\.\d+/i.test(firstLine) ? firstLine : null)
      },
    )
    const hardTimer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // ignore if already exited
      }
      finish(null)
    }, PROBE_TIMEOUT_MS + 500)
    hardTimer.unref?.()
  })
}

/**
 * Probe `omp --version` under a strictly isolated environment (no API key,
 * no host credentials, no ambient proxy env). Failed or unrecognized binaries
 * report `found: false`.
 */
export async function probeOmpBinary(overridePath?: string | null, opts?: OmpResolveOptions): Promise<DiscoveredOmp> {
  const launch = await resolveOmpLaunch(overridePath, process.env, process.platform, opts)
  if (!launch) return { found: false, path: null, version: null, source: null, launch: null }
  const version = await probeOmpFile(launch.command, launch.prefixArgs)
  if (!version) return { found: false, path: null, version: null, source: null, launch: null }
  return { found: true, path: launch.displayPath, version, source: launch.source, launch }
}

export interface MossBotModelResolution {
  resolved: ResolvedMossBotModel | null
  missingDedicatedId?: string
  secretError?: string
}

/**
 * Resolve Moss Bot's provider. When a dedicated `mossBotProviderId` was explicitly
 * selected and later removed, fail closed instead of silently redirecting traffic
 * to a different provider. Credential-store read failures are surfaced via
 * `secretError` so `getMossBotState()` never crashes the workspace.
 */
export function resolveMossBotModelDetailed(settings: Pick<Settings, 'languageProviderId' | 'mossBotProviderId'>): MossBotModelResolution {
  const providers = listProviders()
  const readSecret = (providerId: string): { apiKey: string } | { secretError: string } => {
    try {
      const secret = getProviderSecret(providerId)
      return { apiKey: secret?.apiKey?.trim() ?? '' }
    } catch (error) {
      return { secretError: error instanceof Error ? error.message : String(error) }
    }
  }
  if (settings.mossBotProviderId) {
    const dedicated = providers.find((item) => item.id === settings.mossBotProviderId)
    if (!dedicated) return { resolved: null, missingDedicatedId: settings.mossBotProviderId }
    const cred = readSecret(dedicated.id)
    if ('secretError' in cred) return { resolved: null, secretError: cred.secretError }
    const keyHash = createHash('sha256').update(cred.apiKey).digest('hex').slice(0, 12)
    const signature = JSON.stringify([dedicated.id, dedicated.kind, dedicated.baseUrl, dedicated.model, dedicated.temperature, keyHash])
    return { resolved: { provider: dedicated, apiKey: cred.apiKey, followsMainModel: false, signature } }
  }
  if (!providers.length) return { resolved: null }
  const provider = languageProvider(providers, settings.languageProviderId)
  if (!provider) return { resolved: null }
  const cred = readSecret(provider.id)
  if ('secretError' in cred) return { resolved: null, secretError: cred.secretError }
  const keyHash = createHash('sha256').update(cred.apiKey).digest('hex').slice(0, 12)
  const signature = JSON.stringify([provider.id, provider.kind, provider.baseUrl, provider.model, provider.temperature, keyHash])
  return { resolved: { provider, apiKey: cred.apiKey, followsMainModel: true, signature } }
}

export function resolveMossBotModel(settings: Pick<Settings, 'languageProviderId' | 'mossBotProviderId'>): ResolvedMossBotModel | null {
  return resolveMossBotModelDetailed(settings).resolved
}

function ompApiFor(kind: AiProviderKind): string {
  if (kind === 'anthropic') return 'anthropic-messages'
  if (kind === 'gemini') return 'google-generative-ai'
  return 'openai-completions'
}

function normalizeBaseUrl(kind: AiProviderKind, rawUrl: string): string {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw codedError('E_MOSS_BOT_URL', '模型服务地址格式无效')
  }
  if (parsed.username || parsed.password) {
    throw codedError('E_MOSS_BOT_URL', 'Moss Bot 模型地址不能包含内嵌账号或密码，请使用 API Key 鉴权')
  }
  const trimmed = rawUrl.replace(/\/+$/, '')
  if (kind === 'ollama') return trimmed.endsWith('/v1') ? trimmed : `${trimmed}/v1`
  if (kind === 'openai' && /api\.deepseek\.com$/i.test(trimmed)) return `${trimmed}/v1`
  return trimmed
}

const REASONING_MODEL_RE =
  /deepseek|reasoner|\bo[134](?:[-_.]|$)|\br1\b|gpt-5|gpt5|qwq|thinking|claude-(?:3[-.]7|4|sonnet-4|opus-4|haiku-4)|gemini-2\.5|gemini-3|glm-4\.5|kimi-k2|minimax-m2|grok-[34]/i
const NON_REASONING_VARIANT_RE = /\b(?:instruct|chat)\b/i

function isDeepSeekModel(baseUrl: string, model: string): boolean {
  return /deepseek/i.test(baseUrl) || /^deepseek/i.test(model)
}

/**
 * Determine model reasoning capability strictly from provider/model identity (independent of
 * initial `thinkingLevel`) so live `set_thinking_level` hot-switches `off -> high` safely.
 */
export function modelSupportsReasoning(kind: AiProviderKind, baseUrl: string, model: string): boolean {
  if (/qwen3/i.test(model)) {
    return /thinking/i.test(model) || !NON_REASONING_VARIANT_RE.test(model)
  }
  if (isDeepSeekModel(baseUrl, model)) return true
  if (kind === 'anthropic' || kind === 'gemini') return true
  return REASONING_MODEL_RE.test(model)
}

function yamlString(value: string): string {
  return JSON.stringify(value)
}

/**
 * Render a zero-secret `models.yml` for isolated `omp`. `apiKey` names the
 * environment variable (never the secret itself) so no key is written to disk.
 */
export function renderOmpModelsYml(
  provider: Pick<AiProviderInfo, 'kind' | 'baseUrl' | 'model' | 'name' | 'noImageInput'>,
  _thinkingLevel?: MossBotThinkingLevel,
): string {
  const api = ompApiFor(provider.kind)
  const baseUrl = normalizeBaseUrl(provider.kind, provider.baseUrl)
  const deepseek = provider.kind === 'openai' && isDeepSeekModel(baseUrl, provider.model)
  const reasoning = modelSupportsReasoning(provider.kind, baseUrl, provider.model)
  const supportsVision = !provider.noImageInput && provider.kind !== 'ollama'
  const lines = [
    'providers:',
    `  ${OMP_PROVIDER_KEY}:`,
    `    baseUrl: ${yamlString(baseUrl)}`,
    `    apiKey: ${ENV_API_KEY_NAME}`,
    `    api: ${api}`,
    '    authHeader: true',
    '    models:',
    `      - id: ${yamlString(provider.model)}`,
    `        name: ${yamlString(`${provider.name} (${provider.model})`)}`,
    `        api: ${api}`,
    `        reasoning: ${reasoning ? 'true' : 'false'}`,
    '        input:',
    '          - text',
    ...(supportsVision ? ['          - image'] : []),
    `        contextWindow: ${deepseek ? 1000000 : 128000}`,
    `        maxTokens: ${deepseek ? 384000 : 16384}`,
  ]
  if (deepseek) {
    lines.push(
      '        compat:',
      '          supportsStore: false',
      '          supportsDeveloperRole: false',
      '          supportsReasoningEffort: true',
      '          supportsToolChoice: false',
      '          maxTokensField: max_tokens',
      '          thinkingFormat: openai',
      '          reasoningContentField: reasoning_content',
      '          requiresReasoningContentForToolCalls: true',
      '          requiresAssistantContentForToolCalls: true',
    )
  }
  return `${lines.join('\n')}\n`
}

export async function syncIsolatedOmpConfig(
  resolved: ResolvedMossBotModel,
  thinkingLevel?: MossBotThinkingLevel,
): Promise<{
  providerKey: string
  modelId: string
  agentDir: string
  homeDir: string
  tempDir: string
  workspaceDir: string
  sessionsDir: string
}> {
  if (resolved.provider.kind !== 'ollama' && !resolved.apiKey) {
    throw codedError('E_MOSS_BOT_NO_KEY', `模型「${resolved.provider.name}」缺少 API Key，请在 设置 › 语言模型 中补充后再试`)
  }
  const rendered = renderOmpModelsYml(resolved.provider, thinkingLevel)
  const cfgHash = createHash('sha256').update(rendered).digest('hex').slice(0, 12)
  const agentDir = join(paths.mossBotOmpHome(), `cfg-${cfgHash}`)
  const homeDir = paths.mossBotHome()
  const tempDir = paths.mossBotTemp()
  const workspaceDir = paths.mossBotWorkspace()
  const sessionsDir = paths.mossBotSessions()

  // Write immutable per-config-hash models.yml so concurrent sessions with different providers never clash.
  const write = configWriteChain.then(async () => {
    for (const dir of [agentDir, homeDir, tempDir, workspaceDir, sessionsDir]) {
      mkdirSync(dir, { recursive: true })
    }
    await writeFileAtomic(join(agentDir, 'models.yml'), rendered)
  })
  configWriteChain = write.catch(() => undefined)
  await write

  return {
    providerKey: OMP_PROVIDER_KEY,
    modelId: resolved.provider.model,
    agentDir,
    homeDir,
    tempDir,
    workspaceDir,
    sessionsDir,
  }
}

/**
 * Minimal allowlisted child environment for `omp`. Never inherits full
 * `process.env`, host `~/.omp`, or ambient HTTP/HTTPS proxy credentials.
 */
export function buildIsolatedOmpEnv(
  dirs: { agentDir: string; homeDir: string; tempDir: string },
  apiKey: string,
  kind: AiProviderKind,
  hostEnv: NodeJS.ProcessEnv = process.env,
  command?: string,
): NodeJS.ProcessEnv {
  const effectiveKey = apiKey || (kind === 'ollama' ? 'ollama-local' : '')
  if (!effectiveKey) throw codedError('E_MOSS_BOT_NO_KEY', '缺少有效的模型 API Key')
  return {
    ...buildMinimalSafeEnv(hostEnv),
    HOME: dirs.homeDir,
    USERPROFILE: dirs.homeDir,
    XDG_CONFIG_HOME: join(dirs.homeDir, '.config'),
    XDG_DATA_HOME: join(dirs.homeDir, '.local', 'share'),
    XDG_CACHE_HOME: join(dirs.homeDir, '.cache'),
    TEMP: dirs.tempDir,
    TMP: dirs.tempDir,
    TMPDIR: dirs.tempDir,
    PI_CODING_AGENT_DIR: dirs.agentDir,
    [ENV_API_KEY_NAME]: effectiveKey,
    ...(command && command === process.execPath ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
  }
}

/** Lockdown CLI flags ensuring `omp` can only execute registered host tools. */
export function buildOmpRpcArgs(input: {
  providerKey: string
  modelId: string
  sessionDir: string
  sessionId: string
  systemPrompt: string
  thinkingLevel?: MossBotThinkingLevel
}): string[] {
  return [
    '--mode',
    'rpc',
    '--provider',
    input.providerKey,
    '--model',
    input.modelId,
    '--thinking',
    input.thinkingLevel ?? 'off',
    '--session-dir',
    input.sessionDir,
    '--session-id',
    input.sessionId,
    '--no-tools',
    '--no-extensions',
    '--no-skills',
    '--no-rules',
    '--no-context-files',
    '--no-prewalk',
    '--no-lsp',
    '--no-pty',
    '--no-title',
    '--no-ui',
    '--append-system-prompt',
    input.systemPrompt,
  ]
}
