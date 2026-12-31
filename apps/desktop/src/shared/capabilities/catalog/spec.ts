import type { ActionEffect, ActionScope, ActionTarget, PolicyGate } from '../protocol'
import { OFFICIAL_SKILL_NAMES } from '../officialSkills'
import { toWireName } from '../wire'

/**
 * Shared types, domain metadata, and definition builders for the unified
 * Agent Capability Catalog shared across Moss Bot (OMP RPC), External Agents
 * (MCP JSON-RPC), and the unified ToolDomainPicker UI.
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

/**
 * Explicit discriminator parameter used by consolidated tools to route among
 * sub-operations. Runtime strips ONLY this declared key before forwarding
 * arguments to the leaf action, preventing business fields such as `kind` on
 * downloads/models/training from ever being stripped accidentally.
 */
export type RoutingDiscriminatorKey = 'op' | 'view' | 'action' | 'kind'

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
  {
    id: 'board',
    group: '画板与创作',
    label: '画板创作',
    description: '画板卡片、3D 导演舞台、Layout 区域构图体检与自动修复、采样、连线、生图与外接重绘',
  },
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
  {
    id: 'skills',
    group: '分层记忆与技能',
    label: '指南与技能',
    description: `MOSS 官方指南（${OFFICIAL_SKILL_NAMES}）、自定义技能与从记忆提炼草稿`,
  },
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
  /** Sub-operation discriminator inside a consolidated tool. */
  op: string
  /** Original leaf capability id (`studio.cards.create`) or native tool name (`moss_bot_sticky_upsert`). */
  originalId: string
  /** Additional legacy aliases that resolve to this exact leaf (e.g. `studio_set_prompt`). */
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
  /** True when the operation is backed by a caller-aware native adapter instead of the capability registry. */
  native?: boolean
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
  /** Declared routing discriminator stripped before forwarding to a leaf action; omitted for single-operation tools. */
  routingParam?: RoutingDiscriminatorKey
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

export function defineOperation(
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

export function defineTool(spec: Omit<UnifiedToolSpec, 'wireName'>): UnifiedToolSpec {
  const routingParam = spec.routingParam ?? (spec.operations.length > 1 && !spec.isGateway ? 'op' : undefined)
  return {
    ...spec,
    ...(routingParam ? { routingParam } : {}),
    wireName: toWireName(spec.id),
  }
}
