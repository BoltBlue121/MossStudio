import { Activity, Brain, Minimize2, PencilLine, RefreshCw, RotateCcw, Shield } from 'lucide-react'
import { useState } from 'react'
import { languageProvider, type AiProviderInfo } from '@shared/ai'
import type { MossBotPermissionMode, MossBotRuntimeInfo, MossBotSessionStats, MossBotThinkingLevel } from '@shared/mossBot'
import { Button, ConfirmDialog, Pill, StatusDot, cn } from '../../components/ui'

const THINKING_LABEL: Record<MossBotThinkingLevel, string> = {
  off: '关',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  auto: '自动',
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(n)
}

const SOURCE_LABEL: Record<string, string> = {
  bundled: '内置内核',
  managed: '托管内核',
  custom: '自定义内核',
  system: '内置内核',
}

function formatCoreVersion(runtime: MossBotRuntimeInfo, stats?: MossBotSessionStats | null): string {
  const raw = (stats?.ompVersion || runtime.ompVersion || '').trim()
  if (!raw) return '未就绪'
  const ver = raw.replace(/^omp[/\s]+/i, '').replace(/^v/i, '')
  const label = (runtime.ompSource && SOURCE_LABEL[runtime.ompSource]) || '内置内核'
  return `${label} v${ver}`
}

const PERMISSION_OPTIONS: Array<{ value: MossBotPermissionMode; label: string; hint: string }> = [
  { value: 'readonly', label: '只读规划', hint: '仅查不改' },
  { value: 'plan', label: '仅提方案', hint: '只出预览方案' },
  { value: 'confirm', label: '逐步确认', hint: '改动均弹确认' },
  { value: 'auto', label: '标准自主', hint: '高风险仍审批' },
]

export interface MossBotConsolePanelProps {
  runtime: MossBotRuntimeInfo
  permissionMode: MossBotPermissionMode
  thinkingLevel?: MossBotThinkingLevel
  running?: boolean
  stats?: MossBotSessionStats | null
  selfEditEnabled: boolean
  enabledSkillCount: number
  stickyCount: number
  providers: AiProviderInfo[]
  languageProviderId: string | null
  mossBotProviderId: string | null
  onSelectProvider: (providerId: string | null) => Promise<void>
  onSelectPermissionMode: (mode: MossBotPermissionMode) => Promise<void>
  onSelectThinkingLevel?: (level: MossBotThinkingLevel) => Promise<void>
  onRefreshStats?: () => Promise<void>
  onCompact?: () => Promise<void>
  onSetSelfEdit: (enabled: boolean) => Promise<void>
  onOpenProviderDialog: () => void
  onReset: () => Promise<void>
}

