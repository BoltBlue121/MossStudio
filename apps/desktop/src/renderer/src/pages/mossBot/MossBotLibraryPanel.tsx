import { BookOpen, Brain, Layers, Plus, RefreshCw, Wrench } from 'lucide-react'
import { useState } from 'react'
import type { MossBotMemoryOverview, MossBotProjectManifest } from '@shared/mossBot'
import {
  ALL_TOOL_PACK_IDS,
  TOOL_PACK_DEFINITIONS,
  TOOL_PACK_PRESETS,
  resolveEffectiveToolPacks,
  type MossBotToolPackId,
} from '@shared/mossBotToolPacks'
import { Button, EmptyState, Input, Pill, cn } from '../../components/ui'

type LibraryTab = 'boards' | 'memory' | 'packs' | 'knowledge'

export interface MossBotLibraryPanelProps {
  projectName: string
  manifest: MossBotProjectManifest | null
  activeBoardId: string
  memory: MossBotMemoryOverview
  onSelectBoard: (boardId: string) => Promise<void>
  onAddBoard: (title: string) => Promise<void>
  onSetPacks: (packs: MossBotToolPackId[]) => Promise<void>
  onFoldNow: () => Promise<void>
  onOpenMemory: () => void
}

const TAB_ITEMS: Array<{ id: LibraryTab; label: string; Icon: typeof Layers }> = [
  { id: 'boards', label: '画板', Icon: Layers },
  { id: 'memory', label: '记忆', Icon: Brain },
  { id: 'packs', label: '工具集', Icon: Wrench },
  { id: 'knowledge', label: '知识库', Icon: BookOpen },
]

