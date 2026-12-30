import {
  connectWorkerHost,
  disconnectWorkerHost,
  isWorkerDaemonHost,
  stopAllWorkerHostTunnels,
  workerHostProviderId,
  workerDaemonSupports,
  workerHostsOn,
} from './services/workerHostManager'
import { listRemoteWorkerLoras, changeRemoteWorkerLora, listRemoteWorkerModels } from './services/remoteWorker'
import { mergeLoraMeta } from './services/loraProfiles'
import { resolveAdapterFile } from './services/models'
import type { CapabilityId } from '@shared/capabilities'
import { createBuiltinMainDispatcher, externalSessionRegistry, listCapabilityAudit } from './capabilities'
import { agentPicturePath } from './capabilities/agentPaths'
import {
  getActiveMcpServer,
  getMcpServerState,
  startMcpServer,
  stopMcpServer,
  bridgeLaunch,
  getMcpClientsStatus,
  installMcpClient,
  refreshMcpClientRegistrations,
  uninstallMcpClient,
} from './mcp'
import { listLoraProfiles, saveLoraProfile, cachedSafetensorsTriggers } from './services/loraProfiles'
import { isNetworkPath, pathLinksToNetwork } from './lib/localPath'
import { agentHub, attachCapabilityApproval, capabilityApprovalQueue, stopAgentHub } from './agentHub'
import { assertExternalAgentsOn, externalAgentsOn } from './externalAgents'
import {
  activateMossBotConversation,
  addMossBotProjectBoard,
  compactMossBotThread,
  configureMossBotHost,
  createMossBotConversation,
  foldMossBotProjectNow,
  getMossBotProject,
  getMossBotState,
  initMossBotProject,
  installManagedOmp,
  invalidateMossBotSessions,
  listMossBotConversations,
  listMossBotEventsSince,
  mossBotBoards,
  mossBotBookmarks,
  mossBotMemory,
  mossBotSkills,
  mossBotTemplates,
  refreshMossBotStats,
  resetMossBotConversation,
  selectMossBotProjectBoard,
  sendMossBotMessage,
  setMossBotAgentMode,
  setMossBotConversationProvider,
  setMossBotMaintenanceMode,
  setMossBotPermissionMode,
  setMossBotProjectPacks,
  setMossBotThinkingLevel,
  stopMossBot,
  stopMossBotThread,
} from './mossBot'
import { randomUUID } from 'node:crypto'
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from 'electron'
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { totalmem } from 'node:os'
import { ZodError, type ZodType } from 'zod'
import { Events, Ipc } from '@shared/channels'
import { schemas } from '@shared/schemas'
import { trainingSchemas } from '@shared/training'
import { resolveToolset, toolDefinitions } from '@shared/agent/registry'
import { TOOL_SCHEMAS } from '@shared/agent/schemas'
import type { AgentMode, AiToolCall, AiToolCallRequest, AiToolResult } from '@shared/ai'
import type { IpcResult, Settings } from '@shared/types'
import { emit } from './lib/events'
import { ensureDirs, paths } from './lib/paths'
import { openDirectoryInFileManager, revealInFileManager } from './lib/fileManager'
import { showOpenDialogFor } from './lib/dialogs'
import { scanEnvironment } from './services/env'
import { getPythonInstallState, installManagedPython } from './services/managedPython'
import {
  cancelDownload,
  cleanupEmptyModelDirs,
  getCatalog,
  deleteModel,
  invalidateCatalog,
  listDownloads,
  pauseDownload,
  registerScannedModels,
  scanModels,
  startDownload,
  installBundle,
  modelSpace,
} from './services/models'
import { deleteCombination, listCombinations, saveCombination } from './services/modelCombinations'
import { forgetBundle, modelImportState, relocateBundle, resumeModelImport, startModelImport } from './services/modelImport'
import { deleteSeries, getSeries, listSeries, saveSeries, writeChapterPages } from './services/manga'
import { galleryDetail, listGallery, recordJobOutputs, revealInFolder, trashGalleryItem } from './services/gallery'
import { copyPictureToClipboard, exportPictures, savePictureAs, startPictureDrag } from './services/pictureExport'
import { activeJobInputPaths, cancelJob, getJob, getJobLogs, inputJob, listJobs, onJobCompleted } from './services/supervisor'
import { clearDiagnostics, dismissDiagnostic, listDiagnostics } from './services/diagnostics'
import {
  discardPendingFeedback,
  getFeedbackStatus,
  previewManualFeedback,
  recordRendererFailure,
  recordUsageFeature,
  reportAgentProblem,
  sendPendingFeedback,
  submitManualFeedback,
  syncFeedbackSettings,
} from './services/feedback'
import { clearLegacyGithubToken, getSettings, updateExternalAgentPolicy, updateSettings } from './services/settings'
import { updaterApi } from './update'
import { clearEngineAutoUpdateHold, recordManualEngineInstall, startEngineAutoUpdate } from './services/engineAutoUpdate'
import { cancelMossInferDownload, getMossInferDownloadState, listMossInferReleases } from './services/mossInferDownload'
import { getWebAccessInfo, startBackend, stopBackend } from './services/backend'
import { answerAgentCard, chat, listConversations, listProviders, removeConversation, renameConversation } from './services/ai'
import { completeWithDefault, connectProvider, disconnectProvider } from './services/languageModels'
import {
  cancelGbcJob,
  cancelParse,
  forgetGbcStatus,
  gbcJobSnapshot,
  gbcStatus,
  installGbc,
  installGbcEnv,
  listGbcImages,
  parseRegions,
  runGbc,
  startGbcJob,
} from './services/gbc'
import { nativeImage } from 'electron'
import { createGbcVersion, listGbcBranches, listGbcCommits, listGbcVersions, removeGbcVersion } from './services/gbcGit'
import { closeSshTerminal, inputSshTerminal, listSshTerminals, openSshTerminal } from './services/sshSessions'
import {
  localEngineVersions,
  probeLocalEngine,
  remoteEngineInfo,
  removeLocalEngineVersion,
  selectLocalEngineDirectory,
  selectLocalEngineVersion,
} from './services/engines'
import { detectSystemCuda } from './services/systemCuda'
import { engineReadiness, invalidateEngineReadiness } from './services/engineReadiness'
import { installMossInferCudaLibs } from './services/cudaWheels'
import { saveHfToken } from './services/hfCredentials'
import { saveGithubToken } from './services/githubCredentials'
import { controlRemoteDownload, listRemoteDownloads, refreshRemoteDownloads } from './services/remoteDownloads'
import { deleteRemoteModels, prepareRemoteDefaultModel, prepareRemoteModel, scanRemoteModels } from './services/remoteModels'
import { installRemoteEngine } from './services/remoteEngineInstall'
import { getEnginePlan, installEnginePlan, packagesFromIds, startupEnginePlan } from './services/enginePlan'
import { releaseAfterSettingsChange } from './services/engineInstalls'
import { inspectRemoteResource, removeRemoteResource } from './services/remoteResources'
import { getTrainingHost } from './services/trainingHosts'
import { pushTestNotification } from './services/desktopNotifications'
import { isInside } from './lib/paths'
import { codedError, errorCode } from './lib/codedError'
import { getEngineFeatures } from './services/engineFeatures'
import {
  listImageChannels,
  saveImageChannel,
  removeImageChannel,
  discoverImageModels,
  runDialogImageEdit,
  cancelImageEdit,
} from './services/imageEdit'
import { getMossApiCredentialStatus, saveMossApiCredential } from './services/modelApiCredentials'
import { startMossImageGeneration } from './services/mossImageApi'
import { importImageBytes, importImageFile, pruneProjectMasks, saveMask } from './services/studioAssets'
import { listControlAdapters, removeControlAdapter } from './services/controlAdapters'
import { applyThemeSource, applyUiScale, controlWindow, openWindow } from './windows'
import { getGpuInventory, listDevices, refreshGpuInventory } from './services/devices'
import { getOnboardingStatus } from './services/onboarding'
import { addModelSource, modelSourcesView, refreshModelSources, removeModelSource, restoreModelSources } from './services/modelSources'
import {
  createTrainerVersion,
  installTrainerRuntime,
  listAllTrainerVersions,
  listTrainerVersions,
  removeTrainerVersion,
  trainerDoctor,
  trainerMirrorInfo,
} from './services/trainers'
import { listTrainerBranches, listTrainerCommits } from './services/trainerGit'
import { autoCaption } from './services/training/captions'
import { addToDataset, removeFromDataset, scanDataset, setCaption } from './services/training/dataset'
import { prepareTraining, trainingReadiness } from './services/training/readiness'
import {
  trainerVersionInUse,
  trainingChooseStep,
  trainingCommand,
  trainingCreate,
  trainingDuplicate,
  trainingGet,
  trainingList,
  trainingRemove,
  trainingReveal,
  trainingSamples,
  trainingStart,
  trainingStop,
  trainingUpdate,
} from './services/training/run'
import { assertDatasetEditable, getTrainingProject } from './services/training/store'
import { getBackendInfo } from './services/backend'
import { deleteProject, getProject, listProjects, saveProject } from './services/projects'
import { listLaunchRows, removeLaunchRow, upsertLaunchRow } from './services/launchQueue'
import {
  listManagedHosts,
  listTrainingHosts,
  removeTrainingHost,
  saveTrainingHost,
  testManagedHost,
  testTrainingHost,
  updateTrainingHostPaths,
} from './services/trainingHosts'
import {
  remoteBranches,
  remoteCommits,
  remoteCreateVersion,
  remoteDoctor,
  remoteInstallRuntime,
  remoteRemoveVersion,
  remoteVersion,
  remoteVersions,
} from './services/remoteTrainer'

async function assertTrainerVersionFree(versionId: string): Promise<void> {
  if (await trainerVersionInUse(versionId)) {
    throw codedError('E_TRAINER_IN_USE', '有训练正在用这个训练器版本。等训练结束或停止后再删除。')
  }
}

