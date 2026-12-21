import type { Settings } from '@shared/types'

/** Optional features. All but Moss Bot are off by default; each is turned on in 设置 › 功能. */
export type FeatureKey =
  | 'remoteHostsEnabled'
  | 'workerHostsEnabled'
  | 'trainingEnabled'
  | 'gbcEnabled'
  | 'lanWebEnabled'
  | 'externalAgentsEnabled'
  | 'mossBotEnabled'
  | 'externalImageEditEnabled'
  | 'toolHubEnabled'

export interface FeatureInfo {
  key: FeatureKey
  label: string
  description: string
  /** Shown, and in effect, only while this other feature is on. */
  within?: FeatureKey
}

export const FEATURES: FeatureInfo[] = [
  {
    key: 'remoteHostsEnabled',
    label: '远程主机',
    description: '把生成和训练放到一台通过 SSH 连接的 NVIDIA 电脑上运行。',
  },
  {
    key: 'workerHostsEnabled',
    label: 'Worker 远程主机',
    description: '也能添加运行 Worker 服务的远程电脑，用它自己的模型和 LoRA 生成。试验中。',
    within: 'remoteHostsEnabled',
  },
  {
    key: 'trainingEnabled',
    label: '训练',
    description: '用自己的图片训练 LoRA，训练好的 LoRA 可以直接在创作中使用。',
  },
  {
    key: 'gbcEnabled',
    label: '看图拆区域',
    description: '把一张图拆成带描述的区域，照它的布局再画一张。',
  },
  {
    key: 'lanWebEnabled',
    label: '局域网访问',
    description: '同一网络下的手机或电脑可以用浏览器打开创作页。',
  },
  {
    key: 'externalAgentsEnabled',
    label: '外部 Agent',
    description: '让 Codex、Claude Code 等 Agent 通过 MCP 在创作页上画图，并在助手旁协同。',
  },
  {
    key: 'mossBotEnabled',
    label: 'Moss Bot',
    description: '独立的对话与无限便利贴画板创作模式，由隔离运行的 omp 驱动并可调用全部功能。',
  },
  { key: 'externalImageEditEnabled', label: '外接重绘', description: '通过自己选择的图像服务重绘图片。' },
  {
    key: 'toolHubEnabled',
    label: '工具与节点管理器',
    description: '在画布工具栏里集中选择节点、工作流配方和画面工具。',
  },
]

export function featureEnabled(settings: Pick<Settings, FeatureKey> | null | undefined, key: FeatureKey): boolean {
  const within = FEATURES.find((feature) => feature.key === key)?.within
  return Boolean(settings?.[key]) && (!within || featureEnabled(settings, within))
}

/** Which optional areas of the app should appear at all. */
export function featureVisibility(settings: Pick<Settings, FeatureKey> | null | undefined): {
  remoteHosts: boolean
  workerHosts: boolean
  training: boolean
  gbc: boolean
  lan: boolean
  externalAgents: boolean
  mossBot: boolean
  toolHub: boolean
} {
  return {
    remoteHosts: featureEnabled(settings, 'remoteHostsEnabled'),
    workerHosts: featureEnabled(settings, 'workerHostsEnabled'),
    training: featureEnabled(settings, 'trainingEnabled'),
    gbc: featureEnabled(settings, 'gbcEnabled'),
    lan: featureEnabled(settings, 'lanWebEnabled'),
    externalAgents: featureEnabled(settings, 'externalAgentsEnabled'),
    mossBot: featureEnabled(settings, 'mossBotEnabled'),
    toolHub: featureEnabled(settings, 'toolHubEnabled'),
  }
}
