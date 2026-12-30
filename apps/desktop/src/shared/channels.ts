export const Ipc = {
  imageEditChannelsList: 'image-edit:channels-list',
  imageEditChannelsSave: 'image-edit:channels-save',
  imageEditChannelsRemove: 'image-edit:channels-remove',
  imageEditDiscoverModels: 'image-edit:discover-models',
  imageEditRun: 'image-edit:run',
  modelApiMossStatus: 'model-api:moss-status',
  modelApiMossKeySave: 'model-api:moss-key-save',
  modelApiMossImageGenerate: 'model-api:moss-image-generate',
  /** `{ runId }`: aborts that 外接重绘 dialog run, unless its picture was already written. */
  imageEditCancel: 'image-edit:cancel',
  remoteWorkerLoras: 'remote-worker:loras',
  remoteWorkerLoraRegister: 'remote-worker:lora-register',
  remoteWorkerModels: 'remote-worker:models',
  mcpClientsStatus: 'mcp:clients-status',
  mcpClientInstall: 'mcp:client-install',
  mcpClientUninstall: 'mcp:client-uninstall',
  loraProfilesList: 'lora-profiles:list',
  loraProfilesSave: 'lora-profiles:save',
  loraProfilesInspect: 'lora-profiles:inspect',
  capabilitiesList: 'capabilities:list',
  capabilitiesSkill: 'capabilities:skill',
  capabilitiesExecute: 'capabilities:execute',
  capabilitiesAudit: 'capabilities:audit',
  mcpInfo: 'mcp:info',
  mcpSetProfile: 'mcp:set-profile',
  externalAgentPolicySet: 'external-agent:policy-set',
  externalSessionsList: 'external-agent:sessions-list',
  externalSessionBind: 'external-agent:session-bind',
  externalSessionRevoke: 'external-agent:session-revoke',
  externalActiveProjectSet: 'external-agent:active-project-set',
  agentHubBackends: 'agent-hub:backends',
  agentHubModels: 'agent-hub:models',
  agentHubSetModel: 'agent-hub:set-model',
  agentHubSessionStats: 'agent-hub:session-stats',
  agentHubConnect: 'agent-hub:connect',
  agentHubDisconnect: 'agent-hub:disconnect',
  agentHubProjects: 'agent-hub:projects',
  agentHubSessions: 'agent-hub:sessions',
  agentHubCreateSession: 'agent-hub:create-session',
  agentHubMessages: 'agent-hub:messages',
  agentHubSend: 'agent-hub:send',
  agentHubStop: 'agent-hub:stop',
  agentHubApprovals: 'agent-hub:approvals',
  agentHubResolveApproval: 'agent-hub:resolve-approval',
  /** Standalone Moss Bot mode (ADR-0018), gated by Settings.mossBotEnabled. */
  mossBotState: 'moss-bot:state',
  mossBotThreadsList: 'moss-bot:threads-list',
  mossBotThreadCreate: 'moss-bot:thread-create',
  mossBotThreadActivate: 'moss-bot:thread-activate',
  mossBotThreadProviderSet: 'moss-bot:thread-provider-set',
  mossBotAgentModeSet: 'moss-bot:agent-mode-set',
  mossBotOmpInstall: 'moss-bot:omp-install',
  mossBotSend: 'moss-bot:send',
  mossBotStop: 'moss-bot:stop',
  mossBotReset: 'moss-bot:reset',
  mossBotBoardCreate: 'moss-bot:board-create',
  mossBotBoardSelect: 'moss-bot:board-select',
  mossBotBoardDelete: 'moss-bot:board-delete',
  mossBotProjectGet: 'moss-bot:project-get',
  mossBotProjectInit: 'moss-bot:project-init',
  mossBotProjectPacksSet: 'moss-bot:project-packs-set',
  mossBotProjectFoldNow: 'moss-bot:project-fold-now',
  mossBotProjectBoardAdd: 'moss-bot:project-board-add',
  mossBotProjectBoardSelect: 'moss-bot:project-board-select',
  mossBotCardUpsert: 'moss-bot:card-upsert',
  mossBotCardDelete: 'moss-bot:card-delete',
  mossBotLinkToggle: 'moss-bot:link-toggle',
  mossBotImportImage: 'moss-bot:import-image',
  mossBotTemplateSave: 'moss-bot:template-save',
  mossBotTemplateDelete: 'moss-bot:template-delete',
  mossBotTemplateOverrideSave: 'moss-bot:template-override-save',
  mossBotTemplateOverrideReset: 'moss-bot:template-override-reset',
  mossBotSkillSave: 'moss-bot:skill-save',
  mossBotSkillDistill: 'moss-bot:skill-distill',
  mossBotSkillToggle: 'moss-bot:skill-toggle',
  mossBotSkillDelete: 'moss-bot:skill-delete',
  mossBotPermissionSet: 'moss-bot:permission-set',
  mossBotThinkingSet: 'moss-bot:thinking-set',
  mossBotStatsGet: 'moss-bot:stats-get',
  mossBotCompact: 'moss-bot:compact',
  mossBotSelfEditSet: 'moss-bot:self-edit-set',
  mossBotMemorySaveProfile: 'moss-bot:memory-save-profile',
  mossBotMemorySaveTopic: 'moss-bot:memory-save-topic',
  mossBotMemoryForgetTopic: 'moss-bot:memory-forget-topic',
  mossBotMemoryLessonAdd: 'moss-bot:memory-lesson-add',
  mossBotMemoryLessonUpdate: 'moss-bot:memory-lesson-update',
  mossBotMemoryLessonDelete: 'moss-bot:memory-lesson-delete',
  mossBotMemoryProjectGet: 'moss-bot:memory-project-get',
  mossBotMemorySummarySave: 'moss-bot:memory-summary-save',
  mossBotBookmarksGet: 'moss-bot:bookmarks-get',
  mossBotBookmarksSetBuiltins: 'moss-bot:bookmarks-set-builtins',
  mossBotBookmarkUpsert: 'moss-bot:bookmark-upsert',
  mossBotBookmarkRemove: 'moss-bot:bookmark-remove',
  mossBotApprovals: 'moss-bot:approvals',
  mossBotResolveApproval: 'moss-bot:resolve-approval',
  mossBotEventsSince: 'moss-bot:events-since',
  appInfo: 'app:info',
  backendInfo: 'backend:info',
  windowOpen: 'window:open',
  /** `{ action: minimize | toggle-maximize | close | state }` → `{ maximized }`, for the window that sent it. */
  windowControl: 'window:control',
  sshTerminalOpen: 'ssh-terminal:open',
  sshTerminalList: 'ssh-terminal:list',
  sshTerminalInput: 'ssh-terminal:input',
  sshTerminalClose: 'ssh-terminal:close',
  copyText: 'app:copy',
  devicesList: 'devices:list',
  gpuInventory: 'gpu:inventory',
  gpuInventoryRefresh: 'gpu:inventory-refresh',
  gpuTelemetry: 'gpu:telemetry',
  hostsList: 'hosts:list',
  hostsSave: 'hosts:save',
  hostsRemove: 'hosts:remove',
  hostsTest: 'hosts:test',
  hostsUpdatePaths: 'hosts:update-paths',
  remoteResourceInspect: 'hosts:inspect-resource',
  remoteResourceRemove: 'hosts:remove-resource',
  casesList: 'cases:list',
  casesSave: 'cases:save',
  casesRemove: 'cases:remove',
  launchQueueList: 'launch-queue:list',
  launchQueueUpsert: 'launch-queue:upsert',
  launchQueueRemove: 'launch-queue:remove',
  projectsList: 'projects:list',
  projectGet: 'projects:get',
  projectSave: 'projects:save',
  projectDelete: 'projects:delete',
  /** 漫画 series (shared/manga/model.ts): → MangaSeriesSummary[]. */
  mangaList: 'manga:list',
  /** `{ id }` → MangaSeries | null. */
  mangaGet: 'manga:get',
  /** MangaSeriesSave → MangaSeries (a new series also gets its backing Studio project). */
  mangaSave: 'manga:save',
  /** `{ id }`: removes the series and its pictures. */
  mangaDelete: 'manga:delete',
  /** `{ title, chapterNumber, pages: Uint8Array[] }` → the folder written, or null when the folder dialog is canceled. */
  mangaExport: 'manga:export',
  onboardingStatus: 'onboarding:status',
  pythonInstall: 'python:install',
  pythonInstallState: 'python:install-state',
  trainerMirror: 'trainer:mirror',
  trainerBranches: 'trainer:branches',
  trainerCommits: 'trainer:commits',
  trainerVersions: 'trainer:versions',
  trainerAllVersions: 'trainer:all-versions',
  trainerCreate: 'trainer:create',
  trainerRemove: 'trainer:remove',
  trainerInstall: 'trainer:install',
  trainerDoctor: 'trainer:doctor',
  trainerHosts: 'trainer:hosts',
  trainerHostSave: 'trainer:host-save',
  trainerHostRemove: 'trainer:host-remove',
  trainerHostTest: 'trainer:host-test',
  trainerRemoteBranches: 'trainer:remote-branches',
  trainerRemoteCommits: 'trainer:remote-commits',
  trainerRemoteVersions: 'trainer:remote-versions',
  trainerRemoteCreate: 'trainer:remote-create',
  trainerRemoteInstall: 'trainer:remote-install',
  trainerRemoteDoctor: 'trainer:remote-doctor',
  trainerRemoteRemove: 'trainer:remote-remove',
  /** 训练 (shared/training.ts). `{ hostId }` → TrainingReadiness. */
  trainingReadiness: 'training:readiness',
  /** `{ hostId }`: downloads the base model and prepares the trainer and its environment in the background. */
  trainingPrepare: 'training:prepare',
  /** → TrainingProject[], newest first. */
  trainingList: 'training:list',
  /** `{ kind, hostId? }` → TrainingProject (a draft). */
  trainingCreate: 'training:create',
  /** `{ id }` → TrainingProject. */
  trainingGet: 'training:get',
  /** `{ id, patch }` → TrainingProject. Only a draft accepts a patch. */
  trainingUpdate: 'training:update',
  /** `{ id }`: deletes the training, its pictures and its run; a saved LoRA stays in 模型. */
  trainingRemove: 'training:remove',
  /** `{ id }` → TrainingProject: a new draft with the same pictures, descriptions and settings. */
  trainingDuplicate: 'training:duplicate',
  /** `{ id }` → TrainingDataset. */
  trainingDataset: 'training:dataset',
  /** `{ id, paths }` (files or folders; sidecar .txt come along) → TrainingDataset. */
  trainingDatasetAdd: 'training:dataset-add',
  /** `{ id, names }` → TrainingDataset. */
  trainingDatasetRemove: 'training:dataset-remove',
  /** `{ id, name, caption }` → DatasetImage. */
  trainingCaptionSet: 'training:caption-set',
  /** `{ id, names? }` → TrainingCaptionResult; uses the connected 语言模型 that can read pictures. */
  trainingCaptionAuto: 'training:caption-auto',
  /** `{ id }` → string: the commands the trainer will run, for copying. */
  trainingCommand: 'training:command',
  /** `{ id }` → TrainingProject (running). */
  trainingStart: 'training:start',
  /** `{ id }`: stops the run; checkpoints so far stay choosable. */
  trainingStop: 'training:stop',
  /** `{ id }` → TrainingSamples. */
  trainingSamples: 'training:samples',
  /** `{ id, step }` → TrainingProject: saves that step's checkpoint as the LoRA. */
  trainingChooseStep: 'training:choose-step',
  /** `{ id }`: shows the saved LoRA (or the run folder) in the file manager. */
  trainingReveal: 'training:reveal',
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  envScan: 'env:scan',
  /** App updates (src/main/update): every call returns UpdaterState unless noted. */
  updateState: 'update:state',
  updateCheck: 'update:check',
  updateDownload: 'update:download',
  updateCancel: 'update:cancel',
  /** → UpdateRestartResult: restarts into `pending`, or reports what is busy. */
  updateRestart: 'update:restart',
  /** `{ enabled }`: restart as soon as nothing is busy (空闲后自动重启). */
  updateRestartWhenIdle: 'update:restart-when-idle',
  /** → UpdateRestartResult: 回到上一个版本 (switch current/previous, restart). */
  updateRollback: 'update:rollback',
  /** `{ channel: 'stable' | 'beta' | 'nightly' }`. */
  updateSetChannel: 'update:set-channel',
  /** `{ enabled }`: 自动下载更新. */
  updateSetAutoDownload: 'update:set-auto-download',
  /** Offer the version skipped by a rollback again (安装 <v>) → UpdaterState. */
  updateUnskip: 'update:unskip',
  /** 再试一次: take a version back that was rolled back automatically, and download it → UpdaterState. */
  updateRetryFailed: 'update:retry-failed',
  /** 知道了: hide the rollback notice for this run → UpdaterState. */
  updateDismissFailed: 'update:dismiss-failed',
  notificationTest: 'notification:test',
  webAccessInfo: 'web:access-info',
  webAccessRestart: 'web:access-restart',
  aiProvidersList: 'ai:providers-list',
  aiProviderSave: 'ai:provider-save',
  aiProviderRemove: 'ai:provider-remove',
  aiConversations: 'ai:conversations',
  aiConversationRemove: 'ai:conversation-remove',
  aiConversationRename: 'ai:conversation-rename',
  aiChat: 'ai:chat',
  /** One request without a conversation or tools: `{ providerId?, system, prompt }` → the answer text. */
  aiComplete: 'ai:complete',
  aiToolResult: 'ai:tool-result',
  aiCardAnswer: 'ai:card-answer',
  gbcStatus: 'gbc:status',
  gbcDoctor: 'gbc:doctor',
  gbcInstallEnv: 'gbc:install-env',
  gbcRun: 'gbc:run',
  gbcListImages: 'gbc:list-images',
  gbcThumbnails: 'gbc:thumbnails',
  gbcBranches: 'gbc:branches',
  gbcCommits: 'gbc:commits',
  gbcVersions: 'gbc:versions',
  gbcVersionCreate: 'gbc:version-create',
  gbcVersionRemove: 'gbc:version-remove',
  /** 拆成区域: `{ runId, path }` → GbcParseResult, or null when 停止 ended it; progress as `Events.gbcParse`. */
  gbcParse: 'gbc:parse',
  gbcCancel: 'gbc:cancel',
  /** 安装 in 设置 › 功能 → GbcStatus; steps as `Events.gbcSetup`. */
  gbcSetup: 'gbc:setup',
  /** 解析 a batch → `{ jobId, total }`; progress and the result as `Events.gbcJob`. */
  gbcJobStart: 'gbc:job-start',
  /** The same job's current state, e.g. after the panel reopened. */
  gbcJobSnapshot: 'gbc:job-snapshot',
  gbcJobCancel: 'gbc:job-cancel',
  announcementsDismiss: 'announcements:dismiss',
  gitBranches: 'git:branches',
  gitCommits: 'git:commits',
  instancesList: 'instances:list',
  instanceCreate: 'instances:create',
  instanceRemoteBranches: 'instances:remote-branches',
  instanceRemoteCommits: 'instances:remote-commits',
  instanceDelete: 'instances:delete',
  instanceUpdate: 'instances:update',
  instanceAdapters: 'instances:adapters',
  instanceOpen: 'instance:open',
  runtimeInstall: 'runtime:install',
  runtimeIsolate: 'runtime:isolate',
  runtimeState: 'runtime:state',
  modelsCatalog: 'models:catalog',
  modelSourcesList: 'models:sources-list',
  modelSourcesRefresh: 'models:sources-refresh',
  modelSourcesAdd: 'models:sources-add',
  modelSourcesRemove: 'models:sources-remove',
  /** 导入模型: files and folders dropped on the window, `{ paths }` → ModelImportState. Each goes through the engine's `inspect`. */
  modelsImport: 'models:import',
  /** 导入模型 › 选择文件… / 选择文件夹…: the dialog, then the same import; null when canceled. */
  modelsImportPick: 'models:import-pick',
  /** The import running or last finished, so a window opened later can show it. */
  modelsImportState: 'models:import-state',
  /** 重新找到…: point a model's own files that moved at where they are now. `{ bundleId }` → number found. */
  modelsRelocate: 'models:relocate',
  /** 移除 a model whose own files are gone: its registrations, and the combination when it is one. */
  modelsForget: 'models:forget',
  modelsScan: 'models:scan',
  modelsRegisterScan: 'models:register-scan',
  modelsCleanupEmpty: 'models:cleanup-empty',
  /** Free space for what these models still miss, per disk: `{ modelIds }` → ModelSpaceDisk[]. First run only. */
  modelsSpace: 'models:space',
  modelsSaveCombination: 'models:save-combination',
  modelsDeleteCombination: 'models:delete-combination',
  modelsRemoteInventory: 'models:remote-inventory',
  modelsRemoteDownload: 'models:remote-download',
  /** Delete catalog entries from an SSH host, keeping files other installed entries share. */
  modelsRemoteDelete: 'models:remote-delete',
  remoteDownloadsRefresh: 'downloads:remote-refresh',
  remoteDownloadControl: 'downloads:remote-control',
  modelsInstalled: 'models:installed',
  modelDownload: 'models:download',
  modelBundleInstall: 'models:install-bundle',
  instanceModelBinding: 'instances:model-binding',
  modelPause: 'models:pause',
  modelCancel: 'models:cancel',
  modelDelete: 'models:delete',
  downloadsList: 'downloads:list',
  jobStart: 'jobs:start',
  jobCancel: 'jobs:cancel',
  jobList: 'jobs:list',
  jobGet: 'jobs:get',
  jobInput: 'jobs:input',
  jobLogs: 'jobs:logs',
  jobOpenLog: 'jobs:open-log',
  diagnosticsList: 'diagnostics:list',
  diagnosticsDismiss: 'diagnostics:dismiss',
  diagnosticsClear: 'diagnostics:clear',
  /** Feedback & passive diagnostics status (src/main/services/feedback.ts). */
  feedbackStatus: 'feedback:status',
  /** Build an exact redacted JSON preview of a manual feedback draft without sending. */
  feedbackPreviewManual: 'feedback:preview-manual',
  /** Submit a reviewed manual feedback draft (reuses eventId on manual retry). */
  feedbackSubmitManual: 'feedback:submit-manual',
  /** Record a redacted renderer-side failure when passive capture is enabled. */
  feedbackReportRendererError: 'feedback:report-renderer-error',
  /** User-confirmed send of a frozen passive failure or crash recovery report. */
  feedbackSendPending: 'feedback:send-pending',
  /** Discard a pending passive failure or crash recovery report without sending. */
  feedbackDiscardPending: 'feedback:discard-pending',
  /** Record an anonymous terminal flow count for a renderer-driven flow (setup). */
  feedbackRecordUsage: 'feedback:record-usage',
  /** Submit a redacted MossStudio problem report initiated by the built-in assistant or MCP agent. */
  feedbackReportAgentProblem: 'feedback:report-agent-problem',
  galleryList: 'gallery:list',
  galleryItem: 'gallery:item',
  galleryReveal: 'gallery:reveal',
  /** Move one gallery image (and its JSON sidecar) to the OS trash. */
  galleryTrash: 'gallery:trash',
  /** Put one gallery picture on the clipboard as an image: `{ path }` → true. */
  galleryCopyImage: 'gallery:copy-image',
  /** Copy one gallery picture where the person picks in a save dialog: `{ path }` → GallerySaveResult | null. */
  gallerySaveAs: 'gallery:save-as',
  /** Copy gallery pictures (and, with `withParams`, their sidecars) into a picked folder: → GalleryExportResult | null. */
  galleryExport: 'gallery:export',
  /** Hand gallery pictures to the OS drag, so they can be dropped in another app: `{ paths }` → true. */
  galleryStartDrag: 'gallery:start-drag',
  pickDialog: 'dialog:pick',
  pickImages: 'dialog:pick-images',
  openPath: 'app:open-path',
  openExternal: 'app:open-external',
  mossInferDownload: 'mossinfer:download',
  mossInferDownloadState: 'mossinfer:download-state',
  mossInferDownloadCancel: 'mossinfer:download-cancel',
  mossInferReleases: 'mossinfer:releases',
  engineStatus: 'engine:status',
  engineVersions: 'engine:versions',
  engineVersionSelect: 'engine:version-select',
  engineVersionRemove: 'engine:version-remove',
  engineSelectDirectory: 'engine:select-directory',
  engineProbe: 'engine:probe',
  engineRemoteStatus: 'engine:remote-status',
  enginePrepareRemoteModel: 'engine:prepare-remote-model',
  engineInstallRemote: 'engine:install-remote',
  engineSystemCuda: 'engine:system-cuda',
  enginePlan: 'engine:plan',
  mossInferCudaLibs: 'engine:install-cuda-wheels',
  /** EngineFeatures of the engine a job would run on: `{ deviceUuid?, hostId? }` → EngineFeatures | null. */
  engineFeatures: 'engine:features',
  /** Copy a picture into a project's assets: `{ projectId, path }` → `{ path, width, height }`. */
  studioImportImage: 'studio:import-image',
  /** Write a painted mask PNG into a project's assets: `{ projectId, canvasId, png: Uint8Array }` → `{ path }`. */
  studioSaveMask: 'studio:save-mask',
  controlAdaptersList: 'control-adapters:list',
  controlAdaptersRemove: 'control-adapters:remove',
  // Setup window (/install) and uninstall (/uninstall, Settings › 关于 › 卸载). Types: shared/setup.ts.
  /** → SetupState. Setup mode only. */
  installState: 'install:state',
  /** `{ purpose: install|data|legacy, defaultPath? }` → SetupFolderChoice. */
  installChooseFolder: 'install:choose-folder',
  /** `{ path, purpose: install|data }` → SetupLocationCheck. */
  installValidate: 'install:validate',
  /** `{ path }` → SetupLegacyInstall | null: is this folder an old 1.0.x install? */
  installInspectLegacy: 'install:inspect-legacy',
  /** SetupStartInput → SetupState (phase installing); progress/done/failed follow as events. */
  installStart: 'install:start',
  /** `{ eject? }` → true: start the installed app (macOS: optionally eject the DMG) and quit. */
  installLaunch: 'install:launch',
  /** `{ log: setup|launcher }` → true: open SetupState.logPath or .launcherLogPath. */
  installOpenLog: 'install:open-log',
  /** → true: close the setup or uninstall window and quit (nothing is changed). */
  installQuit: 'install:quit',
  /** → UninstallInfo. Uninstall mode, and Settings on any installed or portable app. */
  uninstallInfo: 'uninstall:info',
  /** `{ removeData }` → true; the app quits right after and the files are removed. */
  uninstallStart: 'uninstall:start',
} as const

