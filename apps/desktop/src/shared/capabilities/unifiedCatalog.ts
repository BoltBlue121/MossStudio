import type { ActionEffect, ActionScope, ActionTarget, PolicyGate } from './protocol'
import type { CapabilityRegistry } from './registry'
import { assertUniqueWireNames, fromWireName, toWireName } from './wire'

/**
 * Unified 65-tool Agent Capability Catalog (143 legacy entries -> 61 business
 * tools + 4 risk-tiered meta gateways, lazy first-screen <= 9 tools).
 *
 * Single source of truth shared across Moss Bot (OMP RPC), External Agents
 * (MCP JSON-RPC) and the unified ToolDomainPicker UI. Every business domain is
 * fully isomorphic across callers and controlled by caller-specific opt-in
 * domain grants & permission modes; only structural non-reentrant endpoints
 * (`assistant.ask`, `bot.agent.*`, `delegate.*`) carry caller restrictions.
 */

export type ToolDomainId =
  | 'board'
  | 'review'
  | 'workspace'
  | 'project'
  | 'assets'
  | 'memory'
  | 'skills'
  | 'models'
  | 'compute'
  | 'manga'
  | 'training'
  | 'system'
  | 'delegation'
  | 'gateway'

export type ToolDeliveryMode = 'lazy' | 'direct'

export type AgentPermissionMode = 'readonly' | 'plan' | 'confirm' | 'auto'

export type GatewayChannelId = 'tools.read' | 'tools.apply' | 'tools.maintain'

export type CallerRestriction = 'assistant-only' | 'external-only' | 'moss-bot-only'

export interface ToolDomainDescriptor {
  id: ToolDomainId
  group: string
  label: string
  description: string
  /** Optional dependency domains that must also be active when this domain is enabled. */
  requiresDomains?: readonly ToolDomainId[]
  /** Optional settings feature flag gating this entire domain. */
  featureFlag?: string
  /** Domains marked sensitive are never auto-enabled by a "select all" shortcut. */
  sensitive?: boolean
  /** Always kept available for tool discovery & routing. */
  alwaysOn?: boolean
}

export const TOOL_DOMAIN_DEFINITIONS: readonly ToolDomainDescriptor[] = [
  { id: 'board', group: '画板与创作', label: '画板创作', description: '读取画板、卡片、区域、采样、连线、生图与外接重绘' },
  { id: 'review', group: '画板与创作', label: '审片与拆区域', description: 'GBC 看图拆区域与出图审片结论' },
  { id: 'workspace', group: '工作台', label: '便利贴与书签', description: '无限便利贴画板、自定义模板与顶端书签' },
  { id: 'project', group: '项目与资产', label: '项目管理', description: '创建、打开、保存、重命名、导入图片与删除项目' },
  { id: 'assets', group: '项目与资产', label: '作品库', description: '浏览作品、查看详情、多模态看图与移入回收站' },
  {
    id: 'memory',
    group: '分层记忆与技能',
    label: '分层记忆',
    description: 'L2 项目隔离记忆、L3 全局画像/主题与 L4 经验教训',
    sensitive: true,
  },
  { id: 'skills', group: '分层记忆与技能', label: '指南与技能', description: '官方 MOSS 指南、自定义技能与从记忆提炼草稿' },
  { id: 'models', group: '算力与模型', label: '模型库', description: '查询模型目录、已装模型、安装与下载队列控制' },
  { id: 'compute', group: '算力与模型', label: '算力与远端主机', description: '引擎/显卡状态、SSH/Worker 主机与远端部署', sensitive: true },
  { id: 'manga', group: '漫画与训练', label: '漫画连载', description: '漫画系列读写与删除', requiresDomains: ['board'] },
  {
    id: 'training',
    group: '漫画与训练',
    label: 'LoRA 训练',
    description: '训练项目、数据集标注、运行与步数导出',
    featureFlag: 'trainingEnabled',
  },
  {
    id: 'system',
    group: '系统与运维',
    label: '系统与配置',
    description: '全局概览、诊断、审计、系统任务、反馈与非敏感配置',
    sensitive: true,
  },
  { id: 'delegation', group: '委派协同', label: '委派协同', description: '外部 Agent 委派 Bot 或 Bot 内部后台子助手' },
  { id: 'gateway', group: '元网关', label: '按需工具网关', description: '发现目录及按风险分层的只读/应用/维护调用入口', alwaysOn: true },
]

export interface UnifiedOperationSpec {
  /** Sub-operation discriminator inside a consolidated tool (`view`, `op`, or `kind`). */
  op: string
  /** Original leaf capability id (`studio.cards.create`) or native Bot tool name (`moss_bot_sticky_upsert`). */
  originalId: string
  /** Additional legacy aliases that resolve to this exact leaf (e.g. `studio_set_prompt`, `moss_bot_pack_invoke`). */
  legacyAliases?: readonly string[]
  title: string
  effects: readonly ActionEffect[]
  policyFloor: PolicyGate
  /** True for operations with any state change, navigation, UI interaction or external side effect. */
  isSideEffect: boolean
  /** True for destructive, irreversible overwrite, delete, clear, or progress-discarding operations. */
  destructive?: boolean
  /** True for operations that interact with external networks, remote installs, or third-party exports. */
  openWorld?: boolean
  /** True when repeating the same call with identical inputs produces the same result safely. */
  idempotent?: boolean
  target: ActionTarget
  scope: ActionScope
  packId: string
  featureFlag?: string
  /** Gateway channel enforcing static risk separation (`tools.read` / `tools.apply` / `tools.maintain`). */
  gatewayChannel: GatewayChannelId
  /** True when this operation belongs to maintenance / destructive governance. */
  maintenance?: boolean
  callerRestriction?: CallerRestriction
}

export interface UnifiedToolSpec {
  /** Canonical consolidated tool id (`board.inspect`, `sampling.configure`, `memory.read`, `tools.read`). */
  id: string
  /** Encoded wire name (`board__inspect`, `sampling__configure`, `memory__read`, `tools__read`). */
  wireName: string
  domain: ToolDomainId
  group: string
  title: string
  description: string
  /** Whether this tool stays directly mounted in `lazy` delivery mode (total lazy core <= 9). */
  lazyCore: boolean
  isGateway?: boolean
  callerRestriction?: CallerRestriction
  operations: readonly UnifiedOperationSpec[]
}

export interface ToolAnnotations {
  readOnlyHint: boolean
  destructiveHint: boolean
  idempotentHint: boolean
  openWorldHint: boolean
}

function op(
  spec: Omit<UnifiedOperationSpec, 'isSideEffect' | 'gatewayChannel'> & {
    isSideEffect?: boolean
    gatewayChannel?: GatewayChannelId
  },
): UnifiedOperationSpec {
  const isSideEffect = spec.isSideEffect ?? spec.effects.some((effect) => effect !== 'read')
  const isHighRisk =
    spec.policyFloor === 'approval' ||
    spec.policyFloor === 'human-only' ||
    spec.destructive === true ||
    spec.maintenance === true ||
    spec.effects.includes('delete')
  const gatewayChannel: GatewayChannelId =
    spec.gatewayChannel ?? (!isSideEffect ? 'tools.read' : isHighRisk ? 'tools.maintain' : 'tools.apply')
  return {
    ...spec,
    isSideEffect,
    gatewayChannel,
  }
}

function tool(spec: Omit<UnifiedToolSpec, 'wireName'>): UnifiedToolSpec {
  return {
    ...spec,
    wireName: toWireName(spec.id),
  }
}

/**
 * Complete 65-tool canonical catalog (61 business tools + 4 risk-tiered gateways).
 * Every single one of the 110 built-in capability actions and 33 native Moss Bot
 * tools is explicitly mapped below with zero omissions.
 */
