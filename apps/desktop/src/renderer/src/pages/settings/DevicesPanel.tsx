import { X } from 'lucide-react'
import { IconButton } from '../../components/ui'
import { DevicesSection } from './DevicesSection'

/**
 * 算力设备 tool window: the compute devices, the engine and the remote hosts
 * that can take a job, one click from the tool strip like an IDE's device
 * manager. It reuses the same section as 设置 › 设备与引擎.
 */
export function DevicesPanel({ onClose }: { onClose: () => void }): React.JSX.Element {
  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <header className="flex shrink-0 items-start justify-between gap-3 px-6 pb-2 pt-5">
        <div className="min-w-0">
          <h2 className="text-section font-semibold text-ink">算力设备</h2>
          <p className="mt-1 text-ui text-ink-2">这台电脑的显卡和引擎，以及可以连接的远程主机。</p>
        </div>
        <IconButton label="关闭算力设备" onClick={onClose} className="-mr-2 -mt-1">
          <X className="size-4" strokeWidth={1.6} />
        </IconButton>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-12 pt-3">
        <DevicesSection />
      </div>
    </div>
  )
}
