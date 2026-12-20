import { PencilLine, RotateCcw, Shield } from 'lucide-react'
import { useState } from 'react'
import { languageProvider, type AiProviderInfo } from '@shared/ai'
import type { MossBotPermissionMode, MossBotRuntimeInfo } from '@shared/mossBot'
import { Button, ConfirmDialog, Pill, StatusDot, cn } from '../../components/ui'

const PERMISSION_OPTIONS: Array<{ value: MossBotPermissionMode; label: string; hint: string }> = [
  { value: 'readonly', label: '只读规划', hint: '仅查不改' },
  { value: 'plan', label: '仅提方案', hint: '只出预览方案' },
  { value: 'confirm', label: '逐步确认', hint: '改动均弹确认' },
  { value: 'auto', label: '标准自主', hint: '高风险仍审批' },
]

export interface MossBotConsolePanelProps {
  runtime: MossBotRuntimeInfo
  permissionMode: MossBotPermissionMode
  selfEditEnabled: boolean
  enabledSkillCount: number
  stickyCount: number
  providers: AiProviderInfo[]
  languageProviderId: string | null
  mossBotProviderId: string | null
  onSelectProvider: (providerId: string | null) => Promise<void>
  onSelectPermissionMode: (mode: MossBotPermissionMode) => Promise<void>
  onSetSelfEdit: (enabled: boolean) => Promise<void>
  onOpenProviderDialog: () => void
  onReset: () => Promise<void>
  onOpenPanel: (panel: 'memory' | 'skills' | 'templates') => void
}

/** 320px-clean Bot Console panel rendered inside the Left Sidebar. */
export function MossBotConsolePanel({
  runtime,
  permissionMode,
  selfEditEnabled,
  enabledSkillCount,
  stickyCount,
  providers,
  languageProviderId,
  mossBotProviderId,
  onSelectProvider,
  onSelectPermissionMode,
  onSetSelfEdit,
  onOpenProviderDialog,
  onReset,
  onOpenPanel,
}: MossBotConsolePanelProps): React.JSX.Element {
  const [confirmSelfEdit, setConfirmSelfEdit] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  const mainLang = languageProvider(providers, languageProviderId)
  const runtimeDot = !runtime.ompFound || !runtime.providerId ? 'warn' : runtime.error ? 'error' : 'ok'

  return (
    <div className="flex min-w-0 flex-col gap-3 p-3" data-left-panel="console">
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-col">
          <span className="text-control font-semibold text-ink">Bot 控制台</span>
          <span className="text-micro text-ink-2">管理模型、权限与会话编辑模式</span>
        </div>
        <StatusDot status={runtimeDot} />
      </div>

      <div className="flex flex-wrap gap-1.5 rounded-xl bg-well p-2.5 text-micro text-ink-2">
        <Pill tone="neutral">{runtime.activeToolCount} 项能力</Pill>
        <Pill tone="ok">{enabledSkillCount} 项技能</Pill>
        <Pill tone="accent">{stickyCount} 张便签</Pill>
      </div>

      <section className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <span className="text-caption font-medium text-ink">语言模型</span>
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
            会话编辑模式
          </span>
          <Pill tone={selfEditEnabled ? 'warn' : 'neutral'}>{selfEditEnabled ? '已开启' : '未开启'}</Pill>
        </div>
        <span className="text-micro text-ink-2">开启后 Bot 可协助整理全局记忆、技能和自定义模板，每次修改仍需单次确认卡。</span>
        <Button
          size="xs"
          tone={selfEditEnabled ? 'secondary' : 'ghost'}
          disabled={!selfEditEnabled && (permissionMode === 'readonly' || permissionMode === 'plan')}
          onClick={() => {
            if (selfEditEnabled) void onSetSelfEdit(false)
            else setConfirmSelfEdit(true)
          }}
        >
          {selfEditEnabled ? '退出编辑模式' : '开启编辑模式'}
        </Button>
      </section>

      <section className="flex flex-wrap gap-1.5">
        <Button size="xs" tone="secondary" onClick={() => onOpenPanel('memory')}>
          打开全局记忆
        </Button>
        <Button size="xs" tone="secondary" onClick={() => onOpenPanel('skills')}>
          打开技能手册
        </Button>
        <Button size="xs" tone="secondary" onClick={() => onOpenPanel('templates')}>
          便利贴种类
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
        title="开启编辑模式？"
        description="开启后，Moss Bot 可协助整理、修订或删除跨所有项目共享的全局记忆、自定义/提炼技能及自定义模板（内置始终受保护），每次修改均需单次确认卡批准。"
        confirmLabel="开启编辑模式"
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
