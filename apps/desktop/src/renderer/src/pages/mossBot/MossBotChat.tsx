import {
  Activity,
  AlertCircle,
  ArrowLeft,
  Bot,
  Brain,
  Check,
  ChevronDown,
  ImagePlus,
  PencilLine,
  RotateCcw,
  Send,
  Shield,
  Square,
  StickyNote,
  Workflow,
  X,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { languageProvider, type AiProviderInfo } from '@shared/ai'
import type {
  MossBotAttachment,
  MossBotCardRef,
  MossBotContextRef,
  MossBotMessage,
  MossBotOmpInstallState,
  MossBotPermissionMode,
  MossBotRuntimeInfo,
  MossBotSessionStats,
  MossBotThinkingLevel,
  MossBotThread,
  MossBotToolStep,
} from '@shared/mossBot'
import { Notice } from '../../components/common/Notice'
import { MenuGap, MenuItem, Popover } from '../../components/common/Popover'
import { safeReplyImages } from '../../components/common/safeMarkdown'
import { Collapse } from '../../components/motion'
import {
  Button,
  ConfirmDialog,
  EmptyState,
  IconButton,
  LoadingRow,
  MarkdownBody,
  Pill,
  Spinner,
  StatusDot,
  Textarea,
  cn,
} from '../../components/ui'
import { cloverUrl } from '../../lib/clover'
import { duration } from '../../lib/format'
import { ApprovalDock } from '../studio/assistant/ApprovalDock'
import type { PendingApproval } from '../studio/assistant/collabClient'
import { MossBotContextTray, MossBotMessageContextRefs } from './MossBotContextTray'
import { MossBotOnboarding } from './MossBotOnboarding'

const QUICK_PROMPTS = [
  '帮我构思一张新画面：先对齐主体、画风和画幅，再上画板出图',
  '看看当前画板与已装模型/LoRA，推荐最适合的出图参数',
  '按 2MP 横图（1728×1152）出图，先给我 2–3 个构图方向选',
  '帮我接入一台远端 GPU 机器（只贴 ssh 地址，自动配置引擎和模型）',
]

const CLARIFY_REPLY_RE = /[？?]|哪一种|确认/

/** Deterministic contextual next-step chips for the latest completed `th_main` assistant turn. */
export function deriveFollowUpChips(message: MossBotMessage): string[] {
  if (message.tools?.some((step) => step.name === 'studio__runs__generate' && step.status === 'ok')) {
    return ['看图审片并给改进建议', '改成 2MP 横图（1728×1152）重抽一版', '把满意的成品做 1.5× 高清放大']
  }
  if (message.tools?.some((step) => step.status === 'error') || CLARIFY_REPLY_RE.test(message.text)) {
    return ['用当前已装模型先画一版', '查看当前可用的模型与 LoRA']
  }
  return []
}

const MAINTENANCE_QUICK_PROMPTS = [
  '盘点当前分层记忆，把重复或过时的经验整理归并',
  '查看当前所有技能与提炼草稿，帮我升级优化启停配置',
  '检查引擎、显卡与系统诊断状态，排查潜在问题',
]

const PERMISSION_OPTIONS: Array<{ value: MossBotPermissionMode; label: string; shortLabel: string; hint: string }> = [
  { value: 'readonly', label: '只读规划', shortLabel: '只读', hint: '仅查不改，拦截所有写/生图操作' },
  { value: 'plan', label: '仅提方案', shortLabel: '方案', hint: '可整理便利贴，创作页仅出预览方案' },
  { value: 'confirm', label: '逐步确认', shortLabel: '确认', hint: '每次写/跑操作均弹出确认卡' },
  { value: 'auto', label: '标准自主', shortLabel: '自主', hint: '常规改动自动执行，高风险仍审批' },
]

const THINKING_OPTIONS: Array<{ value: MossBotThinkingLevel; label: string; shortLabel: string; hint: string }> = [
  { value: 'off', label: '关闭思考', shortLabel: '关', hint: '最快响应，省 Token' },
  { value: 'low', label: '低', shortLabel: '低', hint: '轻量推理' },
  { value: 'medium', label: '中', shortLabel: '中', hint: '均衡质量与速度' },
  { value: 'high', label: '高', shortLabel: '高', hint: '复杂规划与创作审视' },
  { value: 'xhigh', label: '极高', shortLabel: '极高', hint: '深度长链路推理' },
  { value: 'auto', label: '自动', shortLabel: '自动', hint: '由引擎按任务自动决定' },
]

function fmtCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(n)
}

function formatDurationMs(ms: number | undefined): string {
  if (!ms || ms < 500) return ''
  return duration(new Date(0).toISOString(), new Date(ms).toISOString())
}

