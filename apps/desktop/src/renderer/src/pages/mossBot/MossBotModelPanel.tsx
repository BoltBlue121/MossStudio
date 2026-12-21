import { Box, ExternalLink, Layers } from 'lucide-react'
import type { ModelBundle } from '@shared/types'
import { Button, Pill, cn } from '../../components/ui'

export interface MossBotModelPanelProps {
  activeBundle: ModelBundle | null
  bundles: readonly ModelBundle[]
  isWorker: boolean
  hostLabel: string
  loraCount: number
  onSelectBundle: (bundleId: string) => void
  onOpenModels: () => void
}

/** 320px-clean Left Sidebar panel showing the active default image model bundle and installed LoRA summary. */
export function MossBotModelPanel({
  activeBundle,
  bundles,
  isWorker,
  hostLabel,
  loraCount,
  onSelectBundle,
  onOpenModels,
}: MossBotModelPanelProps): React.JSX.Element {
  return (
    <div data-left-panel="model" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 pb-4 pt-2">
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-ui font-semibold text-ink">默认出图模型</h3>
          <Pill tone={activeBundle ? 'ok' : 'warn'}>{activeBundle ? '已就绪' : '未就绪'}</Pill>
        </div>
        <p className="text-caption text-ink-2">当前运行端：{hostLabel}</p>
      </div>

      <div className="flex flex-col gap-1.5 rounded-xl bg-well p-2.5">
        <div className="flex items-center gap-2 text-caption font-medium text-ink">
          <Box className="size-3.5 shrink-0 text-accent" strokeWidth={1.7} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">{activeBundle ? activeBundle.name : '未选择可用模型组合'}</span>
        </div>
        {activeBundle?.description ? <p className="line-clamp-2 text-micro text-ink-2">{activeBundle.description}</p> : null}
        <div className="flex items-center gap-1.5 pt-0.5 text-micro text-ink-2">
          <Layers className="size-3 shrink-0" strokeWidth={1.6} aria-hidden="true" />
          <span>
            {isWorker ? '远端已登记' : '本地已安装'} LoRA：{loraCount} 个
          </span>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-micro font-medium text-ink-2">{isWorker ? '切换远端模型组合' : '切换已安装模型组合'}</span>
        {bundles.length > 0 ? (
          bundles.map((bundle) => {
            const selected = activeBundle?.id === bundle.id
            return (
              <button
                key={bundle.id}
                type="button"
                data-model-bundle-select={bundle.id}
                aria-pressed={selected}
                onClick={() => onSelectBundle(bundle.id)}
                className={cn(
                  'flex flex-col gap-0.5 rounded-xl px-2.5 py-2 text-left transition-colors',
                  selected ? 'bg-accent-soft text-ink' : 'bg-well text-ink hover:bg-well-strong',
                )}
              >
                <span className="truncate text-caption font-medium text-ink">{bundle.name}</span>
                {bundle.variant?.length ? (
                  <span className={cn('truncate text-micro', selected ? 'text-ink' : 'text-ink-2')}>{bundle.variant.join(' · ')}</span>
                ) : null}
              </button>
            )
          })
        ) : (
          <p className="rounded-xl bg-well px-2.5 py-2 text-caption text-ink-2">当前机器尚无可用模型组合，请先前往模型库安装或同步。</p>
        )}
      </div>

      <Button size="xs" tone="secondary" className="justify-start" onClick={onOpenModels}>
        <ExternalLink className="size-3.5" strokeWidth={1.6} />
        打开模型库
      </Button>
    </div>
  )
}
