import { imageEditArgs } from '../schemas'
import { z } from 'zod'
import { mangaSeriesSaveSchema } from '../manga/model'
import { TRAINING_KINDS, TRAINING_LENGTHS, trainingRecipeSchema } from '../training'
import { MOSS_LAYOUT_DESIGN_SKILL_MD, MOSS_PROMPTCRAFT_SKILL_MD } from './officialSkills'
import { CAPABILITY_PROTOCOL_VERSION, type BuiltinCapabilityPack } from './protocol'

/**
 * Application-wide MossStudio capability packs beyond the Studio board itself:
 * projects, KohakuGBC image parsing, Library assets, Models/LoRAs, Manga
 * series, LoRA Training and runtime/audit diagnostics.
 */

const safeProjectId = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/, 'Project id must be alphanumeric with _ or -')

const safeTrainingId = z
  .string()
  .trim()
  .regex(/^tp-[a-z0-9-]{4,40}$/, 'Training project id must match tp-<id>')

const filePath = z.string().trim().min(1).max(4096)

const trainingPatchSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(60).optional(),
    kind: z.enum(TRAINING_KINDS).optional(),
    trigger: z
      .string()
      .trim()
      .max(40)
      .regex(/^[A-Za-z0-9_-]*$/, 'Trigger word uses ASCII letters, digits, _ or -')
      .optional(),
    length: z.enum([...TRAINING_LENGTHS, 'custom']).optional(),
    recipe: trainingRecipeSchema.optional(),
    hostId: z.string().trim().min(1).max(120).optional(),
    versionId: z.string().trim().min(1).max(120).nullable().optional(),
  })
  .describe('Fields to update on a draft training project.')

const delegatedImages = z
  .array(
    z.strictObject({
      mime: z.enum(['image/png', 'image/jpeg', 'image/webp']).describe('Must match both data URL and decoded image header.'),
      dataUrl: z.string().max(5_600_000).describe('Inline base64 data URL, not a file path or network URL.'),
    }),
  )
  .max(4)
  .optional()