function BotToolTrace({ steps, durationMs }: { steps: readonly MossBotToolStep[]; durationMs?: number }): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  if (!steps.length) return null
  const running = steps.some((step) => step.status === 'running')
  const failed = steps.some((step) => step.status === 'error')
  const timeText = formatDurationMs(durationMs)
  const headline = running ? `正在执行 · ${steps.at(-1)?.label ?? ''}` : `${timeText ? `用时 ${timeText} · ` : ''}${steps.length} 步操作`

  return (
    <div className="mb-1.5" data-moss-bot-tools>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="-mx-1 flex max-w-full items-center gap-1.5 rounded-md px-1 py-0.5 text-left text-caption text-ink-2 transition-colors hover:text-ink"
      >
        {running ? (
          <Spinner className="size-3.5 shrink-0" />
        ) : failed ? (
          <AlertCircle className="size-3.5 shrink-0 text-danger" strokeWidth={1.6} aria-hidden="true" />
        ) : (
          <Check className="size-3.5 shrink-0 text-ok" strokeWidth={1.6} aria-hidden="true" />
        )}
        <span className="min-w-0 truncate">{headline}</span>
        <ChevronDown className={cn('size-3.5 shrink-0 text-ink-3 transition-transform', open && 'rotate-180')} strokeWidth={1.6} />
      </button>
      <Collapse open={open}>
        <div className="flex flex-col gap-1 pb-1 pl-5 pt-1">
          {steps.map((step) => (
            <div key={step.id} className="flex items-start gap-1.5 text-caption">
              {step.status === 'running' ? (
                <Spinner className="mt-0.5 size-3.5 shrink-0" />
              ) : step.status === 'ok' ? (
                <Check className="mt-0.5 size-3.5 shrink-0 text-ok" strokeWidth={1.6} aria-hidden="true" />
              ) : (
                <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-danger" strokeWidth={1.6} aria-hidden="true" />
              )}
              <span className="min-w-0 [overflow-wrap:anywhere] text-ink">
                {step.label}
                {step.summary ? <span className="text-ink-2"> · {step.summary}</span> : null}
              </span>
            </div>
          ))}
        </div>
      </Collapse>
    </div>
  )
}

export interface MossBotChatProps {
  /** Omit when embedded inside `StudioSidebar` so no nested `<aside>` landmark is rendered. */
  width?: number
  runtime: MossBotRuntimeInfo
  permissionMode: MossBotPermissionMode
  thinkingLevel?: MossBotThinkingLevel
  stats?: MossBotSessionStats | null
  selfEditEnabled: boolean
  enabledSkillCount: number
  threads: MossBotThread[]
  activeThreadId: string
  messages: MossBotMessage[]
  providers: AiProviderInfo[]
  languageProviderId: string | null
  mossBotProviderId: string | null
  draft: string
  attachments: MossBotAttachment[]
  contextRefs?: readonly MossBotContextRef[]
  pendingImports?: boolean
  pendingApprovals: readonly PendingApproval[]
  resolvingApprovals: ReadonlySet<string>
  onDraftChange: (value: string) => void
  onSelectThread: (threadId: string) => void
  onSwitchToLobby?: () => void
  onReturnToProject?: () => void
  projectThreadId?: string | null
  onBackFromWorker?: () => void
  onSend: (options: {
    message: string
    steer: boolean
    keepComposer?: boolean
    attachments?: string[]
    contextRefs?: MossBotContextRef[]
  }) => Promise<void>
  onStop: () => Promise<void>
  onReset: () => Promise<void>
  onPickAttachment: () => Promise<void>
  onRemoveAttachment: (path: string) => void
  onRemoveContextRef?: (id: string) => void
  onClearContextRefs?: () => void
  onFocusContextRef?: (ref: MossBotContextRef) => void
  onSelectProvider: (providerId: string | null) => Promise<void>
  onSelectPermissionMode: (mode: MossBotPermissionMode) => Promise<void>
  onSelectThinkingLevel?: (level: MossBotThinkingLevel) => Promise<void>
  onOpenConsole?: () => void
  onSetSelfEdit: (enabled: boolean) => Promise<void>
  ompInstall?: MossBotOmpInstallState | null
  onInstallOmp?: () => void
  onOpenProviderDialog: () => void
  onOpenSettings: (section: 'features' | 'llm') => void
  onOpenRef: (ref: MossBotCardRef) => void
  onResolveApproval: (id: string, decision: 'approve' | 'reject') => void
}