/** 320px-clean Bot Console panel rendered inside the Left Sidebar. */
export function MossBotConsolePanel({
  runtime,
  permissionMode,
  thinkingLevel = 'off',
  running = false,
  stats = null,
  selfEditEnabled,
  enabledSkillCount,
  stickyCount,
  providers,
  languageProviderId,
  mossBotProviderId,
  onSelectProvider,
  onSelectPermissionMode,
  onSelectThinkingLevel,
  onRefreshStats,
  onCompact,
  onSetSelfEdit,
  onOpenProviderDialog,
  onReset,
}: MossBotConsolePanelProps): React.JSX.Element {
  const [confirmSelfEdit, setConfirmSelfEdit] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  const [busyTelemetry, setBusyTelemetry] = useState(false)
  const mainLang = languageProvider(providers, languageProviderId)
  const runtimeDot = !runtime.ompFound || !runtime.providerId ? 'warn' : runtime.error ? 'error' : 'ok'
  const hitPct = stats?.cacheHitRate !== null && stats?.cacheHitRate !== undefined ? `${(stats.cacheHitRate * 100).toFixed(1)}%` : '—'
  const ctxPct = stats?.contextUsage ? Math.min(100, Math.max(0, stats.contextUsage.percent)) : 0

  return (
    <div className="flex min-w-0 flex-col gap-3 p-3 pb-8" data-left-panel="console">
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-col">
          <span className="text-control font-semibold text-ink">Bot 控制台</span>
          <span className="text-micro text-ink-2">管理模型、权限与运行指标</span>
        </div>
        <StatusDot status={runtimeDot} />
      </div>

      <div className="flex flex-wrap gap-1.5 rounded-xl bg-well p-2.5 text-micro text-ink-2">
        <Pill tone="neutral">{runtime.activeToolCount} 项能力</Pill>
        <Pill tone="ok">{enabledSkillCount} 项技能</Pill>
        <Pill tone="accent">{stickyCount} 张便签</Pill>
      </div>

      <section data-omp-telemetry className="flex flex-col gap-2 rounded-xl bg-well p-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-caption font-medium text-ink">
            <Activity className="size-3.5 text-accent" strokeWidth={1.6} />
            内核运行指标
          </span>
          <span className="text-micro text-ink-2">{formatCoreVersion(runtime, stats)}</span>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <div className="flex flex-col rounded-lg bg-surface px-2.5 py-1.5">
            <span className="text-micro text-ink-2">缓存命中率</span>
            <span className="text-control font-semibold text-ink" data-omp-cache-hit>
              {hitPct}
            </span>
          </div>
          <div className="flex flex-col rounded-lg bg-surface px-2.5 py-1.5">
            <span className="text-micro text-ink-2">思考强度</span>
            <span className="inline-flex items-center gap-1 text-control font-semibold text-ink">
              <Brain className="size-3.5 text-ink-2" strokeWidth={1.6} />
              {THINKING_LABEL[thinkingLevel]}
            </span>
          </div>
        </div>
        {stats?.contextUsage ? (
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-micro text-ink-2">
              <span>上下文占用</span>
              <span className="text-ink">
                {fmtTokens(stats.contextUsage.tokens)} / {fmtTokens(stats.contextUsage.contextWindow)} ({ctxPct.toFixed(1)}%)
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface">
              <div
                className={cn('h-full rounded-full transition-all', ctxPct >= 85 ? 'bg-danger' : ctxPct >= 65 ? 'bg-warn' : 'bg-accent')}
                style={{ width: `${ctxPct}%` }}
              />
            </div>
          </div>
        ) : null}
        {stats ? (
          <>
            <div className="grid grid-cols-3 gap-1 text-micro">
              {[
                ['输入', fmtTokens(stats.tokens.input)],
                ['输出', fmtTokens(stats.tokens.output)],
                ['思考', fmtTokens(stats.tokens.reasoning)],
                ['缓存读', fmtTokens(stats.tokens.cacheRead)],
                ['缓存写', fmtTokens(stats.tokens.cacheWrite)],
                ['总计', fmtTokens(stats.tokens.total)],
              ].map(([label, val]) => (
                <div key={label} className="flex flex-col rounded-md bg-surface px-2 py-1">
                  <span className="text-ink-2">{label}</span>
                  <span className="font-medium text-ink">{val}</span>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-1 text-micro text-ink-2">
              <span>
                {stats.userMessages} 轮 · {stats.toolCalls} 次工具
              </span>
              {stats.cost > 0 ? <span>费用 ${stats.cost.toFixed(4)}</span> : null}
            </div>
          </>
        ) : (
          <span className="text-micro text-ink-2">发送第一条消息后显示实时 Token 与缓存统计。</span>
        )}
        <div className="flex flex-wrap gap-1.5">
          {onRefreshStats ? (
            <Button
              size="xs"
              tone="ghost"
              disabled={busyTelemetry}
              onClick={() => {
                setBusyTelemetry(true)
                void onRefreshStats().finally(() => setBusyTelemetry(false))
              }}
            >
              <RefreshCw className="size-3.5" strokeWidth={1.6} />
              刷新指标
            </Button>
          ) : null}
          {onCompact ? (
            <Button
              size="xs"
              tone="secondary"
              disabled={busyTelemetry}
              data-omp-compact-btn
              onClick={() => {
                setBusyTelemetry(true)
                void onCompact().finally(() => setBusyTelemetry(false))
              }}
            >
              <Minimize2 className="size-3.5" strokeWidth={1.6} />
              压缩上下文
            </Button>
          ) : null}
        </div>
      </section>

      <section className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <span className="text-caption font-medium text-ink">语言模型与思考强度</span>
          <Button size="xs" tone="ghost" onClick={onOpenProviderDialog}>
            连接设置…
          </Button>
        </div>
        <button
          type="button"
          onClick={() => void onSelectProvider(null)}
          className={cn(
            'flex flex-col rounded-xl px-2.5 py-2 text-left transition-colors',
            mossBotProviderId === null ? 'bg-accent-soft text-ink' : 'bg-well text-ink hover:bg-well-hover',
          )}
        >
          <span className="text-caption font-medium">跟随助手和漫画</span>
          <span className="truncate text-micro text-ink-2">{mainLang ? `当前：${mainLang.name} · ${mainLang.model}` : '未配置主模型'}</span>
        </button>
        {providers.map((provider) => (
          <button
            key={provider.id}
            type="button"
            onClick={() => void onSelectProvider(provider.id)}
            className={cn(
              'flex flex-col rounded-xl px-2.5 py-2 text-left transition-colors',
              mossBotProviderId === provider.id ? 'bg-accent-soft text-ink' : 'bg-well text-ink hover:bg-well-hover',
            )}
          >
            <span className="truncate text-caption font-medium">{provider.name}</span>
            <span className="truncate text-micro text-ink-2">{provider.model}</span>
          </button>
        ))}
        {onSelectThinkingLevel ? (
          <div className="flex flex-col gap-1.5 rounded-xl bg-well p-2.5" data-console-thinking-picker>
            <span className="inline-flex items-center gap-1.5 text-caption font-medium text-ink">
              <Brain className="size-3.5 text-ink-2" strokeWidth={1.6} />
              思考强度
            </span>
            <div className="flex flex-wrap gap-1">
              {(['off', 'low', 'medium', 'high', 'xhigh', 'auto'] as const).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  disabled={running}
                  aria-pressed={thinkingLevel === lvl}
                  onClick={() => void onSelectThinkingLevel(lvl)}
                  className={cn(
                    'rounded-md px-2 py-0.5 text-micro font-medium transition-colors disabled:opacity-60',
                    thinkingLevel === lvl
                      ? 'bg-accent-soft text-ink'
                      : 'bg-surface text-ink-2 enabled:hover:bg-raised enabled:hover:text-ink',
                  )}
                >
                  {THINKING_LABEL[lvl]}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </section>

      <section className="flex flex-col gap-1.5">
        <span className="inline-flex items-center gap-1.5 text-caption font-medium text-ink">
          <Shield className="size-3.5 text-ink-2" strokeWidth={1.6} />
          操作许可模式
        </span>
        <div className="grid grid-cols-2 gap-1.5">
          {PERMISSION_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => void onSelectPermissionMode(opt.value)}
              className={cn(
                'flex flex-col rounded-xl px-2.5 py-2 text-left transition-colors',
                permissionMode === opt.value ? 'bg-accent-soft text-ink' : 'bg-well text-ink-2 hover:bg-well-hover hover:text-ink',
              )}
            >
              <span className="text-caption font-medium text-ink">{opt.label}</span>
              <span className="text-micro">{opt.hint}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="flex flex-col gap-2 rounded-xl bg-well p-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-caption font-medium text-ink">
            <PencilLine className="size-3.5 text-ink-2" strokeWidth={1.6} />
            维护模式（独立进程）
          </span>
          <Pill tone={selfEditEnabled ? 'warn' : 'neutral'}>{selfEditEnabled ? '已开启' : '未开启'}</Pill>
        </div>
        <span className="text-micro text-ink-2">
          专用于 Bot 自我迭代（改写/归并记忆、编辑与启用技能、清理模板）与隔离系统维护；日常远程主机接入与非敏感配置在普通 Bot
          模式即可完成（每次修改均需确认卡）。
        </span>
        <Button
          size="xs"
          tone={selfEditEnabled ? 'secondary' : 'ghost'}
          disabled={!selfEditEnabled && (permissionMode === 'readonly' || permissionMode === 'plan')}
          onClick={() => {
            if (selfEditEnabled) void onSetSelfEdit(false)
            else setConfirmSelfEdit(true)
          }}
        >
          {selfEditEnabled ? '退出维护模式' : '开启维护模式'}
        </Button>
      </section>

      <div className="pt-1">
        <Button size="xs" tone="ghost-danger" onClick={() => setConfirmReset(true)}>
          <RotateCcw className="size-3.5" strokeWidth={1.6} />
          清空当前对话
        </Button>
      </div>

      <ConfirmDialog
        open={confirmSelfEdit}
        title="开启维护模式？"
        description="开启后将启动独立的维护内核进程，专用于 Bot 自我迭代（改写/归并记忆、编辑与启用技能、清理模板）与隔离系统维护。每次修改均需单次确认卡，退出后立即终止该进程。"
        confirmLabel="开启维护模式"
        onClose={() => setConfirmSelfEdit(false)}
        onConfirm={() => {
          setConfirmSelfEdit(false)
          void onSetSelfEdit(true)
        }}
      />
      <ConfirmDialog
        open={confirmReset}
        title="清空 Moss Bot 对话？"
        description="会清空当前对话记录，画板便利贴与全局记忆都会保留。"
        confirmLabel="清空对话"
        onClose={() => setConfirmReset(false)}
        onConfirm={() => {
          setConfirmReset(false)
          void onReset()
        }}
      />
    </div>
  )
}
