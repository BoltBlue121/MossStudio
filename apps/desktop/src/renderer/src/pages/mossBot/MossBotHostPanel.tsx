import { Cpu, ExternalLink, RefreshCw, Server } from 'lucide-react'
import { useState } from 'react'
import type { GpuInventorySnapshot, ManagedHost } from '@shared/types'
import { Notice } from '../../components/common/Notice'
import { Button, Pill, cn } from '../../components/ui'

export interface MossBotHostPanelProps {
  remoteEnabled: boolean
  gpuInventory: GpuInventorySnapshot | null
  hosts: readonly ManagedHost[]
  activeHostId: string
  workerLoraCount: number | null
  onSelectHost: (hostId: string) => void
  onTestHost: (hostId: string) => Promise<void>
  onOpenSettings: (route: '/settings/features' | '/settings/remote') => void
}

function formatVram(bytes?: number): string | null {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return null
  return `${Math.round((bytes / 1024 ** 3) * 10) / 10} GB`
}

/** 320px-clean Left Sidebar panel for inspecting and switching active execution host (local vs remote/Worker). */
export function MossBotHostPanel({
  remoteEnabled,
  gpuInventory,
  hosts,
  activeHostId,
  workerLoraCount,
  onSelectHost,
  onTestHost,
  onOpenSettings,
}: MossBotHostPanelProps): React.JSX.Element {
  const [testingId, setTestingId] = useState<string | null>(null)
  const activeHost = remoteEnabled ? (hosts.find((host) => host.id === activeHostId) ?? null) : null
  const localDevices = gpuInventory?.devices ?? []
  const primaryLocal = localDevices.find((d) => d.uuid === gpuInventory?.recommendedGpuUuid) ?? localDevices[0] ?? null
  const primaryVram = formatVram(primaryLocal?.memoryTotalBytes)

  const handleTest = async (hostId: string): Promise<void> => {
    setTestingId(hostId)
    try {
      await onTestHost(hostId)
    } finally {
      setTestingId((prev) => (prev === hostId ? null : prev))
    }
  }

  return (
    <div data-left-panel="host" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 pb-4 pt-2">
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-ui font-semibold text-ink">算力与运行机器</h3>
          <Pill tone={activeHost ? (activeHost.status === 'ok' ? 'ok' : activeHost.status === 'error' ? 'danger' : 'warn') : 'ok'}>
            {activeHost ? (activeHost.status === 'ok' ? '远端在线' : activeHost.status === 'error' ? '连接异常' : '待检测') : '本机运行'}
          </Pill>
        </div>
        <p className="text-caption text-ink-2">全局持久状态，切换后画板与 Bot 协作默认使用所选机器。</p>
      </div>

      {/* Active host summary */}
      <div className="flex flex-col gap-1.5 rounded-xl bg-well p-2.5">
        <div className="flex items-center gap-2 text-caption font-medium text-ink">
          {activeHost ? (
            <Server className="size-3.5 shrink-0 text-accent" strokeWidth={1.7} aria-hidden="true" />
          ) : (
            <Cpu className="size-3.5 shrink-0 text-ok" strokeWidth={1.7} aria-hidden="true" />
          )}
          <span className="min-w-0 flex-1 truncate">{activeHost ? activeHost.name : '本机 GPU'}</span>
        </div>
        {activeHost ? (
          <>
            <p className="text-micro text-ink-2 [overflow-wrap:anywhere]">
              {activeHost.remote?.gpu || activeHost.devices[0]?.name || '尚未读取远端显卡信息'}
            </p>
            {workerLoraCount !== null ? <p className="text-micro text-ink-2">远端已登记 LoRA：{workerLoraCount} 个</p> : null}
            {activeHost.error ? <p className="text-micro text-danger [overflow-wrap:anywhere]">{activeHost.error}</p> : null}
            <div className="flex flex-wrap gap-1.5 pt-1">
              <Button
                size="xs"
                tone="secondary"
                disabled={testingId === activeHost.id}
                onClick={() => void handleTest(activeHost.id)}
                data-host-test-btn
              >
                <RefreshCw className={cn('size-3', testingId === activeHost.id && 'animate-spin')} strokeWidth={1.6} />
                {testingId === activeHost.id ? '检测中…' : '测试连接'}
              </Button>
            </div>
          </>
        ) : (
          <p className="text-micro text-ink-2 [overflow-wrap:anywhere]">
            {primaryLocal ? `${primaryLocal.name}${primaryVram ? ` · ${primaryVram}` : ''}` : '未检测到本地独立显卡'}
            {localDevices.length > 1 ? `（共 ${localDevices.length} 张显卡）` : ''}
          </p>
        )}
      </div>

      {/* Host switcher */}
      <div className="flex flex-col gap-1.5">
        <span className="text-micro font-medium text-ink-2">切换执行机器</span>
        <button
          type="button"
          data-host-select="local"
          aria-pressed={!activeHost}
          onClick={() => onSelectHost('')}
          className={cn(
            'flex items-center gap-2 rounded-xl px-2.5 py-2 text-left transition-colors',
            !activeHost ? 'bg-accent-soft text-ink' : 'bg-well text-ink hover:bg-well-strong',
          )}
        >
          <Cpu className="size-3.5 shrink-0" strokeWidth={1.6} aria-hidden="true" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-caption font-medium text-ink">本机</span>
            <span className={cn('truncate text-micro', !activeHost ? 'text-ink' : 'text-ink-2')}>
              {primaryLocal ? `${primaryLocal.name}${primaryVram ? ` · ${primaryVram}` : ''}` : '默认本地算力'}
            </span>
          </span>
        </button>

        {remoteEnabled && hosts.length > 0 ? (
          hosts.map((host) => {
            const selected = activeHost?.id === host.id
            const dotClass = host.status === 'ok' ? 'bg-ok' : host.status === 'error' ? 'bg-danger' : 'bg-warn'
            return (
              <div key={host.id} className="flex items-center gap-1">
                <button
                  type="button"
                  data-host-select={host.id}
                  aria-pressed={selected}
                  onClick={() => onSelectHost(host.id)}
                  className={cn(
                    'flex min-w-0 flex-1 items-center gap-2 rounded-xl px-2.5 py-2 text-left transition-colors',
                    selected ? 'bg-accent-soft text-ink' : 'bg-well text-ink hover:bg-well-strong',
                  )}
                >
                  <span aria-hidden="true" className={cn('size-2 shrink-0 rounded-full', dotClass)} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-caption font-medium text-ink">{host.name}</span>
                    <span className={cn('truncate text-micro', selected ? 'text-ink' : 'text-ink-2')}>
                      {host.remote?.gpu || host.host || '远程主机'}
                    </span>
                  </span>
                </button>
              </div>
            )
          })
        ) : !remoteEnabled ? (
          <Notice
            tone="info"
            title="远程主机功能未开启"
            action={
              <Button size="xs" tone="secondary" onClick={() => onOpenSettings('/settings/features')}>
                去开启
              </Button>
            }
          >
            在「设置 › 功能」开启远程主机后，可一键切换到 SSH 或 GPU Worker 节点。
          </Notice>
        ) : (
          <p className="rounded-xl bg-well px-2.5 py-2 text-caption text-ink-2">尚未配置远程主机。</p>
        )}
      </div>

      <Button size="xs" tone="ghost" className="justify-start text-ink-2" onClick={() => onOpenSettings('/settings/remote')}>
        <ExternalLink className="size-3.5" strokeWidth={1.6} />
        远程主机设置
      </Button>
    </div>
  )
}