export const APP_ACTION_SCHEMAS = {
  'bot.agent.status': z.strictObject({
    taskId: z
      .string()
      .min(1)
      .max(120)
      .optional()
      .describe('Omit to check readiness and capabilities. To poll, pass the delegation taskId, not a GPU job id.'),
  }),
  'bot.agent.run': z.strictObject({
    prompt: z
      .string()
      .min(1)
      .max(6000)
      .trim()
      .min(1)
      .describe('Describe the goal, what to learn from intent images, and any init strength or reference role.'),
    sessionKey: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,48}$/)
      .optional()
      .describe(
        'Optional isolated conversation key; defaults to default. Use a new key to separate context; 1-48 letters, digits, _ or -.',
      ),
    wait: z.boolean().optional().describe('Wait for final task result (default true); false returns taskId and next polling instructions.'),
    timeoutMs: z
      .number()
      .int()
      .min(5000)
      .max(480000)
      .optional()
      .describe('Total deadline including generation; 5000-480000 ms, default 240000.'),
    resetSession: z.boolean().optional().describe('Clear this worker session before starting the delegated task.'),
    attachments: z.array(filePath).max(4).optional().describe('Optional local gallery or project files; up to 4 validated paths.'),
    referenceImages: delegatedImages.describe(
      'Condition images: import onto the active board, then wire as init or reference. Shared limit with intentImages: 4 images, 4 MiB each, 5 MiB total.',
    ),
    intentImages: delegatedImages.describe(
      'Bot understanding only; never imported or wired. Shared limit with referenceImages: 4 images, 4 MiB each, 5 MiB total. Vision models receive image blocks; text-only models need caller-provided intentCaptions, one per image.',
    ),
    intentCaptions: z
      .array(z.string().trim().min(1).max(1200))
      .max(4)
      .optional()
      .describe(
        'Caller-provided text-only descriptions, one per intentImages item, max 1200 chars each. MossStudio does not generate captions.',
      ),
  }),
  'bot.agent.cancel': z.strictObject({
    taskId: z.string().min(1).max(120).describe('Running delegation id returned by bot__agent__run.'),
    cancelJobs: z.boolean().optional().describe('Stop owned GPU jobs (default true); false leaves them running.'),
  }),
  'image.edit.run': imageEditArgs,
  // ---- remote.hosts ----
  'remote.hosts.list': z.strictObject({}),
  'remote.hosts.test': z.strictObject({ hostId: z.string().trim().min(1).max(120) }),
  'remote.hosts.status': z.strictObject({ hostId: z.string().trim().min(1).max(120), refresh: z.boolean().optional() }),
  'remote.hosts.models_list': z.strictObject({ hostId: z.string().trim().min(1).max(120), rescan: z.boolean().optional() }),
  'remote.hosts.loras_list': z.strictObject({ hostId: z.string().trim().min(1).max(120), candidates: z.boolean().optional() }),
  'remote.hosts.lora_register': z.strictObject({
    hostId: z.string().trim().min(1).max(120),
    id: z.string().trim().min(1).max(512),
    action: z.enum(['register', 'unregister']),
  }),
  'remote.hosts.select': z.strictObject({
    hostId: z.string().trim().min(1).max(120).describe('Configured remote host id, or local to switch back to this computer.'),
  }),

  // ---- studio.projects ----
  'studio.projects.list': z.strictObject({}),
  'studio.projects.get': z.strictObject({
    id: safeProjectId.describe('Project id from studio.projects.list.'),
  }),
  'studio.projects.open': z.strictObject({
    id: safeProjectId.describe('Project id to open in the active Studio board.'),
  }),
  'studio.projects.create': z.strictObject({
    name: z.string().trim().min(1).max(200).optional().describe('Optional title for the new Studio project.'),
  }),
  'studio.projects.rename': z.strictObject({
    name: z.string().trim().min(1).max(200).describe('New title for the currently open Studio project.'),
  }),
  'studio.projects.save': z.strictObject({}),
  'studio.projects.delete': z.strictObject({
    id: safeProjectId.describe('Project id to delete permanently from disk.'),
  }),
  'studio.projects.import_image': z.strictObject({
    path: filePath.describe('Absolute path to a local or Library image (PNG/JPEG/WebP/BMP) to import onto the Studio board.'),
    select: z.boolean().optional().describe('True to select the new image card (default true).'),
  }),

  // ---- studio.gbc.parse ----
  'studio.gbc.status': z.strictObject({
    versionId: z.string().trim().max(160).optional().describe('Optional installed KohakuGBC version id.'),
    fresh: z.boolean().optional().describe('True to bypass cached status and re-probe the environment.'),
  }),
  'studio.gbc.parse_image': z.strictObject({
    runId: z.string().trim().min(1).max(80).describe('Caller-chosen run id for cancellation and progress correlation.'),
    path: filePath.describe('Image file path to decompose into regions.'),
  }),
  'studio.gbc.start_job': z.strictObject({
    files: z.array(filePath).min(1).max(200).describe('One or more image file paths to parse with KohakuGBC.'),
    providerId: z.string().trim().min(1).max(120).describe('Connected language model provider id used to caption boxes.'),
    detector: z.enum(['owlv2', 'sam3']).optional().describe('Object detector: owlv2 for photos, sam3 for illustrations.'),
    versionId: z.string().trim().max(160).optional().describe('Optional KohakuGBC version id.'),
    language: z.enum(['auto', 'zh', 'en']).optional().describe('Output caption language.'),
    destination: z.enum(['studio', 'training']).optional().describe('Target workflow (`studio` or `training`).'),
    preset: z.enum(['small', 'mid', 'large']).optional().describe('Control preset scale.'),
    program: z.enum(['standard', 'nest']).optional().describe('Standard GBC or GBC-Nest panel program.'),
    fresh: z.boolean().optional().describe('True to ignore cached parse results.'),
  }),
  'studio.gbc.job_snapshot': z.strictObject({
    jobId: z.string().trim().min(1).max(80).describe('GBC batch job id returned by studio.gbc.start_job.'),
  }),
  'studio.gbc.job_cancel': z.strictObject({
    jobId: z.string().trim().min(1).max(80).describe('GBC batch job id to cancel.'),
  }),

  // ---- library.assets ----
  'library.assets.list': z.strictObject({
    query: z.string().trim().max(200).optional().describe('Optional prompt/metadata search keyword.'),
    projectId: safeProjectId.optional().describe('Filter outputs generated by one Studio project.'),
    limit: z.number().int().min(1).max(120).optional().describe('Page size (default 48).'),
    cursor: z.string().max(32).optional().describe('Pagination cursor from the previous page.'),
    since: z.number().int().min(0).optional().describe('Only items modified at or after this Unix timestamp (ms).'),
  }),
  'library.assets.get': z.strictObject({
    path: filePath.describe('Image path returned by library.assets.list.'),
  }),
  'library.assets.read_image': z.strictObject({
    path: filePath.describe('Library image path to read as base64 + mime for visual inspection.'),
  }),
  'library.assets.trash': z.strictObject({
    path: filePath.describe('Library image path (and its JSON sidecar) to move to OS trash.'),
  }),

  // ---- models.catalog ----
  'models.catalog.get': z.strictObject({
    refresh: z.boolean().optional().describe('True to refresh installed state from disk.'),
  }),
  'models.catalog.installed': z.strictObject({}),
  'models.control_adapters.list': z.strictObject({}),
  'models.downloads.list': z.strictObject({}),
  'models.space.check': z.strictObject({
    modelIds: z.array(z.string().trim().min(1).max(160)).min(1).max(64).describe('Catalog model ids to estimate required disk space for.'),
  }),
  'models.bundles.install': z.strictObject({
    id: z.string().trim().min(1).max(160).describe('Model bundle id to install missing components for.'),
  }),
  'models.downloads.start': z.strictObject({
    kind: z.enum(['model', 'adapter']).describe('Whether the target id is a model component or LoRA adapter.'),
    id: z.string().trim().min(1).max(160).describe('Catalog entry id to download.'),
  }),
  'models.downloads.pause': z.strictObject({
    taskId: z.string().trim().min(1).max(160).describe('Active download task id to pause.'),
  }),
  'models.downloads.cancel': z.strictObject({
    taskId: z.string().trim().min(1).max(160).describe('Download task id to cancel.'),
  }),
  'models.catalog.delete': z.strictObject({
    kind: z.enum(['model', 'adapter']).describe('Whether to remove a model file or a LoRA adapter.'),
    id: z.string().trim().min(1).max(160).describe('Installed catalog entry id to remove from disk.'),
  }),

  // ---- manga.series ----
  'manga.series.list': z.strictObject({}),
  'manga.series.get': z.strictObject({
    id: z.string().trim().min(1).max(120).describe('Manga series id from manga.series.list.'),
  }),
  'manga.series.save': z.strictObject({
    series: mangaSeriesSaveSchema.describe('Complete manga series document to create or update.'),
  }),
  'manga.series.delete': z.strictObject({
    id: z.string().trim().min(1).max(120).describe('Manga series id to delete along with its backing assets.'),
  }),

  // ---- training.jobs ----
  'training.readiness.get': z.strictObject({
    hostId: z.string().trim().min(1).max(120).describe('Host id (`local` or an SSH host id).'),
  }),
  'training.projects.list': z.strictObject({}),
  'training.projects.get': z.strictObject({
    id: safeTrainingId.describe('Training project id.'),
  }),
  'training.projects.create': z.strictObject({
    kind: z.enum(TRAINING_KINDS).describe('What to train: character, style, or object.'),
    hostId: z.string().trim().min(1).max(120).optional().describe('Target host id (defaults to local).'),
  }),
  'training.projects.update': z.strictObject({
    id: safeTrainingId.describe('Draft training project id to edit.'),
    patch: trainingPatchSchema,
  }),
  'training.projects.duplicate': z.strictObject({
    id: safeTrainingId.describe('Training project id to duplicate into a new draft.'),
  }),
  'training.projects.delete': z.strictObject({
    id: safeTrainingId.describe('Training project id to remove (saved LoRAs remain in Models).'),
  }),
  'training.dataset.list': z.strictObject({
    id: safeTrainingId.describe('Training project id whose dataset images to list.'),
  }),
  'training.dataset.set_caption': z.strictObject({
    id: safeTrainingId.describe('Draft training project id.'),
    name: z.string().trim().min(1).max(260).describe('Image filename inside the training dataset.'),
    caption: z.string().max(4000).describe('Updated training caption text.'),
  }),
  'training.dataset.auto_caption': z.strictObject({
    id: safeTrainingId.describe('Draft training project id.'),
    names: z.array(z.string().trim().min(1).max(260)).max(2000).optional().describe('Optional subset of image filenames to caption.'),
  }),
  'training.runs.samples': z.strictObject({
    id: safeTrainingId.describe('Training project id whose step sample images to inspect.'),
  }),
  'training.runs.command': z.strictObject({
    id: safeTrainingId.describe('Training project id whose generated trainer commands to read.'),
  }),
  'training.runs.start': z.strictObject({
    id: safeTrainingId.describe('Draft training project id to start running on its configured host.'),
  }),
  'training.runs.stop': z.strictObject({
    id: safeTrainingId.describe('Running training project id to stop (checkpoints remain selectable).'),
  }),
  'training.runs.choose_step': z.strictObject({
    id: safeTrainingId.describe('Finished or stopped training project id.'),
    step: z.number().int().min(0).max(1_000_000).describe('Checkpoint step number to export and register as a LoRA.'),
  }),

  // ---- system.runtime ----
  'system.engine.status': z.strictObject({}),
  'system.engine.features': z.strictObject({
    deviceUuid: z.string().trim().max(200).optional().describe('Optional GPU UUID to query.'),
    hostId: z.string().trim().max(120).optional().describe('Optional remote SSH host id to query.'),
  }),
  'system.gpu.inventory': z.strictObject({}),
  'system.jobs.list': z.strictObject({}),
  'system.jobs.get': z.strictObject({
    id: z.string().trim().min(1).max(120).describe('Generation job id.'),
  }),
  'system.jobs.logs': z.strictObject({
    id: z.string().trim().min(1).max(120).describe('Generation job id whose log lines to read.'),
  }),
  'system.jobs.cancel': z.strictObject({
    id: z.string().trim().min(1).max(120).describe('Active generation job id to cancel.'),
  }),
  'system.diagnostics.list': z.strictObject({}),
  'system.context.get': z.strictObject({}),
  'system.window.focus': z.strictObject({
    route: z
      .enum(['/studio', '/manga', '/library', '/models', '/training', '/settings'])
      .optional()
      .describe('Optional route to navigate the Studio window to when raising it.'),
  }),
  'system.reviews.record': z.strictObject({
    jobId: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/, 'Job id must be alphanumeric with _ or -')
      .describe('Generation job id being reviewed.'),
    observations: z.array(z.string().trim().min(1).max(700)).max(12).describe('Visual observations seen in the generated image.'),
    issues: z.array(z.string().trim().min(1).max(700)).max(12).describe('Concrete visual defects or prompt mismatches found.'),
    nextChange: z.string().trim().max(500).optional().describe('Planned adjustment for the next iteration.'),
  }),
  'system.reviews.get': z.strictObject({
    jobId: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/, 'Job id must be alphanumeric with _ or -')
      .describe('Generation job id whose saved review note to read.'),
  }),
  'system.audit.recent': z.strictObject({
    limit: z.number().int().min(1).max(200).optional().describe('Maximum number of recent audit entries to return (default 50).'),
    conversationId: z.string().trim().max(120).optional().describe('Optional conversation id filter.'),
    packId: z.string().trim().max(120).optional().describe('Optional capability pack id filter.'),
    actionId: z.string().trim().max(120).optional().describe('Optional capability action id filter.'),
  }),
  'system.guide.read': z.strictObject({
    topic: z
      .enum(['all', 'tools', 'promptcraft', 'layout'])
      .optional()
      .describe('Which guide to read: tools, promptcraft, layout, or all (default).'),
    profile: z
      .enum(['bot-only', 'compact', 'moss-standard', 'moss-layout', 'atomic', 'full', 'proposal-only', 'custom'])
      .optional()
      .describe('Optional Tool Profile to synthesize the Skill guide for.'),
    enabledPacks: z
      .array(z.string().trim().min(1).max(120))
      .max(64)
      .optional()
      .describe('Optional explicit pack allowlist when profile is custom.'),
  }),

  // ---- system.feedback ----
  'system.feedback.report_problem': z.strictObject({
    category: z
      .enum(['bug', 'tool_error', 'engine_error', 'model_error', 'ui_error', 'other'])
      .describe('Fixed category of the MossStudio software issue observed.'),
    summary: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .describe('Concise, redacted one-line technical summary of the bug. Never include user prompts, file paths, URLs, or secrets.'),
    operation: z
      .enum(['load', 'submit', 'save', 'retry', 'render', 'recover', 'boot', 'resume'])
      .describe('Fixed operation type where the problem occurred.'),
    stage: z.enum(['prepare', 'request', 'response', 'render', 'recovery']).describe('Fixed stage where the problem occurred.'),
    outcome: z.enum(['failed', 'timeout', 'cancelled']).describe('Terminal failure outcome.'),
    details: z
      .string()
      .trim()
      .max(1024)
      .optional()
      .describe('Optional short redacted technical note without prompts, paths, URLs, or credentials.'),
  }),
} as const

