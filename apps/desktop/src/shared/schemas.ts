import { UI_SCALES } from './uiScale'
import { z } from 'zod'
import { MOSS_IMAGE_MAX_PIXELS, MOSS_IMAGE_MAX_PROMPT_LENGTH, MOSS_IMAGE_MODEL_IDS } from './mossApi'
import { DIMENSION_STEP, MAX_DIMENSION, MIN_DIMENSION, PIXEL_BUDGET_MESSAGE, withinPixelBudget } from './imageGeometry'
import { agentCardAnswerSchema } from './agent/cards'
import { UPDATE_CHANNELS } from './install'
import { mangaSeriesSaveSchema } from './manga/model'
import { externalAgentPolicyPatchSchema } from './externalAgentPolicy'
import { stage3DSceneSchema, stageCaptureOriginSchema } from './stage3d/schemas'

const pathLike = z.string().trim().min(1, '目录路径不能为空').max(4096)
const urlLike = z
  .string()
  .min(8)
  .max(2048)
  .regex(/^https?:\/\//)
const hfEndpoint = z
  .string()
  .trim()
  .max(2048)
  .refine((value) => {
    if (!value) return true
    try {
      const url = new URL(value)
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash
    } catch {
      return false
    }
  }, '请输入有效的 HTTP/HTTPS HF 地址')
const downloadProxy = z
  .string()
  .trim()
  .max(2048)
  .refine((value) => {
    if (!value) return true
    try {
      const url = new URL(value)
      return (
        ['http:', 'https:', 'socks4:', 'socks4a:', 'socks5:', 'socks5h:'].includes(url.protocol) &&
        Boolean(url.hostname) &&
        !url.search &&
        !url.hash &&
        (!url.pathname || url.pathname === '/')
      )
    } catch {
      return false
    }
  }, '代理需使用 HTTP/HTTPS/SOCKS4/SOCKS4a/SOCKS5/SOCKS5h 地址')
const hfToken = z
  .string()
  .trim()
  .max(2048)
  .regex(/^[^\r\n\0]*$/, 'Token 不能包含换行或 NUL')
/** A file path handed to the engine: non-empty, no NUL (the engine refuses both). */
const inputPath = z
  .string()
  .max(4096)
  .refine((value) => value.trim().length > 0, '图片路径不能为空')
  .regex(/^[^\0]*$/, '图片路径不能包含 NUL')
const unitInterval = (label: string) => z.number().min(0, `${label}需在 0 到 1 之间`).max(1, `${label}需在 0 到 1 之间`)

/** The pictures a canvas takes in, as links to other canvases (see CanvasInputs). */
const canvasImageLinkSchema = z.object({
  canvasId: z.string().min(1).max(120),
  output: z.number().int().min(0).max(63).optional(),
})

const resizeModeSchema = z.enum(['crop', 'fit', 'stretch'])

const samplingSchema = z.object({
  sampler: z.string().min(1).max(64).optional(),
  scheduler: z.string().min(1).max(64).optional(),
  shift: z.number().optional(),
  hires: z
    .object({
      // 64 like every canvas size (a hires result card takes this size).
      width: z
        .number()
        .int()
        .min(64, '高清修复尺寸至少 64')
        .max(4096, '高清修复尺寸最大 4096')
        .multipleOf(16, '高清修复尺寸需为 16 的倍数'),
      height: z
        .number()
        .int()
        .min(64, '高清修复尺寸至少 64')
        .max(4096, '高清修复尺寸最大 4096')
        .multipleOf(16, '高清修复尺寸需为 16 的倍数'),
      steps: z.number().int().min(0).max(1000).optional(),
      strength: unitInterval('高清修复重绘幅度').optional(),
    })
    .optional(),
  stepCache: z.string().min(1).max(32).optional(),
  cfgTruncation: unitInterval('CFG 截断').optional(),
})

/**
 * The image inputs of a generation (JobParams.initImage … sampling), with the
 * engine's own limits (moss-server test_protocol.py) so a bad request gets a
 * readable answer before it reaches the engine.
 */
export const jobInputsSchema = z
  .object({
    initImage: z
      .object({
        path: inputPath,
        strength: unitInterval('重绘幅度'),
        resize: resizeModeSchema.optional(),
      })
      .optional(),
    mask: z.object({ path: inputPath }).optional(),
    control: z
      .object({
        adapter: inputPath,
        loraStrength: z.number().min(-10).max(10).optional(),
        images: z
          .array(
            z.object({
              kind: z.string().trim().min(1, '控制类型不能为空').max(64),
              path: inputPath,
              strength: z.number().min(0, '控制强度需在 0 到 10 之间').max(10, '控制强度需在 0 到 10 之间'),
              start: unitInterval('控制开始位置'),
              end: unitInterval('控制结束位置'),
            }),
          )
          .max(16, '控制图最多 16 张'),
      })
      .optional(),
    visionReferences: z
      .object({
        paths: z.array(inputPath).min(1, '至少需要 1 张参考图').max(4, '参考图最多 4 张'),
        maxPixels: z
          .number()
          .int()
          .min(1024, '参考图像素需在 1024 到 4194304 之间')
          .max(4194304, '参考图像素需在 1024 到 4194304 之间')
          .optional(),
        weight: z.number().min(0, '参考强度需在 0 到 2 之间').max(2, '参考强度需在 0 到 2 之间').optional(),
      })
      .optional(),
    references: z
      .object({
        paths: z.array(inputPath).min(1, '至少需要 1 张参考图').max(4, '参考图最多 4 张'),
        maxEdge: z
          .number()
          .int('参考图边长需为整数')
          .min(16, '参考图边长需在 16 到 2048 之间')
          .max(2048, '参考图边长需在 16 到 2048 之间')
          .optional(),
      })
      .optional(),
    sampling: samplingSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.mask && !value.initImage) {
      ctx.addIssue({ code: 'custom', path: ['mask'], message: '遮罩需要先设置起始图' })
    }
    const kinds = new Set<string>()
    value.control?.images.forEach((image, index) => {
      if (image.start > image.end) {
        ctx.addIssue({ code: 'custom', path: ['control', 'images', index], message: '控制图的开始位置不能晚于结束位置' })
      }
      if (kinds.has(image.kind)) {
        ctx.addIssue({ code: 'custom', path: ['control', 'images', index], message: `「${image.kind}」控制图只能有一张` })
      }
      kinds.add(image.kind)
    })
    // Here, not in samplingSchema: a project saved before the budget still opens, and its job is fitted.
    if (value.sampling?.hires && !withinPixelBudget(value.sampling.hires)) {
      ctx.addIssue({ code: 'custom', path: ['sampling', 'hires'], message: '高清修复总像素不能超过 4,200,000，请缩小高清修复尺寸' })
    }
  })

