import { useState } from 'react'
import {
  ALL_TOOL_PACK_IDS,
  TOOL_PACK_DEFINITIONS,
  TOOL_PACK_PRESETS,
  type MossBotToolPackId,
  type MossBotToolPackPreset,
} from '@shared/mossBotToolPacks'
import { Button, Field, Input, Modal, Pill, cn } from '../../components/ui'

export interface MossBotProjectPackModalProps {
  open: boolean
  initialName?: string
  initialPreset?: Exclude<MossBotToolPackPreset, 'custom'>
  onClose: () => void
  onConfirm: (opts: { name: string; preset: MossBotToolPackPreset; packs: MossBotToolPackId[] }) => void
}

const PRESET_ORDER: Array<Exclude<MossBotToolPackPreset, 'custom'>> = ['paint', 'manga', 'lab', 'full']

/** Flat tonal modal letting users name a project and pick its locked initial Tool Pack preset. */
export function MossBotProjectPackModal({
  open,
  initialName = '新项目',
  initialPreset = 'paint',
  onClose,
  onConfirm,
}: MossBotProjectPackModalProps): React.JSX.Element {
  const [name, setName] = useState(initialName)
  const [preset, setPreset] = useState<MossBotToolPackPreset>(initialPreset)
  const [packs, setPacks] = useState<MossBotToolPackId[]>([...TOOL_PACK_PRESETS[initialPreset].packs])

  const selectPreset = (next: Exclude<MossBotToolPackPreset, 'custom'>): void => {
    setPreset(next)
    setPacks([...TOOL_PACK_PRESETS[next].packs])
  }

  const togglePack = (id: MossBotToolPackId): void => {
    if (id === 'core') return
    setPreset('custom')
    setPacks((prev) => {
      const set = new Set(prev)
      if (set.has(id)) {
        set.delete(id)
        if (id === 'studio') set.delete('manga')
      } else {
        set.add(id)
        if (id === 'manga') set.add('studio')
      }
      return ALL_TOOL_PACK_IDS.filter((item) => set.has(item))
    })
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="新建项目与工具集"
      width="max-w-lg"
      footer={
        <>
          <Button tone="ghost" size="md" onClick={onClose}>
            取消
          </Button>
          <Button
            tone="primary"
            size="md"
            disabled={!name.trim()}
            data-project-pack-confirm
            onClick={() => {
              onConfirm({ name: name.trim(), preset, packs })
              onClose()
            }}
          >
            创建项目
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3" data-project-pack-modal>
        <Field label="项目名称">
          <Input data-dialog-initial-focus value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
        </Field>

        <div className="flex flex-col gap-1.5">
          <span className="text-caption font-medium text-ink">工具集预设（建议创建后保持稳定以命中前缀缓存）</span>
          <div className="grid grid-cols-2 gap-1.5">
            {PRESET_ORDER.map((key) => {
              const def = TOOL_PACK_PRESETS[key]
              const active = preset === key
              return (
                <button
                  key={key}
                  type="button"
                  data-project-pack-preset={key}
                  onClick={() => selectPreset(key)}
                  className={cn(
                    'flex flex-col gap-0.5 rounded-xl px-3 py-2 text-left transition-colors',
                    active ? 'bg-accent-soft text-ink' : 'bg-well text-ink hover:bg-raised',
                  )}
                >
                  <span className="text-caption font-semibold text-ink">{def.label}</span>
                  <span className="text-micro text-ink-2">{def.description}</span>
                </button>
              )
            })}
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-caption font-medium text-ink">包含的功能模块</span>
          <div className="flex flex-wrap gap-1.5">
            {TOOL_PACK_DEFINITIONS.map((def) => {
              const checked = def.alwaysOn || packs.includes(def.id)
              return (
                <button
                  key={def.id}
                  type="button"
                  disabled={def.alwaysOn}
                  aria-pressed={checked}
                  data-project-pack-toggle={def.id}
                  onClick={() => togglePack(def.id)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-caption transition-colors disabled:opacity-80',
                    checked ? 'bg-accent-soft text-ink' : 'bg-well text-ink-2 hover:bg-raised hover:text-ink',
                  )}
                >
                  <span>{def.label}</span>
                  {def.alwaysOn ? <Pill tone="neutral">常驻</Pill> : null}
                </button>
              )
            })}
          </div>
          <span className="text-micro text-ink-2">创建后仍可在左侧「资料库 › 工具集」中按需热挂载或停用模块，无需中断当前对话。</span>
        </div>
      </div>
    </Modal>
  )
}