export type AppActionId = keyof typeof APP_ACTION_SCHEMAS
export type AppActionArgs<Id extends AppActionId> = z.infer<(typeof APP_ACTION_SCHEMAS)[Id]>

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function short(value: string, limit = 20): string {
  return value.length > limit ? `${value.slice(0, limit)}…` : value
}

export const APP_CAPABILITY_PACKS: readonly BuiltinCapabilityPack[] = [
  {
    protocolVersion: CAPABILITY_PROTOCOL_VERSION,
    id: 'bot.agent',
    title: 'Moss Bot 创作委派',
    version: '1.0.0',
    featureFlag: 'mossBotDelegateEnabled',
    requiresPacks: [],
    contexts: [],
    skills: [],
    actions: [
      {
        id: 'bot.agent.status',
        title: '查看 Moss Bot 状态',
        description:
          'When to use: check readiness before delegation or inspect a task. Do NOT use for GPU job ids; use system__jobs__get for those. Preconditions: taskId must come from bot__agent__run. Next step: follow next while running, inspect outputs when completed, or use bot__agent__cancel. See also: bot__agent__run and bot__agent__cancel. Limits: taskId is 1-120 characters.',
        inputSchema: APP_ACTION_SCHEMAS['bot.agent.status'],
        target: 'main',
        scope: 'session',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: () => '查看 Moss Bot 状态',
      },
      {
        id: 'bot.agent.run',
        title: '委派 Moss Bot 创作',
        description:
          'When to use: delegate a creative task. Do NOT use for manual board edits or actions requiring human approval. Preconditions: bot__agent__status reports ready. Next step: with wait=false poll status by taskId, then inspect outputs. See also: bot__agent__cancel. Limits: 4 inline images, 4 MiB each, 5 MiB combined; 8 MiB request. intentImages inform the Bot only, never the board; for text-only models pair each with intentCaptions. Example: {"prompt":"Study the mood","intentImages":[{"mime":"image/png","dataUrl":"data:image/png;base64,..."}],"intentCaptions":["Warm dusk"]}. referenceImages are imported and wired as init or reference conditions. Example: {"prompt":"Redraw via init at 0.6","referenceImages":[{"mime":"image/png","dataUrl":"data:image/png;base64,..."}]}. Never silently retry without images.',
        inputSchema: APP_ACTION_SCHEMAS['bot.agent.run'],
        target: 'main',
        scope: 'session',
        effects: ['write', 'run'],
        policyFloor: 'auto',
        requires: [],
        headless: 'requires-ui',
        summarize: () => '委派 Moss Bot 创作',
      },
      {
        id: 'bot.agent.cancel',
        title: '停止 Moss Bot 委派任务',
        description:
          'When to use: stop a running delegation. Do NOT use for unrelated GPU jobs. Preconditions: taskId is the delegation id from bot__agent__run/status. Next step: call bot__agent__status to confirm. See also: bot__agent__run and bot__agent__status. Limits: cancelJobs defaults true and stops jobs owned by this delegation; false leaves them running.',
        inputSchema: APP_ACTION_SCHEMAS['bot.agent.cancel'],
        target: 'main',
        scope: 'session',
        effects: ['run'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: () => '停止 Moss Bot 委派任务',
      },
    ],
  },
  {
    protocolVersion: CAPABILITY_PROTOCOL_VERSION,
    id: 'image.edit',
    title: '外接重绘',
    version: '1.0.0',
    featureFlag: 'externalImageEditEnabled',
    requiresPacks: [],
    contexts: [],
    skills: [
      {
        id: 'image.skill.edit',
        requiresActions: ['image.edit.run'],
        order: 81,
        audience: ['tools', 'resources'],
        markdown: '用 `image.edit.run` 将项目或作品库的图片发到指定渠道重绘；先确认源图、目的地和费用。',
      },
    ],
    actions: [
      {
        id: 'image.edit.run',
        title: '外接重绘',
        description:
          'Upload a local project or library image and prompt to a configured image channel. Omit channelId to use the first channel. Requires approval; returns a project asset.',
        inputSchema: imageEditArgs,
        target: 'main',
        scope: 'project',
        effects: ['run', 'write', 'export'],
        policyFloor: 'approval',
        requires: [],
        headless: 'requires-ui',
        summarize: (args) => `上传图片到 ${text(args.destination)} 重绘（可能产生费用）`,
      },
    ],
  },
  {
    protocolVersion: CAPABILITY_PROTOCOL_VERSION,
    id: 'remote.hosts',
    title: '远程主机',
    version: '1.0.0',
    featureFlag: 'remoteHostsEnabled',
    requiresPacks: [],
    actions: [
      {
        id: 'remote.hosts.list',
        title: '列出远程主机',
        description: 'List configured SSH and Worker Daemon hosts with status and devices, excluding credentials.',
        inputSchema: APP_ACTION_SCHEMAS['remote.hosts.list'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: () => '列出远程主机',
      },
      {
        id: 'remote.hosts.test',
        title: '测试远程连接',
        description: 'Test and connect a configured remote host, returning its updated status and devices.',
        inputSchema: APP_ACTION_SCHEMAS['remote.hosts.test'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: (args) => `测试远程主机 ${short(text(args.hostId))}`,
      },
      {
        id: 'remote.hosts.status',
        title: '读取远程状态',
        description: 'Read live remote engine or Worker status; refresh forces a new probe or connection.',
        inputSchema: APP_ACTION_SCHEMAS['remote.hosts.status'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: (args) => `读取远程状态 ${short(text(args.hostId))}`,
      },
      {
        id: 'remote.hosts.models_list',
        title: '列出远程模型',
        description:
          'Connect a Worker Daemon host and list detected models and shared components; rescan=true triggers a disk rescan. Legacy daemons without model discovery return unsupported=true.',
        inputSchema: APP_ACTION_SCHEMAS['remote.hosts.models_list'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: (args) => `列出远程模型 ${short(text(args.hostId))}`,
      },
      {
        id: 'remote.hosts.loras_list',
        title: '列出远程 LoRA',
        description: 'Connect a Worker Daemon host and list registered LoRAs, or candidates, including local trigger metadata.',
        inputSchema: APP_ACTION_SCHEMAS['remote.hosts.loras_list'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: (args) => `列出远程 LoRA ${short(text(args.hostId))}`,
      },
      {
        id: 'remote.hosts.lora_register',
        title: '管理远程 LoRA 登记',
        description: 'Register or unregister a candidate LoRA on a Worker Daemon host. Requires human approval.',
        inputSchema: APP_ACTION_SCHEMAS['remote.hosts.lora_register'],
        target: 'main',
        scope: 'application',
        effects: ['write'],
        policyFloor: 'approval',
        requires: [],
        headless: 'supported',
        summarize: (args) => `${args.action === 'unregister' ? '取消登记' : '登记'}远程 LoRA ${short(text(args.id))}`,
      },
      {
        id: 'remote.hosts.select',
        title: '切换运行位置',
        description: 'Select a remote host for the active Studio location, or local to use this computer.',
        inputSchema: APP_ACTION_SCHEMAS['remote.hosts.select'],
        target: 'renderer',
        scope: 'application',
        surface: '/studio',
        effects: ['write'],
        policyFloor: 'approval',
        requires: [],
        headless: 'requires-ui',
        summarize: (args) => `切换运行位置 ${short(text(args.hostId))}`,
      },
    ],
    contexts: [],
    skills: [
      {
        id: 'remote.skill.hosts',
        requiresActions: ['remote.hosts.list', 'remote.hosts.test'],
        order: 80,
        audience: ['tools', 'resources'],
        markdown: [
          '## 远程主机与 Worker LoRA',
          '- 先用 `remote.hosts.list` 查看主机，再用 `remote.hosts.test` 测试连接；`remote.hosts.status` 查询实时状态。',
          '- 用 `remote.hosts.select` 切换 Studio 运行位置，hostId 为 `local` 时回到本机。',
          '- Worker 主机用 `remote.hosts.models_list` 查看已检测到的模型（`rescan=true` 重新扫描），再用 `studio.sampling.set_model` 切换模型；用 `remote.hosts.loras_list` 查看已登记 LoRA（`candidates=true` 查看候选，保留返回的触发词）。',
          '- `remote.hosts.lora_register` 登记或取消登记候选 LoRA，必须经过人工审批。',
        ].join('\n'),
      },
    ],
  },
  {
    protocolVersion: CAPABILITY_PROTOCOL_VERSION,
    id: 'studio.projects',
    title: '创作项目管理',
    version: '1.0.0',
    requiresPacks: [],
    actions: [
      {
        id: 'studio.projects.list',
        title: '列出项目',
        description: 'List every saved Studio project with its id, name, dimensions, layer count and last update time.',
        inputSchema: APP_ACTION_SCHEMAS['studio.projects.list'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: () => '列出所有项目',
      },
      {
        id: 'studio.projects.get',
        title: '读取项目',
        description: 'Read a persisted ProjectDocument from disk by id without changing what is open in the UI.',
        inputSchema: APP_ACTION_SCHEMAS['studio.projects.get'],
        target: 'main',
        scope: 'project',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: (args) => `读取项目 ${short(text(args.id), 18)}`,
      },
      {
        id: 'studio.projects.open',
        title: '打开项目',
        description: 'Switch the open Studio window to another saved project by id.',
        inputSchema: APP_ACTION_SCHEMAS['studio.projects.open'],
        target: 'renderer',
        scope: 'application',
        surface: '/studio',
        effects: ['select'],
        policyFloor: 'auto',
        requires: [],
        headless: 'requires-ui',
        summarize: (args) => `打开项目 ${short(text(args.id), 18)}`,
      },
      {
        id: 'studio.projects.create',
        title: '新建项目',
        description: 'Create and open a fresh Studio project, optionally setting its title.',
        inputSchema: APP_ACTION_SCHEMAS['studio.projects.create'],
        target: 'renderer',
        scope: 'application',
        surface: '/studio',
        effects: ['write'],
        policyFloor: 'auto',
        requires: [],
        headless: 'requires-ui',
        summarize: (args) => (text(args.name) ? `新建项目「${short(text(args.name))}」` : '新建项目'),
      },
      {
        id: 'studio.projects.rename',
        title: '重命名项目',
        description: 'Rename the currently open Studio project.',
        inputSchema: APP_ACTION_SCHEMAS['studio.projects.rename'],
        target: 'renderer',
        scope: 'project',
        surface: '/studio',
        effects: ['write'],
        policyFloor: 'auto',
        requires: [],
        headless: 'requires-ui',
        summarize: (args) => `重命名为「${short(text(args.name))}」`,
      },
      {
        id: 'studio.projects.save',
        title: '立即保存项目',
        description: 'Flush pending edits of the open Studio project to disk immediately.',
        inputSchema: APP_ACTION_SCHEMAS['studio.projects.save'],
        target: 'renderer',
        scope: 'project',
        surface: '/studio',
        effects: ['write'],
        policyFloor: 'auto',
        requires: [],
        headless: 'requires-ui',
        summarize: () => '保存当前项目',
      },
      {
        id: 'studio.projects.delete',
        title: '删除项目',
        description: 'Permanently delete a saved Studio project folder from disk.',
        inputSchema: APP_ACTION_SCHEMAS['studio.projects.delete'],
        target: 'main',
        scope: 'application',
        effects: ['delete'],
        policyFloor: 'approval',
        requires: [],
        headless: 'supported',
        summarize: (args) => `删除项目 ${short(text(args.id), 18)}`,
      },
      {
        id: 'studio.projects.import_image',
        title: '导入图片到画板',
        description:
          'Precondition: select an open Studio project and provide a validated Library or project image. Import the condition image to the board, then pass its returned card id to studio__wires__connect. For Bot intent understanding only, use bot__agent__run.intentImages instead.',
        inputSchema: APP_ACTION_SCHEMAS['studio.projects.import_image'],
        target: 'renderer',
        scope: 'project',
        surface: '/studio',
        effects: ['write'],
        policyFloor: 'auto',
        requires: [],
        headless: 'requires-ui',
        summarize: () => '导入图片卡片',
      },
    ],
    contexts: [],
    skills: [
      {
        id: 'studio.skill.projects',
        requiresActions: ['studio.projects.list', 'studio.projects.get'],
        order: 15,
        audience: ['tools', 'resources'],
        markdown: [
          '## Projects and Image Import',
          '- Inspect available projects with `studio.projects.list` and read any project headlessly with `studio.projects.get`.',
          '- Import a Library or local reference image onto the active board with `studio.projects.import_image`, then wire it via `studio.wires.connect`.',
        ].join('\n'),
      },
    ],
  },
  {
    protocolVersion: CAPABILITY_PROTOCOL_VERSION,
    id: 'studio.gbc.parse',
    title: '看图拆区域（KohakuGBC）',
    version: '1.0.0',
    featureFlag: 'gbcEnabled',
    requiresPacks: [],
    actions: [
      {
        id: 'studio.gbc.status',
        title: '查看解析环境状态',
        description: 'Check whether KohakuGBC, its Python environment and a captioning provider are ready.',
        inputSchema: APP_ACTION_SCHEMAS['studio.gbc.status'],
        target: 'main',
        scope: 'application',
        surface: '/studio',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: () => '检查看图拆区域环境',
      },
      {
        id: 'studio.gbc.parse_image',
        title: '单图拆成区域',
        description: 'Run KohakuGBC on one picture and return its parsed scene caption and region boxes.',
        inputSchema: APP_ACTION_SCHEMAS['studio.gbc.parse_image'],
        target: 'main',
        scope: 'project',
        surface: '/studio',
        effects: ['run'],
        policyFloor: 'approval',
        requires: [],
        headless: 'supported',
        summarize: () => '解析图片区域',
      },
      {
        id: 'studio.gbc.start_job',
        title: '启动 GBC 解析任务',
        description: 'Start a cached KohakuGBC or GBC-Nest parse job over one or more images with control preset and language options.',
        inputSchema: APP_ACTION_SCHEMAS['studio.gbc.start_job'],
        target: 'main',
        scope: 'project',
        surface: '/studio',
        effects: ['run'],
        policyFloor: 'approval',
        requires: [],
        headless: 'supported',
        summarize: (args) => {
          const count = Array.isArray(args.files) ? args.files.length : 0
          return `启动 GBC 解析（${count} 张）`
        },
      },
      {
        id: 'studio.gbc.job_snapshot',
        title: '查看 GBC 任务进度',
        description: 'Read current progress and parsed output of a GBC job started by `studio.gbc.start_job`.',
        inputSchema: APP_ACTION_SCHEMAS['studio.gbc.job_snapshot'],
        target: 'main',
        scope: 'project',
        surface: '/studio',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: (args) => `查看 GBC 任务 ${short(text(args.jobId), 16)}`,
      },
      {
        id: 'studio.gbc.job_cancel',
        title: '取消 GBC 任务',
        description: 'Cancel a running KohakuGBC parse job.',
        inputSchema: APP_ACTION_SCHEMAS['studio.gbc.job_cancel'],
        target: 'main',
        scope: 'project',
        surface: '/studio',
        effects: ['run'],
        policyFloor: 'approval',
        requires: [],
        headless: 'supported',
        summarize: (args) => `取消 GBC 任务 ${short(text(args.jobId), 16)}`,
      },
    ],
    contexts: [],
    skills: [
      {
        id: 'studio.skill.gbc',
        requiresActions: ['studio.gbc.status', 'studio.gbc.start_job'],
        order: 65,
        audience: ['tools', 'resources'],
        markdown: [
          '## Image Parsing (KohakuGBC)',
          '- Check `studio.gbc.status` before starting a parse job.',
          '- Use `studio.gbc.start_job` with `program: "nest"` for multi-panel layouts or `standard` for single images.',
        ].join('\n'),
      },
    ],
  },
  {
    protocolVersion: CAPABILITY_PROTOCOL_VERSION,
    id: 'library.assets',
    title: '作品库检索与管理',
    version: '1.0.0',
    requiresPacks: [],
    actions: [
      {
        id: 'library.assets.list',
        title: '浏览作品',
        description:
          'Find generated pictures, not local files. Page by cursor; if empty, broaden the query. Pass the selected path to library__assets__read_image.',
        inputSchema: APP_ACTION_SCHEMAS['library.assets.list'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: (args) => (text(args.query) ? `搜索作品「${short(text(args.query))}」` : '浏览作品库'),
      },
      {
        id: 'library.assets.get',
        title: '查看作品详情',
        description: 'Read full generation metadata (prompt, model, seed, steps, regions) for one Library image.',
        inputSchema: APP_ACTION_SCHEMAS['library.assets.get'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: () => '读取作品元数据',
      },
      {
        id: 'library.assets.read_image',
        title: '读取作品图像',
        description:
          'Inspect one result from library__assets__list with a vision model. Not a board import. Refresh the listing if the path expired.',
        inputSchema: APP_ACTION_SCHEMAS['library.assets.read_image'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: () => '读取作品图像用于看图评审',
      },
      {
        id: 'library.assets.trash',
        title: '移入回收站',
        description: 'Move one Library image and its JSON sidecar to the OS trash.',
        inputSchema: APP_ACTION_SCHEMAS['library.assets.trash'],
        target: 'main',
        scope: 'application',
        effects: ['delete'],
        policyFloor: 'approval',
        requires: [],
        headless: 'supported',
        summarize: () => '将作品移入回收站',
      },
    ],
    contexts: [],
    skills: [
      {
        id: 'library.skill.assets',
        requiresActions: ['library.assets.list'],
        order: 70,
        audience: ['tools', 'resources'],
        markdown: [
          '## Library Assets',
          '- Search prior outputs with `library.assets.list` and inspect their full recipes with `library.assets.get`.',
          '- Moving a Library image to trash (`library.assets.trash`) requires approval.',
        ].join('\n'),
      },
    ],
  },
  {
    protocolVersion: CAPABILITY_PROTOCOL_VERSION,
    id: 'models.catalog',
    title: '模型库与下载管理',
    version: '1.0.0',
    requiresPacks: [],
    actions: [
      {
        id: 'models.catalog.get',
        title: '查看模型目录',
        description: 'Return the full model catalog: bundles, components (DiT/text encoder/VAE), LoRA adapters and installation state.',
        inputSchema: APP_ACTION_SCHEMAS['models.catalog.get'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: () => '读取模型目录',
      },
      {
        id: 'models.catalog.installed',
        title: '查看已装模型',
        description:
          'Before generation resolve bundle and LoRA ids locally, not from downloads. If missing, ask before installing; check system__engine__features where available.',
        inputSchema: APP_ACTION_SCHEMAS['models.catalog.installed'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: () => '列出已安装模型',
      },
      {
        id: 'models.control_adapters.list',
        title: '查看控制适配器',
        description: 'List registered control adapters (depth, canny, pose, etc.) available for Studio control wires.',
        inputSchema: APP_ACTION_SCHEMAS['models.control_adapters.list'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: () => '列出控制适配器',
      },
      {
        id: 'models.downloads.list',
        title: '查看下载队列',
        description: 'List active and recent local and remote model download tasks.',
        inputSchema: APP_ACTION_SCHEMAS['models.downloads.list'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: () => '查看模型下载队列',
      },
      {
        id: 'models.space.check',
        title: '估算模型磁盘空间',
        description: 'Check required bytes vs available disk space before downloading the specified model ids.',
        inputSchema: APP_ACTION_SCHEMAS['models.space.check'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: () => '检查模型磁盘空间',
      },
      {
        id: 'models.bundles.install',
        title: '下载模型组合',
        description: 'Queue downloads for all missing components of a catalog model bundle.',
        inputSchema: APP_ACTION_SCHEMAS['models.bundles.install'],
        target: 'main',
        scope: 'application',
        effects: ['install'],
        policyFloor: 'approval',
        requires: [],
        headless: 'supported',
        summarize: (args) => `安装模型组合 ${short(text(args.id), 22)}`,
      },
      {
        id: 'models.downloads.start',
        title: '下载单个模型或 LoRA',
        description: 'Start downloading one catalog model component or LoRA adapter.',
        inputSchema: APP_ACTION_SCHEMAS['models.downloads.start'],
        target: 'main',
        scope: 'application',
        effects: ['install'],
        policyFloor: 'approval',
        requires: [],
        headless: 'supported',
        summarize: (args) => `下载 ${short(text(args.id), 22)}`,
      },
      {
        id: 'models.downloads.pause',
        title: '暂停下载',
        description: 'Pause an active local model download task.',
        inputSchema: APP_ACTION_SCHEMAS['models.downloads.pause'],
        target: 'main',
        scope: 'application',
        effects: ['configure'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: (args) => `暂停下载 ${short(text(args.taskId), 16)}`,
      },
      {
        id: 'models.downloads.cancel',
        title: '取消下载',
        description: 'Cancel a local model download task and discard its in-flight state.',
        inputSchema: APP_ACTION_SCHEMAS['models.downloads.cancel'],
        target: 'main',
        scope: 'application',
        effects: ['configure'],
        policyFloor: 'approval',
        requires: [],
        headless: 'supported',
        summarize: (args) => `取消下载 ${short(text(args.taskId), 16)}`,
      },
      {
        id: 'models.catalog.delete',
        title: '删除模型文件',
        description: 'Delete an installed model component or LoRA adapter from disk.',
        inputSchema: APP_ACTION_SCHEMAS['models.catalog.delete'],
        target: 'main',
        scope: 'application',
        effects: ['delete'],
        policyFloor: 'approval',
        requires: [],
        headless: 'supported',
        summarize: (args) => `删除模型 ${short(text(args.id), 22)}`,
      },
    ],
    contexts: [],
    skills: [
      {
        id: 'models.skill.catalog',
        requiresActions: ['models.catalog.installed'],
        order: 75,
        audience: ['tools', 'resources'],
        markdown: [
          '## Models and LoRAs',
          '- Query `models.catalog.installed` and `models.control_adapters.list` before setting a canvas model, LoRA or control adapter.',
          '- Downloading or deleting models always requires user approval.',
        ].join('\n'),
      },
    ],
  },
  {
    protocolVersion: CAPABILITY_PROTOCOL_VERSION,
    id: 'manga.series',
    title: '漫画分镜与系列管理',
    version: '1.0.0',
    requiresPacks: [],
    actions: [
      {
        id: 'manga.series.list',
        title: '列出漫画系列',
        description: 'List every saved 漫画 series summary.',
        inputSchema: APP_ACTION_SCHEMAS['manga.series.list'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: () => '列出漫画系列',
      },
      {
        id: 'manga.series.get',
        title: '读取漫画系列',
        description: 'Read a complete 漫画 series (characters, chapters, pages, frames, balloons and memory) by id.',
        inputSchema: APP_ACTION_SCHEMAS['manga.series.get'],
        target: 'main',
        scope: 'project',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: (args) => `读取漫画 ${short(text(args.id), 18)}`,
      },
      {
        id: 'manga.series.save',
        title: '保存漫画系列',
        description: 'Create or update a 漫画 series document validated against `mangaSeriesSaveSchema`.',
        inputSchema: APP_ACTION_SCHEMAS['manga.series.save'],
        target: 'main',
        scope: 'project',
        effects: ['write'],
        policyFloor: 'approval',
        requires: [],
        headless: 'supported',
        summarize: () => '保存漫画系列',
      },
      {
        id: 'manga.series.delete',
        title: '删除漫画系列',
        description: 'Delete a 漫画 series and its stored pictures.',
        inputSchema: APP_ACTION_SCHEMAS['manga.series.delete'],
        target: 'main',
        scope: 'application',
        effects: ['delete'],
        policyFloor: 'approval',
        requires: [],
        headless: 'supported',
        summarize: (args) => `删除漫画 ${short(text(args.id), 18)}`,
      },
    ],
    contexts: [],
    skills: [
      {
        id: 'manga.skill.series',
        requiresActions: ['manga.series.list', 'manga.series.get'],
        order: 80,
        audience: ['tools', 'resources'],
        markdown: [
          '## Manga Series',
          '- Read the full series with `manga.series.get` before saving edits through `manga.series.save`.',
        ].join('\n'),
      },
    ],
  },
  {
    protocolVersion: CAPABILITY_PROTOCOL_VERSION,
    id: 'training.jobs',
    title: 'LoRA 训练管理',
    version: '1.0.0',
    featureFlag: 'trainingEnabled',
    requiresPacks: [],
    actions: [
      {
        id: 'training.readiness.get',
        title: '检查训练就绪状态',
        description: 'Check whether the base model, KohakuMossTrainer and Python environment are ready on a host.',
        inputSchema: APP_ACTION_SCHEMAS['training.readiness.get'],
        target: 'main',
        scope: 'application',
        surface: '/training',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: (args) => `检查训练环境（${short(text(args.hostId), 16)}）`,
      },
      {
        id: 'training.projects.list',
        title: '列出训练项目',
        description: 'List every LoRA training project (draft, running, finished, stopped, failed).',
        inputSchema: APP_ACTION_SCHEMAS['training.projects.list'],
        target: 'main',
        scope: 'application',
        surface: '/training',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: () => '列出训练项目',
      },
      {
        id: 'training.projects.get',
        title: '查看训练项目详情',
        description: 'Read one LoRA training project by id.',
        inputSchema: APP_ACTION_SCHEMAS['training.projects.get'],
        target: 'main',
        scope: 'project',
        surface: '/training',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: (args) => `查看训练 ${short(text(args.id), 18)}`,
      },
      {
        id: 'training.projects.create',
        title: '新建训练草稿',
        description: 'Create a new draft LoRA training project for a character, style or object.',
        inputSchema: APP_ACTION_SCHEMAS['training.projects.create'],
        target: 'main',
        scope: 'application',
        surface: '/training',
        effects: ['write'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: (args) => `新建 ${text(args.kind) || 'LoRA'} 训练草稿`,
      },
      {
        id: 'training.projects.update',
        title: '修改训练配置',
        description: 'Update name, kind, trigger word, length, recipe or host on a draft training project.',
        inputSchema: APP_ACTION_SCHEMAS['training.projects.update'],
        target: 'main',
        scope: 'project',
        surface: '/training',
        effects: ['write'],
        policyFloor: 'approval',
        requires: [],
        headless: 'supported',
        summarize: (args) => `更新训练 ${short(text(args.id), 18)}`,
      },
      {
        id: 'training.projects.duplicate',
        title: '复制训练项目',
        description: 'Duplicate an existing training project, its pictures and captions into a fresh draft.',
        inputSchema: APP_ACTION_SCHEMAS['training.projects.duplicate'],
        target: 'main',
        scope: 'application',
        surface: '/training',
        effects: ['write'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: (args) => `复制训练 ${short(text(args.id), 18)}`,
      },
      {
        id: 'training.projects.delete',
        title: '删除训练项目',
        description: 'Delete a training project, its dataset copies and run folder (saved LoRAs remain in Models).',
        inputSchema: APP_ACTION_SCHEMAS['training.projects.delete'],
        target: 'main',
        scope: 'application',
        surface: '/training',
        effects: ['delete'],
        policyFloor: 'approval',
        requires: [],
        headless: 'supported',
        summarize: (args) => `删除训练 ${short(text(args.id), 18)}`,
      },
      {
        id: 'training.dataset.list',
        title: '查看训练图片集',
        description: 'List every dataset image and its caption in a training project.',
        inputSchema: APP_ACTION_SCHEMAS['training.dataset.list'],
        target: 'main',
        scope: 'project',
        surface: '/training',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: (args) => `查看数据集 ${short(text(args.id), 18)}`,
      },
      {
        id: 'training.dataset.set_caption',
        title: '修改训练集标注',
        description: 'Write the caption of one image in a draft training dataset.',
        inputSchema: APP_ACTION_SCHEMAS['training.dataset.set_caption'],
        target: 'main',
        scope: 'project',
        surface: '/training',
        effects: ['write'],
        policyFloor: 'approval',
        requires: [],
        headless: 'supported',
        summarize: (args) => `标注 ${short(text(args.name), 20)}`,
      },
      {
        id: 'training.dataset.auto_caption',
        title: '自动写训练集标注',
        description: 'Run the connected vision language model to generate missing captions for a draft training dataset.',
        inputSchema: APP_ACTION_SCHEMAS['training.dataset.auto_caption'],
        target: 'main',
        scope: 'project',
        surface: '/training',
        effects: ['run'],
        policyFloor: 'approval',
        requires: [],
        headless: 'supported',
        summarize: (args) => `自动标注 ${short(text(args.id), 18)}`,
      },
      {
        id: 'training.runs.samples',
        title: '查看训练采样图',
        description: 'List sample images and selectable checkpoints for a training run.',
        inputSchema: APP_ACTION_SCHEMAS['training.runs.samples'],
        target: 'main',
        scope: 'project',
        surface: '/training',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: (args) => `查看采样 ${short(text(args.id), 18)}`,
      },
      {
        id: 'training.runs.command',
        title: '查看训练命令',
        description: 'Return the exact trainer commands that will execute for a training project.',
        inputSchema: APP_ACTION_SCHEMAS['training.runs.command'],
        target: 'main',
        scope: 'project',
        surface: '/training',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: () => '读取训练命令',
      },
      {
        id: 'training.runs.start',
        title: '开始训练',
        description: 'Start running a draft LoRA training job on its selected GPU/host.',
        inputSchema: APP_ACTION_SCHEMAS['training.runs.start'],
        target: 'main',
        scope: 'project',
        surface: '/training',
        effects: ['run'],
        policyFloor: 'approval',
        requires: [],
        headless: 'supported',
        summarize: (args) => `启动训练 ${short(text(args.id), 18)}`,
      },
      {
        id: 'training.runs.stop',
        title: '停止训练',
        description: 'Stop a running training job while preserving saved checkpoints.',
        inputSchema: APP_ACTION_SCHEMAS['training.runs.stop'],
        target: 'main',
        scope: 'project',
        surface: '/training',
        effects: ['run'],
        policyFloor: 'approval',
        requires: [],
        headless: 'supported',
        summarize: (args) => `停止训练 ${short(text(args.id), 18)}`,
      },
      {
        id: 'training.runs.choose_step',
        title: '选定步数保存 LoRA',
        description: 'Export the chosen checkpoint step and register it as a usable LoRA in Models.',
        inputSchema: APP_ACTION_SCHEMAS['training.runs.choose_step'],
        target: 'main',
        scope: 'project',
        surface: '/training',
        effects: ['write'],
        policyFloor: 'approval',
        requires: [],
        headless: 'supported',
        summarize: (args) => `选定步数 ${String(args.step ?? '?')} 保存 LoRA`,
      },
    ],
    contexts: [],
    skills: [
      {
        id: 'training.skill.jobs',
        requiresActions: ['training.projects.list', 'training.readiness.get'],
        order: 82,
        audience: ['tools', 'resources'],
        markdown: [
          '## LoRA Training',
          '- Check `training.readiness.get` before starting a run.',
          '- Starting a GPU training run, auto-captioning pictures externally or exporting a step requires approval.',
        ].join('\n'),
      },
    ],
  },
  {
    protocolVersion: CAPABILITY_PROTOCOL_VERSION,
    id: 'system.runtime',
    title: '引擎状态、任务与操作留痕',
    version: '1.0.0',
    requiresPacks: [],
    actions: [
      {
        id: 'system.engine.status',
        title: '查看引擎状态',
        description:
          'Check local installation and GPU readiness before system__engine__features. If unavailable fix setup first; not a generation progress query.',
        inputSchema: APP_ACTION_SCHEMAS['system.engine.status'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: () => '查看引擎就绪状态',
      },
      {
        id: 'system.engine.features',
        title: '查看引擎支持能力',
        description:
          'After system__engine__status check imageInput, control, references, samplers and LoRA for the selected GPU or host before studio__wires__connect. Stop if unsupported; do not infer vision support.',
        inputSchema: APP_ACTION_SCHEMAS['system.engine.features'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: () => '查询引擎支持特性',
      },
      {
        id: 'system.gpu.inventory',
        title: '查看显卡清单',
        description: 'Return detected GPU inventory and VRAM capacities.',
        inputSchema: APP_ACTION_SCHEMAS['system.gpu.inventory'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: () => '读取显卡清单',
      },
      {
        id: 'system.jobs.list',
        title: '查看任务列表',
        description: 'List recent and active generation jobs with states, queues and outputs.',
        inputSchema: APP_ACTION_SCHEMAS['system.jobs.list'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: () => '查看生成任务列表',
      },
      {
        id: 'system.jobs.get',
        title: '查看任务详情',
        description: 'Read one generation job record by id.',
        inputSchema: APP_ACTION_SCHEMAS['system.jobs.get'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: (args) => `查看任务 ${short(text(args.id), 16)}`,
      },
      {
        id: 'system.jobs.logs',
        title: '查看任务日志',
        description: 'Read log output for a generation job.',
        inputSchema: APP_ACTION_SCHEMAS['system.jobs.logs'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: (args) => `查看任务日志 ${short(text(args.id), 16)}`,
      },
      {
        id: 'system.jobs.cancel',
        title: '取消任务',
        description: 'Cancel a queued or running generation job by id.',
        inputSchema: APP_ACTION_SCHEMAS['system.jobs.cancel'],
        target: 'main',
        scope: 'application',
        effects: ['run'],
        policyFloor: 'approval',
        requires: [],
        headless: 'supported',
        summarize: (args) => `取消任务 ${short(text(args.id), 16)}`,
      },
      {
        id: 'system.diagnostics.list',
        title: '查看问题诊断',
        description: 'List active application diagnostics and warnings.',
        inputSchema: APP_ACTION_SCHEMAS['system.diagnostics.list'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: () => '查看系统诊断',
      },
      {
        id: 'system.context.get',
        title: '获取工作台全局概览',
        description:
          'Return a single aggregated workbench snapshot: projects, recent jobs, engine readiness, installed bundles/LoRAs, control adapters and enabled optional features.',
        inputSchema: APP_ACTION_SCHEMAS['system.context.get'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: () => '获取工作台全局概览',
      },
      {
        id: 'system.window.focus',
        title: '前置并切换主窗口',
        description: 'Bring the MossStudio window to the foreground and optionally navigate to a page route.',
        inputSchema: APP_ACTION_SCHEMAS['system.window.focus'],
        target: 'main',
        scope: 'application',
        effects: ['select'],
        policyFloor: 'auto',
        requires: [],
        headless: 'requires-ui',
        summarize: (args) => (text(args.route) ? `切到 ${text(args.route)} 并前置窗口` : '前置 MossStudio 窗口'),
      },
      {
        id: 'system.reviews.record',
        title: '记录看图评审结论',
        description: 'Persist structured visual-review observations, defects and next-iteration edits for a completed generation job.',
        inputSchema: APP_ACTION_SCHEMAS['system.reviews.record'],
        target: 'main',
        scope: 'project',
        effects: ['write'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: (args) => `记录评审 ${short(text(args.jobId), 16)}`,
      },
      {
        id: 'system.reviews.get',
        title: '读取看图评审结论',
        description: 'Read the saved visual-review record for a generation job id.',
        inputSchema: APP_ACTION_SCHEMAS['system.reviews.get'],
        target: 'main',
        scope: 'project',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: (args) => `读取评审 ${short(text(args.jobId), 16)}`,
      },
      {
        id: 'system.audit.recent',
        title: '查看操作留痕',
        description: 'Read recent capability execution audit records (timestamp, source, actionId, summary, status and duration).',
        inputSchema: APP_ACTION_SCHEMAS['system.audit.recent'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: () => '查看操作留痕记录',
      },
      {
        id: 'system.guide.read',
        title: '读取操作与提示词指南（Skill）',
        description:
          'Return the dynamically synthesized Workbench Tool Skill together with the official MOSS-Image Promptcraft and Layout Design Skills.',
        inputSchema: APP_ACTION_SCHEMAS['system.guide.read'],
        target: 'main',
        scope: 'application',
        effects: ['read'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: (args) => `读取 ${text(args.topic) || '全部'} 指南`,
      },
    ],
    contexts: [],
    skills: [
      {
        id: 'system.skill.runtime',
        requiresActions: ['system.engine.status', 'system.jobs.list'],
        order: 85,
        audience: ['tools', 'resources'],
        markdown: [
          '## Runtime and Audit Trail',
          '- Ask the engine what it supports (`system.engine.features`) instead of assuming GPU or sampler capabilities.',
          '- Every capability call is recorded in the audit trail and can be inspected via `system.audit.recent`.',
        ].join('\n'),
      },
    ],
  },
  {
    protocolVersion: CAPABILITY_PROTOCOL_VERSION,
    id: 'system.feedback',
    title: '主动汇报软件问题',
    version: '1.0.0',
    featureFlag: 'agentProblemReportEnabled',
    requiresPacks: [],
    actions: [
      {
        id: 'system.feedback.report_problem',
        legacyAlias: 'studio_report_problem',
        title: '汇报 MossStudio 故障',
        description:
          'Proactively report a redacted MossStudio software bug, broken MCP tool, or engine/model failure encountered during this session (only exposed when the user opted in). Skip expected input validation mistakes or user cancellations, and never include user prompts, file paths, URLs, or credentials.',
        inputSchema: APP_ACTION_SCHEMAS['system.feedback.report_problem'],
        target: 'main',
        scope: 'application',
        effects: ['interact'],
        policyFloor: 'auto',
        requires: [],
        headless: 'supported',
        summarize: (args) => `汇报问题：${short(text(args.summary) || text(args.category) || '软件故障', 24)}`,
      },
    ],
    contexts: [],
    skills: [
      {
        id: 'system.skill.feedback',
        requiresActions: ['system.feedback.report_problem'],
        order: 88,
        audience: ['tools', 'resources'],
        markdown: [
          '## Proactive Problem Reporting (Opt-in Enabled)',
          '- The user has enabled proactive problem reporting (`agentProblemReportEnabled`).',
          '- When you hit an unexpected MossStudio bug, broken MCP tool, engine/model error, or stuck job (not expected validation errors or user cancellations), call `system.feedback.report_problem` (`system__feedback__report_problem` over MCP) once per distinct issue.',
          '- Keep `summary` and `details` strictly technical and redacted: never include user prompts, file paths, hostnames, URLs, API keys, tokens, passwords, or personal data. Briefly mention to the user that the problem was reported.',
        ].join('\n'),
      },
    ],
  },
  {
    protocolVersion: CAPABILITY_PROTOCOL_VERSION,
    id: 'skill.moss.standard',
    title: '描述写法指南',
    version: '1.0.0',
    requiresPacks: [],
    actions: [],
    contexts: [],
    skills: [
      {
        id: 'skill.moss.standard.guide',
        requiresActions: [],
        order: 90,
        audience: ['tools', 'resources'],
        markdown: MOSS_PROMPTCRAFT_SKILL_MD,
      },
    ],
  },
  {
    protocolVersion: CAPABILITY_PROTOCOL_VERSION,
    id: 'skill.moss.layout',
    title: '分区构图指南',
    version: '1.0.0',
    requiresPacks: [],
    actions: [],
    contexts: [],
    skills: [
      {
        id: 'skill.moss.layout.guide',
        requiresActions: [],
        order: 95,
        audience: ['tools', 'resources'],
        markdown: MOSS_LAYOUT_DESIGN_SKILL_MD,
      },
    ],
  },
]