const canvasFields = z.object({
  id: z.string().min(1).max(120),
  kind: z.enum(['layout', 'result', 'image', 'style', 'stage3d']),
  stage3d: stage3DSceneSchema.optional(),
  capturedFrom: stageCaptureOriginSchema.optional(),
  upscale: z.object({ scale: z.number().min(1).max(4) }).optional(),
  generated: z
    .object({
      prompt: z.string().max(24000),
      adapters: z
        .array(z.object({ id: z.string().min(1).max(160), strength: z.number().min(0).max(2), path: z.string().max(4096).optional() }))
        .max(32)
        .optional(),
    })
    .optional(),
  imagePath: z.string().max(4096).optional(),
  /** Pixel size of `imagePath` (up to studio:import-image's 16384 limit); width/height are the card's. */
  imageSize: z
    .object({
      width: z.number().int().min(1).max(16384),
      height: z.number().int().min(1).max(16384),
    })
    .optional(),
  inputs: z
    .object({
      init: z.object({ link: canvasImageLinkSchema, strength: z.number().min(0).max(1), resize: resizeModeSchema.optional() }).optional(),
      mask: z.object({ path: z.string().min(1).max(4096) }).optional(),
      control: z
        .object({
          // '' while a control image is linked before an adapter is picked (generate is blocked then).
          adapterId: z.string().max(200),
          loraStrength: z.number().optional(),
          images: z
            .array(
              z.object({
                kind: z.string().min(1).max(64),
                link: canvasImageLinkSchema,
                strength: z.number().min(0).max(10),
                start: z.number().min(0).max(1),
                end: z.number().min(0).max(1),
              }),
            )
            .max(16),
        })
        .optional(),
      references: z
        .object({
          links: z.array(canvasImageLinkSchema).max(4),
          maxEdge: z.number().int().min(16).max(2048).optional(),
        })
        .optional(),
      styles: z.object({ links: z.array(canvasImageLinkSchema).max(8) }).optional(),
    })
    .optional(),
  sampling: samplingSchema.optional(),
  /** First-pass size of a hires result card (width/height are then the output size). */
  baseSize: z
    .object({
      width: z.number().int().min(64).max(4096),
      height: z.number().int().min(64).max(4096),
    })
    .optional(),
  title: z.string().max(200),
  x: z.number().int().min(-100000).max(100000),
  y: z.number().int().min(-100000).max(100000),
  width: z.number().int().min(64).max(4096),
  height: z.number().int().min(64).max(4096),
  summary: z.object({
    caption: z.string().max(12000),
    meta: z.array(z.string().max(200)).max(100),
    canvas: z.enum(['single', 'multi_panel', 'collage']),
  }),
  layers: z
    .array(
      z.object({
        id: z.string().min(1).max(120),
        kind: z.enum(['object', 'character', 'text']),
        caption: z.string().max(4000),
        text: z.string().max(4000).optional(),
        bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
        visible: z.boolean(),
        locked: z.boolean(),
        opacity: z.number().min(0).max(1),
      }),
    )
    .max(200),
  prompt: z.string().max(20000),
  negative: z.string().max(8000),
  seed: z.number().int(),
  steps: z.number().int().min(1).max(1000),
  cfg: z.number().min(0).max(20),
  modelBundleId: z.string().max(160).optional(),
  deviceUuid: z.string().min(1).max(200).optional(),
  deviceId: z.string().max(160).optional(),
  backgroundPath: z.string().max(4096).optional(),
  sourceCanvasId: z.string().max(120).optional(),
  pinned: z.boolean().optional(),
  shownOutput: canvasImageLinkSchema.optional(),
  jobId: z.string().max(160).optional(),
  jobState: z.enum(['queued', 'starting', 'running', 'succeeded', 'failed', 'canceled']).optional(),
  progress: z
    .object({
      stage: z.enum(['load', 'text', 'denoise', 'decode', 'save', 'ready', 'idle']),
      current: z.number(),
      total: z.number(),
      percent: z.number(),
      etaMs: z.number().optional(),
      message: z.string().optional(),
    })
    .optional(),
  outputs: z
    .array(
      z.object({
        path: z.string().max(4096),
        width: z.number(),
        height: z.number(),
        seed: z.number(),
      }),
    )
    .max(64)
    .optional(),
  error: z.object({ code: z.string().max(120), message: z.string().max(4000) }).optional(),
  adapters: z
    .array(
      z.object({
        id: z.string().min(1).max(160),
        strength: z.number().min(0).max(2),
        path: z.string().max(4096).optional(),
      }),
    )
    .max(16)
    .optional(),
  seedLocked: z.boolean().optional(),
})

export const projectCanvasSchema = canvasFields.superRefine((canvas, ctx) => {
  if (canvas.kind !== 'stage3d') return
  if (!canvas.stage3d) {
    ctx.addIssue({ code: 'custom', path: ['stage3d'], message: '3D 场景数据缺失' })
  } else if (canvas.width !== canvas.stage3d.width || canvas.height !== canvas.stage3d.height) {
    ctx.addIssue({ code: 'custom', path: ['stage3d'], message: '3D 场景尺寸与画面不一致' })
  }
})

const hostSaveSchema = z.object({
  remoteBackend: z.enum(['moss-ssh', 'worker-daemon']).optional(),
  workerDiscoveryPath: z.string().max(4096).optional(),
  workerProviderId: z.string().max(120).optional(),
  workerWorkflow: z.string().max(120).optional(),
  id: z.string().max(80).optional(),
  name: z.string().max(120).default(''),
  host: z.string().min(1).max(255),
  user: z.string().min(1).max(120),
  port: z.number().int().min(1).max(65535).optional(),
  authMethod: z.enum(['identityFile', 'password', 'none']).optional(),
  identityFile: z.string().max(4096).optional(),
  password: z
    .string()
    .max(1024)
    .regex(/^[^\r\n\0]*$/, '密码不能包含换行或 NUL')
    .optional(),
  trainerRoot: z.string().min(1).max(4096),
  instanceRoot: z.string().max(4096).optional(),
  modelsRoot: z.string().max(4096).optional(),
  weightsPath: z.string().max(4096).optional(),
  downloadProxy: downloadProxy.optional(),
  hfEndpoint: hfEndpoint.optional(),
  downloadConcurrency: z.number().int().min(1).max(16).nullable().optional(),
  hfToken: hfToken.optional(),
  clearHfToken: z.boolean().optional(),
})

const agentBackend = z.string().min(1).max(80)
const agentSession = z.string().min(1).max(256)

export const loraProfileSchema = z.strictObject({
  loraId: z.string().trim().min(1).max(512),
  triggers: z.array(z.string().trim().min(1).max(200)).max(64).optional(),
  suggestedTriggers: z.array(z.string().trim().min(1).max(200)).max(8).optional(),
  negativeTriggers: z.array(z.string().trim().min(1).max(200)).max(64).optional(),
  defaultStrength: z.number().finite().min(-4).max(4).optional(),
  autoInsert: z.enum(['manual', 'prefix', 'suffix']).optional(),
  notes: z.string().max(4000).optional(),
})

