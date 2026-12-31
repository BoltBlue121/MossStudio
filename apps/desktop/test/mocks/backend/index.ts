/**
 * A data-driven fake of the main process as the renderer sees it.
 *
 * The renderer talks to main only through `window.clover` (preload/index.ts):
 * `invoke(channel, payload)` resolving to an IpcResult, and `on(event, cb)`.
 * `createMockBackend()` builds that bridge over a mutable `MockBackendState`
 * so tests (unit now, E2E later) can:
 *
 *   const backend = createMockBackend('firstRun')   // or a state object
 *   backend.install()                               // sets window.clover
 *   backend.fail(Ipc.settingsUpdate, { code: 'E_WRITE' })
 *   const held = backend.hold(Ipc.jobList)          // resolve later
 *   backend.emit(Events.download, task)             // push a main→renderer event
 *   backend.playJob(job)                            // emit a whole job lifecycle
 *   backend.calls / backend.callsTo(Ipc.modelDownload)
 *
 * Channels without a handler answer `{ ok: false, code: 'E_MOCK_UNHANDLED' }`
 * and are listed in `backend.unhandled`, unless `fallback: 'empty'` is passed
 * (the legacy UI-harness behaviour: `[]`, or `null` for appInfo/envScan).
 */
import { schemas, type ImageEditChannel } from '@shared/schemas'
import { composeOfficialGuide, type GuideTopic } from '@shared/capabilities/officialSkills'
import { bestBundleFor, cliGpuUuids, generationGpus, isFileBundle } from '@shared/bundleFit'
import { Events, Ipc, type EventChannel } from '@shared/channels'
import { normalizeExternalAgentPolicy, type ExternalAgentPolicyPatch } from '@shared/externalAgentPolicy'
import {
  COLLECTOR_VERSION,
  CONTACT_MAX_BYTES,
  MANUAL_MESSAGE_MAX_BYTES,
  utf8ByteLength,
  type FeedbackManualDraft,
  type FeedbackPayload,
} from '@shared/feedback'
import { combinationBundle } from '@shared/modelCombos'
import { isModelFileName } from '@shared/modelImport'
import { isWorkerSamplingKey } from '@shared/remoteWorker'
import { isSharedModelId } from '@shared/sharedModels'
import { MANGA_SCHEMA_VERSION, seriesSummary, type MangaSeries, type MangaSeriesSave } from '@shared/manga/model'
import {
  languageProvider,
  type AiChatInput,
  type AiConversationInfo,
  type AiMessage,
  type AiProviderInfo,
  type AiProviderInput,
  type AiStreamEvent,
  type AiToolCallRequest,
  type AiToolResult,
} from '@shared/ai'
import type { WebAccessInfo } from '@shared/backend'
import type { EngineHello } from '@shared/engineProtocol'
import type { UpdateBusyReason, UpdateRestartResult, UpdaterState } from '@shared/update'
import { enginePlanFor } from './machines'
import type {
  DownloadTask,
  EngineFeatures,
  EngineGpuProbeSnapshot,
  IpcError,
  IpcResult,
  JobRecord,
  LaunchRow,
  ManagedHost,
  ModelCombination,
  ModelEntry,
  OnboardingStatus,
  OnboardingStep,
  ProjectDocument,
  ProjectSummary,
  Settings,
  TrainingHost,
  LoraProfile,
} from '@shared/types'
import {
  ENGINE_JOBS_CHANNEL,
  ENGINE_PATH,
  FIXTURE_MODELS_PATH,
  FIXTURE_NOW,
  GiB,
  localHostFixture,
  downloadFixture,
  gbcPictureFixture,
  gbcStatusFixture,
  gbcVersionFixture,
  jobLifecycle,
  submittedJobFixture,
  updateAvailableFixture,
  type JobLifecycleOptions,
} from './fixtures'
import { scenario, type MockBackendState, type ScenarioName } from './scenarios'
import { addInstallHandlers } from './install'
import { addMossBotHandlers } from './mossBot'
import { addTrainingHandlers } from './training'
import { addModelImportHandlers, finishModelImport } from './modelImport'

export * from './fixtures'
export * from './scenarios'
export * from './install'
export * from './mossBot'
export * from './training'
export * from './modelImport'

export type CloverBridge = Window['clover']

export interface HandlerContext {
  state: MockBackendState
  emit: (event: string, data: unknown) => void
}

export type Handler = (payload: unknown, context: HandlerContext) => unknown

/** Throw from a handler to answer `{ ok: false, error }`. */
export class MockIpcError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export interface HeldCall {
  channel: string
  payload: unknown
  /** Resolve with the handler's answer (default) or an explicit value. */
  release(data?: unknown): Promise<void>
  reject(error?: Partial<IpcError>): Promise<void>
  /** Resolves once the renderer has actually made the held call. */
  called: Promise<void>
}

export interface MockBackendOptions {
  fallback?: 'error' | 'empty'
  bridge?: Partial<Pick<CloverBridge, 'platform' | 'version' | 'acrylic' | 'windowKind' | 'channel'>>
}

export interface MockBackend {
  state: MockBackendState
  readonly bridge: CloverBridge
  readonly calls: Array<{ channel: string; payload: unknown }>
  readonly unhandled: string[]
  callsTo(channel: string): unknown[]
  handle(channel: string, handler: Handler): void
  /** Make `channel` fail, `times` times (all calls by default); `times: 0` clears it. */
  fail(channel: string, error?: Partial<IpcError>, options?: { times?: number }): void
  hold(channel: string): HeldCall
  emit(event: string, data: unknown): void
  listenerCount(event: string): number
  /** Emit `jobLifecycle(job, options)` on Events.job (queue places, preview frames…), keeping state.jobs in sync. */
  playJob(job: JobRecord, options?: JobLifecycleOptions): JobRecord[]
  /** Emit queued → running → verifying → done (or error) for a download task. */
  playDownload(task: DownloadTask, options?: { error?: string }): DownloadTask[]
  /** Let an import held with `state.importHold` finish: every file gets the engine's verdict from `state.importFiles`. */
  finishImport(): void
  install(target?: { clover?: CloverBridge }): () => void
  reset(next?: ScenarioName | MockBackendState): void
}

function deepClone<T>(value: T): T {
  return structuredClone(value)
}

/** The models folder app:info reports: settings' own, else the fixture's. */
function modelsPathOf(state: MockBackendState): string {
  return state.settings.modelsRoot || FIXTURE_MODELS_PATH
}

/** What a model part still has to download: an interrupted one keeps what it already has, as main counts its .part files. */
function missingBytesOf(model: ModelEntry): number {
  if (model.installed) return 0
  return model.sizeBytes - (model.installState === 'partial' ? model.installedBytes : 0)
}

function onboardingStatus(state: MockBackendState, hostId: string): OnboardingStatus {
  const local = hostId === 'local'
  const host = state.hosts.find((item) => item.id === hostId)
  if (!local && !host) throw new MockIpcError('E_HOST', 'SSH 主机已移除，请重新选择准备位置')
  const gpu = state.devices.find((device) => device.kind === 'cuda' && device.available)
  const deviceReady = local ? Boolean(gpu) : host?.status === 'ok'
  const engineReady = local ? state.engineReadiness.state === 'ready' : false
  const installed = new Set(local ? state.catalog.models.filter((model) => model.installed).map((model) => model.id) : [])
  // As main: single files load only on this computer, and the model that suits its GPU comes first.
  const usable = local ? state.catalog.bundles : state.catalog.bundles.filter((item) => !isFileBundle(item, state.catalog.models))
  const best = local
    ? bestBundleFor(usable, generationGpus(state.gpuInventory.devices, state.settings), cliGpuUuids(state.engineReadiness))?.bundle
    : undefined
  const choice = local ? state.settings.onboardingModelId : null
  const bundle =
    choice || (local && state.settings.onboardingReusePending)
      ? usable.find((item) => item.id === choice)
      : [...usable].sort(
          (a, b) =>
            Number(b.id === best?.id) - Number(a.id === best?.id) || Number(Boolean(b.recommended)) - Number(Boolean(a.recommended)),
        )[0]
  const modelIds = bundle ? [...new Set([...Object.values(bundle.components), bundle.support])] : []
  const count = modelIds.filter((id) => installed.has(id)).length
  const partial = count > 0 || modelIds.some((id) => state.catalog.models.find((model) => model.id === id)?.installState === 'partial')
  const modelReady = modelIds.length > 0 && count === modelIds.length
  const steps: OnboardingStep[] = [
    {
      id: 'device',
      status: deviceReady ? 'ok' : 'missing',
      title: '推理设备',
      detail: gpu?.name ?? '需要可用的 NVIDIA GPU；也可以添加 Linux NVIDIA SSH 主机',
      action: 'devices',
    },
    {
      id: 'engine',
      status: engineReady ? 'ok' : 'missing',
      title: 'MossInfer 引擎',
      detail: engineReady ? 'MossInfer 已就绪' : '尚未准备 MossInfer 引擎；请下载或选择自定义引擎目录',
      action: 'engines',
    },
    {
      id: 'model',
      title: '模型',
      action: 'models',
      modelIds,
      status: modelReady ? 'ok' : partial ? 'partial' : 'missing',
      detail: modelReady
        ? `${bundle?.name} 已就绪`
        : `${bundle?.name ?? 'MOSS-Image'} · ${count}/${modelIds.length || 4} 个组件已就绪，需准备主模型、文本编码器、VAE 与配置`,
      sizeBytes: state.catalog.models
        .filter((model) => modelIds.includes(model.id) && !installed.has(model.id))
        .reduce((sum, model) => sum + missingBytesOf(model), 0),
    },
  ]
  return {
    hostId,
    bundleId: bundle?.id,
    bundleName: bundle?.name,
    ready: steps.every((step) => step.status === 'ok'),
    steps,
    checkedAt: FIXTURE_NOW,
  }
}

function projectSummary(project: ProjectDocument): ProjectSummary {
  const canvas = project.canvases.find((item) => item.id === project.selectedCanvasId) ?? project.canvases[0]
  return {
    id: project.id,
    name: project.name,
    width: canvas?.width ?? 1024,
    height: canvas?.height ?? 1024,
    layerCount: canvas?.layers.length ?? 0,
    seriesId: project.seriesId,
    page: project.page,
    updatedAt: project.updatedAt,
  }
}