export const UNIFIED_TOOL_CATALOG: readonly UnifiedToolSpec[] = [
  // =========================================================================
  // 一、画板与创作、审片（19）
  // =========================================================================
  tool({
    id: 'board.inspect',
    domain: 'board',
    group: '画板与创作、审片',
    title: '查看画板与诊断',
    description: 'Read the active canvas, a specific canvas by id, or diagnose generation readiness without switching selection.',
    lazyCore: true,
    operations: [
      op({
        op: 'current',
        originalId: 'studio.board.read_context',
        legacyAliases: ['studio_read_context'],
        title: '查看当前画面',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.read',
      }),
      op({
        op: 'canvas',
        originalId: 'studio.board.read_canvas',
        legacyAliases: ['studio_read_canvas'],
        title: '读取指定画面',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.read',
      }),
      op({
        op: 'diagnose',
        originalId: 'studio.board.diagnose',
        title: '检查就绪状态',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.read',
      }),
    ],
  }),
  tool({
    id: 'ui.navigate',
    domain: 'board',
    group: '画板与创作、审片',
    title: '切换画面、项目或窗口',
    description: 'Switch the active Studio canvas, open an authorized project, or focus the desktop window.',
    lazyCore: false,
    operations: [
      op({
        op: 'select_canvas',
        originalId: 'studio.board.select_canvas',
        legacyAliases: ['studio_select_canvas'],
        title: '切换画面',
        effects: ['select'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.read',
      }),
      op({
        op: 'open_project',
        originalId: 'studio.projects.open',
        title: '打开项目',
        effects: ['select'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'application',
        packId: 'studio.projects',
      }),
      op({
        op: 'focus_window',
        originalId: 'system.window.focus',
        title: '前置并切换主窗口',
        effects: ['select'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'system.runtime',
      }),
    ],
  }),
  tool({
    id: 'assistant.ask',
    domain: 'board',
    group: '画板与创作、审片',
    title: '助手交互问答',
    description: 'Built-in Studio assistant interactive question and confirmation cards (assistant-only).',
    lazyCore: false,
    callerRestriction: 'assistant-only',
    operations: [
      op({
        op: 'user',
        originalId: 'studio.ask.user',
        legacyAliases: ['studio_ask_user'],
        title: '问你一句',
        effects: ['interact'],
        policyFloor: 'auto',
        target: 'renderer',
        scope: 'session',
        packId: 'studio.ask',
        callerRestriction: 'assistant-only',
      }),
      op({
        op: 'approval',
        originalId: 'studio.ask.approval',
        legacyAliases: ['studio_ask_approval'],
        title: '等你确认',
        effects: ['interact'],
        policyFloor: 'auto',
        target: 'renderer',
        scope: 'session',
        packId: 'studio.ask',
        callerRestriction: 'assistant-only',
      }),
    ],
  }),
  tool({
    id: 'card.create',
    domain: 'board',
    group: '画板与创作、审片',
    title: '新建画板卡片',
    description: 'Create a blank canvas card, duplicate an existing canvas, or create a style or upscale card.',
    lazyCore: false,
    operations: [
      op({
        op: 'canvas',
        originalId: 'studio.cards.create',
        title: '新建画面',
        effects: ['write'],
        policyFloor: 'auto',
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.cards',
      }),
      op({
        op: 'duplicate',
        originalId: 'studio.cards.duplicate',
        title: '复制为新画面',
        effects: ['write'],
        policyFloor: 'auto',
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.cards',
      }),
      op({
        op: 'style',
        originalId: 'studio.cards.create_style',
        title: '新建风格',
        effects: ['write'],
        policyFloor: 'auto',
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.cards',
      }),
      op({
        op: 'upscale',
        originalId: 'studio.cards.create_upscale',
        title: '新建放大',
        effects: ['write'],
        policyFloor: 'auto',
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.cards',
      }),
    ],
  }),
  tool({
    id: 'board.compose',
    domain: 'board',
    group: '画板与创作、审片',
    title: '编排多卡与画板布局',
    description: 'Batch-create multi-scene canvases, apply a wired board recipe, or tidy card positions in one step.',
    lazyCore: false,
    operations: [
      op({
        op: 'create_scenes',
        originalId: 'studio.board.create_scenes',
        legacyAliases: ['studio_create_scenes'],
        title: '建一套画面',
        effects: ['write'],
        policyFloor: 'auto',
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.cards',
      }),
      op({
        op: 'apply_recipe',
        originalId: 'studio.wires.apply_recipe',
        title: '套用画板配方',
        effects: ['write'],
        policyFloor: 'auto',
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.wires',
      }),
      op({
        op: 'tidy',
        originalId: 'studio.cards.tidy',
        title: '排整齐卡片',
        effects: ['write'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.cards',
      }),
    ],
  }),
  tool({
    id: 'card.edit',
    domain: 'board',
    group: '画板与创作、审片',
    title: '编辑卡片内容',
    description: 'Update a canvas prompt/negative prompt or adjust an upscale card scale factor.',
    lazyCore: false,
    operations: [
      op({
        op: 'set_prompt',
        originalId: 'studio.board.set_prompt',
        legacyAliases: ['studio_set_prompt'],
        title: '改写描述',
        effects: ['write'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.cards',
      }),
      op({
        op: 'set_upscale_scale',
        originalId: 'studio.cards.set_upscale_scale',
        title: '调整放大倍数',
        effects: ['write'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.cards',
      }),
    ],
  }),
  tool({
    id: 'card.delete',
    domain: 'board',
    group: '画板与创作、审片',
    title: '删除画板卡片',
    description: 'Delete a card from the Studio board without removing generated assets from the library.',
    lazyCore: false,
    operations: [
      op({
        op: 'delete',
        originalId: 'studio.cards.delete',
        title: '删除卡片',
        effects: ['delete'],
        policyFloor: 'approval',
        destructive: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.cards',
      }),
    ],
  }),
  tool({
    id: 'region.edit',
    domain: 'board',
    group: '画板与创作、审片',
    title: '编辑空间布局区域',
    description: 'Add a region or text bubble, update a region by stable id or legacy index, or reorder layout regions.',
    lazyCore: false,
    operations: [
      op({
        op: 'add',
        originalId: 'studio.regions.add',
        legacyAliases: ['studio_add_layer'],
        title: '添加区域',
        effects: ['write'],
        policyFloor: 'auto',
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.regions',
      }),
      op({
        op: 'add_text',
        originalId: 'studio.regions.add_text',
        legacyAliases: ['studio_add_text_layer'],
        title: '添加文字',
        effects: ['write'],
        policyFloor: 'auto',
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.regions',
      }),
      op({
        op: 'update',
        originalId: 'studio.regions.update_by_id',
        title: '按 ID 修改区域',
        effects: ['write'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.regions',
      }),
      op({
        op: 'update_index',
        originalId: 'studio.regions.update',
        legacyAliases: ['studio_update_layer'],
        title: '修改区域',
        effects: ['write'],
        policyFloor: 'auto',
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.regions',
      }),
      op({
        op: 'reorder',
        originalId: 'studio.regions.reorder',
        title: '调整区域顺序',
        effects: ['write'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.regions',
      }),
    ],
  }),
  tool({
    id: 'region.remove',
    domain: 'board',
    group: '画板与创作、审片',
    title: '移除空间布局区域',
    description: 'Remove a region from a canvas by stable id or legacy 1-based index.',
    lazyCore: false,
    operations: [
      op({
        op: 'remove',
        originalId: 'studio.regions.remove_by_id',
        title: '按 ID 删除区域',
        effects: ['delete'],
        policyFloor: 'approval',
        destructive: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.regions',
      }),
      op({
        op: 'remove_index',
        originalId: 'studio.regions.remove',
        legacyAliases: ['studio_remove_layer'],
        title: '删除区域',
        effects: ['delete'],
        policyFloor: 'approval',
        destructive: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.regions',
      }),
    ],
  }),
  tool({
    id: 'sampling.configure',
    domain: 'board',
    group: '画板与创作、审片',
    title: '配置采样、模型与 LoRA',
    description:
      'Atomically configure model bundle, basic size/steps/cfg/seed, LoRA adapters, and advanced sampler settings in one undoable commit.',
    lazyCore: false,
    operations: [
      op({
        op: 'basic',
        originalId: 'studio.sampling.set',
        legacyAliases: ['studio_set_sampler'],
        title: '调整参数',
        effects: ['write'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.sampling',
      }),
      op({
        op: 'model',
        originalId: 'studio.sampling.set_model',
        title: '切换模型',
        effects: ['write'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.sampling',
      }),
      op({
        op: 'loras',
        originalId: 'studio.sampling.set_loras',
        title: '配置 LoRA',
        effects: ['write'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.sampling',
      }),
      op({
        op: 'advanced',
        originalId: 'studio.sampling.set_advanced',
        title: '高级采样设置',
        effects: ['write'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.sampling',
      }),
    ],
  }),
  tool({
    id: 'wire.edit',
    domain: 'board',
    group: '画板与创作、审片',
    title: '编辑卡片连线与输入参数',
    description: 'Connect or disconnect board wires, and configure init-image, control-image, or reference-image parameters.',
    lazyCore: false,
    operations: [
      op({
        op: 'connect',
        originalId: 'studio.wires.connect',
        title: '连接端口',
        effects: ['write'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.wires',
      }),
      op({
        op: 'disconnect',
        originalId: 'studio.wires.disconnect',
        title: '断开连线',
        effects: ['write'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.wires',
      }),
      op({
        op: 'configure_init',
        originalId: 'studio.wires.configure_init',
        title: '调整起始图参数',
        effects: ['write'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.wires',
      }),
      op({
        op: 'configure_control',
        originalId: 'studio.wires.configure_control',
        title: '调整控制图参数',
        effects: ['write'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.wires',
      }),
      op({
        op: 'configure_references',
        originalId: 'studio.wires.configure_references',
        title: '调整参考图尺寸',
        effects: ['write'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.wires',
      }),
    ],
  }),
  tool({
    id: 'generation.run',
    domain: 'board',
    group: '画板与创作、审片',
    title: '开始生成画面',
    description: 'Start image generation on the target canvas (optionally updating the prompt first).',
    lazyCore: false,
    operations: [
      op({
        op: 'generate',
        originalId: 'studio.runs.generate',
        legacyAliases: ['studio_generate'],
        title: '开始生成',
        effects: ['run'],
        policyFloor: 'auto',
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.runs',
      }),
    ],
  }),
  tool({
    id: 'generation.cancel',
    domain: 'board',
    group: '画板与创作、审片',
    title: '取消生成或系统任务',
    description:
      'Cancel an active canvas generation run or an explicit background job id (non-owned or explicit system jobs require approval).',
    lazyCore: false,
    operations: [
      op({
        op: 'canvas_run',
        originalId: 'studio.runs.cancel',
        title: '取消生成',
        effects: ['run'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.runs',
      }),
      op({
        op: 'system_job',
        originalId: 'system.jobs.cancel',
        title: '取消任务',
        effects: ['run'],
        policyFloor: 'approval',
        target: 'main',
        scope: 'application',
        packId: 'system.runtime',
      }),
    ],
  }),
  tool({
    id: 'result.edit',
    domain: 'board',
    group: '画板与创作、审片',
    title: '管理生成结果与配方',
    description: 'Pin or unpin a filmstrip result on the board, or apply a historical run’s settings back to the canvas.',
    lazyCore: false,
    operations: [
      op({
        op: 'pin',
        originalId: 'studio.runs.pin',
        title: '固定结果到画板',
        effects: ['write'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.runs',
      }),
      op({
        op: 'unpin',
        originalId: 'studio.runs.unpin',
        title: '收回结果到胶片条',
        effects: ['write'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.runs',
      }),
      op({
        op: 'apply_settings',
        originalId: 'studio.runs.apply_settings',
        title: '套用历史生成设置',
        effects: ['write'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.runs',
      }),
    ],
  }),
  tool({
    id: 'result.drop',
    domain: 'board',
    group: '画板与创作、审片',
    title: '移除胶片条结果',
    description: 'Remove a run record from the canvas filmstrip.',
    lazyCore: false,
    operations: [
      op({
        op: 'drop',
        originalId: 'studio.runs.drop',
        title: '删除胶片条运行',
        effects: ['delete'],
        policyFloor: 'approval',
        destructive: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.board.runs',
      }),
    ],
  }),
  tool({
    id: 'image.edit.run',
    domain: 'board',
    group: '画板与创作、审片',
    title: '外接图像重绘',
    description: 'Run an external image-editing provider on a local image asset (exports image data; requires approval).',
    lazyCore: false,
    operations: [
      op({
        op: 'run',
        originalId: 'image.edit.run',
        title: '外接重绘',
        effects: ['run', 'write', 'export'],
        policyFloor: 'approval',
        openWorld: true,
        target: 'main',
        scope: 'project',
        packId: 'image.edit',
        featureFlag: 'externalImageEditEnabled',
      }),
    ],
  }),
  tool({
    id: 'review.read',
    domain: 'review',
    group: '画板与创作、审片',
    title: '查看拆区域状态与审片记录',
    description: 'Inspect GBC parser environment status, GBC job progress, or recorded image review notes.',
    lazyCore: false,
    operations: [
      op({
        op: 'gbc_status',
        originalId: 'studio.gbc.status',
        title: '查看解析环境状态',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'studio.gbc.parse',
        featureFlag: 'gbcEnabled',
      }),
      op({
        op: 'gbc_job',
        originalId: 'studio.gbc.job_snapshot',
        title: '查看 GBC 任务进度',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'studio.gbc.parse',
        featureFlag: 'gbcEnabled',
      }),
      op({
        op: 'reviews',
        originalId: 'system.reviews.get',
        title: '读取看图评审结论',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'project',
        packId: 'system.runtime',
      }),
    ],
  }),
  tool({
    id: 'gbc.run',
    domain: 'review',
    group: '画板与创作、审片',
    title: '执行或取消 GBC 拆区域',
    description: 'Parse a single image into layout regions, start an async GBC job, or cancel a running GBC job.',
    lazyCore: false,
    operations: [
      op({
        op: 'parse_image',
        originalId: 'studio.gbc.parse_image',
        title: '单图拆成区域',
        effects: ['run'],
        policyFloor: 'approval',
        target: 'main',
        scope: 'project',
        packId: 'studio.gbc.parse',
        featureFlag: 'gbcEnabled',
      }),
      op({
        op: 'start_job',
        originalId: 'studio.gbc.start_job',
        title: '启动 GBC 解析任务',
        effects: ['run'],
        policyFloor: 'approval',
        target: 'main',
        scope: 'project',
        packId: 'studio.gbc.parse',
        featureFlag: 'gbcEnabled',
      }),
      op({
        op: 'cancel_job',
        originalId: 'studio.gbc.job_cancel',
        title: '取消 GBC 任务',
        effects: ['run'],
        policyFloor: 'approval',
        target: 'main',
        scope: 'application',
        packId: 'studio.gbc.parse',
        featureFlag: 'gbcEnabled',
      }),
    ],
  }),
  tool({
    id: 'review.record',
    domain: 'review',
    group: '画板与创作、审片',
    title: '记录看图评审结论',
    description: 'Save a structured quality review verdict for a generated job.',
    lazyCore: false,
    operations: [
      op({
        op: 'record',
        originalId: 'system.reviews.record',
        title: '记录看图评审结论',
        effects: ['write'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'project',
        packId: 'system.runtime',
      }),
    ],
  }),

  // =========================================================================
  // 二、工作台与空间布局（3）—— 完全同构，内外部可选开放
  // =========================================================================
  tool({
    id: 'workspace.read',
    domain: 'workspace',
    group: '工作台与空间布局',
    title: '查看便利贴画板、模板与书签',
    description: 'Inspect the sticky-note board, custom sticky templates, or pinned top bookmarks.',
    lazyCore: false,
    operations: [
      op({
        op: 'board',
        originalId: 'moss_bot_board_inspect',
        legacyAliases: ['workspace.board.inspect'],
        title: '查看便利贴画板',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'project',
        packId: 'workspace.board',
      }),
      op({
        op: 'templates',
        originalId: 'moss_bot_template_list',
        legacyAliases: ['workspace.templates.list'],
        title: '查看自定义便利贴模板',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'workspace.templates',
      }),
      op({
        op: 'bookmarks',
        originalId: 'moss_bot_bookmark_list',
        legacyAliases: ['workspace.bookmarks.list'],
        title: '查看顶端全局书签',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'workspace.bookmarks',
      }),
    ],
  }),
  tool({
    id: 'workspace.edit',
    domain: 'workspace',
    group: '工作台与空间布局',
    title: '编辑便利贴、模板与书签',
    description: 'Create or update sticky cards, link/unlink stickies, save custom sticky templates, or pin top bookmarks.',
    lazyCore: false,
    operations: [
      op({
        op: 'sticky_upsert',
        originalId: 'moss_bot_sticky_upsert',
        legacyAliases: ['workspace.sticky.upsert'],
        title: '创建或更新便利贴',
        effects: ['write'],
        policyFloor: 'auto',
        target: 'main',
        scope: 'project',
        packId: 'workspace.board',
      }),
      op({
        op: 'sticky_link',
        originalId: 'moss_bot_sticky_link',
        legacyAliases: ['workspace.sticky.link'],
        title: '连接或断开便利贴',
        effects: ['write'],
        policyFloor: 'auto',
        target: 'main',
        scope: 'project',
        packId: 'workspace.board',
      }),
      op({
        op: 'template_save',
        originalId: 'moss_bot_template_save',
        legacyAliases: ['workspace.template.save'],
        title: '保存自定义便利贴模板',
        effects: ['write'],
        policyFloor: 'auto',
        target: 'main',
        scope: 'application',
        packId: 'workspace.templates',
      }),
      op({
        op: 'bookmark_pin',
        originalId: 'moss_bot_bookmark_pin',
        legacyAliases: ['workspace.bookmark.pin'],
        title: '添加或更新顶端提醒书签',
        effects: ['write'],
        policyFloor: 'auto',
        target: 'main',
        scope: 'application',
        packId: 'workspace.bookmarks',
      }),
    ],
  }),
  tool({
    id: 'workspace.remove',
    domain: 'workspace',
    group: '工作台与空间布局',
    title: '移除便利贴、书签或模板',
    description: 'Delete a sticky card, unpin a top bookmark, or remove a custom sticky template (requires approval).',
    lazyCore: false,
    operations: [
      op({
        op: 'sticky_delete',
        originalId: 'moss_bot_sticky_delete',
        legacyAliases: ['workspace.sticky.delete'],
        title: '移除便利贴',
        effects: ['delete'],
        policyFloor: 'approval',
        destructive: true,
        target: 'main',
        scope: 'project',
        packId: 'workspace.board',
      }),
      op({
        op: 'bookmark_unpin',
        originalId: 'moss_bot_bookmark_unpin',
        legacyAliases: ['workspace.bookmark.unpin'],
        title: '移除顶端书签',
        effects: ['delete'],
        policyFloor: 'approval',
        destructive: true,
        target: 'main',
        scope: 'application',
        packId: 'workspace.bookmarks',
      }),
      op({
        op: 'template_delete',
        originalId: 'moss_bot_template_delete',
        legacyAliases: ['workspace.template.delete'],
        title: '删除自定义便利贴模板',
        effects: ['delete'],
        policyFloor: 'approval',
        destructive: true,
        maintenance: true,
        target: 'main',
        scope: 'application',
        packId: 'workspace.templates',
      }),
    ],
  }),

  // =========================================================================
  // 三、项目与资产（5）
  // =========================================================================
  tool({
    id: 'project.read',
    domain: 'project',
    group: '项目与资产',
    title: '查看项目列表与详情',
    description: 'List Studio projects or read a specific project’s metadata and canvases.',
    lazyCore: false,
    operations: [
      op({
        op: 'list',
        originalId: 'studio.projects.list',
        title: '列出项目',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'studio.projects',
      }),
      op({
        op: 'get',
        originalId: 'studio.projects.get',
        title: '读取项目',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'project',
        packId: 'studio.projects',
      }),
    ],
  }),
  tool({
    id: 'project.edit',
    domain: 'project',
    group: '项目与资产',
    title: '编辑项目与导入图片',
    description: 'Create, rename, or save a project, or import a local image onto the current board.',
    lazyCore: false,
    operations: [
      op({
        op: 'create',
        originalId: 'studio.projects.create',
        title: '新建项目',
        effects: ['write'],
        policyFloor: 'auto',
        target: 'renderer',
        scope: 'application',
        packId: 'studio.projects',
      }),
      op({
        op: 'rename',
        originalId: 'studio.projects.rename',
        title: '重命名项目',
        effects: ['write'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.projects',
      }),
      op({
        op: 'save',
        originalId: 'studio.projects.save',
        title: '立即保存项目',
        effects: ['write'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'renderer',
        scope: 'project',
        packId: 'studio.projects',
      }),
      op({
        op: 'import_image',
        originalId: 'studio.projects.import_image',
        title: '导入图片到画板',
        effects: ['write'],
        policyFloor: 'auto',
        target: 'renderer',
        scope: 'project',
        packId: 'studio.projects',
      }),
    ],
  }),
  tool({
    id: 'project.delete',
    domain: 'project',
    group: '项目与资产',
    title: '删除项目',
    description: 'Permanently delete a Studio project (requires approval).',
    lazyCore: false,
    operations: [
      op({
        op: 'delete',
        originalId: 'studio.projects.delete',
        title: '删除项目',
        effects: ['delete'],
        policyFloor: 'approval',
        destructive: true,
        target: 'main',
        scope: 'project',
        packId: 'studio.projects',
      }),
    ],
  }),
  tool({
    id: 'asset.read',
    domain: 'assets',
    group: '项目与资产',
    title: '浏览与查看作品图像',
    description: 'List generated library assets, inspect asset metadata, or read an image as a multimodal image block.',
    lazyCore: false,
    operations: [
      op({
        op: 'list',
        originalId: 'library.assets.list',
        legacyAliases: ['studio_list_library'],
        title: '浏览作品',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'library.assets',
      }),
      op({
        op: 'get',
        originalId: 'library.assets.get',
        title: '查看作品详情',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'library.assets',
      }),
      op({
        op: 'read_image',
        originalId: 'library.assets.read_image',
        title: '读取作品图像',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'library.assets',
      }),
    ],
  }),
  tool({
    id: 'asset.trash',
    domain: 'assets',
    group: '项目与资产',
    title: '移入作品回收站',
    description: 'Move a library asset to the trash (requires approval).',
    lazyCore: false,
    operations: [
      op({
        op: 'trash',
        originalId: 'library.assets.trash',
        title: '移入回收站',
        effects: ['delete'],
        policyFloor: 'approval',
        destructive: true,
        target: 'main',
        scope: 'application',
        packId: 'library.assets',
      }),
    ],
  }),

  // =========================================================================
  // 四、分层记忆与技能（8）—— L2/L3/L4 完全同构共享给内外部 Agent
  // =========================================================================
  tool({
    id: 'memory.read',
    domain: 'memory',
    group: '分层记忆与技能',
    title: '检索与阅读分层记忆',
    description:
      'Read a compact L2/L3/L4 digest (supports incremental ifRevision), list entries, search with recall, or zoom into full text.',
    lazyCore: true,
    operations: [
      op({
        op: 'digest',
        originalId: 'memory.digest',
        title: '读取分层记忆摘要',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'project',
        packId: 'memory.read',
      }),
      op({
        op: 'list',
        originalId: 'moss_bot_memory_list',
        legacyAliases: ['memory.list'],
        title: '列出分层记忆清单',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'project',
        packId: 'memory.read',
      }),
      op({
        op: 'recall',
        originalId: 'moss_bot_memory_recall',
        legacyAliases: ['memory.recall'],
        title: '检索个人创作记忆',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'project',
        packId: 'memory.read',
      }),
      op({
        op: 'zoom',
        originalId: 'moss_bot_memory_zoom',
        legacyAliases: ['memory.zoom'],
        title: '查看记忆详情',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'project',
        packId: 'memory.read',
      }),
    ],
  }),
  tool({
    id: 'memory.add',
    domain: 'memory',
    group: '分层记忆与技能',
    title: '新增创作记忆与经验',
    description: 'Append a profile note, create a brand-new topic (fails with E_ALREADY_EXISTS if slug exists), or record a new L4 lesson.',
    lazyCore: false,
    operations: [
      op({
        op: 'remember',
        originalId: 'moss_bot_memory_remember',
        legacyAliases: ['memory.remember'],
        title: '记录个人创作记忆',
        effects: ['write'],
        policyFloor: 'auto',
        target: 'main',
        scope: 'project',
        packId: 'memory.write',
      }),
      op({
        op: 'lesson',
        originalId: 'moss_bot_memory_record_lesson',
        legacyAliases: ['memory.record_lesson'],
        title: '记录经验沉淀',
        effects: ['write'],
        policyFloor: 'auto',
        target: 'main',
        scope: 'project',
        packId: 'memory.write',
      }),
    ],
  }),
  tool({
    id: 'memory.edit',
    domain: 'memory',
    group: '分层记忆与技能',
    title: '修改或覆盖已有记忆',
    description:
      'Rewrite global profile, replace an existing topic or L2 project summary, or update/promote/archive an L4 lesson (requires approval + CAS revision).',
    lazyCore: false,
    operations: [
      op({
        op: 'update_profile',
        originalId: 'moss_bot_memory_update_profile',
        legacyAliases: ['memory.update_profile'],
        title: '重写或清空创作画像',
        effects: ['write'],
        policyFloor: 'approval',
        destructive: true,
        maintenance: true,
        target: 'main',
        scope: 'application',
        packId: 'memory.maintenance',
      }),
      op({
        op: 'update_lesson',
        originalId: 'moss_bot_memory_update_lesson',
        legacyAliases: ['memory.update_lesson'],
        title: '编辑或流转经验沉淀',
        effects: ['write'],
        policyFloor: 'approval',
        maintenance: true,
        target: 'main',
        scope: 'project',
        packId: 'memory.maintenance',
      }),
      op({
        op: 'update_summary',
        originalId: 'memory.update_summary',
        title: '更新项目摘要',
        effects: ['write'],
        policyFloor: 'approval',
        maintenance: true,
        target: 'main',
        scope: 'project',
        packId: 'memory.maintenance',
      }),
      op({
        op: 'replace_topic',
        originalId: 'memory.replace_topic',
        title: '覆盖已有记忆主题',
        effects: ['write'],
        policyFloor: 'approval',
        destructive: true,
        maintenance: true,
        target: 'main',
        scope: 'project',
        packId: 'memory.maintenance',
      }),
    ],
  }),
  tool({
    id: 'memory.remove',
    domain: 'memory',
    group: '分层记忆与技能',
    title: '删除或清空记忆条目',
    description: 'Delete a topic or lesson, or clear a project summary / global profile (requires approval + CAS revision).',
    lazyCore: false,
    operations: [
      op({
        op: 'forget',
        originalId: 'moss_bot_memory_forget',
        legacyAliases: ['memory.forget'],
        title: '移除记忆条目',
        effects: ['delete'],
        policyFloor: 'approval',
        destructive: true,
        maintenance: true,
        target: 'main',
        scope: 'project',
        packId: 'memory.maintenance',
      }),
    ],
  }),
  tool({
    id: 'skill.read',
    domain: 'skills',
    group: '分层记忆与技能',
    title: '读取官方指南与个人技能',
    description: 'Read synthesized official MOSS guides, list available skills, or read a specific skill’s full Markdown instructions.',
    lazyCore: false,
    operations: [
      op({
        op: 'guide',
        originalId: 'system.guide.read',
        title: '读取操作与提示词指南（Skill）',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'system.runtime',
      }),
      op({
        op: 'list',
        originalId: 'moss_bot_skill_list',
        legacyAliases: ['skills.list'],
        title: '查看可用技能',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'skills.library',
      }),
      op({
        op: 'get',
        originalId: 'moss_bot_skill_read',
        legacyAliases: ['skills.read'],
        title: '读取技能规范',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'skills.library',
      }),
    ],
  }),
  tool({
    id: 'skill.draft',
    domain: 'skills',
    group: '分层记忆与技能',
    title: '新建或提炼技能草稿',
    description: 'Save a new custom skill draft (disabled until reviewed) or distill a draft skill from recurring memories.',
    lazyCore: false,
    operations: [
      op({
        op: 'save',
        originalId: 'moss_bot_skill_save',
        legacyAliases: ['skills.save'],
        title: '保存自定义技能',
        effects: ['write'],
        policyFloor: 'auto',
        target: 'main',
        scope: 'application',
        packId: 'skills.library',
      }),
      op({
        op: 'distill',
        originalId: 'moss_bot_skill_distill',
        legacyAliases: ['skills.distill'],
        title: '从记忆提炼技能草稿',
        effects: ['write'],
        policyFloor: 'auto',
        target: 'main',
        scope: 'application',
        packId: 'skills.library',
      }),
    ],
  }),
  tool({
    id: 'skill.manage',
    domain: 'skills',
    group: '分层记忆与技能',
    title: '管理与启停技能',
    description: 'Overwrite an existing custom skill or toggle a skill’s enabled state (requires approval).',
    lazyCore: false,
    operations: [
      op({
        op: 'manage',
        originalId: 'moss_bot_skill_manage',
        legacyAliases: ['skills.manage'],
        title: '管理自定义与提炼技能',
        effects: ['write'],
        policyFloor: 'approval',
        maintenance: true,
        target: 'main',
        scope: 'application',
        packId: 'skills.library',
      }),
    ],
  }),
  tool({
    id: 'skill.delete',
    domain: 'skills',
    group: '分层记忆与技能',
    title: '删除自定义技能',
    description: 'Permanently delete a custom or distilled skill (requires approval).',
    lazyCore: false,
    operations: [
      op({
        op: 'delete',
        originalId: 'skills.delete',
        title: '删除自定义技能',
        effects: ['delete'],
        policyFloor: 'approval',
        destructive: true,
        maintenance: true,
        target: 'main',
        scope: 'application',
        packId: 'skills.library',
      }),
    ],
  }),

  // =========================================================================
  // 五、算力与模型（9）
  // =========================================================================
  tool({
    id: 'compute.inspect',
    domain: 'compute',
    group: '算力与模型',
    title: '查看引擎与显卡状态',
    description: 'Inspect local inference engine status, supported engine features, and GPU inventory.',
    lazyCore: false,
    operations: [
      op({
        op: 'engine_status',
        originalId: 'system.engine.status',
        title: '查看引擎状态',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'system.runtime',
      }),
      op({
        op: 'engine_features',
        originalId: 'system.engine.features',
        title: '查看引擎支持能力',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'system.runtime',
      }),
      op({
        op: 'gpus',
        originalId: 'system.gpu.inventory',
        title: '查看显卡清单',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'system.runtime',
      }),
    ],
  }),
  tool({
    id: 'host.read',
    domain: 'compute',
    group: '算力与模型',
    title: '查看远程主机列表与状态',
    description: 'List configured remote SSH/Worker hosts or read cached remote host status without mutating trust state.',
    lazyCore: false,
    operations: [
      op({
        op: 'list',
        originalId: 'remote.hosts.list',
        title: '列出远程主机',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'remote.hosts',
        featureFlag: 'remoteHostsEnabled',
      }),
      op({
        op: 'status',
        originalId: 'remote.hosts.status',
        title: '读取远程状态',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'remote.hosts',
        featureFlag: 'remoteHostsEnabled',
      }),
    ],
  }),
  tool({
    id: 'host.inventory',
    domain: 'compute',
    group: '算力与模型',
    title: '查询远程主机模型与 LoRA',
    description: 'List Worker models/LoRAs or scan remote SSH host models and active downloads.',
    lazyCore: false,
    operations: [
      op({
        op: 'models',
        originalId: 'remote.hosts.models_list',
        title: '列出远程模型',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'remote.hosts',
        featureFlag: 'remoteHostsEnabled',
      }),
      op({
        op: 'loras',
        originalId: 'remote.hosts.loras_list',
        title: '列出远程 LoRA',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'remote.hosts',
        featureFlag: 'remoteHostsEnabled',
      }),
      op({
        op: 'ssh_scan',
        originalId: 'moss_bot_remote_models_scan',
        legacyAliases: ['remote.provisioning.models_scan'],
        title: '扫描远端模型与下载进度',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        openWorld: true,
        target: 'main',
        scope: 'application',
        packId: 'remote.provisioning',
        featureFlag: 'remoteHostsEnabled',
      }),
    ],
  }),
  tool({
    id: 'host.configure',
    domain: 'compute',
    group: '算力与模型',
    title: '配置、探测或切换远程主机',
    description:
      'Test remote host connection, save SSH/Worker host config, register remote LoRAs, or switch active execution host (requires approval).',
    lazyCore: false,
    operations: [
      op({
        op: 'test',
        originalId: 'remote.hosts.test',
        title: '测试远程连接',
        effects: ['configure'],
        policyFloor: 'approval',
        openWorld: true,
        target: 'main',
        scope: 'application',
        packId: 'remote.hosts',
        featureFlag: 'remoteHostsEnabled',
      }),
      op({
        op: 'lora_register',
        originalId: 'remote.hosts.lora_register',
        title: '管理远程 LoRA 登记',
        effects: ['write'],
        policyFloor: 'approval',
        target: 'main',
        scope: 'application',
        packId: 'remote.hosts',
        featureFlag: 'remoteHostsEnabled',
      }),
      op({
        op: 'select',
        originalId: 'remote.hosts.select',
        title: '切换运行位置',
        effects: ['write'],
        policyFloor: 'approval',
        target: 'renderer',
        scope: 'application',
        packId: 'remote.hosts',
        featureFlag: 'remoteHostsEnabled',
      }),
      op({
        op: 'save',
        originalId: 'moss_bot_remote_host_save',
        legacyAliases: ['remote.provisioning.host_save'],
        title: '新增或更新远端 SSH/Worker 主机',
        effects: ['configure'],
        policyFloor: 'approval',
        openWorld: true,
        target: 'main',
        scope: 'application',
        packId: 'remote.provisioning',
        featureFlag: 'remoteHostsEnabled',
      }),
    ],
  }),
  tool({
    id: 'host.provision',
    domain: 'compute',
    group: '算力与模型',
    title: '远端部署推理引擎与模型',
    description: 'Install the inference engine or download/prepare models on a remote SSH host (requires approval).',
    lazyCore: false,
    operations: [
      op({
        op: 'engine_install',
        originalId: 'moss_bot_remote_engine_install',
        legacyAliases: ['remote.provisioning.engine_install'],
        title: '安装远端推理引擎',
        effects: ['install'],
        policyFloor: 'approval',
        openWorld: true,
        target: 'main',
        scope: 'application',
        packId: 'remote.provisioning',
        featureFlag: 'remoteHostsEnabled',
      }),
      op({
        op: 'model_prepare',
        originalId: 'moss_bot_remote_model_prepare',
        legacyAliases: ['remote.provisioning.model_prepare'],
        title: '准备远端推理模型',
        effects: ['install'],
        policyFloor: 'approval',
        openWorld: true,
        target: 'main',
        scope: 'application',
        packId: 'remote.provisioning',
        featureFlag: 'remoteHostsEnabled',
      }),
    ],
  }),
  tool({
    id: 'model.read',
    domain: 'models',
    group: '算力与模型',
    title: '查询模型目录、已装与磁盘空间',
    description: 'Inspect the model catalog, installed models/LoRAs, control adapters, active downloads, or disk space requirements.',
    lazyCore: false,
    operations: [
      op({
        op: 'catalog',
        originalId: 'models.catalog.get',
        title: '查看模型目录',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'models.catalog',
      }),
      op({
        op: 'installed',
        originalId: 'models.catalog.installed',
        title: '查看已装模型',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'models.catalog',
      }),
      op({
        op: 'control_adapters',
        originalId: 'models.control_adapters.list',
        title: '查看控制适配器',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'models.catalog',
      }),
      op({
        op: 'downloads',
        originalId: 'models.downloads.list',
        title: '查看下载队列',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'models.catalog',
      }),
      op({
        op: 'space',
        originalId: 'models.space.check',
        title: '估算模型磁盘空间',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'models.catalog',
      }),
    ],
  }),
  tool({
    id: 'model.install',
    domain: 'models',
    group: '算力与模型',
    title: '下载安装模型或套装',
    description: 'Queue installation of a model bundle or individual model/LoRA download (requires approval).',
    lazyCore: false,
    operations: [
      op({
        op: 'bundle',
        originalId: 'models.bundles.install',
        title: '下载模型组合',
        effects: ['install'],
        policyFloor: 'approval',
        openWorld: true,
        target: 'main',
        scope: 'application',
        packId: 'models.catalog',
      }),
      op({
        op: 'item',
        originalId: 'models.downloads.start',
        title: '下载单个模型或 LoRA',
        effects: ['install'],
        policyFloor: 'approval',
        openWorld: true,
        target: 'main',
        scope: 'application',
        packId: 'models.catalog',
      }),
    ],
  }),
  tool({
    id: 'model.transfer',
    domain: 'models',
    group: '算力与模型',
    title: '暂停或取消模型下载',
    description: 'Pause an active download (auto) or cancel and discard download progress (requires approval).',
    lazyCore: false,
    operations: [
      op({
        op: 'pause',
        originalId: 'models.downloads.pause',
        title: '暂停下载',
        effects: ['configure'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'models.catalog',
      }),
      op({
        op: 'cancel',
        originalId: 'models.downloads.cancel',
        title: '取消下载',
        effects: ['configure'],
        policyFloor: 'approval',
        destructive: true,
        target: 'main',
        scope: 'application',
        packId: 'models.catalog',
      }),
    ],
  }),
  tool({
    id: 'model.delete',
    domain: 'models',
    group: '算力与模型',
    title: '删除本地模型文件',
    description: 'Permanently delete a local model or LoRA file from disk (requires approval).',
    lazyCore: false,
    operations: [
      op({
        op: 'delete',
        originalId: 'models.catalog.delete',
        title: '删除模型文件',
        effects: ['delete'],
        policyFloor: 'approval',
        destructive: true,
        target: 'main',
        scope: 'application',
        packId: 'models.catalog',
      }),
    ],
  }),

  // =========================================================================
  // 六、漫画与训练（8）
  // =========================================================================
  tool({
    id: 'manga.read',
    domain: 'manga',
    group: '漫画与训练',
    title: '查看漫画系列',
    description: 'List manga series or read a specific manga series document.',
    lazyCore: false,
    operations: [
      op({
        op: 'list',
        originalId: 'manga.series.list',
        title: '列出漫画系列',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'manga.series',
      }),
      op({
        op: 'get',
        originalId: 'manga.series.get',
        title: '读取漫画系列',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'project',
        packId: 'manga.series',
      }),
    ],
  }),
  tool({
    id: 'manga.save',
    domain: 'manga',
    group: '漫画与训练',
    title: '保存漫画系列',
    description: 'Save changes to a manga series document (requires approval).',
    lazyCore: false,
    operations: [
      op({
        op: 'save',
        originalId: 'manga.series.save',
        title: '保存漫画系列',
        effects: ['write'],
        policyFloor: 'approval',
        target: 'main',
        scope: 'project',
        packId: 'manga.series',
      }),
    ],
  }),
  tool({
    id: 'manga.delete',
    domain: 'manga',
    group: '漫画与训练',
    title: '删除漫画系列',
    description: 'Delete a manga series and its associated assets (requires approval).',
    lazyCore: false,
    operations: [
      op({
        op: 'delete',
        originalId: 'manga.series.delete',
        title: '删除漫画系列',
        effects: ['delete'],
        policyFloor: 'approval',
        destructive: true,
        target: 'main',
        scope: 'project',
        packId: 'manga.series',
      }),
    ],
  }),
  tool({
    id: 'training.read',
    domain: 'training',
    group: '漫画与训练',
    title: '查看训练状态、数据集与采样',
    description:
      'Inspect training readiness, list/get training projects, inspect dataset items, preview sample images, or view the training command.',
    lazyCore: false,
    operations: [
      op({
        op: 'readiness',
        originalId: 'training.readiness.get',
        title: '检查训练就绪状态',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'training.jobs',
        featureFlag: 'trainingEnabled',
      }),
      op({
        op: 'list',
        originalId: 'training.projects.list',
        title: '列出训练项目',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'training.jobs',
        featureFlag: 'trainingEnabled',
      }),
      op({
        op: 'get',
        originalId: 'training.projects.get',
        title: '查看训练项目详情',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'project',
        packId: 'training.jobs',
        featureFlag: 'trainingEnabled',
      }),
      op({
        op: 'dataset',
        originalId: 'training.dataset.list',
        title: '查看训练图片集',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'project',
        packId: 'training.jobs',
        featureFlag: 'trainingEnabled',
      }),
      op({
        op: 'samples',
        originalId: 'training.runs.samples',
        title: '查看训练采样图',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'project',
        packId: 'training.jobs',
        featureFlag: 'trainingEnabled',
      }),
      op({
        op: 'command',
        originalId: 'training.runs.command',
        title: '查看训练命令',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'project',
        packId: 'training.jobs',
        featureFlag: 'trainingEnabled',
      }),
    ],
  }),
  tool({
    id: 'training.create',
    domain: 'training',
    group: '漫画与训练',
    title: '创建或复制训练草稿',
    description: 'Create a new LoRA training draft or duplicate an existing training project.',
    lazyCore: false,
    operations: [
      op({
        op: 'create',
        originalId: 'training.projects.create',
        title: '新建训练草稿',
        effects: ['write'],
        policyFloor: 'auto',
        target: 'main',
        scope: 'application',
        packId: 'training.jobs',
        featureFlag: 'trainingEnabled',
      }),
      op({
        op: 'duplicate',
        originalId: 'training.projects.duplicate',
        title: '复制训练项目',
        effects: ['write'],
        policyFloor: 'auto',
        target: 'main',
        scope: 'project',
        packId: 'training.jobs',
        featureFlag: 'trainingEnabled',
      }),
    ],
  }),
  tool({
    id: 'training.commit',
    domain: 'training',
    group: '漫画与训练',
    title: '修改训练配置、标注或导出步数',
    description:
      'Update training hyperparameters, edit dataset captions, or export & register a chosen checkpoint step as a LoRA (requires approval).',
    lazyCore: false,
    operations: [
      op({
        op: 'update_config',
        originalId: 'training.projects.update',
        title: '修改训练配置',
        effects: ['write'],
        policyFloor: 'approval',
        target: 'main',
        scope: 'project',
        packId: 'training.jobs',
        featureFlag: 'trainingEnabled',
      }),
      op({
        op: 'set_caption',
        originalId: 'training.dataset.set_caption',
        title: '修改训练集标注',
        effects: ['write'],
        policyFloor: 'approval',
        target: 'main',
        scope: 'project',
        packId: 'training.jobs',
        featureFlag: 'trainingEnabled',
      }),
      op({
        op: 'choose_step',
        originalId: 'training.runs.choose_step',
        title: '选定步数保存 LoRA',
        effects: ['write'],
        policyFloor: 'approval',
        target: 'main',
        scope: 'project',
        packId: 'training.jobs',
        featureFlag: 'trainingEnabled',
      }),
    ],
  }),
  tool({
    id: 'training.run',
    domain: 'training',
    group: '漫画与训练',
    title: '运行自动标注或启停训练',
    description: 'Run dataset auto-captioning, start a training run, or stop an active training run (requires approval).',
    lazyCore: false,
    operations: [
      op({
        op: 'auto_caption',
        originalId: 'training.dataset.auto_caption',
        title: '自动写训练集标注',
        effects: ['run'],
        policyFloor: 'approval',
        target: 'main',
        scope: 'project',
        packId: 'training.jobs',
        featureFlag: 'trainingEnabled',
      }),
      op({
        op: 'start',
        originalId: 'training.runs.start',
        title: '开始训练',
        effects: ['run'],
        policyFloor: 'approval',
        target: 'main',
        scope: 'project',
        packId: 'training.jobs',
        featureFlag: 'trainingEnabled',
      }),
      op({
        op: 'stop',
        originalId: 'training.runs.stop',
        title: '停止训练',
        effects: ['run'],
        policyFloor: 'approval',
        target: 'main',
        scope: 'project',
        packId: 'training.jobs',
        featureFlag: 'trainingEnabled',
      }),
    ],
  }),
  tool({
    id: 'training.delete',
    domain: 'training',
    group: '漫画与训练',
    title: '删除训练项目',
    description: 'Delete a training project and its draft config (requires approval).',
    lazyCore: false,
    operations: [
      op({
        op: 'delete',
        originalId: 'training.projects.delete',
        title: '删除训练项目',
        effects: ['delete'],
        policyFloor: 'approval',
        destructive: true,
        target: 'main',
        scope: 'project',
        packId: 'training.jobs',
        featureFlag: 'trainingEnabled',
      }),
    ],
  }),

  // =========================================================================
  // 七、系统与运维（4）
  // =========================================================================
  tool({
    id: 'system.inspect',
    domain: 'system',
    group: '系统与运维',
    title: '查看系统概览、诊断、审计与配置',
    description: 'Inspect global workbench overview, diagnostics, recent capability audit trail, or allowlisted non-secret settings.',
    lazyCore: false,
    operations: [
      op({
        op: 'context',
        originalId: 'system.context.get',
        title: '获取工作台全局概览',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'system.runtime',
      }),
      op({
        op: 'diagnostics',
        originalId: 'system.diagnostics.list',
        title: '查看问题诊断',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'system.runtime',
      }),
      op({
        op: 'audit',
        originalId: 'system.audit.recent',
        title: '查看操作留痕',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'system.runtime',
      }),
      op({
        op: 'settings',
        originalId: 'moss_bot_studio_settings_read',
        legacyAliases: ['system.settings.read'],
        title: '读取非敏感系统配置',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'system.runtime',
      }),
    ],
  }),
  tool({
    id: 'job.read',
    domain: 'system',
    group: '系统与运维',
    title: '查看系统任务与日志',
    description: 'List active/recent jobs, inspect a specific job’s status, or read job logs.',
    lazyCore: false,
    operations: [
      op({
        op: 'list',
        originalId: 'system.jobs.list',
        title: '查看任务列表',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'system.runtime',
      }),
      op({
        op: 'get',
        originalId: 'system.jobs.get',
        title: '查看任务详情',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'system.runtime',
      }),
      op({
        op: 'logs',
        originalId: 'system.jobs.logs',
        title: '查看任务日志',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'system.runtime',
      }),
    ],
  }),
  tool({
    id: 'system.report',
    domain: 'system',
    group: '系统与运维',
    title: '汇报 MossStudio 故障',
    description: 'Submit a sanitized problem report for MossStudio (external interaction; requires approval).',
    lazyCore: false,
    operations: [
      op({
        op: 'problem',
        originalId: 'system.feedback.report_problem',
        legacyAliases: ['studio_report_problem'],
        title: '汇报 MossStudio 故障',
        effects: ['interact'],
        policyFloor: 'approval',
        openWorld: true,
        target: 'main',
        scope: 'application',
        packId: 'system.feedback',
        featureFlag: 'agentProblemReportEnabled',
      }),
    ],
  }),
  tool({
    id: 'settings.edit',
    domain: 'system',
    group: '系统与运维',
    title: '修改非敏感系统配置',
    description: 'Update allowlisted non-secret MossStudio settings (requires approval; never mutates credentials or external policy).',
    lazyCore: false,
    operations: [
      op({
        op: 'update',
        originalId: 'moss_bot_studio_settings_update',
        legacyAliases: ['system.settings.update'],
        title: '修改非敏感系统配置',
        effects: ['configure'],
        policyFloor: 'approval',
        target: 'main',
        scope: 'application',
        packId: 'system.runtime',
      }),
    ],
  }),

  // =========================================================================
  // 八、委派（5）—— 外部委派 vs Bot 后台子助手严格隔离
  // =========================================================================
  tool({
    id: 'bot.agent.status',
    domain: 'delegation',
    group: '委派',
    title: '查看 Moss Bot 委派状态',
    description: 'Check Moss Bot delegation readiness, capabilities, or poll an active external delegation task.',
    lazyCore: true,
    callerRestriction: 'external-only',
    operations: [
      op({
        op: 'status',
        originalId: 'bot.agent.status',
        title: '查看 Moss Bot 状态',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'application',
        packId: 'bot.agent',
        featureFlag: 'mossBotDelegateEnabled',
        callerRestriction: 'external-only',
      }),
    ],
  }),
  tool({
    id: 'bot.agent.run',
    domain: 'delegation',
    group: '委派',
    title: '委派 Moss Bot 创作',
    description: 'Delegate a creative task (optionally with reference/intent images) to Moss Bot.',
    lazyCore: true,
    callerRestriction: 'external-only',
    operations: [
      op({
        op: 'run',
        originalId: 'bot.agent.run',
        title: '委派 Moss Bot 创作',
        effects: ['write', 'run'],
        policyFloor: 'auto',
        target: 'main',
        scope: 'project',
        packId: 'bot.agent',
        featureFlag: 'mossBotDelegateEnabled',
        callerRestriction: 'external-only',
      }),
    ],
  }),
  tool({
    id: 'bot.agent.cancel',
    domain: 'delegation',
    group: '委派',
    title: '停止 Moss Bot 委派任务',
    description: 'Cancel an active external delegation task owned by this caller.',
    lazyCore: true,
    callerRestriction: 'external-only',
    operations: [
      op({
        op: 'cancel',
        originalId: 'bot.agent.cancel',
        title: '停止 Moss Bot 委派任务',
        effects: ['run'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'session',
        packId: 'bot.agent',
        featureFlag: 'mossBotDelegateEnabled',
        callerRestriction: 'external-only',
      }),
    ],
  }),
  tool({
    id: 'delegate.status',
    domain: 'delegation',
    group: '委派',
    title: '查看后台子助手状态',
    description: 'Inspect status and results of Moss Bot’s internal async background sub-agent workers.',
    lazyCore: false,
    callerRestriction: 'moss-bot-only',
    operations: [
      op({
        op: 'status',
        originalId: 'moss_bot_delegate_status',
        legacyAliases: ['workspace.delegate.status'],
        title: '查看后台子助手状态',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'session',
        packId: 'workspace.delegation',
        callerRestriction: 'moss-bot-only',
      }),
    ],
  }),
  tool({
    id: 'delegate.start',
    domain: 'delegation',
    group: '委派',
    title: '委派后台子助手',
    description: 'Dispatch an internal async background sub-agent task inside Moss Bot.',
    lazyCore: false,
    callerRestriction: 'moss-bot-only',
    operations: [
      op({
        op: 'start',
        originalId: 'moss_bot_delegate_task',
        legacyAliases: ['workspace.delegate.start'],
        title: '委派后台子助手',
        effects: ['run'],
        policyFloor: 'auto',
        target: 'main',
        scope: 'session',
        packId: 'workspace.delegation',
        callerRestriction: 'moss-bot-only',
      }),
    ],
  }),

  // =========================================================================
  // 九、元网关（4）—— 发现 + 按风险严格分层的 3 条调用通道
  // =========================================================================
  tool({
    id: 'tools.describe',
    domain: 'gateway',
    group: '元网关',
    title: '发现可用工具与参数规范',
    description:
      'Browse authorized tool domains/operations or inspect the trimmed JSON Schema, gateway channel and examples for a specific tool id.',
    lazyCore: true,
    isGateway: true,
    operations: [
      op({
        op: 'describe',
        originalId: 'moss_pack_describe',
        legacyAliases: ['moss_bot_pack_describe', 'meta.pack.describe'],
        title: '查询已生效工具集能力',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'session',
        packId: 'meta.pack_gateway',
        gatewayChannel: 'tools.read',
      }),
    ],
  }),
  tool({
    id: 'tools.read',
    domain: 'gateway',
    group: '元网关',
    title: '按需执行只读工具',
    description:
      'Invoke any authorized pure read-only operation by canonical id (`{ id, args }`). Rejects mutating or destructive targets with E_GATEWAY_CHANNEL.',
    lazyCore: true,
    isGateway: true,
    operations: [
      op({
        op: 'invoke_read',
        originalId: 'moss_pack_invoke',
        legacyAliases: ['moss_bot_pack_invoke', 'meta.pack.invoke'],
        title: '调用只读工具',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'session',
        packId: 'meta.pack_gateway',
        gatewayChannel: 'tools.read',
      }),
    ],
  }),
  tool({
    id: 'tools.apply',
    domain: 'gateway',
    group: '元网关',
    title: '按需执行常规写入与运行工具',
    description:
      'Invoke any authorized standard write, navigation or run operation by canonical id (`{ id, args }`). Rejects destructive or approval-floor targets with E_GATEWAY_CHANNEL.',
    lazyCore: true,
    isGateway: true,
    operations: [
      op({
        op: 'invoke_apply',
        originalId: 'tools.apply.invoke',
        title: '调用常规写入或运行工具',
        effects: ['write', 'run'],
        policyFloor: 'auto',
        target: 'main',
        scope: 'session',
        packId: 'meta.pack_gateway',
        gatewayChannel: 'tools.apply',
      }),
    ],
  }),
  tool({
    id: 'tools.maintain',
    domain: 'gateway',
    group: '元网关',
    title: '按需执行高风险审批或删除工具',
    description:
      'Invoke an authorized approval-gated, destructive, delete, or maintenance operation by canonical id (`{ id, args }`). Always enforces policyFloor and approval gates.',
    lazyCore: true,
    isGateway: true,
    operations: [
      op({
        op: 'invoke_maintain',
        originalId: 'tools.maintain.invoke',
        title: '调用高风险或维护工具',
        effects: ['write', 'delete'],
        policyFloor: 'approval',
        destructive: true,
        maintenance: true,
        target: 'main',
        scope: 'session',
        packId: 'meta.pack_gateway',
        gatewayChannel: 'tools.maintain',
      }),
    ],
  }),
]

/** Fast indexed lookups built once at module load with collision assertions. */
export const UNIFIED_TOOL_BY_ID: ReadonlyMap<string, UnifiedToolSpec> = new Map(UNIFIED_TOOL_CATALOG.map((spec) => [spec.id, spec]))

export const UNIFIED_TOOL_BY_WIRE: ReadonlyMap<string, UnifiedToolSpec> = new Map(UNIFIED_TOOL_CATALOG.map((spec) => [spec.wireName, spec]))

export interface ResolvedUnifiedTarget {
  tool: UnifiedToolSpec
  operation: UnifiedOperationSpec
  matchedVia: 'canonical' | 'wire' | 'legacy-original' | 'legacy-alias'
}

const LEGACY_LOOKUP = new Map<string, ResolvedUnifiedTarget>()

// Validate zero wire/alias collisions across all 65 canonical tools at module load.
assertUniqueWireNames(
  UNIFIED_TOOL_CATALOG.map((spec) => ({
    id: spec.id,
    aliases: spec.operations.flatMap((operation) => [
      operation.originalId,
      toWireName(operation.originalId),
      ...(operation.legacyAliases ?? []),
      ...(operation.legacyAliases ?? []).map(toWireName),
    ]),
  })),
)

for (const spec of UNIFIED_TOOL_CATALOG) {
  for (const operation of spec.operations) {
    const keys: Array<{ key: string; via: ResolvedUnifiedTarget['matchedVia'] }> = [
      { key: operation.originalId, via: 'legacy-original' },
      { key: toWireName(operation.originalId), via: 'legacy-original' },
      ...(operation.legacyAliases ?? []).flatMap((alias) => [
        { key: alias, via: 'legacy-alias' as const },
        { key: toWireName(alias), via: 'legacy-alias' as const },
      ]),
    ]
    for (const { key, via } of keys) {
      if (!LEGACY_LOOKUP.has(key)) {
        LEGACY_LOOKUP.set(key, { tool: spec, operation, matchedVia: via })
      }
    }
  }
}

export const LEGACY_ENTRY_TO_UNIFIED: ReadonlyMap<string, ResolvedUnifiedTarget> = LEGACY_LOOKUP

/**
 * Resolve any canonical tool id, double-underscore wire name, legacy dotted
 * capability id, `studio_*` alias, or `moss_bot_*` / `moss_pack_*` native name
 * to its unified tool & operation.
 */
export function resolveUnifiedTarget(nameOrAlias: string, opSelector?: string): ResolvedUnifiedTarget | undefined {
  const clean = nameOrAlias.trim()
  if (!clean) return undefined

  const direct = UNIFIED_TOOL_BY_ID.get(clean) ?? UNIFIED_TOOL_BY_WIRE.get(clean) ?? UNIFIED_TOOL_BY_ID.get(fromWireName(clean))
  if (direct) {
    const operation = (opSelector ? direct.operations.find((candidate) => candidate.op === opSelector) : undefined) ?? direct.operations[0]
    if (!operation) return undefined
    return {
      tool: direct,
      operation,
      matchedVia: clean === direct.id ? 'canonical' : 'wire',
    }
  }

  return LEGACY_LOOKUP.get(clean) ?? LEGACY_LOOKUP.get(fromWireName(clean))
}

/**
 * Compute conservative MCP / runtime annotations strictly from the currently
 * authorized operations of a tool (never advertising readOnly if any authorized
 * branch has side effects, and always flagging destructive if any branch can
 * delete/overwrite/discard).
 */
export function computeToolAnnotations(spec: UnifiedToolSpec, allowedOriginalIds?: ReadonlySet<string>): ToolAnnotations {
  const activeOps = allowedOriginalIds
    ? spec.operations.filter((operation) => allowedOriginalIds.has(operation.originalId))
    : spec.operations
  if (activeOps.length === 0) {
    return { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  }
  return {
    readOnlyHint: activeOps.every((operation) => !operation.isSideEffect),
    destructiveHint: activeOps.some((operation) => operation.destructive === true || operation.effects.includes('delete')),
    idempotentHint: activeOps.every((operation) => operation.idempotent === true),
    openWorldHint: activeOps.some((operation) => operation.openWorld === true),
  }
}

export interface UnifiedProjectionOptions {
  caller: 'moss-bot' | 'external-agent' | 'assistant'
  delivery: ToolDeliveryMode
  permissionMode: AgentPermissionMode
  /** Allowed leaf `originalId`s after applying domain grants, feature flags & scope. */
  allowedOriginalIds: ReadonlySet<string>
  /** When true, restrict strictly to the 3 `bot.agent.*` delegation tools (`bot-only` contract). */
  botOnly?: boolean
}

export interface UnifiedProjectionResult {
  visibleTools: UnifiedToolSpec[]
  callableTools: UnifiedToolSpec[]
  callableOriginalIds: Set<string>
  activeGatewayChannels: GatewayChannelId[]
}

function callerMayUse(restriction: CallerRestriction | undefined, caller: UnifiedProjectionOptions['caller']): boolean {
  if (!restriction) return true
  if (restriction === 'assistant-only') return caller === 'assistant'
  if (restriction === 'external-only') return caller === 'external-agent'
  if (restriction === 'moss-bot-only') return caller === 'moss-bot'
  return false
}

function operationPermittedByMode(operation: UnifiedOperationSpec, mode: AgentPermissionMode): boolean {
  if (operation.policyFloor === 'human-only') return false
  if (mode === 'readonly') return !operation.isSideEffect
  return true
}

/**
 * Project the unified 65-tool catalog into the exact visible tool list (`direct`
 * vs `lazy` <= 9 tools) and callable operation set for either Moss Bot or an
 * External Agent. Both callers running with identical grants produce identical
 * projections.
 */
export function projectUnifiedCatalog(options: UnifiedProjectionOptions): UnifiedProjectionResult {
  if (options.botOnly) {
    const botTools = UNIFIED_TOOL_CATALOG.filter(
      (spec) =>
        spec.id.startsWith('bot.agent.') &&
        callerMayUse(spec.callerRestriction, options.caller) &&
        spec.operations.some(
          (operation) =>
            options.allowedOriginalIds.has(operation.originalId) && operationPermittedByMode(operation, options.permissionMode),
        ),
    )
    const callableOriginalIds = new Set(botTools.flatMap((spec) => spec.operations.map((operation) => operation.originalId)))
    return {
      visibleTools: botTools,
      callableTools: botTools,
      callableOriginalIds,
      activeGatewayChannels: [],
    }
  }

  const callableTools: UnifiedToolSpec[] = []
  const callableOriginalIds = new Set<string>()
  const channelCounts: Record<GatewayChannelId, number> = {
    'tools.read': 0,
    'tools.apply': 0,
    'tools.maintain': 0,
  }

  for (const spec of UNIFIED_TOOL_CATALOG) {
    if (spec.isGateway) continue
    if (!callerMayUse(spec.callerRestriction, options.caller)) continue
    const ops = spec.operations.filter(
      (operation) =>
        callerMayUse(operation.callerRestriction, options.caller) &&
        options.allowedOriginalIds.has(operation.originalId) &&
        operationPermittedByMode(operation, options.permissionMode),
    )
    if (ops.length === 0) continue
    callableTools.push({ ...spec, operations: ops })
    for (const operation of ops) {
      callableOriginalIds.add(operation.originalId)
      channelCounts[operation.gatewayChannel] += 1
    }
  }

  if (options.delivery === 'direct') {
    return {
      visibleTools: callableTools,
      callableTools,
      callableOriginalIds,
      activeGatewayChannels: [],
    }
  }

  // Lazy mode: expose only authorized lazyCore business tools + only those
  // gateway channels that actually have >= 1 callable leaf operation.
  const activeGatewayChannels: GatewayChannelId[] = (['tools.read', 'tools.apply', 'tools.maintain'] as const).filter(
    (ch) => channelCounts[ch] > 0 && (options.permissionMode !== 'readonly' || ch === 'tools.read'),
  )
  const visibleGateways: UnifiedToolSpec[] = []
  if (callableTools.length > 0) {
    const describe = UNIFIED_TOOL_BY_ID.get('tools.describe')
    if (describe) visibleGateways.push(describe)
    for (const channel of activeGatewayChannels) {
      const gw = UNIFIED_TOOL_BY_ID.get(channel)
      if (gw) visibleGateways.push(gw)
    }
  }

  const lazyBusiness = callableTools.filter((spec) => spec.lazyCore)
  return {
    visibleTools: [...lazyBusiness, ...visibleGateways],
    callableTools,
    callableOriginalIds,
    activeGatewayChannels,
  }
}

/**
 * All 33 legacy native tool names previously hardcoded in `capabilityBridge.ts`.
 * Verified exhaustively in unit tests against the unified catalog.
 */
export const ALL_LEGACY_NATIVE_BOT_TOOLS: readonly string[] = [
  'moss_pack_describe',
  'moss_pack_invoke',
  'moss_bot_board_inspect',
  'moss_bot_sticky_upsert',
  'moss_bot_sticky_delete',
  'moss_bot_sticky_link',
  'moss_bot_template_list',
  'moss_bot_template_save',
  'moss_bot_template_delete',
  'moss_bot_skill_list',
  'moss_bot_skill_read',
  'moss_bot_skill_save',
  'moss_bot_skill_distill',
  'moss_bot_skill_manage',
  'moss_bot_memory_list',
  'moss_bot_memory_recall',
  'moss_bot_memory_zoom',
  'moss_bot_memory_remember',
  'moss_bot_memory_record_lesson',
  'moss_bot_memory_update_profile',
  'moss_bot_memory_update_lesson',
  'moss_bot_memory_forget',
  'moss_bot_studio_settings_read',
  'moss_bot_studio_settings_update',
  'moss_bot_remote_host_save',
  'moss_bot_remote_engine_install',
  'moss_bot_remote_models_scan',
  'moss_bot_remote_model_prepare',
  'moss_bot_bookmark_list',
  'moss_bot_bookmark_pin',
  'moss_bot_bookmark_unpin',
  'moss_bot_delegate_task',
  'moss_bot_delegate_status',
]

/**
 * Verify 100% coverage of every action in a CapabilityRegistry plus all 33
 * legacy native Moss Bot tools, with zero missing entries.
 */
export function validateUnifiedCatalogIntegrity(
  registry: CapabilityRegistry,
  allEnabledFlags: Readonly<Record<string, boolean>>,
): { totalTools: number; businessTools: number; gatewayTools: number; missingRegistryIds: string[]; missingNativeTools: string[] } {
  const registryActions = registry.listActions({ enabledFlags: allEnabledFlags })
  const missingRegistryIds: string[] = []
  for (const action of registryActions) {
    if (!LEGACY_ENTRY_TO_UNIFIED.has(action.id)) {
      missingRegistryIds.push(action.id)
    }
    if (action.legacyAlias && !LEGACY_ENTRY_TO_UNIFIED.has(action.legacyAlias)) {
      missingRegistryIds.push(`alias:${action.legacyAlias}`)
    }
  }
  const missingNativeTools = ALL_LEGACY_NATIVE_BOT_TOOLS.filter((name) => !LEGACY_ENTRY_TO_UNIFIED.has(name))
  const gatewayTools = UNIFIED_TOOL_CATALOG.filter((spec) => spec.isGateway).length
  return {
    totalTools: UNIFIED_TOOL_CATALOG.length,
    businessTools: UNIFIED_TOOL_CATALOG.length - gatewayTools,
    gatewayTools,
    missingRegistryIds,
    missingNativeTools,
  }
}