export const editProtocols = ['openai-edits', 'openai-chat', 'gemini-native'] as const
const channelText = (max: number) => z.string().trim().min(1).max(max)
const printableKey = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[!-~]+$/)
const channelFields = {
  name: channelText(80),
  protocol: z.enum(editProtocols),
  model: channelText(256).regex(/^[^\s\p{Cc}?#\\]+$/u),
  baseUrl: z
    .url({ protocol: /^https$/ })
    .max(2048)
    .refine(
      (s) => URL.canParse(s) && !/[?#\\]/.test(s) && !new URL(s).username && !new URL(s).password,
      '请输入不带凭据或参数的 HTTPS 地址',
    ),
}
export const editChannel = z.strictObject({ ...channelFields, id: z.uuid(), revision: z.uuid() })
export type ImageEditChannel = z.infer<typeof editChannel> & { hasKey: boolean }
export const imageEditArgs = z.strictObject({
  projectId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/),
  path: inputPath,
  prompt: z.string().trim().min(1).max(8000),
  channelId: z.uuid().optional(),
})
const editEndpoint = {
  id: z.uuid().optional(),
  protocol: channelFields.protocol,
  baseUrl: channelFields.baseUrl,
  apiKey: printableKey.nullable().optional(),
}
export const schemas = {
  imageEditChannelsList: z.strictObject({}),
  imageEditChannelsSave: z.strictObject({ ...channelFields, ...editEndpoint }),
  imageEditChannelsRemove: z.strictObject({ id: z.uuid() }),
  imageEditDiscoverModels: z.strictObject(editEndpoint),
  modelApiMossKeySave: z.strictObject({
    apiKey: z
      .string()
      .trim()
      .min(1)
      .max(4096)
      .regex(/^[!-~]+$/)
      .nullable(),
  }),
  modelApiMossImageGenerate: z
    .strictObject({
      projectId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/),
      canvasId: z.string().trim().min(1).max(160),
      canvasLineage: z.array(z.string().trim().min(1).max(160)).max(32),
      canvasTitle: z.string().trim().min(1).max(120),
      model: z.enum(MOSS_IMAGE_MODEL_IDS),
      prompt: z.string().trim().min(1).max(MOSS_IMAGE_MAX_PROMPT_LENGTH),
      negativePrompt: z.string().max(MOSS_IMAGE_MAX_PROMPT_LENGTH),
      width: z.number().int().min(256).max(2048).multipleOf(16),
      height: z.number().int().min(256).max(2048).multipleOf(16),
      numInferenceSteps: z.number().int().min(1).max(100),
      guidanceScale: z.number().min(0).max(10),
      seed: z.number().int().min(0).max(4_294_967_295),
      promptEnhance: z.boolean(),
    })
    .refine((value) => value.width * value.height <= MOSS_IMAGE_MAX_PIXELS, {
      message: '图片尺寸的总像素不能超过 2,097,152。',
      path: ['width'],
    }),
  /** `runId` comes only from the 外接重绘 dialog; an Agent's arguments are checked against `imageEditArgs` first. */
  imageEditRun: imageEditArgs.extend({ channelId: z.uuid(), revision: z.uuid(), runId: z.uuid().optional() }),
  imageEditCancel: z.strictObject({ runId: z.uuid() }),
  remoteWorkerLoras: z
    .object({
      hostId: z.string().min(1).max(120).optional(),
      providerId: z.string().min(1).max(120).optional(),
      candidates: z.boolean().optional(),
    })
    .refine((value) => Boolean(value.hostId || value.providerId), 'hostId or providerId is required'),
  remoteWorkerLoraRegister: z
    .object({
      hostId: z.string().min(1).max(120).optional(),
      providerId: z.string().min(1).max(120).optional(),
      id: z.string().min(1).max(4096),
      action: z.enum(['register', 'unregister']),
    })
    .refine((value) => Boolean(value.hostId || value.providerId), 'hostId or providerId is required'),
  remoteWorkerModels: z
    .object({
      hostId: z.string().min(1).max(120).optional(),
      providerId: z.string().min(1).max(120).optional(),
      rescan: z.boolean().optional(),
    })
    .refine((value) => Boolean(value.hostId || value.providerId), 'hostId or providerId is required'),
  loraProfilesList: z.strictObject({}).optional(),
  loraProfilesSave: loraProfileSchema,
  loraProfilesInspect: z
    .strictObject({
      filePath: pathLike.optional(),
      loraId: z.string().trim().min(1).max(260).optional(),
    })
    .refine((value) => Boolean(value.filePath || value.loraId), 'filePath or loraId is required'),
  mcpClientsStatus: z.strictObject({}).optional(),
  mcpClientInstall: z.strictObject({ clientId: z.enum(['codex', 'claude-code']), resetPolicy: z.literal(true).optional() }),
  mcpClientUninstall: z.strictObject({ clientId: z.enum(['codex', 'claude-code']) }),
  agentHubConnect: z
    .object({
      backendId: agentBackend,
      customCommand: z
        .string()
        .trim()
        .min(1)
        .max(4096)
        .regex(/^[^\r\n\0]+$/)
        .optional(),
      customArgs: z
        .array(
          z
            .string()
            .max(4096)
            .regex(/^[^\0]*$/),
        )
        .max(100)
        .optional(),
      /** A DSH Desktop's own local pairing address; the driver validates it is this machine's. */
      pairingUrl: z
        .string()
        .max(2048)
        .regex(/^http:\/\/(?:127\.0\.0\.1|\[::1\]|localhost):\d{1,5}\/\?token=[\w-]{1,512}$/)
        .optional(),
    })
    .strict(),
  agentHubBackend: z.object({ backendId: agentBackend }).strict(),
  agentHubCreateSession: z
    .object({
      backendId: agentBackend,
      title: z.string().min(1).max(200).optional(),
      cwd: pathLike.optional(),
      createCwd: z.boolean().optional(),
      projectId: z.string().min(1).max(128).optional(),
      workspaceId: z.string().min(1).max(256).optional(),
      agentPreset: z.string().min(1).max(128).optional(),
      model: z.string().min(1).max(256).optional(),
      provider: z.string().min(1).max(128).optional(),
    })
    .strict(),
  agentHubModels: z.object({ backendId: agentBackend, sessionId: agentSession.optional() }).strict(),
  agentHubSetModel: z
    .object({
      backendId: agentBackend,
      sessionId: agentSession,
      model: z.string().min(1).max(256),
      provider: z.string().min(1).max(128).optional(),
      reasoningEffort: z.string().min(1).max(128).optional(),
    })
    .strict(),
  agentHubSession: z.object({ backendId: agentBackend, sessionId: agentSession }).strict(),
  agentHubSend: z
    .object({
      backendId: agentBackend,
      sessionId: agentSession,
      requestId: z.string().min(1).max(128).optional(),
      text: z.string().trim().min(1).max(6000),
      studioContext: z.string().max(6000).optional(),
      toolProfile: z.enum(['bot-only', 'compact', 'moss-standard', 'moss-layout', 'atomic', 'proposal-only', 'custom', 'full']).optional(),
      attachments: z
        .array(
          z
            .object({
              name: z.string().min(1).max(256),
              mime: z.string().min(1).max(128),
              dataUrl: z.string().max(14_000_000).optional(),
            })
            .strict(),
        )
        .max(10)
        .optional(),
    })
    .strict(),
  agentHubResolveApproval: z.object({ id: z.string().min(1).max(128), decision: z.enum(['approve', 'reject']) }).strict(),
  capabilitiesList: z
    .object({
      profile: z.enum(['bot-only', 'compact', 'moss-standard', 'moss-layout', 'atomic', 'full', 'proposal-only', 'custom']).optional(),
      surface: z.enum(['/studio', '/manga', '/library', '/models', '/training']).optional(),
      enabledPacks: z.array(z.string().min(1).max(120)).max(64).optional(),
      headlessOnly: z.boolean().optional(),
      includeExternal: z.boolean().optional(),
      audience: z
        .array(z.enum(['tools', 'resources', 'images', 'text-only']))
        .max(4)
        .optional(),
      nameStyle: z.enum(['legacy-or-id', 'canonical']).optional(),
    })
    .optional(),

  // The renderer reads through this; it cannot claim another source or an approval (main sets both).
  capabilitiesExecute: z.strictObject({
    name: z.string().min(1).max(160),
    arguments: z.union([z.record(z.string(), z.unknown()), z.string().max(200_000)]).optional(),
  }),

  capabilitiesAudit: z
    .object({
      limit: z.number().int().min(1).max(200).optional(),
      conversationId: z.string().min(1).max(120).optional(),
      packId: z.string().min(1).max(120).optional(),
      actionId: z.string().min(1).max(160).optional(),
    })
    .optional(),

  mcpInfo: z
    .object({
      includeToken: z.boolean().optional(),
    })
    .optional(),

  mcpSetProfile: z.object({
    profile: z.enum(['bot-only', 'compact', 'moss-standard', 'moss-layout', 'atomic', 'full', 'proposal-only', 'custom']),
    enabledPacks: z.array(z.string().min(1).max(120)).max(64).optional(),
  }),
  settingsUpdate: z
    .object({
      theme: z.enum(['system', 'light', 'dark']),
      uiAnimation: z.enum(['system', 'on', 'off']),
      uiScale: z.enum(UI_SCALES),
      language: z.enum(['zh-CN', 'en']),
      networkMode: z.enum(['auto', 'direct', 'mirror']),
      gitMirror: z.string().max(2048).nullable(),
      pipIndex: z.string().max(2048).nullable(),
      hfEndpoint: hfEndpoint.nullable(),
      hfToken: hfToken.nullable().optional(),
      modelDownloadConcurrency: z.number().int().min(1).max(16),
      hfQueryHostId: z.string().max(120).nullable(),
      modelsRoot: z.string().max(4096).nullable(),
      modelDirectories: z
        .object({
          dit: z.string().max(4096).nullable().optional(),
          textEncoder: z.string().max(4096).nullable().optional(),
          vae: z.string().max(4096).nullable().optional(),
          support: z.string().max(4096).nullable().optional(),
          adapters: z.string().max(4096).nullable().optional(),
        })
        .optional(),
      pythonPath: z.string().max(4096).nullable(),
      torchBackend: z.enum(['auto', 'cpu', 'cuda']),
      torchIndex: z.string().max(2048).nullable(),
      desktopNotifications: z.boolean(),
      lanWebEnabled: z.boolean(),
      lanWebPort: z.number().int().min(1024).max(65535).nullable(),
      lanWebInstanceId: z.string().max(120).nullable(),
      updateChannel: z.enum(['stable', 'beta']),
      autoDownloadUpdates: z.boolean(),
      sidebarCollapsed: z.boolean(),
      onboardingState: z.enum(['pending', 'active', 'dismissed', 'completed']),
      onboardingHostId: z.string().min(1).max(80),
      onboardingModelId: z.string().min(1).max(120).nullable(),
      onboardingReusePending: z.boolean(),
      galleryRoots: z.array(z.string().max(4096)).max(20),
      homeBackground: z.string().max(4096).nullable(),
      trainerRoot: z.string().max(4096).nullable(),
      engineRoot: z.string().max(4096).nullable(),
      gbcRoot: z.string().max(4096).nullable(),
      disabledDevices: z.array(z.string().max(200)).max(64),
      deviceLabels: z.record(z.string().max(200), z.string().max(200)),
      inferenceBackend: z.enum(['runner', 'mossinfer']),
      mossInferServerPath: z.string().max(4096).nullable(),
      mossInferMemoryMode: z.enum(['min_memory', 'balanced', 'max_speed']),
      mossInferTier: z.enum(['reference', 'high', 'turbo']),
      mossInferRefreshEvery: z.number().int().min(0).max(50),
      mossInferChannel: z.enum(['stable', 'dev']),
      engineDeviceOverrides: z
        .record(z.string().min(1).max(200), z.string().regex(/^(?:(?:cu12|cu13)(?:-sm75|-sm70)?(?:-system-cuda)?|vulkan|hip)$/))
        .refine((value) => Object.keys(value).length <= 64, '最多 64 块 GPU'),
      gpuSelection: z.union([z.literal('auto'), z.object({ uuid: z.string().min(1).max(200) })]),
      gpuProfileMode: z.enum(['auto', 'custom']),
      gpuProfileOverrides: z.record(
        z.string().max(200),
        z.object({
          memoryMode: z.enum(['min_memory', 'balanced', 'max_speed']).optional(),
          tier: z.enum(['reference', 'high', 'turbo']).optional(),
        }),
      ),
      githubToken: z.string().max(200).nullable().optional(),
      remoteHostsEnabled: z.boolean(),
      trainingEnabled: z.boolean(),
      gbcEnabled: z.boolean(),
      toolHubEnabled: z.boolean(),
      externalAgentsEnabled: z.boolean(),
      unifiedAgentToolsEnabled: z.boolean(),
      mossBotEnabled: z.boolean(),
      externalImageEditEnabled: z.boolean(),
      workerHostsEnabled: z.boolean(),
      gbcProviderId: z.string().min(1).max(120).nullable(),
      languageProviderId: z.string().min(1).max(120).nullable(),
      mossBotProviderId: z.string().min(1).max(120).nullable(),
      mossBotOmpPath: z.string().max(4096).nullable(),
      gbcVersionId: z.string().min(1).max(160).nullable(),
      gbcDetector: z.enum(['owlv2', 'sam3']),
      gbcLanguage: z.enum(['auto', 'zh', 'en']),
      engineAutoUpdate: z.boolean(),
      diagnosticsConsentAsked: z.boolean(),
      diagnosticsCaptureEnabled: z.boolean(),
      diagnosticsAutoSendEnabled: z.boolean(),
      usageStatsEnabled: z.boolean(),
      agentProblemReportEnabled: z.boolean(),
    })
    .partial(),

  externalAgentPolicySet: z.strictObject({
    expectedRevision: z.number().int().min(1).optional(),
    patch: externalAgentPolicyPatchSchema,
  }),

  externalSessionBind: z.strictObject({
    sessionRef: z.string().trim().min(1).max(120),
    projectId: z.string().trim().min(1).max(128).nullable(),
    projectName: z.string().trim().max(200).optional(),
  }),

  externalSessionRevoke: z.strictObject({
    id: z.string().trim().min(1).max(128),
  }),

  externalActiveProjectSet: z.strictObject({
    projectId: z.string().trim().min(1).max(128).nullable(),
    projectName: z.string().trim().max(200).optional(),
  }),

  mossInferDownload: z.object({
    channel: z.enum(['stable', 'dev']),
    /** Package ids to install; omitted = what the plan says is missing. */
    packages: z
      .array(z.string().regex(/^(?:(?:cu12|cu13)(?:-sm75|-sm70)?(?:-system-cuda)?|vulkan|hip)$/))
      .min(1)
      .max(8)
      .optional(),
    /** Reinstall every planned package. */
    all: z.boolean().optional(),
    cudaWheels: z.boolean().optional(),
    releaseTag: z.string().min(1).max(120).optional(),
  }),

  enginePlan: z
    .object({
      refresh: z.boolean().optional(),
      channel: z.enum(['stable', 'dev']).optional(),
      releaseTag: z.string().min(1).max(120).optional(),
    })
    .optional(),

  engineVersionId: z.object({ id: z.string().min(1).max(240) }),
  engineSelectDirectory: z.object({ path: pathLike }),

  onboardingStatus: z.object({ hostId: z.string().min(1).max(80).optional() }).optional(),

  gitBranches: z
    .object({
      source: urlLike.optional(),
    })
    .optional(),

  gitCommits: z.object({
    branch: z.string().min(1).max(120),
    limit: z.number().int().min(1).max(200).default(60),
    source: urlLike.optional(),
  }),

  instanceCreate: z.object({
    branch: z.string().min(1).max(120),
    commit: z.string().regex(/^[0-9a-f]{7,40}$/),
    name: z.string().min(1).max(60).optional(),
    runtimeMode: z.enum(['shared', 'isolated']).default('shared'),
    source: urlLike.optional(),
    hostId: z.string().max(80).optional(),
  }),

  instanceRemoteHost: z.object({
    hostId: z.string().min(1).max(80),
    source: urlLike.optional(),
  }),

  instanceRemoteCommits: z.object({
    hostId: z.string().min(1).max(80),
    branch: z.string().min(1).max(120),
    limit: z.number().int().min(1).max(200).default(80),
    source: urlLike.optional(),
  }),

  instanceDelete: z.object({
    id: z.string().min(1).max(120),
    keepOutputs: z.boolean().default(true),
  }),

  modelBundle: z.object({ id: z.string().min(1).max(160) }),

  modelSourcesAdd: z.object({
    path: z.string().trim().min(1).max(4096).optional(),
    kind: z.enum(['comfyui', 'webui', 'forge', 'custom']).optional(),
    id: z.string().min(1).max(80).optional(),
  }),
  modelSourcesRemove: z.object({ id: z.string().min(1).max(80) }),

  modelsScan: z.object({
    directory: z.string().trim().max(4096).optional(),
  }),

  modelsSpace: z.object({ modelIds: z.array(z.string().min(1).max(160)).max(64) }),

  modelsSaveCombination: z.object({
    id: z.string().min(1).max(160).optional(),
    name: z.string().trim().min(1).max(80),
    components: z.object({
      dit: z.string().min(1).max(160),
      textEncoder: z.string().min(1).max(160),
      vae: z.string().min(1).max(160),
    }),
  }),

  modelsDeleteCombination: z.object({ id: z.string().min(1).max(160) }),

  /** Dropped files and folders; a drop of a whole folder tree is still one path. */
  modelsImport: z.object({ paths: z.array(pathLike).min(1).max(500) }),
  modelsImportPick: z.object({ kind: z.enum(['files', 'folder']) }),
  modelsRelocate: z.object({ bundleId: z.string().min(1).max(160) }),
  modelsForget: z.object({ bundleId: z.string().min(1).max(160) }),

  modelsRegisterScan: z.object({
    items: z
      .array(
        z.object({
          path: pathLike,
          role: z.enum(['dit', 'text_encoder', 'vae', 'support', 'full']),
          name: z.string().max(260).optional(),
          relativePath: z.string().max(4096).optional(),
          layout: z.enum(['comfyui-single-file', 'diffusers-folder']).optional(),
        }),
      )
      .min(1)
      .max(2000),
  }),

  instanceModelBinding: z.object({
    id: z.string().min(1).max(120),
    binding: z
      .object({
        bundleId: z.string().min(1).max(160),
        dit: z.string().min(1).max(160),
        textEncoder: z.string().min(1).max(160),
        vae: z.string().min(1).max(160),
      })
      .nullable(),
  }),
  instanceAdapters: z.object({
    id: z.string().min(1).max(120),
    bindings: z
      .array(
        z.object({
          id: z.string().min(1).max(160),
          enabled: z.boolean(),
          strength: z.number().min(0).max(4),
        }),
      )
      .max(200),
  }),

  instanceUpdate: z.object({
    id: z.string().min(1).max(120),
    commit: z.string().regex(/^[0-9a-f]{7,40}$/),
  }),

  instanceId: z.object({ id: z.string().min(1).max(120) }),

  instanceOpen: z.object({ id: z.string().min(1).max(120) }),

  runtimeInstall: z.object({ instanceId: z.string().min(1).max(120) }),

  download: z.object({
    kind: z.enum(['model', 'adapter']),
    id: z.string().min(1).max(160),
  }),

  modelPause: z.object({ taskId: z.string().min(1).max(160) }),

  downloadDelete: z.object({
    kind: z.enum(['model', 'adapter']),
    id: z.string().min(1).max(160),
  }),

  announcementsDismiss: z.object({ id: z.string().min(1).max(120) }),

  windowControl: z.object({ action: z.enum(['minimize', 'toggle-maximize', 'close', 'state']) }),

  windowOpen: z.object({
    kind: z.enum(['studio', 'trainer']),
    route: z
      .string()
      .regex(/^\/[a-z0-9/_-]*(?:\?instanceId=[a-z0-9._%~-]+)?$/i)
      .max(120)
      .optional(),
  }),

  copyText: z.object({ text: z.string().max(4096) }),

  updateSetChannel: z.object({ channel: z.enum(UPDATE_CHANNELS) }),

  /** update:set-auto-download and update:restart-when-idle. */
  updateToggle: z.object({ enabled: z.boolean() }),

  trainerCommits: z.object({
    branch: z.string().min(1).max(120),
    limit: z.number().int().min(1).max(200).default(80),
  }),

  trainerHostSave: hostSaveSchema,

  trainerHostRemove: z.object({ id: z.string().min(1).max(80) }),

  trainerHostTest: z.object({ id: z.string().min(1).max(80) }),

  hostsList: z.object({}).optional(),

  hostSave: hostSaveSchema,

  remoteResourceInspect: z.object({
    hostId: z.string().min(1).max(120),
    kind: z.enum(['engine', 'models', 'outputs']),
    path: z.string().min(1).max(4096),
  }),
  remoteResourceRemove: z.object({ hostId: z.string().min(1).max(120), path: z.string().min(1).max(4096) }),

  modelsRemoteInventory: z.object({ hostId: z.string().min(1).max(120), modelsRoot: z.string().max(4096).optional() }),

  modelsRemoteDownload: z.object({ hostId: z.string().min(1).max(120), modelId: z.string().min(1).max(200) }),
  modelsRemoteDelete: z.object({ hostId: z.string().min(1).max(120), ids: z.array(z.string().min(1).max(200)).min(1).max(50) }),
  remoteDownloadsRefresh: z.object({ hostId: z.string().min(1).max(120) }),
  remoteDownloadControl: z.object({
    hostId: z.string().min(1).max(120),
    taskId: z.string().min(1).max(400),
    operation: z.enum(['pause', 'resume', 'cancel']),
  }),

  hostUpdatePaths: z.object({
    id: z.string().min(1).max(120),
    engineRoot: z.string().max(4096).optional(),
    outputRoot: z.string().max(4096).optional(),
    modelsRoot: z.string().max(4096).optional(),
    modelPath: z.string().max(4096).optional(),
  }),

  hostId: z.object({ id: z.string().min(1).max(80) }),

  trainerRemoteHost: z.object({ hostId: z.string().min(1).max(80) }),

  trainerRemoteCommits: z.object({
    hostId: z.string().min(1).max(80),
    branch: z.string().min(1).max(120),
    limit: z.number().int().min(1).max(200).default(80),
  }),

  trainerRemoteCreate: z.object({
    hostId: z.string().min(1).max(80),
    branch: z.string().min(1).max(120),
    commit: z.string().min(7).max(64),
    name: z.string().max(120).optional(),
  }),

  trainerRemoteVersion: z.object({
    hostId: z.string().min(1).max(80),
    versionId: z.string().min(1).max(160),
  }),

  trainerCreate: z.object({
    branch: z.string().min(1).max(120),
    commit: z.string().min(7).max(64),
    name: z.string().max(120).optional(),
  }),

  trainerId: z.object({ id: z.string().min(1).max(120) }),

  launchRow: z.object({
    id: z.string().min(1).max(120),
    caseId: z.string().max(120).optional(),
    caseName: z.string().max(240),
    instanceId: z.string().min(1).max(160),
    instanceName: z.string().max(240),
    workspace: z.literal('clover'),
    deviceId: z.string().max(160),
    profile: z.enum(['base', 'dmd8']),
    jobId: z.string().max(160).optional(),
    state: z.enum(['queued', 'starting', 'running', 'stopped', 'failed']),
    queuedAt: z.string(),
    startedAt: z.string().optional(),
    error: z.string().max(2000).optional(),
  }),

  launchRowId: z.object({ id: z.string().min(1).max(120) }),

  aiProviderSave: z.object({
    id: z.string().max(120).optional(),
    name: z.string().min(1).max(80),
    kind: z.enum(['openai', 'anthropic', 'gemini', 'ollama']),
    baseUrl: z.string().url().max(2048),
    model: z.string().min(1).max(200),
    apiKey: z.string().max(4096).optional(),
    temperature: z.number().min(0).max(2).optional(),
  }),

  engineRemoteStatus: z.object({ hostId: z.string().min(1).max(80), refreshCuda: z.boolean().optional() }),

  enginePrepareRemoteModel: z.object({ hostId: z.string().min(1).max(80), repo: z.string().min(1).max(200).optional() }),

  engineInstallRemote: z.object({
    hostId: z.string().min(1).max(80),
    channel: z.enum(['stable', 'dev']).optional(),
    flavour: z.enum(['cu12', 'cu13']).optional(),
    variant: z.enum(['system-cuda', 'bundled']).optional(),
    architecture: z.enum(['auto', 'standard', 'sm75', 'sm70']).optional(),
    releaseTag: z.string().min(1).max(120).optional(),
  }),

  engineSystemCuda: z.object({}).strict(),

  mossInferCudaLibs: z.object({}).strict(),

  gbcCommits: z.object({ branch: z.string().min(1).max(200), limit: z.number().int().min(1).max(200).optional() }),
  gbcVersionCreate: z.object({
    branch: z.string().min(1).max(200),
    commit: z.string().min(7).max(64),
    name: z.string().max(120).optional(),
  }),
  gbcVersionRemove: z.object({ id: z.string().min(1).max(160) }),

  gbcStatusQuery: z.object({ versionId: z.string().max(160).optional(), fresh: z.boolean().optional() }),
  gbcParse: z.object({ runId: z.string().min(1).max(80), path: z.string().min(1).max(4096) }),
  gbcCancel: z.object({ runId: z.string().min(1).max(80) }),
  gbcListImages: z.object({ folder: z.string().min(1).max(4096) }),
  gbcThumbnails: z.object({ paths: z.array(z.string().max(4096)).max(120), width: z.number().int().min(32).max(1600).default(160) }),
  gbcInstallEnv: z.object({ versionId: z.string().min(1).max(160) }),

  gbcRun: z
    .object({
      folder: z.string().max(4096).optional(),
      files: z.array(z.string().max(4096)).max(2000).optional(),
      providerId: z.string().min(1).max(120),
      detector: z.enum(['owlv2', 'sam3']).default('owlv2'),
      versionId: z.string().max(160).optional(),
      sidecarJson: z.boolean().optional(),
      sidecarTxt: z.boolean().optional(),
    })
    .refine((value) => Boolean(value.folder?.trim() || value.files?.length), { message: '需要选择图片目录或图片文件' }),

  gbcJobStart: z
    .object({
      folder: z.string().max(4096).optional(),
      files: z.array(z.string().max(4096)).max(2000).optional(),
      providerId: z.string().min(1).max(120),
      detector: z.enum(['owlv2', 'sam3']).default('owlv2'),
      versionId: z.string().max(160).nullish(),
      language: z.enum(['auto', 'zh', 'en']).optional(),
      destination: z.enum(['studio', 'training']).optional(),
      preset: z.enum(['small', 'mid', 'large']).optional(),
      program: z.enum(['standard', 'nest']).optional(),
      trainingId: z.string().min(1).max(80).optional(),
      fresh: z.boolean().optional(),
    })
    .refine((value) => Boolean(value.folder?.trim() || value.files?.length), { message: '需要选择图片目录或图片文件' }),
  gbcJobQuery: z.object({ jobId: z.string().min(1).max(80) }),

  aiChat: z
    .object({
      providerId: z.string().min(1).max(120),
      conversationId: z.string().max(120).optional(),
      message: z.string().max(32000).optional(),
      regenerate: z.boolean().optional(),
      context: z.string().max(16000).optional(),
      mode: z.enum(['auto', 'advanced']).optional(),
    })
    .refine((value) => Boolean(value.regenerate || value.message?.trim()), { message: '需要消息或重新生成标记' }),

  aiComplete: z.object({
    providerId: z.string().min(1).max(120).optional(),
    system: z.string().min(1).max(16000),
    prompt: z.string().min(1).max(64000),
  }),

  mangaId: z.object({ id: z.string().min(1).max(120) }),
  mangaSave: mangaSeriesSaveSchema,
  mangaExport: z.object({
    title: z.string().min(1).max(120),
    chapterNumber: z.number().int().min(1).max(9999),
    pages: z.array(z.instanceof(Uint8Array)).min(1).max(200),
  }),

  aiToolResult: z.object({
    callId: z.string().min(1).max(200),
    result: z.object({
      ok: z.boolean(),
      content: z.string().max(200_000),
    }),
  }),

  /** The user answered a card the Agent put in the chat. */
  aiCardAnswer: z.object({
    conversationId: z.string().min(1).max(120),
    messageId: z.string().min(1).max(120),
    answer: agentCardAnswerSchema,
  }),

  aiConversationTitle: z.object({
    id: z.string().min(1).max(120),
    title: z.string().min(1).max(120),
  }),

  projectId: z.object({ id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/) }),

  projectLayer: z.object({
    id: z.string().min(1).max(120),
    kind: z.enum(['object', 'character', 'text']),
    caption: z.string().max(4000),
    text: z.string().max(4000).optional(),
    bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
    visible: z.boolean(),
    locked: z.boolean(),
    opacity: z.number().min(0).max(1),
  }),

  projectSave: z.object({
    id: z.string().max(120).optional(),
    name: z.string().min(1).max(200),
    canvases: z.array(projectCanvasSchema).max(1000),
    selectedCanvasId: z.string().max(120).optional(),
    seriesId: z.string().max(120).optional(),
    page: z.number().int().min(1).max(9999).optional(),
    /** Mask files the window's undo history still holds: a save must not prune them. */
    keepMasks: z.array(z.string().min(1).max(4096)).max(2000).optional(),
  }),

  caseSave: z.object({
    id: z.string().max(80).optional(),
    name: z.string().max(120).optional(),
    instanceId: z.string().min(1).max(120),
    workspace: z.literal('clover'),
    deviceId: z.string().min(1).max(120),
    profile: z.enum(['base', 'dmd8']),
  }),

  caseRemove: z.object({ id: z.string().min(1).max(80) }),

  sshTerminalOpen: z.object({ hostId: z.string().min(1).max(80) }),
  sshTerminalInput: z.object({ id: z.string().min(1).max(120), data: z.string().max(65536) }),
  sshTerminalClose: z.object({ id: z.string().min(1).max(120) }),

  jobStart: z
    .object({
      instanceId: z.string().min(1).max(120),
      prompt: z.string().max(32768),
      negativePrompt: z.string().max(8192).default(''),
      width: z.number().int().min(MIN_DIMENSION).max(MAX_DIMENSION).multipleOf(DIMENSION_STEP),
      height: z.number().int().min(MIN_DIMENSION).max(MAX_DIMENSION).multipleOf(DIMENSION_STEP),
      steps: z.number().int().min(1).max(100),
      cfg: z.number().min(0).max(20),
      seed: z.number().int().min(0).max(4294967295),
      profile: z.enum(['base', 'dmd8']).default('base'),
      mode: z.enum(['runner', 'simulate']).default('runner'),
      caseId: z.string().max(80).optional(),
      caseName: z.string().max(120).optional(),
      workspace: z.literal('clover').optional(),
      deviceId: z.string().max(120).optional(),
      kind: z.enum(['inference', 'training']).optional(),
    })
    .refine(withinPixelBudget, PIXEL_BUDGET_MESSAGE),

  jobId: z.object({ id: z.string().min(1).max(120) }),

  engineFeatures: z.object({
    deviceUuid: z.string().min(1).max(200).optional(),
    hostId: z.string().min(1).max(80).optional(),
  }),

  /** A picture file by path, or its bytes (a paste, a browser drop). */
  studioImportImage: z
    .object({
      projectId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/, 'Project 无效'),
      path: pathLike.optional(),
      bytes: z.instanceof(Uint8Array).optional(),
    })
    .refine((value) => Boolean(value.path) !== Boolean(value.bytes), '需要图片路径或图片内容（二选一）'),

  studioSaveMask: z.object({
    projectId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/, 'Project 无效'),
    canvasId: z.string().min(1).max(120),
    png: z.instanceof(Uint8Array),
    /** The mask this one replaces on the canvas (deleted when nothing else uses it). */
    replaces: z.string().min(1).max(4096).optional(),
  }),

  controlAdapterRemove: z.object({ id: z.string().min(1).max(200) }),

  jobInput: z.object({
    id: z.string().min(1).max(120),
    text: z.string().max(4096),
  }),

  diagnosticsDismiss: z.object({ id: z.string().min(1).max(120) }),

  feedbackPreviewManual: z
    .object({
      eventId: z.string().uuid(),
      type: z.enum(['bug', 'idea', 'other']),
      message: z.string().max(32_768),
      contact: z.string().max(1024).optional(),
      includeSystem: z.boolean(),
      includeLastFailure: z.boolean(),
    })
    .strict(),

  feedbackSubmitManual: z
    .object({
      eventId: z.string().uuid(),
      type: z.enum(['bug', 'idea', 'other']),
      message: z.string().max(32_768),
      contact: z.string().max(1024).optional(),
      includeSystem: z.boolean(),
      includeLastFailure: z.boolean(),
    })
    .strict(),

  feedbackReportRendererError: z
    .object({
      source: z.enum(['error_boundary', 'window_error', 'unhandled_rejection', 'generate_submit']),
      kind: z.string().min(1).max(128),
      summary: z.string().min(1).max(2048),
      scene: z.string().max(256).optional(),
      operation: z.enum(['load', 'submit', 'save', 'retry', 'render', 'recover', 'boot', 'resume']).optional(),
      stage: z.enum(['prepare', 'request', 'response', 'render', 'recovery']).optional(),
      outcome: z.enum(['failed', 'timeout', 'cancelled']).optional(),
      statusClass: z.enum(['4xx', '5xx']).optional(),
      durationMs: z.number().int().min(0).max(600_000).optional(),
    })
    .strict(),

  feedbackSendPending: z.object({ id: z.string().min(1).max(120) }).strict(),

  feedbackDiscardPending: z.object({ id: z.string().min(1).max(120) }).strict(),

  feedbackRecordUsage: z
    .object({
      flow: z.enum(['setup', 'generate', 'export']),
      outcome: z.enum(['ok', 'recovered', 'failed', 'cancelled']),
    })
    .strict(),

  feedbackReportAgentProblem: z
    .object({
      source: z.enum(['assistant', 'mcp']),
      category: z.enum(['bug', 'tool_error', 'engine_error', 'model_error', 'ui_error', 'other']),
      summary: z.string().trim().min(1).max(512),
      operation: z.enum(['load', 'submit', 'save', 'retry', 'render', 'recover', 'boot', 'resume']),
      stage: z.enum(['prepare', 'request', 'response', 'render', 'recovery']),
      outcome: z.enum(['failed', 'timeout', 'cancelled']),
      details: z.string().trim().max(1024).optional(),
    })
    .strict(),

  galleryList: z.object({
    cursor: z.string().max(32).optional(),
    limit: z.number().int().min(1).max(120).default(48),
    query: z.string().max(200).optional(),
    root: z.string().max(4096).optional(),
    /** Only images generated for this Studio project. */
    projectId: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/)
      .optional(),
    /** Only images modified at or after this time (ms since epoch). */
    since: z.number().int().min(0).optional(),
  }),

  galleryItem: z.object({ path: pathLike }),

  galleryReveal: z.object({ path: pathLike }),

  galleryTrash: z.object({ path: pathLike }),

  galleryCopyImage: z.object({ path: pathLike }),

  gallerySaveAs: z.object({ path: pathLike }),

  galleryExport: z.object({
    paths: z.array(pathLike).min(1).max(10_000),
    /** Also copy each picture's JSON sidecar (生成参数). */
    withParams: z.boolean().default(false),
  }),

  galleryStartDrag: z.object({ paths: z.array(pathLike).min(1).max(1000) }),

  pickImages: z.object({ title: z.string().max(120).optional() }),

  pickDialog: z.object({
    kind: z.enum(['folder', 'image', 'file', 'model']).default('folder'),
    title: z.string().max(120).optional(),
  }),

  openPath: z.object({ path: pathLike }),

  openExternal: z.object({ url: urlLike }),

  mossBotSend: z
    .object({
      threadId: z.string().min(1).max(120).optional(),
      message: z.string().max(40_000),
      attachments: z.array(pathLike).max(8).optional(),
      contextRefs: z
        .array(
          z
            .object({
              id: z.string().min(1).max(120),
              kind: z.enum(['canvas', 'sticky', 'bookmark']),
              targetId: z.string().min(1).max(160),
              title: z.string().min(1).max(200),
              subtitle: z.string().max(120).optional(),
              preview: z.string().max(1200),
              payload: z.string().max(16_000),
            })
            .strict(),
        )
        .max(12)
        .optional(),
      steer: z.boolean().optional(),
    })
    .strict()
    .superRefine((val, ctx) => {
      if (!val.message.trim() && !(val.contextRefs?.length ?? 0) && !(val.attachments?.length ?? 0)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: '消息、引用或图片不能同时为空', path: ['message'] })
      }
    }),

  mossBotThreadCreate: z
    .object({
      scope: z
        .discriminatedUnion('type', [
          z.object({ type: z.literal('global') }).strict(),
          z.object({ type: z.literal('project'), projectId: z.string().min(1).max(120) }).strict(),
        ])
        .optional(),
    })
    .strict()
    .optional(),
  mossBotThreadActivate: z.object({ threadId: z.string().min(1).max(120) }).strict(),
  mossBotThreadProviderSet: z.object({ threadId: z.string().min(1).max(120), providerId: z.string().min(1).max(120).nullable() }).strict(),
  mossBotAgentModeSet: z.object({ mode: z.enum(['standard', 'chat', 'omp']) }).strict(),

  mossBotStop: z
    .object({
      threadId: z.string().min(1).max(120).optional(),
    })
    .strict(),

  mossBotBoardCreate: z
    .object({
      title: z.string().trim().min(1).max(120),
    })
    .strict(),

  mossBotBoardId: z
    .object({
      boardId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/, '画板编号无效'),
      title: z.string().trim().min(1).max(120).optional(),
    })
    .strict(),

  mossBotCardUpsert: z
    .object({
      boardId: z.string().min(1).max(120).optional(),
      card: z
        .object({
          id: z.string().min(1).max(120).optional(),
          kind: z.enum(['note', 'prompt', 'image', 'checklist', 'task', 'custom']).optional(),
          title: z.string().max(200).optional(),
          summary: z.string().max(1000).optional(),
          body: z.string().max(40_000).optional(),
          tone: z.enum(['surface', 'accent', 'ok', 'warn', 'danger']).optional(),
          x: z.number().finite().min(-100_000).max(100_000).optional(),
          y: z.number().finite().min(-100_000).max(100_000).optional(),
          w: z.number().finite().min(180).max(1200).optional(),
          h: z.number().finite().min(100).max(1200).optional(),
          expanded: z.boolean().optional(),
          pinned: z.boolean().optional(),
          imagePath: pathLike.optional(),
          studioProjectId: z.string().max(120).optional(),
          studioCanvasId: z.string().max(120).optional(),
          negativePrompt: z.string().max(10_000).optional(),
          sizeHint: z.string().max(64).optional(),
          checklist: z
            .array(z.object({ id: z.string().min(1).max(64), text: z.string().max(400), done: z.boolean() }).strict())
            .max(100)
            .optional(),
          badge: z.string().max(40).optional(),
          fields: z
            .array(
              z
                .object({
                  id: z.string().min(1).max(64),
                  label: z.string().max(60),
                  value: z.string().max(4000),
                  multiline: z.boolean().optional(),
                  fieldType: z.enum(['text', 'textarea', 'tags', 'checklist']).optional(),
                })
                .strict(),
            )
            .max(24)
            .optional(),
          templateId: z.string().max(80).optional(),
          threadId: z.string().max(120).optional(),
          taskStatus: z.enum(['idle', 'running', 'done', 'error']).optional(),
        })
        .strict(),
    })
    .strict(),

  mossBotCardDelete: z
    .object({
      boardId: z.string().min(1).max(120).optional(),
      cardId: z.string().min(1).max(120),
    })
    .strict(),

  mossBotLinkToggle: z
    .object({
      boardId: z.string().min(1).max(120).optional(),
      fromId: z.string().min(1).max(120),
      toId: z.string().min(1).max(120),
      label: z.string().max(80).optional(),
    })
    .strict(),

  mossBotImportImage: z
    .object({
      path: pathLike,
    })
    .strict(),

  mossBotTemplateSave: z
    .object({
      id: z.string().trim().min(1).max(80).optional(),
      name: z.string().trim().min(1).max(60),
      badge: z.string().trim().min(1).max(32),
      tone: z.enum(['surface', 'accent', 'ok', 'warn', 'danger']).optional(),
      description: z.string().max(160).optional(),
      icon: z.string().trim().min(1).max(40).optional(),
      fields: z
        .array(
          z
            .object({
              label: z.string().trim().min(1).max(60),
              placeholder: z.string().max(120).optional(),
              multiline: z.boolean().optional(),
              fieldType: z.enum(['text', 'textarea', 'tags', 'checklist']).optional(),
            })
            .strict(),
        )
        .max(20),
      defaultBody: z.string().max(10_000).optional(),
    })
    .strict(),

  mossBotTemplateDelete: z
    .object({
      id: z.string().trim().min(1).max(80),
    })
    .strict(),

  mossBotTemplateOverrideSave: z
    .object({
      id: z.string().trim().min(1).max(80),
      name: z.string().trim().min(1).max(60).optional(),
      badge: z.string().trim().min(1).max(32).optional(),
      tone: z.enum(['surface', 'accent', 'ok', 'warn', 'danger']).optional(),
      description: z.string().max(160).optional(),
      icon: z.string().trim().min(1).max(40).optional(),
      hidden: z.boolean().optional(),
      fields: z
        .array(
          z
            .object({
              label: z.string().trim().min(1).max(60),
              placeholder: z.string().max(120).optional(),
              multiline: z.boolean().optional(),
              fieldType: z.enum(['text', 'textarea', 'tags', 'checklist']).optional(),
            })
            .strict(),
        )
        .max(20)
        .optional(),
      defaultBody: z.string().max(10_000).optional(),
    })
    .strict(),

  mossBotTemplateOverrideReset: z
    .object({
      id: z.string().trim().min(1).max(80),
    })
    .strict(),

  mossBotSkillSave: z
    .object({
      slug: z.string().trim().min(1).max(80).optional(),
      name: z.string().trim().min(1).max(80),
      description: z.string().trim().min(1).max(240),
      content: z.string().trim().min(1).max(40_000),
      enabled: z.boolean().optional(),
    })
    .strict(),

  mossBotSkillDistill: z
    .object({
      slug: z.string().trim().min(1).max(80).optional(),
      name: z.string().trim().min(1).max(80),
      description: z.string().trim().min(1).max(240),
      content: z.string().trim().min(1).max(40_000),
      derivedFrom: z
        .array(z.string().regex(/^(?:profile|topic:[a-z0-9][a-z0-9_-]{0,79}|lesson:les-[a-z0-9-]{1,32})$/, '记忆来源标识无效'))
        .min(1)
        .max(24),
      evidenceSummary: z.string().trim().min(1).max(400),
    })
    .strict(),

  mossBotSkillToggle: z
    .object({
      slug: z.string().trim().min(1).max(80),
      enabled: z.boolean(),
    })
    .strict(),

  mossBotSkillDelete: z
    .object({
      slug: z.string().trim().min(1).max(80),
    })
    .strict(),

  mossBotPermissionSet: z
    .object({
      mode: z.enum(['readonly', 'plan', 'confirm', 'auto']),
    })
    .strict(),

  mossBotThinkingSet: z
    .object({
      level: z.enum(['off', 'low', 'medium', 'high', 'xhigh', 'auto']),
    })
    .strict(),

  mossBotStatsGet: z
    .object({
      threadId: z.string().min(1).max(120).optional(),
    })
    .strict()
    .optional(),

  mossBotCompact: z
    .object({
      threadId: z.string().min(1).max(120).optional(),
    })
    .strict()
    .optional(),

  mossBotSelfEditSet: z
    .object({
      enabled: z.boolean(),
    })
    .strict(),

  mossBotMemorySaveProfile: z
    .object({
      profile: z.string().max(20_000),
    })
    .strict(),

  mossBotMemorySaveTopic: z
    .object({
      slug: z.string().trim().min(1).max(120).optional(),
      title: z.string().trim().min(1).max(120),
      content: z.string().max(40_000),
      scope: z.enum(['global', 'project']).optional(),
      projectId: z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,128}$/, '项目编号无效')
        .optional(),
    })
    .strict(),

  mossBotMemoryForgetTopic: z
    .object({
      slug: z.string().trim().min(1).max(120),
      scope: z.enum(['global', 'project']).optional(),
      projectId: z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,128}$/, '项目编号无效')
        .optional(),
    })
    .strict(),

  mossBotMemoryLessonAdd: z
    .object({
      summary: z.string().trim().min(1).max(600),
      context: z.string().max(600).optional(),
      scope: z.enum(['global', 'project']).optional(),
      projectId: z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,128}$/, '项目编号无效')
        .optional(),
      tags: z.array(z.string().trim().min(1).max(32)).max(16).optional(),
    })
    .strict(),

  mossBotMemoryLessonUpdate: z
    .object({
      id: z.string().regex(/^les-[a-z0-9-]{1,32}$/, '经验编号无效'),
      summary: z.string().trim().min(1).max(600).optional(),
      context: z.string().max(600).optional(),
      scope: z.enum(['global', 'project']).optional(),
      projectId: z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,128}$/, '项目编号无效')
        .optional(),
      tags: z.array(z.string().trim().min(1).max(32)).max(16).optional(),
      status: z.enum(['active', 'promoted', 'archived']).optional(),
      expectedRevision: z.string().trim().min(1).max(160).optional(),
    })
    .strict()
    .refine((v) => v.summary !== undefined || v.status !== undefined || v.tags !== undefined || v.context !== undefined, {
      message: '请至少指定一项要更新的经验字段',
    }),

  mossBotMemoryLessonDelete: z
    .object({
      id: z.string().regex(/^les-[a-z0-9-]{1,32}$/, '经验编号无效'),
      scope: z.enum(['global', 'project']).optional(),
      projectId: z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,128}$/, '项目编号无效')
        .optional(),
    })
    .strict(),

  mossBotMemoryProjectGet: z
    .object({
      projectId: z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,128}$/, '项目编号无效')
        .optional(),
    })
    .strict(),

  mossBotMemorySummarySave: z
    .object({
      projectId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/, '项目编号无效'),
      summary: z.string().max(4096),
    })
    .strict(),

  mossBotBookmarksSetBuiltins: z
    .object({
      visibleBuiltins: z.array(z.enum(['library', 'host', 'model', 'memory', 'skills', 'templates', 'console'])).max(7),
    })
    .strict(),

  mossBotBookmarkUpsert: z
    .object({
      id: z
        .string()
        .regex(/^bmk-[a-z0-9-]{1,32}$/, '书签编号无效')
        .optional(),
      kind: z.enum(['reminder', 'status', 'note', 'pinned-sticky']),
      title: z.string().trim().min(1).max(24),
      detail: z.string().max(1000).default(''),
      tone: z.enum(['surface', 'accent', 'ok', 'warn', 'danger']).default('accent'),
      dueHint: z.string().trim().max(16).optional(),
      stickyId: z.string().trim().min(1).max(80).optional(),
      boardId: z.string().trim().min(1).max(80).optional(),
    })
    .strict()
    .refine((value) => value.kind !== 'pinned-sticky' || Boolean(value.stickyId && value.boardId), {
      message: '钉选便利贴需要指定便利贴与画板编号',
    }),

  mossBotBookmarkRemove: z
    .object({
      id: z.string().regex(/^bmk-[a-z0-9-]{1,32}$/, '书签编号无效'),
    })
    .strict(),

  mossBotResolveApproval: z
    .object({
      id: z.string().min(1).max(120),
      decision: z.enum(['approve', 'reject']),
    })
    .strict(),

  mossBotEventsSince: z
    .object({
      seq: z.number().int().min(0).default(0),
    })
    .strict(),

  mossBotOmpInstall: z.object({}).strict().optional(),

  mossBotProjectGet: z
    .object({
      projectId: z.string().regex(/^[A-Za-z0-9_-]{1,75}$/, '项目编号无效'),
      title: z.string().max(120).optional(),
    })
    .strict(),

  mossBotProjectInit: z
    .object({
      projectId: z.string().regex(/^[A-Za-z0-9_-]{1,75}$/, '项目编号无效'),
      title: z.string().max(120).optional(),
      preset: z.enum(['paint', 'manga', 'lab', 'full', 'custom']).optional(),
      packs: z
        .array(z.enum(['core', 'studio', 'manga', 'compute', 'review']))
        .max(5)
        .optional(),
    })
    .strict(),

  mossBotProjectPacksSet: z
    .object({
      projectId: z.string().regex(/^[A-Za-z0-9_-]{1,75}$/, '项目编号无效'),
      preset: z.enum(['paint', 'manga', 'lab', 'full', 'custom']).optional(),
      packs: z
        .array(z.enum(['core', 'studio', 'manga', 'compute', 'review']))
        .max(5)
        .optional(),
      title: z.string().max(120).optional(),
    })
    .strict()
    .refine((value) => value.packs !== undefined || (value.preset !== undefined && value.preset !== 'custom'), {
      message: '需要指定具体的工具集预设或模块列表',
    }),

  mossBotProjectFoldNow: z
    .object({
      projectId: z.string().regex(/^[A-Za-z0-9_-]{1,75}$/, '项目编号无效'),
    })
    .strict(),

  mossBotProjectBoardAdd: z
    .object({
      projectId: z.string().regex(/^[A-Za-z0-9_-]{1,75}$/, '项目编号无效'),
      title: z.string().trim().min(1).max(60),
      projectTitle: z.string().max(120).optional(),
    })
    .strict(),

  mossBotProjectBoardSelect: z
    .object({
      projectId: z.string().regex(/^[A-Za-z0-9_-]{1,75}$/, '项目编号无效'),
      boardId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/, '画板编号无效'),
    })
    .strict(),
}

export type Schemas = typeof schemas