export function MossBotChat({
  width,
  runtime,
  permissionMode,
  thinkingLevel = 'off',
  stats = null,
  selfEditEnabled,
  enabledSkillCount,
  threads,
  activeThreadId,
  messages,
  providers,
  languageProviderId,
  mossBotProviderId,
  draft,
  attachments,
  contextRefs = [],
  pendingImports = false,
  pendingApprovals,
  resolvingApprovals,
  onDraftChange,
  onSelectThread,
  onSwitchToLobby,
  onReturnToProject,
  projectThreadId,
  onBackFromWorker,
  onSend,
  onStop,
  onReset,
  onPickAttachment,
  onRemoveAttachment,
  onRemoveContextRef,
  onClearContextRefs,
  onFocusContextRef,
  onSelectProvider,
  onSelectPermissionMode,
  onSelectThinkingLevel,
  onOpenConsole,
  onSetSelfEdit,
  ompInstall,
  onInstallOmp,
  onOpenProviderDialog,
  onOpenSettings,
  onOpenRef,
  onResolveApproval,
}: MossBotChatProps): React.JSX.Element {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const composerRef = useRef<HTMLTextAreaElement | null>(null)
  const [confirmReset, setConfirmReset] = useState(false)
  const [confirmSelfEdit, setConfirmSelfEdit] = useState(false)
  const [submittingThreads, setSubmittingThreads] = useState<ReadonlySet<string>>(new Set())

  const activeThread = threads.find((item) => item.id === activeThreadId) ?? threads[0]
  const isWorker = activeThread?.role === 'worker'
  const isMaintenance = activeThread?.role === 'maintenance'
  const workers = threads.filter((item) => item.role === 'worker')
  const running = activeThread?.status === 'running'
  const submitting = submittingThreads.has(activeThreadId)
  const mainLang = languageProvider(providers, languageProviderId)
  const ready = runtime.ompFound && Boolean(runtime.providerId) && !runtime.error

  const lastTextLength = messages.at(-1)?.text.length ?? 0
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [messages.length, lastTextLength])

  // Before the runtime and a language model are connected the tool window is a
  // welcome page: one illustration, a short introduction and the one next step.
  if (!isWorker && !isMaintenance && (!runtime.ompFound || !runtime.providerId)) {
    return (
      <div data-moss-bot-chat className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-surface">
        <MossBotOnboarding
          runtime={runtime}
          ompInstall={ompInstall}
          onInstallOmp={onInstallOmp}
          onOpenSettings={onOpenSettings}
          onOpenProviderDialog={onOpenProviderDialog}
        />
      </div>
    )
  }

  const canSendComposer = Boolean(draft.trim() || attachments.length > 0 || contextRefs.length > 0)

  const sendText = async (
    text: string,
    steer: boolean,
    opts?: { keepComposer?: boolean; attachments?: string[]; contextRefs?: MossBotContextRef[] },
  ): Promise<void> => {
    const trimmed = text.trim()
    const hasExtras = Boolean(
      opts?.contextRefs?.length || opts?.attachments?.length || (!opts?.keepComposer && (contextRefs.length || attachments.length)),
    )
    if ((!trimmed && !hasExtras) || submitting) return
    const targetThreadId = activeThreadId
    setSubmittingThreads((prev) => new Set(prev).add(targetThreadId))
    try {
      await onSend({
        message: trimmed,
        steer,
        ...(opts?.keepComposer ? { keepComposer: true } : {}),
        ...(opts?.attachments?.length ? { attachments: opts.attachments } : {}),
        ...(opts?.contextRefs?.length ? { contextRefs: opts.contextRefs } : {}),
      })
    } finally {
      setSubmittingThreads((prev) => {
        const next = new Set(prev)
        next.delete(targetThreadId)
        return next
      })
    }
  }

  const submit = async (): Promise<void> => {
    await sendText(draft, Boolean(running))
  }

  const fillComposer = (text: string): void => {
    onDraftChange(draft.trim() ? `${draft.trim()}\n${text}` : text)
    requestAnimationFrame(() => composerRef.current?.focus())
  }

  const runtimeDot = !runtime.ompFound || !runtime.providerId ? 'warn' : runtime.error ? 'error' : 'ok'
  const dedicatedProvider = mossBotProviderId ? providers.find((item) => item.id === mossBotProviderId) : undefined
  const isStaleDedicated = Boolean(mossBotProviderId && !dedicatedProvider)
  const activeProvider = mossBotProviderId === null ? mainLang : dedicatedProvider
  const modelButtonText = activeProvider?.name ?? '选择模型'
  const modelTriggerTitle =
    mossBotProviderId === null
      ? mainLang
        ? `跟随助手和漫画 · ${mainLang.name} · ${mainLang.model}`
        : '跟随助手和漫画 · 未配置主模型'
      : dedicatedProvider
        ? `${dedicatedProvider.name} · ${dedicatedProvider.model}`
        : isStaleDedicated
          ? '原专属模型已移除，请重新选择'
          : undefined

  const content = (
    <>
      {/* Top bar — unmistakable tonal Bot partner header */}
      <header data-moss-bot-header className="flex shrink-0 items-center gap-2 bg-accent-soft px-3 py-3 text-ink">
        {isWorker ? (
          <>
            <IconButton
              label="返回 Moss Bot"
              className="size-7 text-ink"
              onClick={() => (onBackFromWorker ?? (() => onSelectThread('th_main')))()}
            >
              <ArrowLeft className="size-4" strokeWidth={1.6} />
            </IconButton>
            <span className="min-w-0 flex-1 truncate text-control font-medium text-ink">{activeThread.title}</span>
            <Pill tone={activeThread.status === 'running' ? 'accent' : activeThread.status === 'error' ? 'danger' : 'neutral'}>
              {activeThread.status === 'running' ? '执行中' : activeThread.status === 'error' ? '失败' : '已完成'}
            </Pill>
          </>
        ) : (
          <>
            <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent text-on-accent" aria-hidden="true">
              <Bot className="size-4" strokeWidth={1.7} />
            </span>
            <div className="flex min-w-0 flex-col">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-control font-semibold leading-tight text-ink">Moss Bot</span>
                <StatusDot status={runtimeDot} />
              </div>
              <span
                className="truncate text-micro leading-tight text-ink-2"
                title={ready ? `${runtime.activeToolCount} 项能力 · ${enabledSkillCount} 项已启用技能` : undefined}
              >
                {isMaintenance ? '独立维护进程' : '自由共创伙伴'}
              </span>
            </div>
            <div className="flex-1" />

            {!isMaintenance && projectThreadId && onSwitchToLobby && onReturnToProject ? (
              <button
                type="button"
                data-moss-bot-lobby-toggle
                onClick={() => (activeThreadId === 'th_main' ? onReturnToProject() : onSwitchToLobby())}
                className="flex h-7 shrink-0 items-center rounded-md bg-surface px-2 text-micro font-medium text-ink-2 transition-colors hover:bg-raised hover:text-ink"
              >
                {activeThreadId === 'th_main' ? '回项目' : '大厅'}
              </button>
            ) : null}

            {workers.length > 0 ? (
              <Popover
                align="end"
                label="后台创作助手"
                trigger={({ toggle, ...triggerProps }) => (
                  <Button {...triggerProps} size="xs" tone="ghost" className="text-ink" onClick={toggle} data-moss-bot-workers>
                    <Workflow className="size-3.5" strokeWidth={1.6} />
                    {workers.length}
                  </Button>
                )}
              >
                {(close) => (
                  <>
                    {workers.map((worker) => (
                      <MenuItem
                        key={worker.id}
                        hint={worker.status === 'running' ? '执行中' : '查看'}
                        onSelect={() => {
                          close()
                          onSelectThread(worker.id)
                        }}
                      >
                        {worker.title}
                      </MenuItem>
                    ))}
                  </>
                )}
              </Popover>
            ) : null}

            <IconButton label="清空对话" className="size-7 text-ink" onClick={() => setConfirmReset(true)} data-moss-bot-reset-btn>
              <RotateCcw className="size-3.5" strokeWidth={1.6} />
            </IconButton>
          </>
        )}
      </header>

      {/* Unified model + thinking effort + compact live OMP telemetry bar */}
      {!isWorker ? (
        <div data-moss-bot-model-bar className="flex shrink-0 items-center gap-1.5 bg-well px-2.5 py-1.5">
          <div className="flex min-w-0 items-center gap-1">
            <Popover
              align="start"
              label="语言模型"
              className="min-w-[220px]"
              trigger={(menu) => (
                <button
                  type="button"
                  onClick={menu.toggle}
                  aria-expanded={menu['aria-expanded']}
                  aria-haspopup="menu"
                  aria-label="语言模型"
                  title={modelTriggerTitle}
                  disabled={running}
                  data-moss-bot-model-picker
                  className="flex h-7 min-w-0 max-w-[128px] items-center gap-1 rounded-md bg-surface px-2 text-caption font-semibold text-ink transition-colors enabled:hover:bg-raised disabled:opacity-60"
                >
                  <span className="truncate">{modelButtonText}</span>
                  <ChevronDown className="size-3.5 shrink-0 text-ink-2" strokeWidth={1.6} aria-hidden="true" />
                </button>
              )}
            >
              {(close) => (
                <>
                  <MenuItem
                    selected={mossBotProviderId === null}
                    onSelect={() => {
                      close()
                      void onSelectProvider(null)
                    }}
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">跟随助手和漫画</span>
                      <span className={cn('truncate text-caption', mossBotProviderId === null ? 'text-ink' : 'text-ink-2')}>
                        {mainLang ? `当前：${mainLang.name} · ${mainLang.model}` : '未配置主模型'}
                      </span>
                    </span>
                  </MenuItem>
                  {providers.length ? <MenuGap /> : null}
                  {providers.map((provider) => (
                    <MenuItem
                      key={provider.id}
                      selected={mossBotProviderId === provider.id}
                      onSelect={() => {
                        close()
                        void onSelectProvider(provider.id)
                      }}
                    >
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate">{provider.name}</span>
                        <span className={cn('truncate text-caption', mossBotProviderId === provider.id ? 'text-ink' : 'text-ink-2')}>
                          {provider.model}
                        </span>
                      </span>
                    </MenuItem>
                  ))}
                  <MenuGap />
                  <MenuItem
                    onSelect={() => {
                      close()
                      onOpenProviderDialog()
                    }}
                  >
                    连接设置…
                  </MenuItem>
                </>
              )}
            </Popover>
            {onSelectThinkingLevel ? (
              <Popover
                align="start"
                label="思考强度"
                trigger={(menu) => {
                  const current = THINKING_OPTIONS.find((item) => item.value === thinkingLevel) ?? THINKING_OPTIONS[0]!
                  return (
                    <button
                      type="button"
                      onClick={menu.toggle}
                      aria-expanded={menu['aria-expanded']}
                      aria-haspopup="menu"
                      aria-label={`思考强度：${current.shortLabel}`}
                      title={`思考强度 · ${current.label}：${current.hint}`}
                      disabled={running}
                      data-moss-bot-thinking-picker
                      className="flex h-7 shrink-0 items-center gap-1 rounded-md bg-surface px-2 text-caption text-ink transition-colors enabled:hover:bg-raised disabled:opacity-60"
                    >
                      <Brain
                        className={cn('size-3.5 shrink-0', thinkingLevel !== 'off' ? 'text-accent' : 'text-ink-2')}
                        strokeWidth={1.6}
                        aria-hidden="true"
                      />
                      <span className="whitespace-nowrap">{current.shortLabel}</span>
                      <ChevronDown className="size-3.5 shrink-0 text-ink-2" strokeWidth={1.6} aria-hidden="true" />
                    </button>
                  )
                }}
              >
                {(close) => (
                  <>
                    {THINKING_OPTIONS.map((opt) => (
                      <MenuItem
                        key={opt.value}
                        selected={thinkingLevel === opt.value}
                        hint={opt.hint}
                        onSelect={() => {
                          close()
                          void onSelectThinkingLevel(opt.value)
                        }}
                      >
                        {opt.label}
                      </MenuItem>
                    ))}
                  </>
                )}
              </Popover>
            ) : null}
          </div>
          {stats ? (
            <button
              type="button"
              data-moss-bot-telemetry-pill
              onClick={() => onOpenConsole?.()}
              title={`${stats.cacheHitRate !== null ? `缓存 ${(stats.cacheHitRate * 100).toFixed(1)}%` : '缓存 —'}${stats.contextUsage ? ` · 上下文 ${stats.contextUsage.percent.toFixed(1)}%` : ''} · 总计 ${fmtCompactTokens(stats.tokens.total)} Token`}
              className="ml-auto flex min-w-0 items-center gap-1 rounded-md px-1.5 py-1 text-micro text-ink-2 transition-colors hover:bg-raised hover:text-ink"
            >
              <Activity className="size-3 shrink-0 text-accent" strokeWidth={1.6} aria-hidden="true" />
              <span className="min-w-0 truncate tabular">
                {stats.cacheHitRate !== null ? `缓存 ${(stats.cacheHitRate * 100).toFixed(0)}%` : '缓存 —'}
                {stats.contextUsage ? ` · ${stats.contextUsage.percent.toFixed(0)}%` : ''}
              </span>
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Setup notices */}
      {!runtime.ompFound ? (
        <div className="px-3 pb-2">
          <Notice
            tone="warn"
            title="Moss Bot 内核未就绪"
            action={
              <Button
                size="xs"
                disabled={ompInstall?.phase === 'downloading' || ompInstall?.phase === 'verifying'}
                onClick={() => onInstallOmp?.()}
              >
                准备内核
              </Button>
            }
          >
            正在准备内置内核，或点击右侧按钮重试。
          </Notice>
        </div>
      ) : !runtime.providerId ? (
        <div className="px-3 pb-2">
          <Notice
            tone="warn"
            title="还没有连接语言模型"
            action={
              <Button size="xs" onClick={onOpenProviderDialog}>
                连接模型
              </Button>
            }
          >
            连接后即可对话，默认可与助手和漫画共用。
          </Notice>
        </div>
      ) : runtime.error ? (
        <div className="px-3 pb-2">
          <Notice
            tone="danger"
            title="配置需要检查"
            action={
              <Button size="xs" onClick={() => onOpenSettings('llm')}>
                去检查
              </Button>
            }
          >
            {runtime.error}
          </Notice>
        </div>
      ) : null}

      {/* Conversation stream */}
      <div ref={scrollRef} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-2" data-moss-bot-messages>
        {messages.length === 0 ? (
          <div className="my-auto flex flex-col gap-3">
            <EmptyState
              size="section"
              title={isWorker ? '后台任务已就绪' : isMaintenance ? '独立维护进程已就绪' : '你好，我是 Moss Bot'}
              description={
                isWorker
                  ? '这里显示该后台创作助手的执行过程与成果。'
                  : isMaintenance
                    ? '维护升级模式（独立内核进程）· 专用于 Bot 自我迭代（改写/归并记忆、编辑与启用技能、清理模板）与系统维护。'
                    : '告诉我你想画什么或想整理什么灵感，我会一边对话一边把配方和成果贴到画板。'
              }
            />
            {!isWorker && ready ? (
              <div className="flex flex-col gap-1.5">
                {(isMaintenance ? MAINTENANCE_QUICK_PROMPTS : QUICK_PROMPTS).map((sample) => (
                  <button
                    key={sample}
                    type="button"
                    onClick={() => fillComposer(sample)}
                    className="rounded-lg bg-surface px-3 py-2 text-left text-caption text-ink-2 transition-colors hover:bg-well hover:text-ink"
                  >
                    {sample}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          messages.map((message, index) => {
            const isUser = message.role === 'user'
            const isLatest = index === messages.length - 1
            const isLatestAssistant = !isUser && isLatest
            const runningStep =
              isLatestAssistant && running ? [...(message.tools ?? [])].reverse().find((s) => s.status === 'running') : null
            const waitingApproval = isLatestAssistant && running && !isWorker && pendingApprovals.length > 0 ? pendingApprovals[0]! : null
            const prevUserMsg =
              isLatestAssistant && message.error ? [...messages.slice(0, index)].reverse().find((m) => m.role === 'user') : undefined
            const prevUserText = prevUserMsg?.text ?? ''
            const followUpChips =
              isLatestAssistant && !running && !message.error && !isWorker && !isMaintenance ? deriveFollowUpChips(message) : []
            const chipToneClass =
              width === undefined
                ? 'bg-surface text-ink-2 hover:bg-raised hover:text-ink'
                : 'bg-well text-ink-2 hover:bg-raised hover:text-ink'
            return (
              <div
                key={message.id}
                data-moss-bot-message={message.role}
                className={cn(
                  'flex flex-col gap-1.5 rounded-xl px-3 py-2.5',
                  isUser ? 'ml-6 bg-accent-soft text-ink' : width === undefined ? 'mr-2 bg-well text-ink' : 'mr-2 bg-surface text-ink',
                )}
              >
                {message.attachments?.length ? (
                  <div className="flex flex-wrap gap-1.5">
                    {message.attachments.map((att) => (
                      <img
                        key={att.path}
                        src={cloverUrl(att.path)}
                        alt={att.name}
                        className="size-16 rounded-md bg-image-placeholder object-cover"
                      />
                    ))}
                  </div>
                ) : null}

                {!isUser && message.tools?.length ? <BotToolTrace steps={message.tools} durationMs={message.durationMs} /> : null}

                {isUser && message.contextRefs?.length ? (
                  <MossBotMessageContextRefs refs={message.contextRefs} onFocusRef={(ref) => onFocusContextRef?.(ref)} />
                ) : null}

                {isUser ? (
                  message.text ? (
                    <p className="selectable whitespace-pre-wrap text-ui text-ink [overflow-wrap:anywhere]">{message.text}</p>
                  ) : null
                ) : message.text ? (
                  <MarkdownBody {...safeReplyImages}>{message.text}</MarkdownBody>
                ) : waitingApproval ? (
                  <div data-moss-bot-approval-wait className="flex items-center gap-1.5 text-caption text-ink">
                    <Shield className="size-3.5 shrink-0 text-warn" strokeWidth={1.6} aria-hidden="true" />
                    <span className="min-w-0 [overflow-wrap:anywhere]">等待你在下方确认卡片批准「{waitingApproval.title}」</span>
                  </div>
                ) : running ? (
                  <LoadingRow
                    label={runningStep ? `正在执行第 ${message.tools?.length ?? 1} 步 · ${runningStep.label}…` : '正在思考…'}
                    className="py-0"
                  />
                ) : null}

                {waitingApproval && message.text ? (
                  <div
                    data-moss-bot-approval-wait
                    className="flex items-center gap-1.5 rounded-lg bg-warn-soft px-2 py-1 text-caption text-ink"
                  >
                    <Shield className="size-3.5 shrink-0 text-warn" strokeWidth={1.6} aria-hidden="true" />
                    <span className="min-w-0 [overflow-wrap:anywhere]">等待你在下方确认卡片批准「{waitingApproval.title}」</span>
                  </div>
                ) : null}

                {!isUser && message.refs?.length ? (
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {message.refs.map((ref) => (
                      <Button key={`${ref.kind}-${ref.id}`} size="xs" tone="secondary" onClick={() => onOpenRef(ref)}>
                        {ref.kind === 'sticky' ? (
                          <StickyNote className="size-3.5" strokeWidth={1.6} />
                        ) : ref.kind === 'worker' ? (
                          <Workflow className="size-3.5" strokeWidth={1.6} />
                        ) : (
                          <PencilLine className="size-3.5" strokeWidth={1.6} />
                        )}
                        <span className="max-w-[160px] truncate">{ref.title}</span>
                      </Button>
                    ))}
                  </div>
                ) : null}

                {isLatestAssistant && message.error && !running && !isWorker ? (
                  <div data-moss-bot-recovery className="mt-1 flex flex-wrap items-center gap-1.5">
                    {prevUserMsg && (prevUserText || prevUserMsg.contextRefs?.length || prevUserMsg.attachments?.length) ? (
                      <Button
                        size="xs"
                        tone="secondary"
                        data-moss-bot-retry
                        disabled={!ready || submitting}
                        onClick={() =>
                          void sendText(prevUserText, false, {
                            keepComposer: true,
                            attachments: prevUserMsg.attachments?.map((a) => a.path),
                            contextRefs: prevUserMsg.contextRefs,
                          })
                        }
                      >
                        <RotateCcw className="size-3.5" strokeWidth={1.6} />
                        重试上一句
                      </Button>
                    ) : null}
                    <Button size="xs" tone="ghost" data-moss-bot-clarify onClick={() => composerRef.current?.focus()}>
                      补充说明
                    </Button>
                  </div>
                ) : null}

                {followUpChips.length > 0 ? (
                  <div data-moss-bot-followups className="mt-1 flex flex-wrap gap-1.5">
                    {followUpChips.map((chip) => (
                      <button
                        key={chip}
                        type="button"
                        onClick={() => fillComposer(chip)}
                        className={cn('rounded-lg px-2.5 py-1 text-left text-caption transition-colors', chipToneClass)}
                      >
                        {chip}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            )
          })
        )}
      </div>

      {/* Persistent Edit Mode banner */}
      {selfEditEnabled ? (
        <div
          data-moss-bot-self-edit-banner
          className="flex shrink-0 items-center justify-between gap-2 bg-warn-soft px-3 py-2 text-caption text-ink"
        >
          <span className="min-w-0 [overflow-wrap:anywhere]">
            维护升级模式（独立内核进程）· 专用于 Bot 自我迭代（改写/归并记忆、编辑与启用技能、清理模板）与系统维护
          </span>
          <Button size="xs" tone="secondary" data-moss-bot-self-edit-exit onClick={() => void onSetSelfEdit(false)}>
            退出维护模式
          </Button>
        </div>
      ) : null}

      {/* Inline approval dock strictly for Moss Bot */}
      {pendingApprovals.length > 0 ? (
        <div className="shrink-0 px-3 pb-2">
          <ApprovalDock pending={pendingApprovals} resolving={resolvingApprovals} onResolve={onResolveApproval} />
        </div>
      ) : null}

      {/* Composer */}
      <div className="shrink-0 px-3 pb-3 pt-1">
        {attachments.length > 0 ? (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {attachments.map((att) => (
              <div key={att.path} className="flex items-center gap-1.5 rounded-lg bg-surface py-1 pl-1.5 pr-1">
                <img src={cloverUrl(att.path)} alt={att.name} className="size-7 rounded object-cover" />
                <span className="max-w-[110px] truncate text-caption text-ink">{att.name}</span>
                <IconButton label={`移除 ${att.name}`} className="size-7" onClick={() => onRemoveAttachment(att.path)}>
                  <X className="size-3.5" strokeWidth={1.6} />
                </IconButton>
              </div>
            ))}
          </div>
        ) : null}

        <div className="flex flex-col gap-2 rounded-xl bg-raised p-2">
          <MossBotContextTray
            refs={contextRefs}
            onFocusRef={(ref) => onFocusContextRef?.(ref)}
            onRemove={(id) => onRemoveContextRef?.(id)}
            onClear={() => onClearContextRefs?.()}
          />
          <Textarea
            ref={composerRef}
            aria-label="发给 Moss Bot 的消息"
            rows={2}
            value={draft}
            onChange={(event) => onDraftChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                if (ready && !pendingImports) void submit()
              }
            }}
            placeholder={
              !ready
                ? '先完成上方的引擎与模型配置即可开始对话…'
                : running
                  ? '回复中，可输入内容直接追加纠偏…'
                  : isMaintenance
                    ? '向独立维护进程发指令：整理记忆、审阅技能草稿、检查 GPU/模型或修改非敏感设置…'
                    : '和 Moss Bot 聊聊想法，或让它整理画板、调用创作能力…'
            }
          />
          <div className="flex items-center gap-1.5">
            <IconButton label="添加参考图" className="size-7" disabled={!ready} onClick={() => void onPickAttachment()}>
              <ImagePlus className="size-4" strokeWidth={1.6} />
            </IconButton>
            <Popover
              align="start"
              label="操作许可模式"
              trigger={({ toggle, ...triggerProps }) => {
                const current = PERMISSION_OPTIONS.find((item) => item.value === permissionMode) ?? PERMISSION_OPTIONS[3]!
                return (
                  <Button
                    {...triggerProps}
                    size="xs"
                    tone="ghost"
                    onClick={toggle}
                    data-moss-bot-permission-picker
                    title={`${current.label}：${current.hint}`}
                  >
                    <Shield className={cn('size-3.5', permissionMode !== 'auto' && 'text-accent')} strokeWidth={1.6} />
                    <span>{current.shortLabel}</span>
                    <ChevronDown className="size-3 text-ink-3" strokeWidth={1.6} />
                  </Button>
                )
              }}
            >
              {(close) => (
                <>
                  {PERMISSION_OPTIONS.map((opt) => (
                    <MenuItem
                      key={opt.value}
                      selected={permissionMode === opt.value}
                      hint={opt.hint}
                      onSelect={() => {
                        close()
                        void onSelectPermissionMode(opt.value)
                      }}
                    >
                      {opt.label}
                    </MenuItem>
                  ))}
                </>
              )}
            </Popover>
            <Button
              size="xs"
              tone={selfEditEnabled ? 'secondary' : 'ghost'}
              aria-pressed={selfEditEnabled}
              data-moss-bot-self-edit-toggle
              title={
                selfEditEnabled
                  ? '维护模式已开启（独立内核进程），点击退出'
                  : permissionMode === 'readonly' || permissionMode === 'plan'
                    ? '切换到「确认」或「自主」模式后可开启维护模式'
                    : '启动独立的维护升级内核进程，专用于 Bot 自我迭代（改写/归并记忆、编辑与启用技能、清理模板）与系统维护'
              }
              disabled={!selfEditEnabled && (permissionMode === 'readonly' || permissionMode === 'plan')}
              onClick={() => {
                if (selfEditEnabled) void onSetSelfEdit(false)
                else setConfirmSelfEdit(true)
              }}
            >
              <PencilLine className={cn('size-3.5', selfEditEnabled && 'text-warn')} strokeWidth={1.6} />
              <span>维护</span>
            </Button>
            <div className="flex-1" />
            {running ? (
              <Button size="xs" tone="ghost" onClick={() => void onStop()} data-moss-bot-stop>
                <Square className="size-3.5" strokeWidth={1.6} />
                停止
              </Button>
            ) : null}
            {!runtime.ompFound ? (
              <Button
                size="sm"
                tone="primary"
                disabled={ompInstall?.phase === 'downloading' || ompInstall?.phase === 'verifying'}
                onClick={() => onInstallOmp?.()}
              >
                准备内核
              </Button>
            ) : !runtime.providerId ? (
              <Button size="sm" tone="primary" onClick={onOpenProviderDialog}>
                连接模型
              </Button>
            ) : (
              <Button
                size="sm"
                tone="primary"
                disabled={!canSendComposer || submitting || pendingImports || Boolean(runtime.error)}
                onClick={() => void submit()}
                data-moss-bot-send
              >
                <Send className="size-3.5" strokeWidth={1.6} />
                {running ? '追加纠偏' : '发送'}
              </Button>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmReset}
        title="清空 Moss Bot 对话？"
        description="会清空当前对话与后台任务记录，画板的便利贴和长期记忆都会保留。"
        confirmLabel="清空对话"
        onClose={() => setConfirmReset(false)}
        onConfirm={() => {
          setConfirmReset(false)
          void onReset()
        }}
      />

      <ConfirmDialog
        open={confirmSelfEdit}
        title="开启维护模式？"
        description="开启后将启动独立的维护内核进程并切换到维护线程，专用于 Bot 自我迭代（改写/归并记忆、编辑与启用技能、清理模板）与隔离系统维护。日常接入无密码远程主机与非敏感配置在普通 Bot 模式下即可完成。每次修改均需单次确认卡，退出后立即关闭维护进程并回到主对话。"
        confirmLabel="开启维护模式"
        onClose={() => setConfirmSelfEdit(false)}
        onConfirm={() => {
          setConfirmSelfEdit(false)
          void onSetSelfEdit(true)
        }}
      />
    </>
  )

  if (width === undefined) {
    return (
      <div data-moss-bot-chat className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-surface">
        {content}
      </div>
    )
  }

  return (
    <aside
      aria-label="Moss Bot 对话"
      data-moss-bot-chat
      style={{ width: `${width}px` }}
      className="flex h-full shrink-0 flex-col overflow-hidden bg-panel"
    >
      {content}
    </aside>
  )
}