/** Default handlers: the subset of main/ipc.ts the renderer relies on, backed by state. */
function defaultHandlers(): Map<string, Handler> {
  const h = new Map<string, Handler>()
  const p = <T>(payload: unknown) => (payload ?? {}) as T
  h.set(Ipc.loraProfilesList, (_, { state }) => state.loraProfiles)
  h.set(Ipc.loraProfilesSave, (payload, { state, emit }) => {
    const profile = p<LoraProfile>(payload)
    // As main: a save merges into the row it replaces.
    const merged = { ...state.loraProfiles.find((row) => row.loraId === profile.loraId), ...profile }
    state.loraProfiles = [...state.loraProfiles.filter((row) => row.loraId !== profile.loraId), merged]
    emit(Events.loraProfilesChanged, { loraId: profile.loraId })
    return merged
  })
  // As main: what the file's header and sidecars name (LoraMetadata).
  h.set(Ipc.loraProfilesInspect, () => ({ triggers: [], suggestedTriggers: [] }))

  // Worker hosts: the LoRA the daemon has (main merges remembered trigger words into each).
  h.set(Ipc.remoteWorkerLoras, (payload, { state }) => {
    const { candidates } = p<{ candidates?: boolean }>(payload)
    return state.agents.workerLoras.filter((item) => candidates || item.registered)
  })
  h.set(Ipc.remoteWorkerLoraRegister, (payload, { state }) => {
    const { id, action } = p<{ id: string; action: 'register' | 'unregister' }>(payload)
    const item = state.agents.workerLoras.find((entry) => entry.id === id)
    if (item) item.registered = action === 'register'
    return { id, registered: action === 'register' }
  })
  h.set(Ipc.remoteWorkerModels, (_, { state }) => ({
    root: '/srv/worker/models',
    defaultModelId: state.agents.workerModels[0]?.id ?? null,
    models: state.agents.workerModels,
    components: [],
  }))

  const edits = new Map<string, ImageEditChannel>()
  let mossApiHasKey = false
  const editHandler = (ipc: string, handler: (payload: unknown) => unknown) =>
    h.set(ipc, (payload, { state }) => {
      if (!state.settings.externalImageEditEnabled) throw new MockIpcError('E_FEATURE_OFF', '请先打开外接重绘')
      return handler(payload)
    })
  editHandler(Ipc.imageEditChannelsList, () => [...edits.values()])
  h.set(Ipc.modelApiMossStatus, () => ({ hasKey: mossApiHasKey }))
  h.set(Ipc.modelApiMossKeySave, (payload) => {
    const { apiKey } = schemas.modelApiMossKeySave.parse(payload)
    mossApiHasKey = apiKey !== null
    return { hasKey: mossApiHasKey }
  })
  h.set(Ipc.modelApiMossImageGenerate, (payload, { state, emit }) => {
    if (!mossApiHasKey) throw new MockIpcError('E_API_KEY', '请先配置 MOSS API Key')
    const input = schemas.modelApiMossImageGenerate.parse(payload)
    const job = submittedJobFixture(
      {
        projectId: input.projectId,
        canvasId: input.canvasId,
        canvasTitle: input.canvasTitle,
        prompt: input.prompt,
        negativePrompt: input.negativePrompt,
        width: input.width,
        height: input.height,
        steps: input.numInferenceSteps,
        cfg: input.guidanceScale,
        seed: input.seed,
      },
      `moss-api-${state.jobs.length + 1}`,
    )
    const apiJob: JobRecord = {
      ...job,
      engine: 'moss-api',
      instanceId: 'moss-platform',
      instanceName: input.model,
      modelSnapshot: { provider: 'moss-platform', modelId: input.model, promptEnhance: input.promptEnhance },
    }
    state.jobs = [apiJob, ...state.jobs]
    emit(Events.job, apiJob)
    return apiJob
  })
  editHandler(Ipc.imageEditChannelsSave, (payload) => {
    const { id = crypto.randomUUID(), apiKey, ...fields } = schemas.imageEditChannelsSave.parse(payload),
      old = edits.get(id)
    const row: ImageEditChannel = {
      ...fields,
      id,
      revision: crypto.randomUUID(),
      hasKey: apiKey === undefined ? !!old?.hasKey && new URL(old.baseUrl).origin === new URL(fields.baseUrl).origin : !!apiKey,
    }
    edits.set(id, row)
    return row
  })
  editHandler(Ipc.imageEditChannelsRemove, (payload) => edits.delete(schemas.imageEditChannelsRemove.parse(payload).id))
  editHandler(Ipc.imageEditDiscoverModels, () => ['image-test', 'text-test'])
  // A canceled run fails like main's, so a held run released after 取消 adds no card.
  const canceledEdits = new Set<string>()
  editHandler(Ipc.imageEditRun, (payload) => {
    const { projectId, runId } = schemas.imageEditRun.parse(payload)
    if (runId && canceledEdits.has(runId)) throw new MockIpcError('E_MOCK', '已取消重绘')
    return { path: `/projects/${projectId}/assets/edited.png`, width: 512, height: 512 }
  })
  editHandler(Ipc.imageEditCancel, (payload) => {
    canceledEdits.add(schemas.imageEditCancel.parse(payload).runId)
  })
  // 外部 Agent: every channel answers E_FEATURE_OFF while the switch is off, as main does.
  const external =
    (handler: Handler): Handler =>
    (payload, context) => {
      if (!context.state.settings.externalAgentsEnabled)
        throw new MockIpcError('E_FEATURE_OFF', '外部 Agent 还没有打开，请先在 设置 › 功能 里打开')
      return handler(payload, context)
    }
  const approvalsChanged = (state: MockBackendState, emit: HandlerContext['emit']) =>
    emit(Events.capabilityApproval, { pending: state.agents.approvals })
  h.set(
    Ipc.agentHubBackends,
    external((_, { state }) => state.agents.backends),
  )
  h.set(
    Ipc.agentHubProjects,
    external((payload, { state }) => (p<{ backendId: string }>(payload).backendId === 'dsh-desktop' ? (state.agents.projects ?? []) : [])),
  )
  h.set(
    Ipc.agentHubSessions,
    external((_, { state }) => state.agents.sessions),
  )
  h.set(
    Ipc.agentHubMessages,
    external(
      (payload, { state }) =>
        state.agents.messages[p<{ sessionId: string }>(payload).sessionId] ?? { messages: [], hasMore: false, asOfSeq: 0 },
    ),
  )
  h.set(
    Ipc.agentHubApprovals,
    external((_, { state }) => state.agents.approvals.filter((item) => item.source !== 'moss-bot')),
  )
  h.set(
    Ipc.agentHubResolveApproval,
    external((payload, { state, emit }) => {
      const { id } = p<{ id: string }>(payload)
      const before = state.agents.approvals.length
      state.agents.approvals = state.agents.approvals.filter((item) => !(item.id === id && item.source !== 'moss-bot'))
      approvalsChanged(state, emit)
      return state.agents.approvals.length < before
    }),
  )
  h.set(
    Ipc.agentHubModels,
    external((_, { state }) => ({ models: state.agents.models })),
  )
  h.set(
    Ipc.agentHubSessionStats,
    external(() => ({
      messageCount: 0,
      userTurns: 0,
      assistantTurns: 0,
      estimatedChars: 0,
      activeMcpTools: 0,
      recentToolCalls: 0,
      running: false,
    })),
  )
  h.set(
    Ipc.agentHubCreateSession,
    external((payload, { state }) => {
      const input = p<import('@shared/agentHub').AgentCreateSessionInput>(payload)
      if (input.backendId !== 'dsh-desktop') return { sessionId: 'fixture-agent-session' }
      const projects = (state.agents.projects ??= [])
      let workspace = projects.find((w) => w.id === input.workspaceId)
      if (!workspace && input.createCwd && input.cwd) {
        workspace = { id: crypto.randomUUID(), title: input.cwd.split(/[\\/]/).at(-1) || input.cwd, cwd: input.cwd, sessionIds: [] }
        projects.push(workspace)
      }
      if (!workspace) throw new MockIpcError('E_WORKSPACE', '选择工作区')
      const id = crypto.randomUUID()
      workspace.sessionIds = [...workspace.sessionIds, id]
      state.agents.sessions.push({ id, title: input.title || '新对话', cwd: workspace.cwd, projectId: input.projectId })
      return { sessionId: id }
    }),
  )
  h.set(
    Ipc.agentHubSetModel,
    external((payload) => ({ ok: true, model: p<{ model: string }>(payload).model })),
  )
  h.set(
    Ipc.agentHubConnect,
    external((payload, { state }) => {
      const id = p<{ backendId: string }>(payload).backendId
      const known = state.agents.backends.find((backend) => backend.id === id)
      const backend = {
        ...known,
        id,
        label: known?.label ?? 'Fixture agent',
        kind: known?.kind ?? ('acp' as const),
        available: true,
        connected: true,
      }
      state.agents.backends = [...state.agents.backends.filter((item) => item.id !== id), backend]
      return backend
    }),
  )
  for (const channel of [Ipc.agentHubDisconnect, Ipc.agentHubSend, Ipc.agentHubStop])
    h.set(
      channel,
      external((_, { state }) => {
        // A scenario can make sends fail the way main reports a dropped ACP Agent: a plain error, so code INTERNAL.
        const failure = channel === Ipc.agentHubSend ? state.agents.sendError : undefined
        if (failure) throw new MockIpcError('INTERNAL', failure)
        return true
      }),
    )
  h.set(
    Ipc.capabilitiesList,
    external(() => ({ profile: 'compact', actions: [], tools: [], skill: { markdown: '', digest: '', fragmentIds: [] } })),
  )
  h.set(
    Ipc.capabilitiesSkill,
    external(() => ({ markdown: '', digest: '', fragmentIds: [] })),
  )
  // As main: an AiToolResult whose content is the action's JSON.
  h.set(
    Ipc.capabilitiesExecute,
    external((payload) => {
      const { name, arguments: args } = p<{ name: string; arguments?: { topic?: GuideTopic } }>(payload)
      if (name !== 'system.guide.read') return { ok: false, content: JSON.stringify({ error: `这里只能读取，不能执行「${name}」` }) }
      const topic = args?.topic ?? 'all'
      return { ok: true, content: JSON.stringify({ topic, markdown: composeOfficialGuide('# MossStudio\n', topic), digest: 'fixture' }) }
    }),
  )
  h.set(
    Ipc.capabilitiesAudit,
    external(() => []),
  )
  h.set(
    Ipc.mcpClientsStatus,
    external((_, { state }) => state.agents.clients),
  )
  for (const channel of [Ipc.mcpClientInstall, Ipc.mcpClientUninstall])
    h.set(
      channel,
      external((payload, { state }) => {
        const { clientId, resetPolicy } = p<{ clientId: string; resetPolicy?: boolean }>(payload)
        const client = state.agents.clients.find((item) => item.id === clientId)
        if (!client || client.installMode === 'copy-only') throw new MockIpcError('E_MCP_CLIENT', `没有找到 ${clientId} 命令`)
        if (channel === Ipc.mcpClientInstall && client.state === 'custom_policy' && !resetPolicy)
          throw new MockIpcError('E_MCP_CLIENT', client.detail)
        client.state = channel === Ipc.mcpClientInstall ? 'configured' : 'not_configured'
        client.detail = ''
        return { ...client }
      }),
    )
  // As main's McpServerState.
  const mcpState = {
    running: true,
    url: 'http://127.0.0.1:47321/mcp',
    token: null as string | null,
    profile: 'compact',
    toolCount: 42,
    packCount: 9,
    discoveryPath: '/fixture/data/mcp-server.json',
    stdioBridgePath: '/fixture/data/mcp/mossstudio-mcp-stdio.mjs',
    bridge: {
      command: '/fixture/bin/node',
      args: ['/fixture/data/mcp/mossstudio-mcp-stdio.mjs'],
      env: { MOSSSTUDIO_MCP_DISCOVERY: '/fixture/data/mcp-server.json' },
    },
    protocolVersion: '2025-03-26',
  }
  h.set(
    Ipc.mcpInfo,
    external((payload, { state }) => ({
      ...mcpState,
      toolCount: mcpState.toolCount + (state.settings.mossBotEnabled ? 3 : 0),
      packCount: mcpState.packCount + (state.settings.mossBotEnabled ? 1 : 0),
      token: p<{ includeToken?: boolean }>(payload).includeToken ? 'fixture-token' : null,
    })),
  )
  h.set(
    Ipc.mcpSetProfile,
    external((payload) => Object.assign(mcpState, p<{ profile: string; enabledPacks?: string[] }>(payload))),
  )

  h.set(Ipc.appInfo, (_, { state }) => {
    // Like main: the models folder follows settings.
    const modelsPath = modelsPathOf(state)
    return {
      name: 'MossStudio',
      version: '1.0.3',
      electron: '44.9.0',
      chrome: '140',
      node: '24',
      platform: 'win32',
      arch: 'x64',
      dataPath: '/fixture/data',
      modelsPath,
      modelDirectories: {
        dit: `${modelsPath}/moss`,
        textEncoder: `${modelsPath}/text-encoder`,
        vae: `${modelsPath}/vae`,
        support: `${modelsPath}/support`,
        adapters: `${modelsPath}/adapters`,
      },
      acrylic: false,
      memoryTotalBytes: state.systemMemoryBytes,
    }
  })
  h.set(Ipc.backendInfo, () => ({ ready: true, url: 'http://studio-fixture', token: 'fixture' }))

  // Settings
  // Every part lands in the models folder here: one disk, its free space from state.diskFree (plenty when not listed).
  h.set(Ipc.modelsSpace, (payload, { state }) => {
    const ids = p<{ modelIds: string[] }>(payload).modelIds
    const missingBytes = state.catalog.models
      .filter((model) => ids.includes(model.id))
      .map(missingBytesOf)
      .filter((bytes) => bytes > 0)
    const path = modelsPathOf(state)
    return missingBytes.length ? [{ path, modelsFolder: true, freeBytes: state.diskFree[path] ?? 900 * GiB, missingBytes }] : []
  })
  h.set(Ipc.settingsGet, (_, { state }) => state.settings)
  h.set(Ipc.settingsUpdate, (payload, { state }) => {
    const patch = p<Partial<Settings> & { hfToken?: string | null }>(payload)
    const { hfToken, ...rest } = patch
    state.settings = {
      ...state.settings,
      ...rest,
      modelDirectories: { ...state.settings.modelDirectories, ...rest.modelDirectories },
      ...(hfToken !== undefined ? { hasHfToken: Boolean(hfToken) } : {}),
    }
    if (!state.settings.diagnosticsCaptureEnabled) {
      state.settings.diagnosticsAutoSendEnabled = false
      state.feedback = { ...state.feedback, pendingCrash: null, pendingPassive: [], lastFailureLabel: null }
    }
    return state.settings
  })
  let mockSessionSeq = 0
  let mockSessions: Array<{
    sessionRef: string
    displayName: string
    verified: boolean
    projectId?: string
    projectName?: string
    bindingEpoch: number
    permissionMode: 'readonly' | 'plan' | 'confirm' | 'auto'
    delivery: 'lazy' | 'direct'
    visibleCount: number
    availableCount: number
    lastSeenAt: string
  }> = [
    {
      sessionRef: 'ext-mock-1',
      displayName: 'Mock MCP Client',
      verified: true,
      bindingEpoch: 1,
      permissionMode: 'confirm',
      delivery: 'lazy',
      visibleCount: 8,
      availableCount: 32,
      lastSeenAt: FIXTURE_NOW,
    },
  ]
  const emitMockSessions = (emit: HandlerContext['emit']) => {
    mockSessionSeq += 1
    emit(Events.externalSessionsChanged, { seq: mockSessionSeq, sessions: mockSessions.map((s) => ({ ...s })) })
  }
  h.set(Ipc.externalAgentPolicySet, (payload, { state }) => {
    const input = p<{ expectedRevision?: number; patch: ExternalAgentPolicyPatch }>(payload)
    const current = normalizeExternalAgentPolicy(state.settings.externalAgentPolicy)
    if (typeof input.expectedRevision === 'number' && input.expectedRevision !== current.revision) {
      throw new MockIpcError('E_POLICY_CONFLICT', '外部 Agent 权限配置已被其他窗口更新，请重试')
    }
    const next = normalizeExternalAgentPolicy({
      ...current,
      ...input.patch,
      revision: current.revision + 1,
    })
    state.settings = { ...state.settings, externalAgentPolicy: next }
    return { policy: next, settings: state.settings }
  })
  h.set(Ipc.externalSessionsList, () => ({ seq: mockSessionSeq, sessions: mockSessions.map((s) => ({ ...s })) }))
  h.set(Ipc.externalSessionBind, (payload, { emit }) => {
    const input = p<{ sessionRef: string; projectId: string | null; projectName?: string }>(payload)
    const target = mockSessions.find((s) => s.sessionRef === input.sessionRef)
    if (!target) return null
    target.bindingEpoch += 1
    if (input.projectId === null) {
      delete target.projectId
      delete target.projectName
    } else {
      target.projectId = input.projectId
      target.projectName = input.projectName ?? input.projectId
    }
    emitMockSessions(emit)
    return { ...target }
  })
  h.set(Ipc.externalSessionRevoke, (payload, { emit }) => {
    const { id } = p<{ id: string }>(payload)
    const before = mockSessions.length
    mockSessions = mockSessions.filter((s) => s.sessionRef !== id)
    if (mockSessions.length !== before) emitMockSessions(emit)
    return { ok: mockSessions.length !== before }
  })
  h.set(Ipc.externalActiveProjectSet, () => ({ epoch: mockSessionSeq + 1 }))

  // Environment & updates
  h.set(Ipc.envScan, (_, { state }) => state.env)

  // App updates (main/update): every call answers the whole UpdaterState, and
  // each change is also pushed on Events.updateState, as main does.
  const pushUpdate = (context: HandlerContext, patch: Partial<UpdaterState>): UpdaterState => {
    context.state.update = { ...context.state.update, ...patch }
    context.emit(Events.updateState, context.state.update)
    return context.state.update
  }
  /** What a restart would interrupt: running generation/training jobs and model downloads. */
  const updateBusy = (state: MockBackendState): UpdateBusyReason[] => {
    const active = state.jobs.filter((job) => ['queued', 'starting', 'running'].includes(job.state))
    const inference = active.filter((job) => job.kind !== 'training').length
    const training = active.length - inference
    const downloads = state.downloads.filter((task) => ['queued', 'running', 'verifying'].includes(task.state)).length
    const engine = Boolean(state.engineDownload && !['done', 'error', 'canceled'].includes(state.engineDownload.phase))
    return [
      ...(inference ? [{ kind: 'inference' as const, count: inference, label: `${inference} 个生成任务` }] : []),
      ...(training ? [{ kind: 'training' as const, count: training, label: `${training} 个训练任务` }] : []),
      ...(downloads ? [{ kind: 'model-download' as const, count: downloads, label: `${downloads} 个模型下载` }] : []),
      ...(engine ? [{ kind: 'engine-download' as const, count: 1, label: '推理引擎下载或安装' }] : []),
    ]
  }
  h.set(Ipc.updateState, (_, { state }) => state.update)
  h.set(Ipc.updateCheck, (_, context) => pushUpdate(context, { checkedAt: FIXTURE_NOW }))
  h.set(Ipc.updateDownload, (_, context) => {
    const available = context.state.update.available
    if (!available) throw new MockIpcError('E_UPDATE', '没有可以下载的新版本')
    return pushUpdate(context, {
      phase: 'downloading',
      error: null,
      progress: { bytes: 0, totalBytes: available.downloadSize, speedBps: 0, percent: 0 },
    })
  })
  h.set(Ipc.updateCancel, (_, context) =>
    pushUpdate(context, { phase: context.state.update.available ? 'available' : 'idle', progress: null }),
  )
  const restartInto = (context: HandlerContext): UpdateRestartResult => {
    const busy = updateBusy(context.state)
    if (busy.length) {
      pushUpdate(context, { busy })
      return { status: 'busy', busy }
    }
    pushUpdate(context, { phase: 'restarting', busy: [] })
    return { status: 'restarting' }
  }
  h.set(Ipc.updateRestart, (_, context) => {
    const update = context.state.update
    if (!update.supported) return { status: 'unsupported', reason: update.unsupportedReason ?? '不能在这里更新' }
    if (!update.pending || !['ready', 'waiting-idle'].includes(update.phase)) return { status: 'nothing-pending' }
    return restartInto(context)
  })
  h.set(Ipc.updateRestartWhenIdle, (payload, context) => {
    const { enabled } = p<{ enabled: boolean }>(payload)
    // Like main: no pending needed; a running download is waited for, then idle.
    return pushUpdate(
      context,
      enabled
        ? { restartWhenIdle: true, phase: 'waiting-idle', busy: updateBusy(context.state) }
        : { restartWhenIdle: false, phase: 'ready', busy: [] },
    )
  })
  h.set(Ipc.updateRollback, (_, context) => {
    const update = context.state.update
    if (!update.supported) return { status: 'unsupported', reason: update.unsupportedReason ?? '不能在这里更新' }
    if (!update.canRollback || !update.previous) return { status: 'nothing-pending' } satisfies UpdateRestartResult
    return restartInto(context)
  })
  h.set(Ipc.updateSetChannel, (payload, context) => {
    const channel = p<{ channel: UpdaterState['channel'] }>(payload).channel
    // Like main (channelSettings): 每日构建 is saved as beta plus nightlyUpdates.
    context.state.settings = {
      ...context.state.settings,
      updateChannel: channel === 'nightly' ? 'beta' : channel,
      nightlyUpdates: channel === 'nightly',
    }
    context.emit(Events.settingsChanged, context.state.settings)
    return pushUpdate(context, { channel })
  })
  h.set(Ipc.updateSetAutoDownload, (payload, context) => pushUpdate(context, { autoDownload: p<{ enabled: boolean }>(payload).enabled }))
  h.set(Ipc.updateUnskip, (_, context) => {
    context.state.settings = { ...context.state.settings, skippedUpdateVersion: null }
    return pushUpdate(context, { skippedVersion: null })
  })
  // 再试一次: like main, the version leaves `failed` and its download starts.
  h.set(Ipc.updateRetryFailed, (_, context) => {
    const version = context.state.update.failedVersion
    if (!version) return context.state.update
    const available = updateAvailableFixture(version).available!
    return pushUpdate(context, {
      failedVersion: null,
      failedNotice: false,
      available,
      phase: 'downloading',
      error: null,
      progress: { bytes: 0, totalBytes: available.downloadSize, speedBps: 0, percent: 0 },
    })
  })
  h.set(Ipc.updateDismissFailed, (_, context) => pushUpdate(context, { failedNotice: false }))
  h.set(Ipc.announcementsDismiss, (payload, { state }) => {
    const { id } = p<{ id: string }>(payload)
    state.settings = { ...state.settings, dismissedAnnouncements: [...state.settings.dismissedAnnouncements, id] }
    state.update = { ...state.update, announcements: state.update.announcements.filter((item) => item.id !== id) }
    return null
  })

  // Models & downloads
  h.set(Ipc.modelsCatalog, (_, { state }) => state.catalog)
  const suggestedSource = { id: 'suggested-comfy', kind: 'comfyui' as const, path: '/workspace/ComfyUI' }
  const sourcesView = (state: MockBackendState) => ({
    sources: (state.settings.modelSources ?? []).map((source) => ({
      ...source,
      roots: [source.path + '/models'],
      available: state.sharedModelDirectory?.available ? 3 : 0,
      pending: 0,
      incompatible: state.sharedModelDirectory?.available ? 1 : 0,
      files: state.sharedModelDirectory?.available
        ? [
            ...(['dit', 'text_encoder', 'vae'] as const).map((role) => ({
              path: source.path + '/models/' + role + '.safetensors',
              name: role + '.safetensors',
              size: 10,
              role,
              state: 'available',
            })),
            { path: '/workspace/shared/loras/style.safetensors', name: 'style.safetensors', size: 10, role: 'lora', state: 'incompatible' },
          ]
        : [],
      issues: state.sharedModelDirectory?.available ? [] : ['读不到模型目录'],
    })),
    suggestions:
      state.sharedModelDirectory && !state.settings.modelSources?.some((source) => source.path === suggestedSource.path)
        ? [suggestedSource]
        : [],
  })
  const syncSources = ({ state, emit }: { state: MockBackendState; emit: (event: EventChannel, data: unknown) => void }) => {
    const models = state.catalog.models.filter((model) => !isSharedModelId(model.id))
    const adapters = state.catalog.adapters.filter((adapter) => !isSharedModelId(adapter.id))
    if (state.settings.modelSources?.length && state.sharedModelDirectory?.available) {
      for (const role of ['dit', 'text_encoder', 'vae'] as const) {
        models.push({
          id: 'shared-' + role,
          name: '共享 ' + role,
          provider: 'local',
          repo: '/workspace/ComfyUI/' + role + '.safetensors',
          revision: 'local',
          role,
          format: 'comfyui',
          precision: 'bf16',
          sizeBytes: 10,
          installedBytes: 10,
          license: 'local',
          tags: ['shared-directory'],
          installed: true,
        })
      }
      adapters.push({
        id: 'shared-ready-lora',
        name: 'ready-lora.safetensors',
        provider: 'local',
        repo: '/workspace/shared/loras/ready-lora.safetensors',
        revision: 'local',
        kind: 'lora',
        files: ['ready-lora.safetensors'],
        sizeBytes: 10,
        installedBytes: 10,
        license: 'local',
        tags: ['shared-directory'],
        notes: '共享模型目录里的文件，在原位置使用，不复制也不移动。',
        installed: true,
      })
    }
    state.catalog = { ...state.catalog, models, adapters }
    emit(Events.modelsChanged, null)
    return sourcesView(state)
  }
  h.set(Ipc.modelSourcesList, (_, { state }) => sourcesView(state))
  h.set(Ipc.modelSourcesRefresh, (_, ctx) => {
    // Like main when the folders cannot be read at all during a scan.
    if (ctx.state.sharedModelDirectory?.failRefresh) throw new MockIpcError('E_MODEL_SOURCES', '扫描模型目录时出错，请稍后重试')
    return { ...syncSources(ctx), services: [{ kind: 'comfyui', port: 8188 }] }
  })
  h.set(Ipc.modelSourcesAdd, (payload, ctx) => {
    const { path, kind, id } = p<{ path?: string; kind?: NonNullable<Settings['modelSources']>[number]['kind']; id?: string }>(payload)
    const current = ctx.state.settings.modelSources ?? []
    const source =
      path === suggestedSource.path
        ? suggestedSource
        : {
            id: id ?? 'manual-' + current.length,
            kind: kind ?? 'custom',
            path: '/workspace/' + (kind ?? 'custom') + '-manual-' + current.length,
          }
    const modelSources = id ? current.map((entry) => (entry.id === id ? source : entry)) : [...current, source]
    ctx.state.settings = { ...ctx.state.settings, modelSources }
    ctx.emit(Events.settingsChanged, ctx.state.settings)
    return syncSources(ctx)
  })
  h.set(Ipc.modelSourcesRemove, (payload, ctx) => {
    const { id } = p<{ id: string }>(payload)
    ctx.state.settings = {
      ...ctx.state.settings,
      modelSources: (ctx.state.settings.modelSources ?? []).filter((source) => source.id !== id),
    }
    ctx.emit(Events.settingsChanged, ctx.state.settings)
    return syncSources(ctx)
  })
  addModelImportHandlers((channel, handler) => h.set(channel, handler))
  h.set(Ipc.modelsSaveCombination, (payload, { state, emit }) => {
    const input = p<{ id?: string; name: string; components: ModelCombination['components'] }>(payload)
    const combination: ModelCombination = {
      id: input.id ?? `combo-${state.catalog.bundles.filter((bundle) => bundle.custom).length + 1}`,
      name: input.name.trim(),
      components: input.components,
      createdAt: new Date(0).toISOString(),
    }
    const bundle = combinationBundle(combination, state.catalog.models)
    state.catalog = { ...state.catalog, bundles: [...state.catalog.bundles.filter((item) => item.id !== bundle.id), bundle] }
    emit(Events.modelsChanged, null)
    return combination
  })
  h.set(Ipc.modelsDeleteCombination, (payload, { state, emit }) => {
    const { id } = p<{ id: string }>(payload)
    state.catalog = { ...state.catalog, bundles: state.catalog.bundles.filter((bundle) => bundle.id !== id) }
    emit(Events.modelsChanged, null)
    return { ok: true }
  })
  h.set(Ipc.downloadsList, (_, { state }) => state.downloads)
  const beginDownload = (state: MockBackendState, kind: 'model' | 'adapter', id: string): DownloadTask => {
    const entry =
      kind === 'model' ? state.catalog.models.find((item) => item.id === id) : state.catalog.adapters.find((item) => item.id === id)
    if (!entry) throw new MockIpcError('E_NOT_FOUND', `未知${kind === 'model' ? '模型' : '适配器'} ${id}`)
    const existing = state.downloads.find((task) => task.id === `${kind}:${id}`)
    if (existing && !['done', 'error', 'canceled'].includes(existing.state)) return existing
    const task = downloadFixture({
      id: `${kind}:${id}`,
      kind,
      targetId: id,
      label: entry.name,
      totalBytes: entry.sizeBytes,
      filesTotal: entry.files?.length ?? 1,
    })
    state.downloads = [...state.downloads.filter((item) => item.id !== task.id), task]
    return task
  }
  h.set(Ipc.modelDownload, (payload, { state }) => {
    const { kind, id } = p<{ kind: 'model' | 'adapter'; id: string }>(payload)
    return beginDownload(state, kind, id)
  })
  // Mirrors models.ts installBundle: one task per component that is not installed yet.
  h.set(Ipc.modelBundleInstall, (payload, { state }) => {
    const { id } = p<{ id: string }>(payload)
    const bundle = state.catalog.bundles.find((item) => item.id === id)
    if (!bundle) throw new MockIpcError('E_NOT_FOUND', '模型组合不存在')
    const tasks: DownloadTask[] = []
    for (const componentId of [...Object.values(bundle.components), bundle.support]) {
      const model = state.catalog.models.find((item) => item.id === componentId)
      if (!model) throw new MockIpcError('E_NOT_FOUND', `组合缺少组件：${componentId}`)
      if (!model.installed) tasks.push(beginDownload(state, 'model', componentId))
    }
    return tasks
  })
  h.set(Ipc.modelPause, (payload, { state }) => {
    const { taskId } = p<{ taskId: string }>(payload)
    state.downloads = state.downloads.map((task) => (task.id === taskId ? { ...task, state: 'paused', speedBps: 0 } : task))
    return null
  })
  h.set(Ipc.modelCancel, (payload, { state }) => {
    const { taskId } = p<{ taskId: string }>(payload)
    state.downloads = state.downloads.filter((task) => task.id !== taskId)
    return null
  })
  h.set(Ipc.modelDelete, (payload, { state }) => {
    const { kind, id } = p<{ kind: 'model' | 'adapter'; id: string }>(payload)
    if (kind === 'model')
      state.catalog = {
        ...state.catalog,
        models: state.catalog.models.map((model) =>
          model.id === id ? { ...model, installed: false, installState: 'missing', installedBytes: 0 } : model,
        ),
      }
    else
      state.catalog = {
        ...state.catalog,
        adapters: state.catalog.adapters.map((adapter) =>
          adapter.id === id ? { ...adapter, installed: false, installedBytes: 0 } : adapter,
        ),
      }
    return null
  })
  h.set(Ipc.modelsRemoteInventory, (payload, { state }) => {
    const hostId = p<{ hostId?: string }>(payload).hostId
    if (hostId && state.remoteInventories?.[hostId]) return state.remoteInventories[hostId]
    return { root: '/fixture/models', files: 0, models: [], adapters: [] }
  })
  h.set(Ipc.modelsRemoteDelete, (payload) => ({
    removed: p<{ ids: string[] }>(payload).ids.map((id) => `/fixture/models/${id}`),
    kept: [],
  }))

  // Jobs
  h.set(Ipc.jobList, (_, { state }) => state.jobs)
  h.set(Ipc.jobGet, (payload, { state }) => state.jobs.find((job) => job.id === p<{ id: string }>(payload).id) ?? null)
  h.set(Ipc.jobCancel, (payload, { state }) => {
    const { id } = p<{ id: string }>(payload)
    const job = state.jobs.find((item) => item.id === id)
    if (!job) return null
    const canceled: JobRecord = { ...job, state: 'canceled', endedAt: FIXTURE_NOW }
    state.jobs = state.jobs.map((item) => (item.id === id ? canceled : item))
    return canceled
  })
  h.set(Ipc.jobInput, () => null)
  h.set(Ipc.jobLogs, (payload, { state }) => state.jobLogs[p<{ id: string }>(payload).id] ?? [])

  // Diagnostics
  h.set(Ipc.diagnosticsList, (_, { state }) => state.diagnostics)
  h.set(Ipc.diagnosticsDismiss, (payload, { state }) => {
    state.diagnostics = state.diagnostics.filter((item) => item.id !== p<{ id: string }>(payload).id)
    return null
  })
  h.set(Ipc.diagnosticsClear, (_, { state }) => {
    state.diagnostics = []
    return null
  })

  const buildMockManualPreview = (draft: FeedbackManualDraft, state: MockBackendState) => {
    const messageBytes = utf8ByteLength(draft.message)
    const trimmed = draft.message.trim()
    if (!trimmed) {
      return { valid: false, error: '请先填写问题描述或建议内容', messageBytes, payloadBytes: 0, endpointHost: state.feedback.endpointHost }
    }
    if (messageBytes > MANUAL_MESSAGE_MAX_BYTES) {
      return {
        valid: false,
        error: `正文超出上限（当前 ${messageBytes} 字节，最多 ${MANUAL_MESSAGE_MAX_BYTES} 字节），请精简后再预览`,
        messageBytes,
        payloadBytes: 0,
        endpointHost: state.feedback.endpointHost,
      }
    }
    const contact = draft.contact?.trim()
    if (contact && utf8ByteLength(contact) > CONTACT_MAX_BYTES) {
      return { valid: false, error: '联系方式过长', messageBytes, payloadBytes: 0, endpointHost: state.feedback.endpointHost }
    }
    const extra: NonNullable<NonNullable<FeedbackPayload['context']>['extra']> = {
      capture: { collector_version: COLLECTOR_VERSION, build_type: 'test' },
    }
    if (draft.includeSystem) {
      extra.system = {
        os: 'windows',
        runtime: 'electron-45',
        cpu_cores_band: '16+',
        ram_band: '32gb+',
        gpu: 'nvidia',
        engine_state: 'ready',
      }
    }
    if (draft.includeLastFailure && state.feedback.lastFailureLabel) {
      extra.incident = { operation: 'generate_submit', result: 'failed' }
      extra.diagnostics = { operation: 'submit', stage: 'request', outcome: 'failed' }
    }
    const payload: FeedbackPayload = {
      event_id: draft.eventId,
      type: draft.type,
      message: trimmed,
      ...(contact ? { contact } : {}),
      context: { app_version: '2.0.2', platform: 'windows', arch: 'x64', runtime: 'electron-45', scene: '/settings/about', extra },
    }
    const raw = JSON.stringify(payload)
    return {
      valid: true,
      messageBytes,
      payloadBytes: utf8ByteLength(raw),
      endpointHost: state.feedback.endpointHost,
      payload,
      previewJson: JSON.stringify(payload, null, 2),
    }
  }
  h.set(Ipc.feedbackStatus, (_, { state }) => state.feedback)
  h.set(Ipc.feedbackPreviewManual, (payload, { state }) => buildMockManualPreview(schemas.feedbackPreviewManual.parse(payload), state))
  h.set(Ipc.feedbackSubmitManual, (payload, { state }) => {
    const draft = schemas.feedbackSubmitManual.parse(payload)
    const preview = buildMockManualPreview(draft, state)
    if (!preview.valid) return { ok: false, retryable: false, error: preview.error }
    return { ok: true, id: '01990000-0000-7000-8000-000000000001', deduplicated: false }
  })
  h.set(Ipc.feedbackReportRendererError, (payload, { state }) => {
    schemas.feedbackReportRendererError.parse(payload)
    return { recorded: state.settings.diagnosticsCaptureEnabled }
  })
  h.set(Ipc.feedbackSendPending, (payload, { state, emit }) => {
    const { id } = schemas.feedbackSendPending.parse(payload)
    if (state.feedback.pendingCrash?.id === id) {
      state.feedback = { ...state.feedback, pendingCrash: null }
      emit(Events.feedbackChanged, state.feedback)
      return { ok: true, id: '01990000-0000-7000-8000-000000000002', deduplicated: false }
    }
    const found = state.feedback.pendingPassive.some((item) => item.id === id)
    if (found) {
      state.feedback = { ...state.feedback, pendingPassive: state.feedback.pendingPassive.filter((item) => item.id !== id) }
      emit(Events.feedbackChanged, state.feedback)
      return { ok: true, id: '01990000-0000-7000-8000-000000000003', deduplicated: false }
    }
    return { ok: false, retryable: false, error: '这条待发送记录已不存在' }
  })
  h.set(Ipc.feedbackDiscardPending, (payload, { state, emit }) => {
    const { id } = schemas.feedbackDiscardPending.parse(payload)
    if (state.feedback.pendingCrash?.id === id) {
      state.feedback = { ...state.feedback, pendingCrash: null }
      emit(Events.feedbackChanged, state.feedback)
      return { ok: true }
    }
    state.feedback = { ...state.feedback, pendingPassive: state.feedback.pendingPassive.filter((item) => item.id !== id) }
    emit(Events.feedbackChanged, state.feedback)
    return { ok: true }
  })
  h.set(Ipc.feedbackRecordUsage, (payload, { state }) => {
    schemas.feedbackRecordUsage.parse(payload)
    return { recorded: state.settings.usageStatsEnabled }
  })
  h.set(Ipc.feedbackReportAgentProblem, (payload, { state }) => {
    schemas.feedbackReportAgentProblem.parse(payload)
    if (!state.settings.agentProblemReportEnabled) {
      return { ok: false, retryable: false, error: '未开启「助手与 MCP 主动汇报问题」' }
    }
    return { ok: true, id: '01990000-0000-7000-8000-000000000004', deduplicated: false }
  })

  // Devices, GPU, launch queue
  h.set(Ipc.devicesList, (_, { state }) => state.devices)
  h.set(Ipc.gpuInventory, (_, { state }) => state.gpuInventory)
  h.set(Ipc.gpuInventoryRefresh, (_, { state }) => state.gpuInventory)
  h.set(Ipc.launchQueueList, (_, { state }) => state.launchRows)
  h.set(Ipc.launchQueueUpsert, (payload, { state }) => {
    const row = payload as LaunchRow
    state.launchRows = [row, ...state.launchRows.filter((item) => item.id !== row.id)]
    return row
  })
  h.set(Ipc.launchQueueRemove, (payload, { state }) => {
    state.launchRows = state.launchRows.filter((item) => item.id !== p<{ id: string }>(payload).id)
    return null
  })

  // Engine
  h.set(Ipc.engineStatus, (_, { state }) => state.engineReadiness)
  h.set(Ipc.engineVersions, (_, { state }) => state.engineVersions)
  h.set(Ipc.engineVersionSelect, (payload, { state }) => {
    const { id } = p<{ id: string }>(payload)
    const selected = state.engineVersions.find((version) => version.id === id)
    if (!selected) throw new MockIpcError('E_NOT_FOUND', `引擎版本 ${id} 不存在`)
    state.engineVersions = state.engineVersions.map((version) => ({ ...version, current: version.id === id }))
    state.engineReadiness = { ...state.engineReadiness, state: 'ready', path: selected.path }
    return null
  })
  h.set(Ipc.engineVersionRemove, (payload, { state }) => {
    const { id } = p<{ id: string }>(payload)
    state.engineVersions = state.engineVersions.filter((version) => version.id !== id)
    if (!state.engineVersions.some((version) => version.current)) state.engineReadiness = { state: 'missing', path: null }
    return null
  })
  h.set(Ipc.mossInferDownloadState, (_, { state }) => state.engineDownload)
  h.set(Ipc.mossInferDownload, (payload, { state }) => {
    const input = p<{ channel?: 'stable' | 'dev'; packages?: string[] }>(payload)
    // Like main: without packages, whatever the plan is missing.
    const plan = enginePlanFor(state.engineMachine, state.engineAssets, state.settings, state.engineVersions)
    if (!input.packages && plan.blocked) throw new MockIpcError('E_ENGINE_UNSUPPORTED', plan.blocked)
    const packages = input.packages ?? plan.missing
    state.engineDownload = {
      channel: input.channel ?? 'stable',
      phase: 'querying',
      bytes: 0,
      totalBytes: 0,
      percent: 0,
      speedBps: 0,
      packages,
      updatedAt: FIXTURE_NOW,
    }
    return state.engineDownload
  })
  h.set(Ipc.enginePlan, (_, { state }) => enginePlanFor(state.engineMachine, state.engineAssets, state.settings, state.engineVersions))
  h.set(Ipc.mossInferDownloadCancel, (_, { state }) => {
    if (state.engineDownload) state.engineDownload = { ...state.engineDownload, phase: 'canceled' }
    return state.engineDownload
  })
  h.set(Ipc.engineRemoteStatus, () => ({
    online: true,
    available: false,
    path: '/fixture/engine/bin/moss-server',
    root: '/fixture/engine',
    gpu: 'Fixture GPU',
    checkedAt: '',
  }))
  h.set(Ipc.engineSystemCuda, () => ({
    supported: false,
    gpu: 'Fixture GPU',
    cublasLt: [],
    preferredFlavour: 'cu13',
    error: 'Fixture missing CUDA',
  }))

  h.set(Ipc.mossInferReleases, (_, { state }) => state.engineReleases)
  // Same shape as main's probeLocalEngine(): the hello plus one GPU verdict per inventory device.
  h.set(Ipc.engineProbe, (_, { state }) => {
    if (state.engineReadiness.state !== 'ready') throw new MockIpcError('E_ENGINE_MISSING', '未找到 moss-server；请下载引擎或设置路径')
    const version = state.engineVersions.find((item) => item.current)?.name ?? 'v2.1.1'
    const hello: EngineHello = { protocol: 2, server: 'moss-server', version, capabilities: {}, values: {}, raw: {} }
    const gpuCompatibility: EngineGpuProbeSnapshot = {
      enginePath: state.engineReadiness.path ?? ENGINE_PATH,
      engineVersion: version,
      checkedAt: FIXTURE_NOW,
      devices: state.gpuInventory.devices.map((device) => ({
        uuid: device.uuid,
        index: device.index,
        name: device.name,
        status: 'supported',
        freeMemoryBytes: device.memoryFreeBytes,
      })),
    }
    return { hello, gpuCompatibility }
  })

  // LAN web access follows the feature switch.
  h.set(Ipc.webAccessInfo, (_, { state }): WebAccessInfo =>
    state.settings.lanWebEnabled
      ? { ready: true, urls: ['http://192.168.1.20:7860/?token=fixture'], token: 'fixture', port: 7860, instanceId: 'fixture' }
      : { ready: false, urls: [], token: null, port: null, instanceId: null },
  )

  // Trainer: the local host always, SSH hosts only while remote hosts are enabled.
  h.set(Ipc.trainerHosts, (_, { state }): TrainingHost[] => [
    { ...localHostFixture(), versions: state.trainerVersions.filter((version) => version.hostId === 'local') },
    ...(state.settings.remoteHostsEnabled
      ? state.hosts.map((host) => ({ ...host, versions: state.trainerVersions.filter((version) => version.hostId === host.id) }))
      : []),
  ])
  h.set(Ipc.trainerAllVersions, (_, { state }) => state.trainerVersions)

  // Hosts
  // As main: a Worker host is hidden while 设置 › 功能 › Worker 远程主机 (under 远程主机) is off.
  h.set(Ipc.hostsList, (_, { state }) =>
    state.settings.remoteHostsEnabled && state.settings.workerHostsEnabled
      ? state.hosts
      : state.hosts.filter((host) => host.remoteBackend !== 'worker-daemon'),
  )
  h.set(Ipc.hostsSave, (payload, { state, emit }) => {
    const { password, ...config } = p<Partial<ManagedHost> & { password?: string }>(payload)
    if (config.remoteBackend === 'worker-daemon' && !(state.settings.remoteHostsEnabled && state.settings.workerHostsEnabled))
      throw new MockIpcError('E_FEATURE_OFF', 'Worker 远程主机还没有打开，请先在 设置 › 功能 里打开')
    const host = {
      status: 'unchecked',
      devices: [],
      ...config,
      workerWorkflow:
        'workerWorkflow' in config
          ? config.workerWorkflow?.trim() || undefined
          : state.hosts.find((h) => h.id === config.id)?.workerWorkflow,
      id: config.id ?? 'fixture-ssh',
      kind: 'ssh',
      hasPassword: config.authMethod === 'password' && Boolean(password),
    } as ManagedHost
    state.hosts = [...state.hosts.filter((item) => item.id !== host.id), host]
    emit(Events.hostsChanged, state.hosts)
    return host
  })
  h.set(Ipc.hostsUpdatePaths, (payload, { state, emit }) => {
    const { id, ...patch } = p<{ id: string; engineRoot?: string; outputRoot?: string }>(payload)
    state.hosts = state.hosts.map((host) => (host.id === id ? { ...host, ...patch } : host))
    emit(Events.hostsChanged, state.hosts)
    return state.hosts.find((host) => host.id === id) ?? null
  })
  h.set(Ipc.hostsRemove, (payload, { state, emit }) => {
    state.hosts = state.hosts.filter((item) => item.id !== p<{ id: string }>(payload).id)
    emit(Events.hostsChanged, state.hosts)
    return null
  })
  h.set(Ipc.hostsTest, (payload, { state }) => {
    const host = state.hosts.find((item) => item.id === p<{ id: string }>(payload).id) ?? state.hosts[0]
    if (!host) throw new MockIpcError('E_NOT_FOUND', '主机不存在')
    return { ...host, status: 'ok', lastCheckedAt: FIXTURE_NOW }
  })
  h.set(Ipc.onboardingStatus, (payload, { state }) => onboardingStatus(state, p<{ hostId?: string }>(payload).hostId ?? 'local'))

  // Gallery
  h.set(Ipc.galleryList, (payload, { state }) => {
    const {
      cursor,
      limit = 60,
      query,
      projectId,
      since,
    } = p<{ cursor?: string | null; limit?: number; query?: string; projectId?: string; since?: number }>(payload)
    const needle = query?.trim().toLowerCase()
    const matching = state.gallery.filter(
      (item) =>
        (!projectId || item.projectId === projectId) &&
        (since === undefined || item.mtime >= since) &&
        (!needle || item.name.toLowerCase().includes(needle) || Boolean(item.prompt?.toLowerCase().includes(needle))),
    )
    const start = cursor ? Number(cursor) : 0
    const items = matching.slice(start, start + limit)
    const next = start + items.length
    return { items, nextCursor: next < matching.length ? String(next) : null, total: matching.length, scannedAt: FIXTURE_NOW }
  })
  h.set(Ipc.galleryItem, (payload, { state }) => {
    const { id, path } = p<{ id?: string; path?: string }>(payload)
    return state.gallery.find((item) => (path ? item.path === path : item.id === id)) ?? null
  })
  h.set(Ipc.galleryTrash, (payload, { state }) => {
    const { path } = p<{ path: string }>(payload)
    if (!state.gallery.some((item) => item.path === path)) throw new MockIpcError('E_NOT_FOUND', '这张图片不在作品目录中，无法删除')
    state.gallery = state.gallery.filter((item) => item.path !== path)
    return { trashed: [path] }
  })
  // Getting pictures out: the save and folder dialogs answer at once, as if the person picked a place.
  h.set(Ipc.galleryCopyImage, () => true)
  h.set(Ipc.galleryStartDrag, () => true)
  h.set(Ipc.gallerySaveAs, (payload) => {
    const { path } = p<{ path: string }>(payload)
    return { path: `/fixture/saved/${path.split('/').pop()}` }
  })
  h.set(Ipc.galleryExport, (payload, { emit }) => {
    const { paths } = p<{ paths: string[]; withParams?: boolean }>(payload)
    for (let done = 0; done <= paths.length; done += 1) emit(Events.galleryExport, { done, total: paths.length })
    return { folder: '/fixture/export', exported: paths.length, failed: 0 }
  })

  // Studio inputs: engine features, imported pictures, painted masks, control adapters
  // Like main: an SSH host gets uploaded image inputs, but no control adapters or live previews yet.
  h.set(Ipc.engineFeatures, (payload, { state }): EngineFeatures | null => {
    const { hostId } = p<{ deviceUuid?: string; hostId?: string }>(payload)
    if (!state.engineFeatures || !hostId) return state.engineFeatures
    if (state.hosts.find((host) => host.id === hostId)?.remoteBackend === 'worker-daemon') {
      const { lora, samplers, values } = state.engineFeatures
      return {
        preview: false,
        imageInput: false,
        control: false,
        references: false,
        hires: false,
        lora,
        samplers,
        values: samplers ? Object.fromEntries(Object.entries(values).filter(([key]) => isWorkerSamplingKey(key))) : {},
      }
    }
    return { ...state.engineFeatures, control: false, preview: false }
  })
  h.set(Ipc.studioImportImage, (payload) => {
    const { projectId, path, bytes, name: given } = p<{ projectId: string; path?: string; bytes?: Uint8Array; name?: string }>(payload)
    if (!path && !bytes) throw new MockIpcError('BAD_REQUEST', '需要图片路径或图片内容（二选一）')
    const name = path ? (path.split(/[\\/]/).pop() ?? 'image.png') : (given ?? 'pasted.png')
    if (bytes && bytes.length >= 24 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71) {
      const header = new DataView(Uint8Array.from(bytes).buffer)
      return { path: `/fixture/projects/${projectId}/assets/${name}`, width: header.getUint32(16), height: header.getUint32(20) }
    }
    // A file named like photo-1024x768.png has that pixel size; any other is square.
    const size = /(\d+)x(\d+)\.\w+$/.exec(name)
    return {
      path: `/fixture/projects/${projectId}/assets/${name}`,
      width: size ? Number(size[1]) : 1024,
      height: size ? Number(size[2]) : 1024,
    }
  })
  // Main names a mask by its content, so every new stroke is a new file: the first, then -2, -3…
  const maskSaves = new Map<string, number>()
  h.set(Ipc.studioSaveMask, (payload) => {
    const { projectId, canvasId } = p<{ projectId: string; canvasId: string }>(payload)
    const count = (maskSaves.get(`${projectId}/${canvasId}`) ?? 0) + 1
    maskSaves.set(`${projectId}/${canvasId}`, count)
    return { path: `/fixture/projects/${projectId}/assets/mask-${canvasId}${count > 1 ? `-${count}` : ''}.png` }
  })
  h.set(Ipc.controlAdaptersList, (_, { state }) => state.controlAdapters)
  h.set(Ipc.controlAdaptersRemove, (payload, { state, emit }) => {
    const { id } = p<{ id: string }>(payload)
    state.controlAdapters = state.controlAdapters.filter((item) => item.id !== id)
    emit(Events.modelsChanged, null)
    return null
  })

  // The Studio submits generations over HTTP; every request field (image inputs included) lands in job.params.
  let submitted = 0
  h.set(ENGINE_JOBS_CHANNEL, (payload, { state, emit }) => {
    submitted += 1
    const job = submittedJobFixture(p<Record<string, unknown>>(payload), `job-e2e-${submitted}`)
    state.jobs = [job, ...state.jobs]
    emit(Events.job, job)
    return job
  })

  // Projects
  h.set(Ipc.projectsList, (_, { state }) => state.projects.map(projectSummary))
  h.set(Ipc.projectGet, (payload, { state }) => state.projects.find((project) => project.id === p<{ id: string }>(payload).id) ?? null)
  h.set(Ipc.projectSave, (payload, { state }) => {
    const input = payload as Omit<ProjectDocument, 'schemaVersion' | 'id' | 'createdAt' | 'updatedAt'> & { id?: string }
    const existing = state.projects.find((project) => project.id === input.id)
    const project: ProjectDocument = {
      ...input,
      schemaVersion: 3,
      id: input.id ?? `project-${state.projects.length + 1}`,
      createdAt: existing?.createdAt ?? FIXTURE_NOW,
      updatedAt: FIXTURE_NOW,
    }
    state.projects = [project, ...state.projects.filter((item) => item.id !== project.id)]
    return project
  })
  h.set(Ipc.projectDelete, (payload, { state }) => {
    state.projects = state.projects.filter((project) => project.id !== p<{ id: string }>(payload).id)
    return null
  })

  // 漫画: series like main/services/manga.ts, each with its backing project.
  h.set(Ipc.mangaList, (_, { state }) => state.manga.map(seriesSummary))
  h.set(Ipc.mangaGet, (payload, { state }) => state.manga.find((item) => item.id === p<{ id: string }>(payload).id) ?? null)
  h.set(Ipc.mangaSave, (payload, { state }) => {
    const input = p<MangaSeriesSave>(payload)
    const existing = input.id ? state.manga.find((item) => item.id === input.id) : undefined
    if (input.id && !existing) throw new MockIpcError('E_NOT_FOUND', '这部漫画已经删除了')
    const id = existing?.id ?? `manga-${state.manga.length + 1}`
    let projectId = existing?.projectId
    if (!projectId) {
      projectId = `project-manga-${state.manga.length + 1}`
      state.projects = [
        {
          schemaVersion: 3,
          id: projectId,
          name: `漫画 · ${input.title}`,
          canvases: [],
          seriesId: id,
          createdAt: FIXTURE_NOW,
          updatedAt: FIXTURE_NOW,
        },
        ...state.projects,
      ]
    }
    const series: MangaSeries = {
      ...input,
      schemaVersion: MANGA_SCHEMA_VERSION,
      id,
      projectId,
      createdAt: existing?.createdAt ?? FIXTURE_NOW,
      updatedAt: FIXTURE_NOW,
    }
    state.manga = [series, ...state.manga.filter((item) => item.id !== id)]
    return series
  })
  h.set(Ipc.mangaDelete, (payload, { state }) => {
    const { id } = p<{ id: string }>(payload)
    const series = state.manga.find((item) => item.id === id)
    state.manga = state.manga.filter((item) => item.id !== id)
    if (series) state.projects = state.projects.filter((project) => project.id !== series.projectId)
    return true
  })
  h.set(Ipc.mangaExport, (payload) => `/fixture/export/${p<{ title: string }>(payload).title}`)
  h.set(Ipc.aiComplete, (payload, { state }) => {
    // As main: the named model, else 助手和漫画; a named model that is gone fails.
    const { providerId } = p<{ providerId?: string }>(payload)
    const provider = providerId
      ? state.aiProviders.find((item) => item.id === providerId)
      : languageProvider(state.aiProviders, state.settings.languageProviderId)
    if (!provider) throw new MockIpcError('E_AI', '还没有连接语言模型。请在 设置 › 语言模型 里连接一个。')
    const answer = state.aiCompletions.shift()
    if (answer === undefined) throw new MockIpcError('E_AI', '语言模型没有回答，请再试一次')
    return answer
  })
  h.set(Ipc.pickImages, (_, { state }) => state.pickedImages)

  // 看图拆区域: setup and reading answer at once, with the events main sends on the way.
  h.set(Ipc.gbcStatus, (_, { state }) => state.gbc.status)
  h.set(Ipc.gbcVersions, (_, { state }) => state.gbc.versions)
  h.set(Ipc.gbcSetup, async (_, { state, emit }) => {
    emit(Events.gbcSetup, { phase: 'code' })
    if (!state.gbc.versions.length) state.gbc.versions = [gbcVersionFixture()]
    state.settings = { ...state.settings, gbcVersionId: state.gbc.versions[0]!.id }
    emit(Events.settingsChanged, state.settings)
    emit(Events.gbcSetup, { phase: 'packages' })
    emit(Events.gbcSetup, {
      phase: 'packages',
      download: { stage: 'download', package: 'torch', bytes: 2.9e9, percent: 42, downloaded: 3 },
    })
    if (state.gbc.setupMs) await new Promise((resolve) => setTimeout(resolve, state.gbc.setupMs))
    state.gbc.status = gbcStatusFixture(true)
    emit(Events.gbcSetup, { phase: 'done' })
    return state.gbc.status
  })
  h.set(Ipc.gbcBranches, () => [{ name: 'main', sha: '9f3c2a1b4d5e', isDefault: true, isStable: true }])
  h.set(Ipc.gbcCommits, () => [{ sha: '9f3c2a1b4d5e', short: '9f3c2a1', date: FIXTURE_NOW, subject: 'Fixture GBC', author: 'fixture' }])
  h.set(Ipc.gbcVersionCreate, (payload, { state }) => {
    const { commit } = p<{ branch: string; commit: string }>(payload)
    const version = gbcVersionFixture({ id: `gbc-${commit.slice(0, 7)}`, commit, shortCommit: commit.slice(0, 7) })
    state.gbc.versions = [version, ...state.gbc.versions.filter((item) => item.id !== version.id)]
    return version
  })
  h.set(Ipc.gbcVersionRemove, (payload, { state }) => {
    const { id } = p<{ id: string }>(payload)
    state.gbc.versions = state.gbc.versions.filter((item) => item.id !== id)
    return true
  })
  h.set(Ipc.gbcParse, (payload, { state, emit }) => {
    emit(Events.gbcParse, { runId: p<{ runId: string }>(payload).runId, phase: 'reading' })
    return state.gbc.parse
  })
  h.set(Ipc.gbcCancel, () => true)
  h.set(Ipc.gbcJobStart, (payload, { state, emit }) => {
    const { files } = p<{ files?: string[] }>(payload)
    const paths = files?.length ? files : ['/fixture/projects/project-1/assets/cat-1600x1200.png']
    const pictures = paths.map((path, index) => ({ path, key: `k${index}`, picture: gbcPictureFixture() }))
    const snapshot = { jobId: 'gbc-job-1', phase: 'done' as const, total: paths.length, done: paths.length, pictures, warnings: [] }
    state.gbc.job = snapshot
    emit(Events.gbcJob, snapshot)
    return { jobId: snapshot.jobId, total: paths.length }
  })
  h.set(Ipc.gbcJobSnapshot, (_, { state }) => state.gbc.job)
  h.set(Ipc.gbcJobCancel, () => ({ canceled: true }))

  // AI
  h.set(Ipc.aiProvidersList, (_, { state }) => state.aiProviders)
  // Keys never come back: the list says only whether one is saved, as main's does.
  h.set(Ipc.aiProviderSave, (payload, { state, emit }) => {
    const input = p<AiProviderInput>(payload)
    const id = input.id ?? `provider-${state.aiProviders.length + 1}`
    const existing = state.aiProviders.find((item) => item.id === id)
    const inEffect = state.aiProviders.find((item) => item.id === state.settings.languageProviderId) ? null : state.aiProviders[0]
    const saved: AiProviderInfo = {
      id,
      name: input.name.trim(),
      kind: input.kind,
      baseUrl: input.baseUrl.replace(/\/$/, ''),
      model: input.model.trim(),
      temperature: input.temperature ?? 0.7,
      hasKey: Boolean(input.apiKey || existing?.hasKey),
    }
    state.aiProviders = [saved, ...state.aiProviders.filter((item) => item.id !== id)]
    // As main: with nothing valid chosen, the model in effect becomes 助手和漫画.
    if (inEffect !== null) {
      state.settings = { ...state.settings, languageProviderId: inEffect?.id ?? saved.id }
      emit(Events.settingsChanged, state.settings)
    }
    emit(Events.aiProviders, null)
    return saved
  })
  h.set(Ipc.aiProviderRemove, (payload, { state, emit }) => {
    const { id } = p<{ id: string }>(payload)
    state.aiProviders = state.aiProviders.filter((item) => item.id !== id)
    emit(Events.aiProviders, null)
    return true
  })
  h.set(Ipc.aiConversations, (_, { state }) => state.conversations)
  // A turn runs its tools in the window, one round, the way main does: start, tool, the call, its result, done.
  const toolResults = new Map<string, (result: AiToolResult) => void>()
  h.set(Ipc.aiChat, async (payload, { state, emit }) => {
    const input = p<AiChatInput>(payload)
    const previous = state.conversations.find((item) => item.id === input.conversationId)
    const id = previous?.id ?? 'fixture-chat'
    const stamp = Date.now()
    const turnId = `reply-${stamp}`
    const stream = (event: AiStreamEvent): void => emit(Events.aiStream, event)
    const messages: AiMessage[] = [
      ...(previous?.messages ?? []),
      { id: `user-${stamp}`, role: 'user', content: input.message ?? '', createdAt: FIXTURE_NOW },
    ]
    stream({ type: 'start', conversationId: id, messageId: turnId })
    const calls = state.aiTurn.map((call, index) => ({ ...call, id: `call-${stamp}-${index}` }))
    state.aiTurn = []
    if (calls.length) {
      messages.push({ id: `asked-${stamp}`, role: 'assistant', content: '', createdAt: FIXTURE_NOW, toolCalls: calls })
      for (const call of calls) {
        stream({ type: 'tool', conversationId: id, call })
        const result = await new Promise<AiToolResult>((resolve) => {
          toolResults.set(call.id, resolve)
          emit(Events.aiToolCall, {
            callId: call.id,
            name: call.name,
            arguments: call.arguments,
            mode: input.mode,
            turnId,
          } satisfies AiToolCallRequest)
        })
        stream({ type: 'tool-result', conversationId: id, callId: call.id, result })
        messages.push({
          id: `tool-${call.id}`,
          role: 'tool',
          content: result.content,
          createdAt: FIXTURE_NOW,
          toolCallId: call.id,
          name: call.name,
        })
      }
    }
    messages.push({ id: turnId, role: 'assistant', content: 'Fixture reply', createdAt: FIXTURE_NOW })
    const conversation: AiConversationInfo = {
      id,
      title: previous?.title ?? 'Fixture chat',
      providerId: input.providerId,
      mode: input.mode,
      messages,
      createdAt: previous?.createdAt ?? FIXTURE_NOW,
      updatedAt: FIXTURE_NOW,
    }
    state.conversations = [conversation, ...state.conversations.filter((item) => item.id !== conversation.id)]
    stream({ type: 'done', conversationId: id, conversation })
    return { reply: 'Fixture reply', conversation }
  })
  h.set(Ipc.aiToolResult, (payload) => {
    const { callId, result } = p<{ callId: string; result: AiToolResult }>(payload)
    toolResults.get(callId)?.(result)
    toolResults.delete(callId)
    return null
  })
  h.set(Ipc.aiCardAnswer, (payload, { state }) => {
    const { conversationId, messageId, answer } = p<{
      conversationId: string
      messageId: string
      answer: NonNullable<AiMessage['card']>['answer']
    }>(payload)
    const conversation = state.conversations.find((item) => item.id === conversationId)
    if (!conversation) throw new MockIpcError('E_NOT_FOUND', '对话不存在')
    const next: AiConversationInfo = {
      ...conversation,
      messages: conversation.messages.map((message) =>
        message.id === messageId && message.card ? { ...message, card: { ...message.card, answer } } : message,
      ),
    }
    state.conversations = [next, ...state.conversations.filter((item) => item.id !== conversationId)]
    return next
  })

  // Shell integrations: accepted and recorded via `calls`.
  for (const channel of [Ipc.windowOpen, Ipc.openPath, Ipc.openExternal, Ipc.copyText, Ipc.galleryReveal]) h.set(channel, () => null)
  h.set(Ipc.pickDialog, () => null)
  h.set(Ipc.windowControl, () => ({ maximized: false }))
  addInstallHandlers(
    (channel, handler) => h.set(channel, handler),
    (code, message) => new MockIpcError(code, message),
  )
  addTrainingHandlers(
    (channel, handler) => h.set(channel, handler),
    (code, message) => new MockIpcError(code, message),
  )
  addMossBotHandlers(
    (channel, handler) => h.set(channel, handler),
    (code, message) => new MockIpcError(code, message),
  )
  return h
}

