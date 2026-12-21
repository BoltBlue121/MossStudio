import { Blocks, MessageSquareText, ShieldCheck, Sparkles } from 'lucide-react'
import type { MossBotOmpInstallState, MossBotRuntimeInfo } from '@shared/mossBot'
import { Notice } from '../../components/common/Notice'
import { Button, Spinner } from '../../components/ui'

/** Placeholder art for the Bot tool window, in the spirit of an IDE's assistant splash. */
function MossBotHeroArt(): React.JSX.Element {
  return (
    <svg viewBox="0 0 640 300" role="img" aria-label="Moss Bot 插画" className="block h-auto w-full">
      <defs>
        <linearGradient id="moss-bot-hero-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#111834" />
          <stop offset="0.55" stopColor="#1d1a45" />
          <stop offset="1" stopColor="#331544" />
        </linearGradient>
        <linearGradient id="moss-bot-hero-fan" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#34e3ff" />
          <stop offset="0.45" stopColor="#5372ff" />
          <stop offset="1" stopColor="#a13dff" />
        </linearGradient>
        <radialGradient id="moss-bot-hero-glow" cx="0.62" cy="0.42" r="0.55">
          <stop offset="0" stopColor="#8d5bff" stopOpacity="0.85" />
          <stop offset="1" stopColor="#8d5bff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="640" height="300" fill="url(#moss-bot-hero-bg)" />
      <rect width="640" height="300" fill="url(#moss-bot-hero-glow)" />
      <path d="M-40 310 C 70 200 140 96 300 72 C 438 52 548 108 700 42 L 700 310 Z" fill="url(#moss-bot-hero-fan)" opacity="0.92" />
      <path d="M-40 310 C 100 232 186 152 320 132 C 470 110 548 150 700 96 L 700 310 Z" fill="#141b40" opacity="0.62" />
      <path d="M-40 310 C 120 268 236 216 360 188 C 486 160 578 176 700 150 L 700 310 Z" fill="#2a2a6e" opacity="0.78" />
      {/* A small, friendly bot head sitting in the glow. */}
      <g transform="translate(268 74)">
        <line x1="52" y1="10" x2="52" y2="-4" stroke="#e8f4ff" strokeWidth="4" strokeLinecap="round" />
        <circle cx="52" cy="-8" r="7" fill="#7cf3ff" />
        <rect x="0" y="8" width="104" height="84" rx="26" fill="#f5f8ff" />
        <rect x="14" y="22" width="76" height="42" rx="13" fill="#1c2150" />
        <circle cx="38" cy="43" r="8" fill="#6de8ff" />
        <circle cx="66" cy="43" r="8" fill="#c08cff" />
        <path d="M38 76 Q52 84 66 76" fill="none" stroke="#1c2150" strokeWidth="4" strokeLinecap="round" />
        <rect x="-24" y="38" width="18" height="34" rx="9" fill="#e8f4ff" />
        <rect x="110" y="38" width="18" height="34" rx="9" fill="#e8f4ff" />
      </g>
      <g fill="#bfeaff">
        <path d="M112 52 l 5 12 12 5 -12 5 -5 12 -5 -12 -12 -5 12 -5 z" opacity="0.9" />
        <path d="M548 92 l 4 9 9 4 -9 4 -4 9 -4 -9 -9 -4 9 -4 z" opacity="0.75" />
        <circle cx="512" cy="44" r="3" opacity="0.9" />
        <circle cx="158" cy="112" r="2.5" opacity="0.8" />
        <circle cx="592" cy="148" r="4" opacity="0.6" />
      </g>
    </svg>
  )
}

const FEATURES = [
  { icon: MessageSquareText, text: '在右侧直接对话，想法、修改和确认都在一处。' },
  { icon: Blocks, text: '便利贴、配方和画面共用一张无限画板，标注「发给 Bot」就能引用。' },
  { icon: Sparkles, text: '项目记忆、技能与工具集随项目切换，保持自己的创作习惯。' },
  { icon: ShieldCheck, text: '四档许可从只读到自主，高风险和远端操作每次都先问你。' },
] as const

/**
 * The Bot tool window before it is connected: a short introduction and the one
 * action that finishes setup, echoing an IDE's AI assistant welcome page.
 */
export function MossBotOnboarding({
  runtime,
  ompInstall,
  onInstallOmp,
  onOpenSettings,
  onOpenProviderDialog,
}: {
  runtime: MossBotRuntimeInfo
  ompInstall?: MossBotOmpInstallState | null
  onInstallOmp?: () => void
  onOpenSettings: (section: 'features' | 'llm') => void
  onOpenProviderDialog: () => void
}): React.JSX.Element {
  const needsOmp = !runtime.ompFound
  const installing = ompInstall?.phase === 'downloading' || ompInstall?.phase === 'verifying'
  const failed = ompInstall?.phase === 'error'
  const installLabel =
    ompInstall?.phase === 'verifying'
      ? '正在校验内核完整性…'
      : ompInstall?.phase === 'downloading'
        ? `正在准备 Moss Bot 内核 · ${ompInstall.percent}%`
        : failed
          ? '重试准备内核'
          : '准备 Moss Bot 内核'
  return (
    <div data-moss-bot-onboarding className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto bg-surface">
      <header className="flex shrink-0 items-center justify-between gap-3 px-5 pb-2 pt-4">
        <h2 className="text-section font-semibold text-ink">连接 Moss Bot</h2>
        <span className="text-caption text-ink-2">未连接</span>
      </header>
      <Notice tone="info" className="mx-4 mb-3 bg-accent-soft">
        启用后也可以随时在 设置 › 功能 里关掉；关闭时不会启动后台进程，也不会改动现有的创作、助手和漫画。
      </Notice>
      <div className="mx-4 overflow-hidden rounded-xl">
        <MossBotHeroArt />
      </div>
      <div className="flex flex-col gap-3 px-5 pb-4 pt-4">
        <h3 className="text-section font-semibold text-ink">
          {needsOmp ? (installing ? '正在准备 Moss Bot 内核' : '准备 Moss Bot 内核') : '认识一下 Moss Bot'}
        </h3>
        <p className="text-ui leading-6 text-ink-2">
          {needsOmp
            ? 'Moss Bot 内核已随发行版内置；源码运行或缺少内核时会自动下载并校验内置内核，完成后即可连接语言模型。'
            : '它是住在你画板旁边的共创伙伴：说出想画什么，它会帮你整理便签、布置画面、补全配方，再把图片交给 MossInfer 生成。'}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {needsOmp ? (
            <>
              <Button
                tone="primary"
                size="md"
                data-moss-bot-install-omp
                disabled={installing || !onInstallOmp}
                onClick={() => onInstallOmp?.()}
              >
                {installing ? <Spinner className="size-3.5" /> : null}
                {installLabel}
              </Button>
              <Button tone="ghost" size="md" data-moss-bot-connect onClick={() => onOpenSettings('features')}>
                高级设置
              </Button>
            </>
          ) : (
            <>
              <Button tone="primary" size="md" data-moss-bot-connect onClick={onOpenProviderDialog}>
                连接语言模型
              </Button>
              <span className="text-caption text-ink-2">可以共用助手和漫画的模型，也可以单独选一个。</span>
            </>
          )}
        </div>
        {needsOmp && failed && ompInstall.error ? (
          <Notice tone="danger" title="内核准备失败" className="bg-danger-soft">
            {ompInstall.error}
          </Notice>
        ) : null}
      </div>
      <ul className="mx-5 mb-4 flex flex-col gap-2.5">
        {FEATURES.map(({ icon: Icon, text }) => (
          <li key={text} className="flex items-start gap-2.5 text-ui text-ink-2">
            <Icon className="mt-0.5 size-4 shrink-0 text-accent" strokeWidth={1.6} aria-hidden="true" />
            <span>{text}</span>
          </li>
        ))}
      </ul>
      <div className="mt-auto flex items-start gap-2 px-5 pb-5 pt-1 text-caption text-ink-2">
        <ShieldCheck className="mt-0.5 size-4 shrink-0" strokeWidth={1.6} aria-hidden="true" />
        <span>模型密钥只保存在这台电脑上，不会写进对话、便签或项目文件。</span>
      </div>
    </div>
  )
}