function toResult<T>(fn: () => Promise<T> | T): Promise<IpcResult<T>> {
  return Promise.resolve()
    .then(fn)
    .then((data) => ({ ok: true as const, data }))
    .catch((error: unknown) => ({
      ok: false as const,
      error: {
        code: error instanceof ZodError ? 'BAD_REQUEST' : (errorCode(error) ?? 'INTERNAL'),
        message:
          error instanceof ZodError ? (error.issues[0]?.message ?? '参数不合法') : error instanceof Error ? error.message : String(error),
      },
    }))
}

function assertTrustedFeedbackSender(event: Electron.IpcMainInvokeEvent): void {
  if (event.senderFrame !== event.sender.mainFrame) {
    throw codedError('E_FORBIDDEN', '仅主窗口可以提交反馈数据')
  }
  const url = event.sender.getURL()
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  const allowed =
    url.startsWith('file://') ||
    (Boolean(devUrl) && url.startsWith(devUrl!)) ||
    url.startsWith('http://127.0.0.1:') ||
    url.startsWith('http://localhost:')
  if (!allowed) {
    throw codedError('E_FORBIDDEN', '未受信任的窗口来源')
  }
}

function handle<T>(channel: string, schema: ZodType | null, fn: (input: any, event: Electron.IpcMainInvokeEvent) => Promise<T> | T): void {
  ipcMain.handle(channel, async (event, payload: unknown) =>
    toResult(async () => {
      const input = schema ? schema.parse(payload ?? {}) : payload
      return await fn(input, event)
    }),
  )
}

/** A channel of the 外部 Agent feature: refused while 设置 › 功能 › 外部 Agent is off. */
const handleExternal: typeof handle = (channel, schema, fn) =>
  handle(channel, schema, (input, event) => {
    assertExternalAgentsOn()
    return fn(input, event)
  })

/** A channel of the Moss Bot feature: refused while 设置 › 功能 › Moss Bot is off. */
const handleMossBot: typeof handle = (channel, schema, fn) =>
  handle(channel, schema, (input, event) => {
    if (getSettings().mossBotEnabled !== true) throw codedError('E_FEATURE_OFF', '请先在设置 › 功能中打开 Moss Bot')
    return fn(input, event)
  })

/** Short-lived main-owned grants for images chosen via native `dialog:pick-images`. */
const PICKED_IMAGE_TTL_MS = 15 * 60_000
const pickedImageGrants = new Map<string, number>()

function grantPickedImages(filePaths: readonly string[]): void {
  const now = Date.now()
  for (const [key, exp] of pickedImageGrants) {
    if (exp <= now) pickedImageGrants.delete(key)
  }
  for (const filePath of filePaths) {
    pickedImageGrants.set(filePath, now + PICKED_IMAGE_TTL_MS)
  }
  while (pickedImageGrants.size > 200) {
    const oldest = pickedImageGrants.keys().next().value
    if (!oldest) break
    pickedImageGrants.delete(oldest)
  }
}

async function assertMossBotImportAllowed(filePath: string): Promise<void> {
  const exp = pickedImageGrants.get(filePath)
  if (exp && exp > Date.now()) return
  // Already inside an authorized local picture root (gallery, project assets, or moss-bot assets).
  await agentPicturePath(filePath, 'moss-bot')
}

/** Tool calls are executed by the renderer (it owns the Studio state); main only relays. */
const pendingToolCalls = new Map<string, { senderId: number; resolve: (result: AiToolResult) => void }>()

function runToolInRenderer(event: Electron.IpcMainInvokeEvent, call: AiToolCall, mode: AgentMode, turnId: string): Promise<AiToolResult> {
  const sender = event.sender
  return new Promise<AiToolResult>((resolve) => {
    const callId = call.id
    const settle = (result: AiToolResult): void => {
      pendingToolCalls.delete(callId)
      resolve(result)
    }
    const timer = setTimeout(() => settle({ ok: false, content: JSON.stringify({ error: 'tool timed out after 60s' }) }), 60_000)
    pendingToolCalls.set(callId, {
      senderId: sender.id,
      resolve: (result) => {
        clearTimeout(timer)
        settle(result)
      },
    })
    if (sender.isDestroyed()) {
      settle({ ok: false, content: JSON.stringify({ error: 'window closed' }) })
      return
    }
    sender.send(Events.aiToolCall, { callId, name: call.name, arguments: call.arguments, mode, turnId } satisfies AiToolCallRequest)
  })
}

function runToolOnWebContents(
  sender: Electron.WebContents,
  call: AiToolCall,
  mode: AgentMode,
  conversationId?: string,
  timeoutMs = 60_000,
  silentMount = false,
): Promise<AiToolResult> {
  return new Promise<AiToolResult>((resolve) => {
    // Always mint a fresh main-owned callId so concurrent workers cannot collide on pendingToolCalls.
    const callId = `rpc-${randomUUID()}`
    const settle = (result: AiToolResult): void => {
      pendingToolCalls.delete(callId)
      resolve(result)
    }
    const timer = setTimeout(
      () => settle({ ok: false, content: JSON.stringify({ error: `tool timed out after ${Math.round(timeoutMs / 1000)}s` }) }),
      timeoutMs,
    )
    pendingToolCalls.set(callId, {
      senderId: sender.id,
      resolve: (result) => {
        clearTimeout(timer)
        settle(result)
      },
    })
    if (sender.isDestroyed()) {
      clearTimeout(timer)
      settle({ ok: false, content: JSON.stringify({ error: 'window closed' }) })
      return
    }
    sender.send(Events.aiToolCall, {
      callId,
      name: call.name,
      arguments: call.arguments,
      mode,
      conversationId,
      external: true,
      ...(silentMount ? { silentMount: true } : {}),
    } satisfies AiToolCallRequest)
  })
}
export async function runToolInStudioWindow(
  call: AiToolCall,
  mode: AgentMode,
  conversationId?: string,
  options?: { silentMount?: boolean },
): Promise<AiToolResult> {
  const win = BrowserWindow.getAllWindows().find((item) => !item.isDestroyed() && !item.webContents.isDestroyed())
  if (!win) {
    return { ok: false, content: JSON.stringify({ error: 'Studio 窗口尚未打开，无法执行画板操作' }) }
  }
  if (win.webContents.isLoading()) {
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(waitTimer)
        win.webContents.off('did-finish-load', done)
        resolve()
      }
      const waitTimer = setTimeout(done, 8_000)
      win.webContents.once('did-finish-load', done)
    })
  }
  if (win.isDestroyed() || win.webContents.isDestroyed()) {
    return { ok: false, content: JSON.stringify({ error: 'Studio 窗口已关闭' }) }
  }
  // Remote generation submission includes SSH checks and worker queueing before it acknowledges the job.
  const timeoutMs = call.name === 'studio.runs.generate' || call.name === 'studio_generate' ? 45_000 : 15_000
  return runToolOnWebContents(win.webContents, call, mode, conversationId, timeoutMs, options?.silentMount === true)
}

function rejectPendingExternalApprovals(filter?: { sessionRef?: string; onlyProjectScoped?: boolean }): void {
  capabilityApprovalQueue.clearMatching((item) => {
    if (item.source !== 'external-agent') return false
    if (filter?.sessionRef && item.sessionRef !== filter.sessionRef) return false
    if (filter?.onlyProjectScoped && item.scope !== 'project') return false
    return true
  })
}

let sharedApplySettingsPatch: ((patch: Partial<Settings>) => Promise<Settings>) | undefined

function mcpStartOptions(settings: Settings) {
  return {
    runInRenderer: runToolInStudioWindow,
    useUnifiedCatalog: settings.unifiedAgentToolsEnabled === true,
    onSessionRevoked: (sessionRef?: string) => rejectPendingExternalApprovals(sessionRef ? { sessionRef } : undefined),
    applySettingsPatch: (patch: Partial<Settings>) =>
      sharedApplySettingsPatch ? sharedApplySettingsPatch(patch) : Promise.resolve(updateSettings(patch)),
  }
}

/**
 * Starts or stops everything behind 设置 › 功能 › 外部 Agent. Off, nothing
 * listens, the discovery file is gone and every Agent child process is ended.
 */
export async function syncExternalAgents(settings: Settings): Promise<void> {
  if (externalAgentsOn(settings)) {
    await startMcpServer(mcpStartOptions(settings))
    // A new app version runs from another folder: clients registered earlier are pointed at it.
    void refreshMcpClientRegistrations().catch((error: unknown) => console.warn('[mcp]', error))
    return
  }
  externalSessionRegistry.clearAll()
  rejectPendingExternalApprovals()
  await Promise.all([stopMcpServer(), stopAgentHub()])
  // One left by a crash would point clients at a dead port and token.
  rmSync(paths.mcpDiscovery(), { force: true })
}