/** Flat tonal Left Sidebar panel for project-owned boards, L2 memory, tool packs, and future knowledge base. */
export function MossBotLibraryPanel({
  projectName,
  manifest,
  activeBoardId,
  memory,
  onSelectBoard,
  onAddBoard,
  onSetPacks,
  onFoldNow,
  onOpenMemory,
}: MossBotLibraryPanelProps): React.JSX.Element {
  const [tab, setTab] = useState<LibraryTab>('boards')
  const [newBoardTitle, setNewBoardTitle] = useState('')
  const [busy, setBusy] = useState(false)

  const pendingAdd = manifest?.toolPacks.pending.add ?? []
  const pendingRemove = manifest?.toolPacks.pending.remove ?? []
  const hasPending = pendingAdd.length > 0 || pendingRemove.length > 0
  const lockedPacks = manifest?.toolPacks.locked ?? [...ALL_TOOL_PACK_IDS]
  const effectivePacks = resolveEffectiveToolPacks({ locked: lockedPacks, pendingAdd, pendingRemove })
  const presetLabel = manifest && manifest.toolPacks.preset !== 'custom' ? TOOL_PACK_PRESETS[manifest.toolPacks.preset].label : '自定义'
  const projTopics = memory.projectTopics ?? []
  const projLessons = memory.projectLessons ?? []

  const togglePack = (id: MossBotToolPackId): void => {
    if (id === 'core' || !manifest || busy) return
    const next = new Set<MossBotToolPackId>(effectivePacks)
    if (next.has(id)) {
      next.delete(id)
      if (id === 'studio') next.delete('manga')
    } else {
      next.add(id)
      if (id === 'manga') next.add('studio')
    }
    setBusy(true)
    void onSetPacks(ALL_TOOL_PACK_IDS.filter((item) => next.has(item))).finally(() => setBusy(false))
  }

  return (
    <div className="flex min-w-0 flex-col gap-3 p-3 pb-8" data-left-panel="library">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-control font-semibold text-ink">项目资料库</span>
          <span className="truncate text-micro text-ink-2">{projectName || '当前项目'}</span>
        </div>
        {hasPending ? <Pill tone="warn">待固化</Pill> : <Pill tone="ok">{presetLabel}</Pill>}
      </div>

      <div className="grid grid-cols-4 gap-1 rounded-xl bg-well p-1" role="tablist" aria-label="资料库分类">
        {TAB_ITEMS.map(({ id, label, Icon }) => {
          const active = tab === id
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              data-library-tab={id}
              onClick={() => setTab(id)}
              className={cn(
                'flex items-center justify-center gap-1 rounded-lg px-1.5 py-1.5 text-micro font-medium transition-colors',
                active ? 'bg-surface text-ink shadow-float' : 'text-ink-2 hover:text-ink',
              )}
            >
              <Icon className="size-3.5 shrink-0" strokeWidth={1.6} aria-hidden="true" />
              <span className="truncate">{label}</span>
            </button>
          )
        })}
      </div>

      {!manifest ? (
        <EmptyState size="section" title="尚未绑定项目" description="打开一个创作项目后，这里会展示该项目的画板、L2 记忆与工具集。" />
      ) : tab === 'boards' ? (
        <div className="flex flex-col gap-2" data-library-section="boards">
          <div className="flex flex-col gap-1.5">
            {manifest.boards.map((entry) => {
              const active = entry.id === activeBoardId
              return (
                <button
                  key={entry.id}
                  type="button"
                  data-library-board-item={entry.id}
                  onClick={() => void onSelectBoard(entry.id)}
                  className={cn(
                    'flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition-colors',
                    active ? 'bg-accent-soft text-ink' : 'bg-well text-ink hover:bg-raised',
                  )}
                >
                  <span className="min-w-0 truncate text-caption font-medium">{entry.title}</span>
                  <Pill tone={entry.kind === 'primary' ? 'accent' : 'neutral'}>{entry.kind === 'primary' ? '主画板' : '分表'}</Pill>
                </button>
              )
            })}
          </div>
          <form
            className="flex items-center gap-1.5 rounded-xl bg-well p-2"
            onSubmit={(event) => {
              event.preventDefault()
              const title = newBoardTitle.trim()
              if (!title || busy) return
              setBusy(true)
              void onAddBoard(title)
                .then(() => setNewBoardTitle(''))
                .finally(() => setBusy(false))
            }}
          >
            <Input
              value={newBoardTitle}
              maxLength={60}
              placeholder="新建便利贴分表…"
              aria-label="新画板名称"
              onChange={(event) => setNewBoardTitle(event.target.value)}
            />
            <Button size="sm" tone="secondary" type="submit" disabled={!newBoardTitle.trim() || busy} data-library-board-add>
              <Plus className="size-3.5" strokeWidth={1.6} />
              新建
            </Button>
          </form>
        </div>
      ) : tab === 'memory' ? (
        <div className="flex flex-col gap-2" data-library-section="memory">
          <div className="flex flex-col gap-1.5 rounded-xl bg-well p-2.5">
            <span className="text-caption font-medium text-ink">L2 项目摘要</span>
            <p className="whitespace-pre-wrap text-micro leading-relaxed text-ink-2">
              {memory.projectSummary?.trim() || '暂无项目摘要，对话中沉淀的角色设定与色板会自动归档到这里。'}
            </p>
            <div className="flex flex-wrap gap-1.5 pt-1">
              <Pill tone="neutral">{projTopics.length} 个主题</Pill>
              <Pill tone="neutral">{projLessons.length} 条经验</Pill>
            </div>
          </div>
          <Button size="sm" tone="secondary" onClick={onOpenMemory}>
            <Brain className="size-3.5" strokeWidth={1.6} />
            打开完整分层记忆
          </Button>
        </div>
      ) : tab === 'packs' ? (
        <div className="flex flex-col gap-2" data-library-section="packs">
          <div className="flex flex-col gap-1 rounded-xl bg-well p-2.5 text-micro text-ink-2">
            <span>
              当前版本 r{manifest.toolPacks.revision} · 前缀固化 r{manifest.toolPacks.boundRevision}
            </span>
            <span>修改工具集默认走热挂载/停用通道（不中断前缀缓存）；压缩或冷重启时自动固化。</span>
          </div>
          <div className="flex flex-col gap-1.5">
            {TOOL_PACK_DEFINITIONS.map((def) => {
              const isEffective = effectivePacks.includes(def.id)
              const isPendingAdd = pendingAdd.includes(def.id)
              const isPendingRemove = pendingRemove.includes(def.id)
              const badge = def.alwaysOn ? (
                <Pill tone="neutral">常驻</Pill>
              ) : isPendingAdd ? (
                <Pill tone="warn">热挂载</Pill>
              ) : isPendingRemove ? (
                <Pill tone="danger">已停用</Pill>
              ) : isEffective ? (
                <Pill tone="ok">已固化</Pill>
              ) : (
                <Pill tone="neutral">未启用</Pill>
              )
              return (
                <button
                  key={def.id}
                  type="button"
                  disabled={def.alwaysOn || busy}
                  aria-pressed={isEffective}
                  data-library-pack-toggle={def.id}
                  onClick={() => togglePack(def.id)}
                  className={cn(
                    'flex flex-col gap-1 rounded-xl px-2.5 py-2 text-left transition-colors disabled:opacity-85',
                    isEffective ? 'bg-accent-soft text-ink' : 'bg-well text-ink-2 enabled:hover:bg-raised enabled:hover:text-ink',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-caption font-medium text-ink">{def.label}</span>
                    {badge}
                  </div>
                  <span className="text-micro text-ink-2">{def.description}</span>
                </button>
              )
            })}
          </div>
          {hasPending ? (
            <Button
              size="sm"
              tone="primary"
              disabled={busy}
              data-library-fold-now
              onClick={() => {
                setBusy(true)
                void onFoldNow().finally(() => setBusy(false))
              }}
            >
              <RefreshCw className="size-3.5" strokeWidth={1.6} />
              立即应用（重建缓存）
            </Button>
          ) : null}
        </div>
      ) : (
        <div data-library-section="knowledge">
          <EmptyState
            size="section"
            title="项目知识库（规划中）"
            description="预留用于挂载 PDF、世界观设定集与参考文档，实现按项目检索增强。"
          />
        </div>
      )}
    </div>
  )
}