export type IpcChannel = (typeof Ipc)[keyof typeof Ipc]

export const Events = {
  agentHubEvent: 'event:agent-hub',
  mossBotEvent: 'event:moss-bot',
  capabilityApproval: 'event:capability-approval',
  loraProfilesChanged: 'event:lora-profiles',
  envProgress: 'event:env-progress',
  /** A TrainingProject changed on its own (run finished, LoRA saved, save failed). */
  trainingChanged: 'event:training-changed',
  /** TrainingReadiness whenever preparing moves on. */
  trainingReadinessChanged: 'event:training-readiness',
  pythonInstall: 'event:python-install',
  gitProgress: 'event:git-progress',
  runtimeLog: 'event:runtime-log',
  download: 'event:download',
  /** The Library's images changed (a generation's outputs were recorded). */
  galleryChanged: 'event:gallery-changed',
  /** GalleryExportProgress while `gallery:export` copies. */
  galleryExport: 'event:gallery-export',
  instancesChanged: 'event:instances-changed',
  hostsChanged: 'event:hosts-changed',
  modelsChanged: 'event:models-changed',
  /** An import's progress (ModelImportState), after every file the engine answers for. */
  modelImport: 'event:model-import',
  settingsChanged: 'event:settings-changed',
  externalSessionsChanged: 'event:external-sessions-changed',
  gpuInventory: 'event:gpu-inventory',
  gpuTelemetry: 'event:gpu-telemetry',
  job: 'event:job',
  jobLog: 'event:job-log',
  diagnostic: 'event:diagnostic',
  /** FeedbackStatusInfo whenever pending passive/crash reports change. */
  feedbackChanged: 'event:feedback-changed',
  /** `{ maximized }` when the window is maximized or restored (frameless title bar). */
  windowState: 'event:window-state',
  /** UpdaterState, on every change of the update runtime (progress throttled). */
  updateState: 'event:update-state',
  mossInferDownload: 'event:mossinfer-download',
  engineRemoteProgress: 'event:engine-remote-progress',
  terminalData: 'event:ssh-terminal-data',
  terminalExit: 'event:ssh-terminal-exit',
  aiStream: 'event:ai-stream',
  /** AiProviderInfo[] after a language model is connected, edited or removed, wherever that happened. */
  aiProviders: 'event:ai-providers',
  /** GbcParseProgress */
  gbcParse: 'event:gbc-parse',
  /** GbcSetupProgress */
  gbcSetup: 'event:gbc-setup',
  /** GbcJobSnapshot, emitted on every change */
  gbcJob: 'event:gbc-job',
  aiToolCall: 'event:ai-tool-call',
  /** SetupProgress while installing. */
  installProgress: 'event:install-progress',
  /** SetupResult once the install succeeded. */
  installDone: 'event:install-done',
  /** `{ code, message }` when the install failed (the state's phase is failed; start may be called again). */
  installFailed: 'event:install-failed',
  /** SetupState whenever it changes on its own (e.g. the old install's data size was measured). */
  installState: 'event:install-state',
} as const

export type EventChannel = (typeof Events)[keyof typeof Events]