export function createMockBackend(initial: ScenarioName | MockBackendState = 'ready', options: MockBackendOptions = {}): MockBackend {
  let handlers = defaultHandlers()
  const overrides = new Map<string, Handler>()
  const failures = new Map<string, { error: IpcError; times: number }>()
  const holds = new Map<string, Array<{ arrive: () => void; gate: Promise<{ data?: unknown; error?: IpcError; useHandler: boolean }> }>>()
  const listeners = new Map<string, Set<(data: unknown) => void>>()
  const calls: Array<{ channel: string; payload: unknown }> = []
  const unhandled: string[] = []

  const backend: MockBackend = {
    state: typeof initial === 'string' ? scenario(initial) : initial,
    calls,
    unhandled,
    bridge: {
      platform: options.bridge?.platform ?? 'win32',
      version: options.bridge?.version ?? '44.9.0',
      acrylic: options.bridge?.acrylic ?? false,
      windowKind: options.bridge?.windowKind ?? 'launcher',
      channel: options.bridge?.channel ?? 'dev',
      // A dropped model file is at /drop/<name>; a picture has no path, like a pasted one, so the board reads its bytes.
      pathForFile: (file: File) => (isModelFileName(file.name) ? `/drop/${file.name}` : ''),
      on(channel, callback) {
        const set = listeners.get(channel) ?? new Set()
        set.add(callback)
        listeners.set(channel, set)
        return () => {
          set.delete(callback)
        }
      },
      async invoke<T>(channel: string, payload?: unknown): Promise<T> {
        calls.push({ channel, payload: payload === undefined ? undefined : deepClone(payload) })
        const respond = async (): Promise<IpcResult<unknown>> => {
          const queue = holds.get(channel)
          if (queue?.length) {
            const held = queue.shift()!
            held.arrive()
            const outcome = await held.gate
            if (outcome.error) return { ok: false, error: outcome.error }
            if (!outcome.useHandler) return { ok: true, data: outcome.data }
          }
          const failure = failures.get(channel)
          if (failure) {
            failure.times -= 1
            if (failure.times <= 0) failures.delete(channel)
            return { ok: false, error: failure.error }
          }
          const handler = overrides.get(channel) ?? handlers.get(channel)
          if (!handler) {
            unhandled.push(channel)
            if (options.fallback === 'empty') {
              return { ok: true, data: channel === Ipc.appInfo || channel === Ipc.envScan ? null : [] }
            }
            return { ok: false, error: { code: 'E_MOCK_UNHANDLED', message: `mock backend has no handler for ${channel}` } }
          }
          try {
            const data = await handler(payload, { state: backend.state, emit: backend.emit })
            return { ok: true, data: data === undefined ? null : deepClone(data) }
          } catch (error) {
            const code = error instanceof MockIpcError ? error.code : 'E_MOCK'
            return { ok: false, error: { code, message: error instanceof Error ? error.message : String(error) } }
          }
        }
        return (await respond()) as T
      },
    },
    callsTo(channel) {
      return calls.filter((item) => item.channel === channel).map((item) => item.payload)
    },
    handle(channel, handler) {
      overrides.set(channel, handler)
    },
    fail(channel, error = {}, { times = Number.POSITIVE_INFINITY } = {}) {
      if (times <= 0) return void failures.delete(channel)
      failures.set(channel, { error: { code: error.code ?? 'E_MOCK_FAIL', message: error.message ?? `${channel} failed` }, times })
    },
    hold(channel) {
      let arrive!: () => void
      let open!: (value: { data?: unknown; error?: IpcError; useHandler: boolean }) => void
      const called = new Promise<void>((resolve) => {
        arrive = resolve
      })
      const gate = new Promise<{ data?: unknown; error?: IpcError; useHandler: boolean }>((resolve) => {
        open = resolve
      })
      const queue = holds.get(channel) ?? []
      queue.push({ arrive, gate })
      holds.set(channel, queue)
      const settle = async (): Promise<void> => {
        // Let the awaiting `call()` continuation run before the test continues.
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
      return {
        channel,
        get payload() {
          return calls.filter((item) => item.channel === channel).at(-1)?.payload
        },
        called,
        async release(...args: [unknown?]) {
          open(args.length ? { data: args[0], useHandler: false } : { useHandler: true })
          await settle()
        },
        async reject(error = {}) {
          open({ useHandler: false, error: { code: error.code ?? 'E_MOCK_FAIL', message: error.message ?? `${channel} failed` } })
          await settle()
        },
      }
    },
    emit(event, data) {
      for (const callback of [...(listeners.get(event) ?? [])]) callback(deepClone(data))
    },
    listenerCount(event) {
      return listeners.get(event)?.size ?? 0
    },
    playJob(job, playOptions = {}) {
      const sequence = jobLifecycle(job, playOptions)
      for (const step of sequence) {
        backend.state.jobs = [step, ...backend.state.jobs.filter((item) => item.id !== step.id)]
        backend.emit(Events.job, step)
      }
      return sequence
    },
    playDownload(task, playOptions = {}) {
      const half = Math.floor(task.totalBytes / 2)
      const sequence: DownloadTask[] = [
        { ...task, state: 'running', bytes: half, filesDone: Math.floor(task.filesTotal / 2), speedBps: 50_000_000 },
        playOptions.error
          ? { ...task, state: 'error', bytes: half, error: playOptions.error, speedBps: 0 }
          : { ...task, state: 'verifying', bytes: task.totalBytes, filesDone: task.filesTotal, speedBps: 0 },
      ]
      if (!playOptions.error) sequence.push({ ...task, state: 'done', bytes: task.totalBytes, filesDone: task.filesTotal, speedBps: 0 })
      for (const step of sequence) {
        backend.state.downloads = backend.state.downloads.some((item) => item.id === step.id)
          ? backend.state.downloads.map((item) => (item.id === step.id ? step : item))
          : [...backend.state.downloads, step]
        if (step.state === 'done') {
          const catalog = backend.state.catalog
          backend.state.catalog =
            step.kind === 'model'
              ? {
                  ...catalog,
                  models: catalog.models.map((model) =>
                    model.id === step.targetId
                      ? { ...model, installed: true, installState: 'ready', installedBytes: model.sizeBytes }
                      : model,
                  ),
                }
              : {
                  ...catalog,
                  adapters: catalog.adapters.map((adapter) =>
                    adapter.id === step.targetId ? { ...adapter, installed: true, installedBytes: adapter.sizeBytes } : adapter,
                  ),
                }
        }
        backend.emit(Events.download, step)
      }
      return sequence
    },
    finishImport() {
      backend.state.importHold = false
      finishModelImport(backend.state, (event, data) => backend.emit(event, data))
    },
    install(target = globalThis.window as unknown as { clover?: CloverBridge }) {
      const previous = target.clover
      target.clover = backend.bridge
      return () => {
        target.clover = previous
      }
    },
    reset(next = 'ready') {
      backend.state = typeof next === 'string' ? scenario(next) : next
      handlers = defaultHandlers()
      overrides.clear()
      failures.clear()
      holds.clear()
      listeners.clear()
      calls.length = 0
      unhandled.length = 0
    },
  }
  return backend
}