export function registerIpc(): void {
  async function refreshSharedModels(settings: Settings, changed = false): Promise<void> {
    await refreshModelSources(settings, changed)
    invalidateCatalog()
    emit(Events.modelsChanged, { reason: 'shared-sources' })
  }
  /** Rescans the shared folders without making anyone wait; the catalog event tells the windows when it is done. */
  function refreshSharedModelsInBackground(changed = false): void {
    if (!getSettings().modelSources?.length) return
    void refreshSharedModels(getSettings(), changed).catch((error: unknown) => console.warn('[model-sources]', error))
  }
  const startupSettings = getSettings()
  // Only the cached inventory is read before the first catalog; any rescan runs in the background.
  const startupModelSources = startupSettings.modelSources?.length
    ? restoreModelSources(startupSettings)
        .then((stale) => {
          invalidateCatalog()
          if (stale) refreshSharedModelsInBackground()
        })
        .catch((error: unknown) => console.warn('[model-sources]', error))
    : undefined
  // Keeps the engine on the newest release while settings.engineAutoUpdate is on. A new engine checks the shared files again.
  startEngineAutoUpdate(() => {
    refreshSharedModelsInBackground()
    resumeModelImport()
  })
  // Learn which GPUs this computer has (AMD / Intel via the small Vulkan probe) without blocking start-up.
  void startupEnginePlan().catch((error: unknown) => console.warn('[engine-plan]', error instanceof Error ? error.message : error))

  handle(Ipc.appInfo, null, () => {
    const settings = getSettings()
    return {
      name: 'MossStudio',
      version: app.getVersion(),
      electron: process.versions.electron ?? '',
      chrome: process.versions.chrome ?? '',
      node: process.versions.node ?? '',
      platform: process.platform,
      arch: process.arch,
      dataPath: paths.root(),
      enginePath: paths.engineRoot(),
      modelsPath: paths.models(settings.modelsRoot),
      modelDirectories: {
        dit: paths.roleRoot('dit', settings.modelsRoot, settings.modelDirectories),
        textEncoder: paths.roleRoot('text_encoder', settings.modelsRoot, settings.modelDirectories),
        vae: paths.roleRoot('vae', settings.modelsRoot, settings.modelDirectories),
        support: paths.roleRoot('support', settings.modelsRoot, settings.modelDirectories),
        adapters: paths.adapters(settings.modelsRoot, settings.modelDirectories),
      },
      acrylic: false,
      backend: getBackendInfo(),
      memoryTotalBytes: totalmem(),
    }
  })

  handle(Ipc.backendInfo, null, () => getBackendInfo())

  handle(Ipc.imageEditChannelsList, schemas.imageEditChannelsList, listImageChannels)
  handle(Ipc.imageEditChannelsSave, schemas.imageEditChannelsSave, saveImageChannel)
  handle(Ipc.imageEditChannelsRemove, schemas.imageEditChannelsRemove, ({ id }) => removeImageChannel(id))
  handle(Ipc.imageEditDiscoverModels, schemas.imageEditDiscoverModels, discoverImageModels)
  handle(Ipc.imageEditRun, schemas.imageEditRun, runDialogImageEdit)
  handle(Ipc.imageEditCancel, schemas.imageEditCancel, ({ runId }) => cancelImageEdit(runId))
  handle(Ipc.modelApiMossStatus, null, getMossApiCredentialStatus)
  handle(Ipc.modelApiMossKeySave, schemas.modelApiMossKeySave, ({ apiKey }) => saveMossApiCredential(apiKey))
  handle(Ipc.modelApiMossImageGenerate, schemas.modelApiMossImageGenerate, startMossImageGeneration)
  const capabilities = createBuiltinMainDispatcher()
  attachCapabilityApproval(capabilities)
  configureMossBotHost({
    dispatcher: capabilities,
    runInRenderer: (call, mode, conversationId) => runToolInStudioWindow(call, mode, conversationId, { silentMount: true }),
  })

  // 设置 › 功能 › Moss Bot gates every channel of the standalone Moss Bot mode and its scoped approvals.
  handleMossBot(Ipc.mossBotState, null, () => getMossBotState())
  handleMossBot(Ipc.mossBotThreadsList, null, () => listMossBotConversations())
  handleMossBot(Ipc.mossBotThreadCreate, schemas.mossBotThreadCreate, (input) =>
    createMossBotConversation(input?.scope ?? { type: 'global' }),
  )
  handleMossBot(Ipc.mossBotThreadActivate, schemas.mossBotThreadActivate, ({ threadId }) => activateMossBotConversation(threadId))
  handleMossBot(Ipc.mossBotThreadProviderSet, schemas.mossBotThreadProviderSet, ({ threadId, providerId }) =>
    setMossBotConversationProvider(threadId, providerId),
  )
  handleMossBot(Ipc.mossBotAgentModeSet, schemas.mossBotAgentModeSet, ({ mode }) => setMossBotAgentMode(mode))
  handleMossBot(Ipc.mossBotOmpInstall, schemas.mossBotOmpInstall, () => installManagedOmp())
  handleMossBot(Ipc.mossBotSend, schemas.mossBotSend, (input) => sendMossBotMessage(input))
  handleMossBot(Ipc.mossBotStop, schemas.mossBotStop, ({ threadId }) => stopMossBotThread(threadId))
  handleMossBot(Ipc.mossBotReset, null, () => resetMossBotConversation())
  handleMossBot(Ipc.mossBotBoardCreate, schemas.mossBotBoardCreate, ({ title }) => mossBotBoards.create(title))
  handleMossBot(Ipc.mossBotBoardSelect, schemas.mossBotBoardId, ({ boardId, title }) => mossBotBoards.select(boardId, title))
  handleMossBot(Ipc.mossBotBoardDelete, schemas.mossBotBoardId, ({ boardId }) => mossBotBoards.remove(boardId))
  handleMossBot(Ipc.mossBotProjectGet, schemas.mossBotProjectGet, ({ projectId, title }) => getMossBotProject(projectId, title))
  handleMossBot(Ipc.mossBotProjectInit, schemas.mossBotProjectInit, ({ projectId, title, preset, packs }) =>
    initMossBotProject(projectId, { title, preset, packs }),
  )
  handleMossBot(Ipc.mossBotProjectPacksSet, schemas.mossBotProjectPacksSet, ({ projectId, preset, packs, title }) =>
    setMossBotProjectPacks(projectId, { preset, packs, title }),
  )
  handleMossBot(Ipc.mossBotProjectFoldNow, schemas.mossBotProjectFoldNow, ({ projectId }) => foldMossBotProjectNow(projectId))
  handleMossBot(Ipc.mossBotProjectBoardAdd, schemas.mossBotProjectBoardAdd, ({ projectId, title, projectTitle }) =>
    addMossBotProjectBoard(projectId, title, projectTitle),
  )
  handleMossBot(Ipc.mossBotProjectBoardSelect, schemas.mossBotProjectBoardSelect, ({ projectId, boardId }) =>
    selectMossBotProjectBoard(projectId, boardId),
  )
  handleMossBot(Ipc.mossBotCardUpsert, schemas.mossBotCardUpsert, ({ card, boardId }) => mossBotBoards.upsertCard(card, boardId))
  handleMossBot(Ipc.mossBotCardDelete, schemas.mossBotCardDelete, ({ cardId, boardId }) => mossBotBoards.deleteCard(cardId, boardId))
  handleMossBot(Ipc.mossBotLinkToggle, schemas.mossBotLinkToggle, ({ fromId, toId, label, boardId }) =>
    mossBotBoards.toggleLink(fromId, toId, label, boardId),
  )
  handleMossBot(Ipc.mossBotImportImage, schemas.mossBotImportImage, async ({ path }) => {
    await assertMossBotImportAllowed(path)
    return mossBotBoards.importImage(path)
  })
  handleMossBot(Ipc.mossBotTemplateSave, schemas.mossBotTemplateSave, (input) => mossBotTemplates.save(input))
  handleMossBot(Ipc.mossBotTemplateDelete, schemas.mossBotTemplateDelete, ({ id }) => mossBotTemplates.remove(id))
  handleMossBot(Ipc.mossBotTemplateOverrideSave, schemas.mossBotTemplateOverrideSave, ({ id, ...patch }) =>
    mossBotTemplates.saveOverride(id, patch),
  )
  handleMossBot(Ipc.mossBotTemplateOverrideReset, schemas.mossBotTemplateOverrideReset, ({ id }) => mossBotTemplates.resetOverride(id))
  handleMossBot(Ipc.mossBotSkillSave, schemas.mossBotSkillSave, (input) => mossBotSkills.save(input, capabilities))
  handleMossBot(Ipc.mossBotSkillDistill, schemas.mossBotSkillDistill, (input) => mossBotSkills.distill(input, capabilities))
  handleMossBot(Ipc.mossBotSkillToggle, schemas.mossBotSkillToggle, ({ slug, enabled }) =>
    mossBotSkills.toggle(slug, enabled, capabilities),
  )
  handleMossBot(Ipc.mossBotSkillDelete, schemas.mossBotSkillDelete, ({ slug }) => mossBotSkills.remove(slug, capabilities))
  handleMossBot(Ipc.mossBotPermissionSet, schemas.mossBotPermissionSet, ({ mode }) => setMossBotPermissionMode(mode))
  handleMossBot(Ipc.mossBotThinkingSet, schemas.mossBotThinkingSet, ({ level }) => setMossBotThinkingLevel(level))
  handleMossBot(Ipc.mossBotStatsGet, schemas.mossBotStatsGet, (input) => refreshMossBotStats(input?.threadId))
  handleMossBot(Ipc.mossBotCompact, schemas.mossBotCompact, (input) => compactMossBotThread(input?.threadId))
  handleMossBot(Ipc.mossBotSelfEditSet, schemas.mossBotSelfEditSet, ({ enabled }) => setMossBotMaintenanceMode(enabled))
  handleMossBot(Ipc.mossBotMemorySaveProfile, schemas.mossBotMemorySaveProfile, ({ profile }) => mossBotMemory.saveProfile(profile))
  handleMossBot(Ipc.mossBotMemorySaveTopic, schemas.mossBotMemorySaveTopic, (input) => mossBotMemory.saveTopic(input))
  handleMossBot(Ipc.mossBotMemoryForgetTopic, schemas.mossBotMemoryForgetTopic, ({ slug, scope, projectId }) =>
    mossBotMemory.forgetTopic(slug, { scope, projectId }),
  )
  handleMossBot(Ipc.mossBotMemoryLessonAdd, schemas.mossBotMemoryLessonAdd, (input) => mossBotMemory.addLesson(input))
  handleMossBot(Ipc.mossBotMemoryLessonUpdate, schemas.mossBotMemoryLessonUpdate, (input) => mossBotMemory.updateLesson(input))
  handleMossBot(Ipc.mossBotMemoryLessonDelete, schemas.mossBotMemoryLessonDelete, ({ id, scope, projectId }) =>
    mossBotMemory.forgetLesson(id, { scope, projectId }),
  )
  handleMossBot(Ipc.mossBotMemoryProjectGet, schemas.mossBotMemoryProjectGet, ({ projectId }) => mossBotMemory.get(projectId))
  handleMossBot(Ipc.mossBotMemorySummarySave, schemas.mossBotMemorySummarySave, ({ projectId, summary }) =>
    mossBotMemory.saveProjectSummary(projectId, summary),
  )
  handleMossBot(Ipc.mossBotBookmarksGet, null, () => mossBotBookmarks.list())
  handleMossBot(Ipc.mossBotBookmarksSetBuiltins, schemas.mossBotBookmarksSetBuiltins, ({ visibleBuiltins }) =>
    mossBotBookmarks.setVisibleBuiltins(visibleBuiltins),
  )
  handleMossBot(Ipc.mossBotBookmarkUpsert, schemas.mossBotBookmarkUpsert, (input) => mossBotBookmarks.upsert(input, 'user'))
  handleMossBot(Ipc.mossBotBookmarkRemove, schemas.mossBotBookmarkRemove, ({ id }) => mossBotBookmarks.remove(id, 'user'))
  handleMossBot(Ipc.mossBotApprovals, null, () => capabilityApprovalQueue.listPending('moss-bot'))
  handleMossBot(Ipc.mossBotResolveApproval, schemas.mossBotResolveApproval, ({ id, decision }) =>
    capabilityApprovalQueue.resolve(id, decision, ['moss-bot']),
  )
  handleMossBot(Ipc.mossBotEventsSince, schemas.mossBotEventsSince, ({ seq }) => listMossBotEventsSince(seq))

  // 设置 › 功能 › 外部 Agent gates every channel of the MCP server, the 协同 panel and its approvals.
  handleExternal(Ipc.agentHubBackends, null, () => agentHub.backends())
  handleExternal(Ipc.agentHubModels, schemas.agentHubModels, ({ backendId, sessionId }) => agentHub.models(backendId, sessionId))
  handleExternal(Ipc.agentHubSetModel, schemas.agentHubSetModel, (input) => agentHub.setModel(input))
  handleExternal(Ipc.agentHubSessionStats, schemas.agentHubSession, ({ backendId, sessionId }) =>
    agentHub.sessionStats(backendId, sessionId),
  )
  handleExternal(Ipc.agentHubConnect, schemas.agentHubConnect, (input) => agentHub.connect(input))
  handleExternal(Ipc.agentHubDisconnect, schemas.agentHubBackend, ({ backendId }) => agentHub.disconnect(backendId))
  handleExternal(Ipc.agentHubProjects, schemas.agentHubBackend, ({ backendId }) => agentHub.projects(backendId))
  handleExternal(Ipc.agentHubSessions, schemas.agentHubBackend, ({ backendId }) => agentHub.sessions(backendId))
  handleExternal(Ipc.agentHubCreateSession, schemas.agentHubCreateSession, (input) => agentHub.createSession(input))
  handleExternal(Ipc.agentHubMessages, schemas.agentHubSession, ({ backendId, sessionId }) => agentHub.messages(backendId, sessionId))
  handleExternal(Ipc.agentHubSend, schemas.agentHubSend, (input) => agentHub.send(input))
  handleExternal(Ipc.agentHubStop, schemas.agentHubSession, ({ backendId, sessionId }) => agentHub.stop(backendId, sessionId))
  handleExternal(Ipc.agentHubApprovals, null, () => capabilityApprovalQueue.listPending('external-agent'))
  handleExternal(Ipc.agentHubResolveApproval, schemas.agentHubResolveApproval, ({ id, decision }) =>
    capabilityApprovalQueue.resolve(id, decision, ['external-agent']),
  )

  handleExternal(Ipc.capabilitiesList, schemas.capabilitiesList, (input) =>
    capabilities.list(input ? { ...input, enabledPacks: input.enabledPacks as CapabilityId[] | undefined } : undefined),
  )
  handleExternal(Ipc.capabilitiesSkill, schemas.capabilitiesList, (input) =>
    capabilities.skill(input ? { ...input, enabledPacks: input.enabledPacks as CapabilityId[] | undefined } : undefined),
  )
  // The 协同 panel only reads through this (the guide); a change always comes from an Agent over MCP, behind approval.
  handleExternal(Ipc.capabilitiesExecute, schemas.capabilitiesExecute, ({ name, arguments: args }) =>
    capabilities.execute({ name, arguments: args, source: 'ipc', readOnly: true }),
  )
  handleExternal(Ipc.capabilitiesAudit, schemas.capabilitiesAudit, (input) =>
    listCapabilityAudit({ ...(input ?? {}), source: 'external-agent' }),
  )

  handleExternal(Ipc.mcpClientsStatus, schemas.mcpClientsStatus, () => getMcpClientsStatus())
  handleExternal(Ipc.mcpClientInstall, schemas.mcpClientInstall, ({ clientId, resetPolicy }) => installMcpClient(clientId, { resetPolicy }))
  handleExternal(Ipc.mcpClientUninstall, schemas.mcpClientUninstall, ({ clientId }) => uninstallMcpClient(clientId))
  handleExternal(Ipc.mcpInfo, schemas.mcpInfo, (input) => {
    const state = getMcpServerState(input?.includeToken === true)
    return input?.includeToken && state.running ? { ...state, bridge: bridgeLaunch(state) } : state
  })
  handleExternal(Ipc.mcpSetProfile, schemas.mcpSetProfile, async ({ profile, enabledPacks }) => {
    const server = getActiveMcpServer() ?? (await startMcpServer(mcpStartOptions(getSettings())))
    return server.setProfile(profile, enabledPacks as CapabilityId[] | undefined)
  })
  handleExternal(Ipc.externalAgentPolicySet, schemas.externalAgentPolicySet, ({ expectedRevision, patch }) => {
    const result = updateExternalAgentPolicy(patch, { expectedRevision })
    rejectPendingExternalApprovals()
    getActiveMcpServer()?.refreshDiscovery()
    emit(Events.settingsChanged, result.settings)
    return result
  })
  handleExternal(Ipc.externalSessionsList, null, () => externalSessionRegistry.snapshot())
  handleExternal(Ipc.externalSessionBind, schemas.externalSessionBind, ({ sessionRef, projectId, projectName }) => {
    const updated = externalSessionRegistry.bindProject(sessionRef, projectId, projectName)
    rejectPendingExternalApprovals({ sessionRef })
    return updated
  })
  handleExternal(Ipc.externalSessionRevoke, schemas.externalSessionRevoke, ({ id }) => {
    const ok = externalSessionRegistry.revokeSession(id)
    if (ok) rejectPendingExternalApprovals({ sessionRef: id })
    return { ok }
  })
  handle(Ipc.externalActiveProjectSet, schemas.externalActiveProjectSet, ({ projectId, projectName }) => {
    const before = externalSessionRegistry.getProjectEpoch()
    const epoch = externalSessionRegistry.setActiveStudioProject(projectId ? { id: projectId, name: projectName } : null)
    if (epoch !== before && getSettings().externalAgentPolicy?.projectBinding === 'follow') {
      rejectPendingExternalApprovals({ onlyProjectScoped: true })
    }
    return { epoch }
  })
  externalSessionRegistry.onChange((snapshot) => {
    emit(Events.externalSessionsChanged, snapshot)
  })

  const workerProfileFor = async ({ hostId, providerId }: { hostId?: string; providerId?: string }) => {
    const settings = getSettings()
    const host = hostId
      ? getTrainingHost(settings, hostId)
      : listTrainingHosts(settings).find((item) => isWorkerDaemonHost(item) && workerHostProviderId(item) === providerId)
    if (!isWorkerDaemonHost(host)) throw new Error('请选择远端工作节点')
    const profile = await connectWorkerHost(host)
    if (providerId && profile.id !== providerId) throw new Error('所选服务与远端主机不匹配')
    return profile
  }
  handle(Ipc.remoteWorkerLoras, schemas.remoteWorkerLoras, async ({ hostId, providerId, candidates }) => {
    const profile = await workerProfileFor({ hostId, providerId })
    return Promise.all((await listRemoteWorkerLoras(profile, candidates)).items.map((item) => mergeLoraMeta(item)))
  })
  handle(Ipc.remoteWorkerLoraRegister, schemas.remoteWorkerLoraRegister, async ({ hostId, providerId, id, action }) => {
    const result = await changeRemoteWorkerLora(await workerProfileFor({ hostId, providerId }), id, action)
    invalidateCatalog()
    return result
  })
  handle(Ipc.remoteWorkerModels, schemas.remoteWorkerModels, async ({ hostId, providerId, rescan }) => {
    const profile = await workerProfileFor({ hostId, providerId })
    // An older daemon serves only its one profile: the run goes there without a model id.
    if (!workerDaemonSupports(profile.hostId, 'models')) return { models: [], components: [], defaultModelId: null, unsupported: true }
    return listRemoteWorkerModels(profile, Boolean(rescan))
  })
  handle(Ipc.loraProfilesList, schemas.loraProfilesList, () => listLoraProfiles())
  handle(Ipc.loraProfilesSave, schemas.loraProfilesSave, async (input) => {
    const result = await saveLoraProfile(input)
    invalidateCatalog()
    emit(Events.loraProfilesChanged, { loraId: result.loraId })
    return result
  })
  handle(Ipc.loraProfilesInspect, schemas.loraProfilesInspect, async ({ filePath, loraId }) => {
    // A file on a network share is never opened for its trigger words (lib/localPath.ts).
    if (filePath && (isNetworkPath(filePath) || (await pathLinksToNetwork(filePath))))
      throw new Error('不能读取网络位置上的文件，请手动填写触发词')
    const resolved =
      filePath && existsSync(filePath) ? filePath : loraId ? await resolveAdapterFile(getSettings(), loraId).catch(() => null) : null
    if (!resolved || !existsSync(resolved)) {
      throw new Error('本机找不到该 LoRA 的权重文件，请手动填写触发词或确认权重路径')
    }
    return cachedSafetensorsTriggers(resolved)
  })

  handle(Ipc.aiProvidersList, null, () => listProviders())

  handle(Ipc.aiProviderSave, schemas.aiProviderSave, (input) => {
    const saved = connectProvider(input)
    const settings = getSettings()
    if (
      settings.mossBotEnabled &&
      (!settings.mossBotProviderId || settings.mossBotProviderId === saved.id || settings.languageProviderId === saved.id)
    ) {
      void invalidateMossBotSessions().catch((error: unknown) => console.warn('[moss-bot]', error))
    }
    return saved
  })

  handle(Ipc.aiProviderRemove, schemas.projectId, ({ id }) => {
    disconnectProvider(id)
    const settings = getSettings()
    if (
      settings.mossBotEnabled &&
      (!settings.mossBotProviderId || settings.mossBotProviderId === id || settings.languageProviderId === id)
    ) {
      void invalidateMossBotSessions().catch((error: unknown) => console.warn('[moss-bot]', error))
    }
    return true
  })

  handle(Ipc.aiConversations, null, () => listConversations())

  handle(Ipc.aiConversationRemove, schemas.projectId, ({ id }) => {
    removeConversation(id)
    return true
  })

  handle(Ipc.aiConversationRename, schemas.aiConversationTitle, ({ id, title }) => renameConversation(id, title))

  handle(Ipc.aiComplete, schemas.aiComplete, (input) => completeWithDefault(input))

  handle(Ipc.aiToolResult, schemas.aiToolResult, ({ callId, result }, event) => {
    const pending = pendingToolCalls.get(callId)
    const senderId = event?.sender?.id
    if (pending && pending.senderId === senderId) pending.resolve(result)
    return true
  })

  handle(Ipc.aiCardAnswer, schemas.aiCardAnswer, ({ conversationId, messageId, answer }) =>
    answerAgentCard(conversationId, messageId, answer),
  )

  handle(Ipc.aiChat, schemas.aiChat, (input, event) => {
    const agentReportOn = getSettings().agentProblemReportEnabled === true
    return chat(input, {
      emit: (payload) => {
        if (!event.sender.isDestroyed()) event.sender.send(Events.aiStream, payload)
      },
      runTool: async (call, mode, turnId) => {
        if (call.name === 'studio_report_problem') {
          let rawArgs: unknown = {}
          try {
            rawArgs = call.arguments.trim() ? JSON.parse(call.arguments) : {}
          } catch {
            return { ok: false, content: JSON.stringify({ error: '参数不是有效的 JSON' }) }
          }
          const parsed = TOOL_SCHEMAS.studio_report_problem.safeParse(rawArgs)
          if (!parsed.success) {
            return { ok: false, content: JSON.stringify({ error: parsed.error.issues[0]?.message ?? '参数不合法' }) }
          }
          const result = await reportAgentProblem({ source: 'assistant', ...parsed.data })
          if (!result.ok) return { ok: false, content: JSON.stringify({ error: result.error ?? '未能汇报问题' }) }
          return {
            ok: true,
            content: JSON.stringify({ reported: true, receiptId: result.id ?? null, deduplicated: result.deduplicated === true }),
          }
        }
        return runToolInRenderer(event, call, mode, turnId)
      },
      tools: toolDefinitions(resolveToolset({ page: 'studio', agentProblemReport: agentReportOn })),
      agentProblemReportEnabled: agentReportOn,
    })
  })

  handle(Ipc.gbcStatus, schemas.gbcStatusQuery, ({ versionId, fresh }) => gbcStatus(versionId, fresh))

  handle(Ipc.gbcDoctor, schemas.gbcStatusQuery, ({ versionId }) => gbcStatus(versionId, true))

  handle(Ipc.gbcSetup, null, () => installGbc())

  handle(Ipc.gbcParse, schemas.gbcParse, ({ runId, path }) => parseRegions(runId, path))

  handle(Ipc.gbcCancel, schemas.gbcCancel, ({ runId }) => {
    cancelParse(runId)
    return true
  })

  handle(Ipc.gbcInstallEnv, schemas.gbcInstallEnv, ({ versionId }) => installGbcEnv(versionId))

  handle(Ipc.gbcListImages, schemas.gbcListImages, ({ folder }) => listGbcImages(folder))

  handle(Ipc.gbcThumbnails, schemas.gbcThumbnails, ({ paths, width }) => {
    return paths.map((path: string) => {
      try {
        const image = nativeImage.createFromPath(path)
        if (image.isEmpty()) return { path, dataUrl: '' }
        const size = image.getSize()
        const scale = Math.min(1, width / size.width)
        const resized = scale < 1 ? image.resize({ width: Math.max(1, Math.round(size.width * scale)), quality: 'good' }) : image
        return { path, dataUrl: resized.toDataURL() }
      } catch {
        return { path, dataUrl: '' }
      }
    })
  })

  handle(Ipc.gbcRun, schemas.gbcRun, (input) => runGbc(input))

  handle(Ipc.gbcJobStart, schemas.gbcJobStart, (input) =>
    startGbcJob({
      ...input,
      versionId: input.versionId ?? undefined,
    }),
  )

  handle(Ipc.gbcJobSnapshot, schemas.gbcJobQuery, ({ jobId }) => gbcJobSnapshot(jobId))

  handle(Ipc.gbcJobCancel, schemas.gbcJobQuery, ({ jobId }) => {
    cancelGbcJob(jobId)
    return { canceled: true }
  })

  handle(Ipc.gbcBranches, null, () => listGbcBranches(getSettings()))

  handle(Ipc.gbcCommits, schemas.gbcCommits, ({ branch, limit }) => listGbcCommits(getSettings(), branch, limit))

  handle(Ipc.gbcVersions, null, () => listGbcVersions(getSettings()))

  handle(Ipc.gbcVersionCreate, schemas.gbcVersionCreate, ({ branch, commit, name }) =>
    createGbcVersion(getSettings(), branch, commit, name),
  )

  handle(Ipc.gbcVersionRemove, schemas.gbcVersionRemove, async ({ id }) => {
    await removeGbcVersion(getSettings(), id)
    if (getSettings().gbcVersionId === id) emit(Events.settingsChanged, updateSettings({ gbcVersionId: null }))
    forgetGbcStatus()
    return true
  })

  handle(Ipc.webAccessInfo, null, () => getWebAccessInfo())

  handle(Ipc.webAccessRestart, null, async () => {
    stopBackend()
    await startBackend()
    return getWebAccessInfo()
  })

  handle(Ipc.windowOpen, schemas.windowOpen, ({ kind, route }) => {
    // 训练 lives in the main window now; an old intent for the trainer window lands there.
    if (kind === 'trainer') openWindow('studio', '/training')
    else openWindow('studio', route)
    return true
  })

  handle(Ipc.windowControl, schemas.windowControl, ({ action }, event) =>
    controlWindow(BrowserWindow.fromWebContents(event.sender), action),
  )

  handle(Ipc.copyText, schemas.copyText, async ({ text }) => {
    await clipboard.writeText(text)
    return true
  })

  handle(Ipc.devicesList, null, () => listDevices(getSettings()))
  handle(Ipc.gpuInventory, null, () => getGpuInventory())
  handle(Ipc.gpuInventoryRefresh, null, () => refreshGpuInventory())

  handle(Ipc.hostsList, null, () => listManagedHosts(getSettings()))

  handle(Ipc.hostsSave, schemas.hostSave, async (input) => {
    if (input.remoteBackend === 'worker-daemon' && !workerHostsOn(getSettings()))
      throw codedError('E_FEATURE_OFF', 'Worker 远程主机还没有打开，请先在 设置 › 功能 里打开')
    if (input.id) await disconnectWorkerHost(input.id)
    invalidateCatalog()
    const saved = saveTrainingHost(input)
    const managed = listManagedHosts(getSettings()).find((host) => host.id === saved.id) ?? saved
    emit(Events.hostsChanged, { id: saved.id })
    return managed
  })

  handle(Ipc.hostsRemove, schemas.hostId, async ({ id }) => {
    await disconnectWorkerHost(id)
    invalidateCatalog()
    removeTrainingHost(id)
    emit(Events.hostsChanged, { id })
    return true
  })

  handle(Ipc.remoteResourceInspect, schemas.remoteResourceInspect, async ({ hostId, kind, path }) => {
    const host = getTrainingHost(getSettings(), hostId)
    if (!host) throw new Error('主机不存在')
    return inspectRemoteResource(host, kind, path)
  })

  handle(Ipc.remoteResourceRemove, schemas.remoteResourceRemove, async ({ hostId, path }) => {
    const host = getTrainingHost(getSettings(), hostId)
    if (!host) throw new Error('主机不存在')
    await removeRemoteResource(host, path)
    emit(Events.hostsChanged, { id: hostId })
    return true
  })

  handle(Ipc.hostsUpdatePaths, schemas.hostUpdatePaths, ({ id, ...patch }) => {
    updateTrainingHostPaths(id, patch)
    emit(Events.hostsChanged, { id })
    return listManagedHosts(getSettings()).find((host) => host.id === id) ?? null
  })

  handle(Ipc.hostsTest, schemas.hostId, async ({ id }) => {
    const host = await testManagedHost(getSettings(), id)
    if (isWorkerDaemonHost(host)) invalidateCatalog()
    emit(Events.hostsChanged, { id })
    return host
  })

  handle(Ipc.launchQueueList, null, () => listLaunchRows())

  handle(Ipc.launchQueueUpsert, schemas.launchRow, (row) => upsertLaunchRow(row))

  handle(Ipc.launchQueueRemove, schemas.launchRowId, ({ id }) => {
    removeLaunchRow(id)
    return true
  })

  handle(Ipc.onboardingStatus, schemas.onboardingStatus, (input) => getOnboardingStatus(getSettings(), input?.hostId))
  handle(Ipc.pythonInstall, null, () => installManagedPython())
  handle(Ipc.pythonInstallState, null, () => getPythonInstallState())

  handle(Ipc.trainerMirror, null, () => trainerMirrorInfo(getSettings()))

  handle(Ipc.trainerHosts, null, () => listTrainingHosts(getSettings()))

  handle(Ipc.trainerHostSave, schemas.trainerHostSave, (input) => saveTrainingHost(input))

  handle(Ipc.trainerHostRemove, schemas.trainerHostRemove, ({ id }) => {
    removeTrainingHost(id)
    return true
  })

  handle(Ipc.trainerHostTest, schemas.trainerHostTest, ({ id }) => testTrainingHost(getSettings(), id))

  handle(Ipc.trainerRemoteBranches, schemas.trainerRemoteHost, ({ hostId }) => remoteBranches(getSettings(), hostId))

  handle(Ipc.trainerRemoteCommits, schemas.trainerRemoteCommits, ({ hostId, branch, limit }) =>
    remoteCommits(getSettings(), hostId, branch, limit),
  )

  handle(Ipc.trainerRemoteVersions, schemas.trainerRemoteHost, ({ hostId }) => remoteVersions(getSettings(), hostId))

  handle(Ipc.trainerRemoteCreate, schemas.trainerRemoteCreate, ({ hostId, ...input }) => remoteCreateVersion(getSettings(), hostId, input))

  handle(Ipc.trainerRemoteInstall, schemas.trainerRemoteVersion, ({ hostId, versionId }) =>
    remoteInstallRuntime(getSettings(), remoteVersion(getSettings(), hostId, versionId)),
  )

  handle(Ipc.trainerRemoteDoctor, schemas.trainerRemoteVersion, ({ hostId, versionId }) =>
    remoteDoctor(getSettings(), remoteVersion(getSettings(), hostId, versionId)),
  )

  handle(Ipc.trainerRemoteRemove, schemas.trainerRemoteVersion, async ({ hostId, versionId }) => {
    await assertTrainerVersionFree(versionId)
    await remoteRemoveVersion(getSettings(), remoteVersion(getSettings(), hostId, versionId))
    return true
  })

  handle(Ipc.trainerBranches, null, () => listTrainerBranches(getSettings()))

  handle(Ipc.trainerCommits, schemas.trainerCommits, ({ branch, limit }) => listTrainerCommits(getSettings(), branch, limit))

  handle(Ipc.trainerVersions, null, () => listTrainerVersions(getSettings()))

  handle(Ipc.trainerAllVersions, null, () => listAllTrainerVersions(getSettings()))

  handle(Ipc.trainerCreate, schemas.trainerCreate, (input) => createTrainerVersion(getSettings(), input))

  handle(Ipc.trainerRemove, schemas.trainerId, async ({ id }) => {
    await assertTrainerVersionFree(id)
    await removeTrainerVersion(getSettings(), id)
    return true
  })

  handle(Ipc.trainerInstall, schemas.trainerId, async ({ id }) => {
    // Installing may replace (and delete) the environment a running training is using.
    await assertTrainerVersionFree(id)
    return installTrainerRuntime(getSettings(), id)
  })

  handle(Ipc.trainerDoctor, schemas.trainerId, ({ id }) => trainerDoctor(getSettings(), id))

  handle(Ipc.trainingReadiness, trainingSchemas.readiness, ({ hostId }) => trainingReadiness(hostId))

  handle(Ipc.trainingPrepare, trainingSchemas.prepare, ({ hostId }) => prepareTraining(hostId))

  handle(Ipc.trainingList, null, () => trainingList())

  handle(Ipc.trainingCreate, trainingSchemas.create, ({ kind, hostId }) => trainingCreate(kind, hostId))

  handle(Ipc.trainingGet, trainingSchemas.id, ({ id }) => trainingGet(id))

  handle(Ipc.trainingUpdate, trainingSchemas.update, ({ id, patch }) => trainingUpdate(id, patch))

  handle(Ipc.trainingRemove, trainingSchemas.id, async ({ id }) => {
    await trainingRemove(id)
    return true
  })

  handle(Ipc.trainingDuplicate, trainingSchemas.id, ({ id }) => trainingDuplicate(id))

  handle(Ipc.trainingDataset, trainingSchemas.id, async ({ id }) => {
    await getTrainingProject(id)
    return scanDataset(id)
  })

  handle(Ipc.trainingDatasetAdd, trainingSchemas.datasetAdd, async ({ id, paths: sources }) => {
    await assertDatasetEditable(id)
    return addToDataset(id, sources)
  })

  handle(Ipc.trainingDatasetRemove, trainingSchemas.datasetRemove, async ({ id, names }) => {
    await assertDatasetEditable(id)
    return removeFromDataset(id, names)
  })

  handle(Ipc.trainingCaptionSet, trainingSchemas.captionSet, async ({ id, name, caption }) => {
    await assertDatasetEditable(id)
    return setCaption(id, name, caption)
  })

  handle(Ipc.trainingCaptionAuto, trainingSchemas.captionAuto, async ({ id, names }) => {
    await assertDatasetEditable(id)
    return autoCaption(id, names)
  })

  handle(Ipc.trainingCommand, trainingSchemas.id, ({ id }) => trainingCommand(id))

  handle(Ipc.trainingStart, trainingSchemas.id, ({ id }) => trainingStart(id))

  handle(Ipc.trainingStop, trainingSchemas.id, ({ id }) => trainingStop(id))

  handle(Ipc.trainingSamples, trainingSchemas.id, ({ id }) => trainingSamples(id))

  handle(Ipc.trainingChooseStep, trainingSchemas.chooseStep, ({ id, step }) => trainingChooseStep(id, step))

  handle(Ipc.trainingReveal, trainingSchemas.id, async ({ id }) => {
    await trainingReveal(id)
    return true
  })

  handle(Ipc.settingsGet, null, () => getSettings())

  const applyValidatedSettings = async (patch: Partial<Settings> & { hfToken?: string | null; githubToken?: string | null }) => {
    const before = getSettings()
    const { hfToken, githubToken, ...settingsPatch } = patch
    if (hfToken !== undefined) saveHfToken('local', hfToken)
    if (githubToken !== undefined) {
      saveGithubToken(githubToken)
      clearLegacyGithubToken()
    }
    const settings = updateSettings(settingsPatch)
    syncFeedbackSettings(settings)
    if (before.agentProblemReportEnabled !== settings.agentProblemReportEnabled) {
      const mcp = getActiveMcpServer()
      if (mcp) {
        const state = mcp.getState(false)
        mcp.setProfile(state.profile, state.enabledPacks)
      }
    }
    // A GPU switched to another engine frees its old moss-server's memory now, not at its next job.
    releaseAfterSettingsChange(before, settings)
    if (before.theme !== settings.theme) applyThemeSource(settings.theme)
    if (before.uiScale !== settings.uiScale) applyUiScale(settings.uiScale)
    if (!before.engineAutoUpdate && settings.engineAutoUpdate) clearEngineAutoUpdateHold()
    invalidateEngineReadiness()
    ensureDirs(settings.modelsRoot, settings.modelDirectories)
    if (before.lanWebEnabled !== settings.lanWebEnabled || before.lanWebPort !== settings.lanWebPort) {
      stopBackend()
      await startBackend()
    }
    if (before.mossBotEnabled && !settings.mossBotEnabled) {
      const { stopDelegations } = await import('./mossBot/protocolDelegate')
      await stopDelegations()
    }
    if (externalAgentsOn(before) !== externalAgentsOn(settings)) {
      await syncExternalAgents(settings).catch((error: unknown) => console.warn('[mcp]', error))
    } else if (before.unifiedAgentToolsEnabled !== settings.unifiedAgentToolsEnabled && externalAgentsOn(settings)) {
      externalSessionRegistry.clearAll()
      rejectPendingExternalApprovals()
      await stopMcpServer().catch(() => undefined)
      await startMcpServer(mcpStartOptions(settings)).catch((error: unknown) => console.warn('[mcp]', error))
    } else if (before.mossBotEnabled !== settings.mossBotEnabled) {
      getActiveMcpServer()?.refreshDiscovery()
    }
    if (before.mossBotEnabled && !settings.mossBotEnabled) {
      await stopMossBot().catch((error: unknown) => console.warn('[moss-bot]', error))
    } else if (
      settings.mossBotEnabled &&
      (before.mossBotProviderId !== settings.mossBotProviderId ||
        before.languageProviderId !== settings.languageProviderId ||
        before.mossBotOmpPath !== settings.mossBotOmpPath ||
        before.unifiedAgentToolsEnabled !== settings.unifiedAgentToolsEnabled ||
        before.externalImageEditEnabled !== settings.externalImageEditEnabled ||
        before.gbcEnabled !== settings.gbcEnabled ||
        before.trainingEnabled !== settings.trainingEnabled ||
        before.remoteHostsEnabled !== settings.remoteHostsEnabled ||
        before.workerHostsEnabled !== settings.workerHostsEnabled)
    ) {
      await invalidateMossBotSessions().catch((error: unknown) => console.warn('[moss-bot]', error))
    }
    if (workerHostsOn(before) && !workerHostsOn(settings)) {
      await stopAllWorkerHostTunnels()
      invalidateCatalog()
    }
    const modelDirsChanged =
      before.modelsRoot !== settings.modelsRoot || JSON.stringify(before.modelDirectories) !== JSON.stringify(settings.modelDirectories)
    emit(Events.settingsChanged, settings)
    if (modelDirsChanged) {
      emit(Events.modelsChanged, { reason: 'settings' })
      // Download folders inside a shared tree are left out of its scan, so the split is redone.
      refreshSharedModelsInBackground(true)
    }
    return settings
  }
  sharedApplySettingsPatch = (patch) => applyValidatedSettings(patch)

  handle(Ipc.settingsUpdate, schemas.settingsUpdate, (patch) => applyValidatedSettings(patch))

  handle(Ipc.envScan, null, () => scanEnvironment(getSettings(), (event) => emit(Events.envProgress, event)))

  handle(Ipc.updateState, null, () => updaterApi.state())
  handle(Ipc.updateCheck, null, () => updaterApi.check())
  handle(Ipc.updateDownload, null, () => updaterApi.download())
  handle(Ipc.updateCancel, null, () => updaterApi.cancel())
  handle(Ipc.updateRestart, null, () => updaterApi.restart())
  handle(Ipc.updateRestartWhenIdle, schemas.updateToggle, ({ enabled }) => updaterApi.restartWhenIdle(enabled))
  handle(Ipc.updateRollback, null, () => updaterApi.rollback())
  handle(Ipc.updateSetChannel, schemas.updateSetChannel, ({ channel }) => updaterApi.setChannel(channel))
  handle(Ipc.updateSetAutoDownload, schemas.updateToggle, ({ enabled }) => updaterApi.setAutoDownload(enabled))
  handle(Ipc.updateUnskip, null, () => updaterApi.unskip())
  handle(Ipc.updateRetryFailed, null, () => updaterApi.retryFailed())
  handle(Ipc.updateDismissFailed, null, () => updaterApi.dismissFailed())

  handle(Ipc.mossInferDownload, schemas.mossInferDownload, async ({ channel, packages, cudaWheels, releaseTag, all }) => {
    // Without packages: whatever the plan says this computer is missing (one package per kind of GPU).
    const state = await installEnginePlan({ channel, releaseTag, cudaWheels, packages: packagesFromIds(packages), all })
    // Choosing an older release by hand pins it, so auto-update does not undo the rollback.
    if (state.phase === 'done' && channel === 'stable') await recordManualEngineInstall(releaseTag)
    if (state.phase === 'done') {
      refreshSharedModelsInBackground()
      resumeModelImport()
    }
    return state
  })

  handle(Ipc.engineStatus, null, () => engineReadiness())

  handle(Ipc.enginePlan, schemas.enginePlan, (options) => getEnginePlan(options ?? {}))

  handle(Ipc.engineVersions, null, () => localEngineVersions())

  handle(Ipc.engineVersionSelect, schemas.engineVersionId, async ({ id }) => {
    const result = await selectLocalEngineVersion(id)
    invalidateEngineReadiness()
    return result
  })

  handle(Ipc.engineVersionRemove, schemas.engineVersionId, ({ id }) => removeLocalEngineVersion(id))

  handle(Ipc.engineSelectDirectory, schemas.engineSelectDirectory, ({ path }) => selectLocalEngineDirectory(path))

  handle(Ipc.engineProbe, null, () => probeLocalEngine())

  handle(Ipc.engineFeatures, schemas.engineFeatures, (target) => getEngineFeatures(target))

  handle(Ipc.studioImportImage, schemas.studioImportImage, ({ projectId, path, bytes }) =>
    bytes ? importImageBytes(projectId, bytes) : importImageFile(projectId, path!),
  )

  handle(Ipc.studioSaveMask, schemas.studioSaveMask, ({ projectId, canvasId, png, replaces }) =>
    saveMask(projectId, canvasId, png, { replaces, inUse: activeJobInputPaths() }),
  )

  handle(Ipc.controlAdaptersList, null, () => listControlAdapters())

  handle(Ipc.controlAdaptersRemove, schemas.controlAdapterRemove, (input) => removeControlAdapter(input))

  handle(Ipc.engineRemoteStatus, schemas.engineRemoteStatus, ({ hostId, refreshCuda }) => remoteEngineInfo(hostId, refreshCuda))

  handle(Ipc.engineSystemCuda, schemas.engineSystemCuda, () => detectSystemCuda())

  handle(Ipc.sshTerminalOpen, schemas.sshTerminalOpen, ({ hostId }) => openSshTerminal(hostId))

  handle(Ipc.sshTerminalList, null, () => listSshTerminals())

  handle(Ipc.sshTerminalInput, schemas.sshTerminalInput, ({ id, data }) => {
    inputSshTerminal(id, data)
    return true
  })

  handle(Ipc.sshTerminalClose, schemas.sshTerminalClose, ({ id }) => {
    closeSshTerminal(id)
    return true
  })

  handle(Ipc.mossInferCudaLibs, schemas.mossInferCudaLibs, () => installMossInferCudaLibs())

  handle(Ipc.engineInstallRemote, schemas.engineInstallRemote, async ({ hostId, ...options }) => {
    const host = getTrainingHost(getSettings(), hostId)
    if (!host) throw new Error('主机不存在')
    return installRemoteEngine(
      host,
      (phase, message, percent, transfer) => emit(Events.engineRemoteProgress, { hostId, phase, message, percent, ...transfer }),
      options,
    )
  })

  handle(Ipc.enginePrepareRemoteModel, schemas.enginePrepareRemoteModel, async ({ hostId, repo }) => {
    const host = getTrainingHost(getSettings(), hostId)
    if (!host) throw new Error('主机不存在')
    const result = await prepareRemoteDefaultModel(host, repo)
    emit(Events.hostsChanged, { id: hostId })
    return result
  })

  handle(Ipc.mossInferDownloadState, null, () => getMossInferDownloadState())

  handle(Ipc.mossInferReleases, null, () => listMossInferReleases())

  handle(Ipc.mossInferDownloadCancel, null, () => cancelMossInferDownload())

  handle(Ipc.notificationTest, null, () => pushTestNotification())

  handle(Ipc.announcementsDismiss, schemas.announcementsDismiss, ({ id }) => {
    updaterApi.dismissAnnouncement(id)
    return true
  })

  handle(Ipc.projectsList, null, () => listProjects())

  handle(Ipc.projectGet, schemas.projectId, ({ id }) => getProject(id))

  handle(Ipc.projectSave, schemas.projectSave, ({ keepMasks, ...input }) => {
    const saved = saveProject(input)
    // Masks painted over or cleared are no longer referenced: drop them (never one a job still reads,
    // nor one the Studio's undo can still bring back).
    void pruneProjectMasks(saved, activeJobInputPaths(), keepMasks).catch(() => undefined)
    return saved
  })

  handle(Ipc.projectDelete, schemas.projectId, ({ id }) => {
    deleteProject(id)
    return true
  })

  handle(Ipc.mangaList, null, () => listSeries())

  handle(Ipc.mangaGet, schemas.mangaId, ({ id }) => getSeries(id))

  handle(Ipc.mangaSave, schemas.mangaSave, (input) => saveSeries(input))

  handle(Ipc.mangaDelete, schemas.mangaId, ({ id }) => {
    deleteSeries(id)
    return true
  })

  handle(Ipc.mangaExport, schemas.mangaExport, async (input, event) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options: Electron.OpenDialogOptions = { title: '导出到哪个文件夹', properties: ['openDirectory', 'createDirectory'] }
    const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return null
    return writeChapterPages(result.filePaths[0], input)
  })

  handle(Ipc.modelsCatalog, null, async () => {
    await startupModelSources
    return getCatalog(getSettings(), true)
  })
  handle(Ipc.modelSourcesList, null, async () => {
    await startupModelSources
    return modelSourcesView(getSettings())
  })
  handle(Ipc.modelSourcesRefresh, null, async () => {
    await startupModelSources
    await refreshSharedModels(getSettings())
    return modelSourcesView(getSettings(), 'scan')
  })
  handle(Ipc.modelSourcesAdd, schemas.modelSourcesAdd, async ({ path, kind, id }) => {
    await startupModelSources
    const picked = !path
    if (!path) {
      const result = await dialog.showOpenDialog({
        title: kind === 'custom' ? '选择自定义模型目录' : '选择安装目录或模型目录',
        properties: ['openDirectory'],
      })
      if (result.canceled || !result.filePaths[0]) return modelSourcesView(getSettings())
      path = result.filePaths[0]
    }
    const settings = await addModelSource(path, kind, id, { picked })
    emit(Events.settingsChanged, settings)
    await refreshSharedModels(settings, true)
    return modelSourcesView(getSettings())
  })
  handle(Ipc.modelSourcesRemove, schemas.modelSourcesRemove, async ({ id }) => {
    await startupModelSources
    const settings = removeModelSource(id)
    emit(Events.settingsChanged, settings)
    await refreshSharedModels(settings, true)
    return modelSourcesView(getSettings())
  })

  handle(Ipc.modelsRemoteInventory, schemas.modelsRemoteInventory, async ({ hostId, modelsRoot }) => {
    const host = getTrainingHost(getSettings(), hostId)
    if (!host) throw new Error('主机不存在')
    return scanRemoteModels(host, await getCatalog(getSettings(), true), modelsRoot)
  })

  handle(Ipc.modelsRemoteDownload, schemas.modelsRemoteDownload, async ({ hostId, modelId }) => {
    const host = getTrainingHost(getSettings(), hostId)
    if (!host) throw new Error('主机不存在')
    const catalog = await getCatalog(getSettings(), true)
    const model = catalog.models.find((entry) => entry.id === modelId) ?? catalog.adapters.find((entry) => entry.id === modelId)
    if (!model) throw new Error('模型不存在')
    const result = await prepareRemoteModel(host, model)
    emit(Events.hostsChanged, { id: hostId })
    return result
  })

  handle(Ipc.modelsRemoteDelete, schemas.modelsRemoteDelete, async ({ hostId, ids }) => {
    const host = getTrainingHost(getSettings(), hostId)
    if (!host) throw new Error('主机不存在')
    const result = await deleteRemoteModels(host, await getCatalog(getSettings(), true), ids)
    emit(Events.hostsChanged, { id: hostId })
    return result
  })

  // 导入模型: the folder of another app's install becomes a shared source, scanned right away.
  const importHooks = {
    onSourceAdded: async (settings: Settings) => {
      emit(Events.settingsChanged, settings)
      await refreshSharedModels(settings, true)
    },
  }
  handle(Ipc.modelsImport, schemas.modelsImport, async ({ paths: dropped }) => {
    await startupModelSources
    return startModelImport(dropped, { hooks: importHooks })
  })
  handle(Ipc.modelsImportPick, schemas.modelsImportPick, async ({ kind }, event) => {
    await startupModelSources
    const options: Electron.OpenDialogOptions =
      kind === 'files'
        ? {
            title: '选择模型文件',
            properties: ['openFile', 'multiSelections'],
            filters: [{ name: '模型文件', extensions: ['safetensors', 'sft', 'gguf', 'ckpt', 'pt', 'pth', 'bin'] }],
          }
        : { title: '选择模型文件夹', properties: ['openDirectory'] }
    const result = await showOpenDialogFor(event.sender, options)
    if (result.canceled || !result.filePaths.length) return null
    // Chosen in the dialog: only such a place may be on the network.
    return startModelImport(result.filePaths, { picked: true, hooks: importHooks })
  })
  handle(Ipc.modelsImportState, null, () => modelImportState())
  handle(Ipc.modelsRelocate, schemas.modelsRelocate, ({ bundleId }, event) =>
    relocateBundle(bundleId, async (title, near) => {
      const result = await showOpenDialogFor(event.sender, {
        title,
        ...(near ? { defaultPath: near } : {}),
        properties: ['openFile'],
        filters: [{ name: '模型文件', extensions: ['safetensors', 'sft', 'gguf'] }],
      })
      return result.canceled ? null : (result.filePaths[0] ?? null)
    }),
  )
  handle(Ipc.modelsForget, schemas.modelsForget, ({ bundleId }) => forgetBundle(bundleId))

  // Read-only discovery for a folder the user already has (e.g. a ComfyUI models
  // tree). Never writes into it; registration is a separate explicit call.
  handle(Ipc.modelsScan, schemas.modelsScan, async ({ directory }) => {
    let root = directory?.trim() ?? ''
    if (!root) {
      const picked = await dialog.showOpenDialog({
        title: '选择已有模型目录',
        buttonLabel: '扫描',
        properties: ['openDirectory'],
      })
      if (picked.canceled || !picked.filePaths[0]) return { canceled: true }
      root = picked.filePaths[0]
    }
    return { canceled: false, ...(await scanModels(root)) }
  })

  handle(Ipc.modelsRegisterScan, schemas.modelsRegisterScan, async ({ items }) => {
    const result = await registerScannedModels(getSettings(), items)
    emit(Events.modelsChanged, { reason: 'register', ...result })
    return result
  })

  handle(Ipc.modelsSaveCombination, schemas.modelsSaveCombination, async (input) => {
    const catalog = await getCatalog(getSettings(), true)
    for (const [key, role] of [
      ['dit', 'dit'],
      ['textEncoder', 'text_encoder'],
      ['vae', 'vae'],
    ] as const) {
      const model = catalog.models.find((entry) => entry.id === input.components[key])
      if (!model || model.role !== role) throw new Error('组合里的部件不对，请重新选择')
    }
    const combination = saveCombination(input)
    invalidateCatalog()
    emit(Events.modelsChanged, { reason: 'combination', id: combination.id })
    return combination
  })

  handle(Ipc.modelsDeleteCombination, schemas.modelsDeleteCombination, async ({ id }) => {
    if (!listCombinations().some((entry) => entry.id === id)) throw new Error('这个组合已经不在了')
    deleteCombination(id)
    invalidateCatalog()
    emit(Events.modelsChanged, { reason: 'combination', id })
    return { ok: true }
  })

  handle(Ipc.modelsSpace, schemas.modelsSpace, ({ modelIds }) => modelSpace(getSettings(), modelIds))

  handle(Ipc.modelsCleanupEmpty, null, async () => {
    const removed = await cleanupEmptyModelDirs(getSettings())
    emit(Events.modelsChanged, { reason: 'cleanup', removed: removed.length })
    return { removed }
  })

  handle(Ipc.modelsInstalled, null, async () => {
    const catalog = await getCatalog(getSettings())
    return catalog.models.filter((model) => model.installed)
  })

  handle(Ipc.modelBundleInstall, schemas.modelBundle, ({ id }) => installBundle(id, getSettings()))

  handle(Ipc.modelDownload, schemas.download, ({ kind, id }) => startDownload(kind, id, getSettings()))

  handle(Ipc.modelPause, schemas.modelPause, ({ taskId }) => {
    pauseDownload(taskId)
    return true
  })

  handle(Ipc.modelCancel, schemas.modelPause, async ({ taskId }) => {
    await cancelDownload(taskId)
    return true
  })

  handle(Ipc.modelDelete, schemas.downloadDelete, async ({ kind, id }) => {
    await deleteModel(kind, id, getSettings())
    return true
  })

  handle(Ipc.downloadsList, null, () => [...listDownloads(), ...listRemoteDownloads()])

  handle(Ipc.remoteDownloadsRefresh, schemas.remoteDownloadsRefresh, ({ hostId }) => refreshRemoteDownloads(hostId))
  handle(Ipc.remoteDownloadControl, schemas.remoteDownloadControl, ({ hostId, taskId, operation }) =>
    controlRemoteDownload(hostId, taskId, operation),
  )

  handle(Ipc.jobCancel, schemas.jobId, ({ id }) => cancelJob(id))

  handle(Ipc.jobList, null, () => listJobs())

  handle(Ipc.jobGet, schemas.jobId, ({ id }) => getJob(id))

  handle(Ipc.jobLogs, schemas.jobId, ({ id }) => getJobLogs(id))

  handle(Ipc.jobInput, schemas.jobInput, ({ id, text }) => {
    inputJob(id, text)
    return true
  })

  handle(Ipc.jobOpenLog, schemas.jobId, async ({ id }) => {
    const job = await getJob(id)
    if (job?.logPath) await revealInFileManager(job.logPath)
    return true
  })

  handle(Ipc.diagnosticsList, null, () => listDiagnostics())

  handle(Ipc.diagnosticsDismiss, schemas.diagnosticsDismiss, ({ id }) => {
    dismissDiagnostic(id)
    return true
  })

  handle(Ipc.diagnosticsClear, null, () => {
    clearDiagnostics()
    return true
  })

  handle(Ipc.feedbackStatus, null, (_input, event) => {
    assertTrustedFeedbackSender(event)
    return getFeedbackStatus()
  })

  handle(Ipc.feedbackPreviewManual, schemas.feedbackPreviewManual, (input, event) => {
    assertTrustedFeedbackSender(event)
    return previewManualFeedback(input)
  })

  handle(Ipc.feedbackSubmitManual, schemas.feedbackSubmitManual, (input, event) => {
    assertTrustedFeedbackSender(event)
    return submitManualFeedback(input)
  })

  handle(Ipc.feedbackReportRendererError, schemas.feedbackReportRendererError, (input, event) => {
    assertTrustedFeedbackSender(event)
    return { recorded: recordRendererFailure(input) }
  })

  handle(Ipc.feedbackSendPending, schemas.feedbackSendPending, (input, event) => {
    assertTrustedFeedbackSender(event)
    return sendPendingFeedback(input.id)
  })

  handle(Ipc.feedbackDiscardPending, schemas.feedbackDiscardPending, (input, event) => {
    assertTrustedFeedbackSender(event)
    return { ok: discardPendingFeedback(input.id) }
  })

  handle(Ipc.feedbackRecordUsage, schemas.feedbackRecordUsage, (input, event) => {
    assertTrustedFeedbackSender(event)
    recordUsageFeature(input.flow, input.outcome)
    return { recorded: true }
  })

  handle(Ipc.feedbackReportAgentProblem, schemas.feedbackReportAgentProblem, (input, event) => {
    assertTrustedFeedbackSender(event)
    return reportAgentProblem(input)
  })

  handle(Ipc.galleryList, schemas.galleryList, (input) => listGallery(getSettings(), input))

  handle(Ipc.galleryItem, schemas.galleryItem, ({ path }) => galleryDetail(path))

  handle(Ipc.galleryReveal, schemas.galleryReveal, ({ path }) => revealInFolder(path))

  handle(Ipc.galleryTrash, schemas.galleryTrash, ({ path }) => trashGalleryItem(path))

  handle(Ipc.galleryCopyImage, schemas.galleryCopyImage, ({ path }) => copyPictureToClipboard(path))

  handle(Ipc.gallerySaveAs, schemas.gallerySaveAs, ({ path }, event) => savePictureAs(event.sender, path))

  handle(Ipc.galleryExport, schemas.galleryExport, ({ paths, withParams }, event) =>
    exportPictures(event.sender, paths, withParams, (progress) => emit(Events.galleryExport, progress)),
  )

  handle(Ipc.galleryStartDrag, schemas.galleryStartDrag, ({ paths }, event) => startPictureDrag(event.sender, paths))

  // Keep each output's generation details (project, model, steps…) next to the image.
  onJobCompleted((job) => {
    void recordJobOutputs(job).then((changed) => {
      if (changed) emit(Events.galleryChanged, { jobId: job.id })
    })
  })

  handle(Ipc.pickDialog, schemas.pickDialog, async ({ kind, title }) => {
    const result = await dialog.showOpenDialog({
      title,
      properties: kind === 'folder' ? ['openDirectory', 'createDirectory'] : ['openFile'],
      filters:
        kind === 'image'
          ? [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
          : kind === 'model'
            ? [{ name: '模型文件', extensions: ['safetensors', 'gguf'] }]
            : undefined,
    })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  handle(Ipc.pickImages, schemas.pickImages, async ({ title }, event) => {
    const result = await showOpenDialogFor(event.sender, {
      title,
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }],
    })
    if (result.canceled) return []
    grantPickedImages(result.filePaths)
    return result.filePaths
  })

  handle(Ipc.openPath, schemas.openPath, async ({ path }) => {
    const settings = getSettings()
    const allowed = [
      paths.root(),
      paths.models(settings.modelsRoot),
      paths.engineRoot(),
      paths.outputs(),
      ...(['dit', 'text_encoder', 'vae', 'support'] as const).map((role) =>
        paths.roleRoot(role, settings.modelsRoot, settings.modelDirectories),
      ),
      paths.adapters(settings.modelsRoot, settings.modelDirectories),
    ]
    if (!allowed.some((base) => isInside(base, path))) throw new Error('路径不在允许范围内')
    if (!existsSync(path)) mkdirSync(path, { recursive: true })
    const stats = statSync(path)
    if (stats.isDirectory()) {
      await openDirectoryInFileManager(path)
      return true
    }
    if (!stats.isFile()) throw new Error('目标路径不可打开')
    const error = await shell.openPath(path)
    if (error) throw new Error(`无法打开文件：${error}`)
    return true
  })

  handle(Ipc.openExternal, schemas.openExternal, async ({ url }) => {
    const parsed = new URL(url)
    const host = parsed.hostname.replace(/^\[|\]$/g, '')
    const privateHttp =
      parsed.protocol === 'http:' &&
      (host === 'localhost' ||
        host === '127.0.0.1' ||
        host === '::1' ||
        /^10\./.test(host) ||
        /^192\.168\./.test(host) ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(host))
    if (parsed.protocol !== 'https:' && !privateHttp) {
      throw new Error('只允许打开 https 或本机/局域网 http 链接')
    }
    await shell.openExternal(url)
    return true
  })
}
