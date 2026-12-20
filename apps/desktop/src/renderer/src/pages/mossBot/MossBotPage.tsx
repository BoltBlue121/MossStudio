import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Events, Ipc } from '@shared/channels'
import type {
  MossBotAttachment,
  MossBotCardRef,
  MossBotEventEnvelope,
  MossBotPermissionMode,
  MossBotState,
  MossBotStickyCard,
} from '@shared/mossBot'
import { Notice } from '../../components/common/Notice'
import { ProviderDialog } from '../../components/common/ProviderDialog'
import { routeRoot } from '../../components/shell/routes'
import { StudioDivider } from '../../components/studio/StudioDivider'
import { Button, LoadingRow, useToast } from '../../components/ui'
import { call, onEvent } from '../../lib/api'
import { useProviders } from '../../lib/useProviders'
import { useApp } from '../../store'
import { useInlineApprovalDock } from '../studio/assistant/ApprovalDock'
import { normalizeApprovals, type PendingApproval } from '../studio/assistant/collabClient'
import { MossBotBoardView } from './MossBotBoard'
import { MossBotChat } from './MossBotChat'
import { MossBotMemorySheet } from './MossBotMemorySheet'
import { MossBotSkillSheet } from './MossBotSkillSheet'

const CHAT_WIDTH_KEY = 'mossstudio.mossBot.chatWidth'

function readStoredChatWidth(): number {
  try {
    const raw = Number(localStorage.getItem(CHAT_WIDTH_KEY))
    return Number.isFinite(raw) && raw >= 260 && raw <= 480 ? raw : 360
  } catch {
    // localStorage may be unavailable in restricted frames
    return 360
  }
}

/** Pick only fields allowed by `schemas.mossBotCardUpsert` (excluding server timestamps). */
function cardToUpsertInput(card: MossBotStickyCard): Record<string, unknown> {
  return {
    id: card.id,
    kind: card.kind,
    title: card.title,
    summary: card.summary,
    body: card.body,
    tone: card.tone,
    x: card.x,
    y: card.y,
    w: card.w,
    h: card.h,
    expanded: card.expanded,
    ...(card.pinned !== undefined ? { pinned: card.pinned } : {}),
    ...(card.imagePath !== undefined ? { imagePath: card.imagePath } : {}),
    ...(card.studioProjectId !== undefined ? { studioProjectId: card.studioProjectId } : {}),
    ...(card.studioCanvasId !== undefined ? { studioCanvasId: card.studioCanvasId } : {}),
    ...(card.negativePrompt !== undefined ? { negativePrompt: card.negativePrompt } : {}),
    ...(card.sizeHint !== undefined ? { sizeHint: card.sizeHint } : {}),
    ...(card.checklist !== undefined ? { checklist: card.checklist } : {}),
    ...(card.badge !== undefined ? { badge: card.badge } : {}),
    ...(card.fields !== undefined ? { fields: card.fields } : {}),
    ...(card.templateId !== undefined ? { templateId: card.templateId } : {}),
    ...(card.threadId !== undefined ? { threadId: card.threadId } : {}),
    ...(card.taskStatus !== undefined ? { taskStatus: card.taskStatus } : {}),
  }
}

function applyBotEvent(state: MossBotState, envelope: MossBotEventEnvelope): MossBotState {
  if (envelope.streamId !== state.streamId || envelope.seq <= state.seq) return state
  const { payload } = envelope
  switch (payload.kind) {
    case 'message-start': {
      const list = state.messages[payload.threadId] ?? []
      if (list.some((item) => item.id === payload.message.id)) return { ...state, seq: envelope.seq }
      return {
        ...state,
        seq: envelope.seq,
        messages: { ...state.messages, [payload.threadId]: [...list, payload.message] },
      }
    }
    case 'message-delta': {
      const list = state.messages[payload.threadId] ?? []
      return {
        ...state,
        seq: envelope.seq,
        messages: {
          ...state.messages,
          [payload.threadId]: list.map((item) => (item.id === payload.messageId ? { ...item, text: item.text + payload.delta } : item)),
        },
      }
    }
    case 'tool-step': {
      const list = state.messages[payload.threadId] ?? []
      return {
        ...state,
        seq: envelope.seq,
        messages: {
          ...state.messages,
          [payload.threadId]: list.map((item) => {
            if (item.id !== payload.messageId) return item
            const existing = item.tools ?? []
            const idx = existing.findIndex((s) => s.id === payload.step.id)
            const tools = idx >= 0 ? existing.map((s, i) => (i === idx ? payload.step : s)) : [...existing, payload.step]
            return { ...item, tools }
          }),
        },
      }
    }
    case 'message-done': {
      const list = state.messages[payload.threadId] ?? []
      const idx = list.findIndex((item) => item.id === payload.message.id)
      const next = idx >= 0 ? list.map((item, i) => (i === idx ? payload.message : item)) : [...list, payload.message]
      return {
        ...state,
        seq: envelope.seq,
        messages: { ...state.messages, [payload.threadId]: next },
      }
    }
    case 'thread-updated': {
      const idx = state.threads.findIndex((item) => item.id === payload.thread.id)
      const threads = idx >= 0 ? state.threads.map((item, i) => (i === idx ? payload.thread : item)) : [...state.threads, payload.thread]
      return { ...state, seq: envelope.seq, threads }
    }
    case 'board-updated': {
      // Background updates to another board refresh summaries without stealing the user's open board.
      const shouldReplaceBoard = payload.switchActive === true || payload.board.id === state.activeBoardId
      return {
        ...state,
        seq: envelope.seq,
        boards: payload.boards,
        ...(shouldReplaceBoard ? { activeBoardId: payload.board.id, board: payload.board } : {}),
      }
    }
    case 'templates-updated':
      return { ...state, seq: envelope.seq, templates: payload.templates }
    case 'skills-updated':
      return { ...state, seq: envelope.seq, skills: payload.skills }
    case 'permission-updated':
      return { ...state, seq: envelope.seq, permissionMode: payload.permissionMode }
    case 'memory-updated':
      return { ...state, seq: envelope.seq, memory: payload.memory }
    case 'runtime-updated':
      return { ...state, seq: envelope.seq, runtime: payload.runtime }
    case 'error':
      return { ...state, seq: envelope.seq }
  }
}

export function MossBotPage(): React.JSX.Element {
  const location = useLocation()
  const navigate = useNavigate()
  const toast = useToast()
  const settings = useApp((state) => state.settings)
  const saveSettings = useApp((state) => state.saveSettings)
  const { providers } = useProviders()

  const [state, setState] = useState<MossBotState | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [activeThreadId, setActiveThreadId] = useState('th_main')
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null)
  const [focusRequest, setFocusRequest] = useState<{ cardId: string; nonce: number } | null>(null)
  const [draft, setDraft] = useState('')
  const [attachments, setAttachments] = useState<MossBotAttachment[]>([])
  const [chatWidth, setChatWidth] = useState(readStoredChatWidth)
  const [memoryOpen, setMemoryOpen] = useState(false)
  const [skillsOpen, setSkillsOpen] = useState(false)
  const [providerDialogOpen, setProviderDialogOpen] = useState(false)
  const [approvals, setApprovals] = useState<PendingApproval[]>([])
  const [resolvingApprovals, setResolvingApprovals] = useState<ReadonlySet<string>>(new Set())

  const streamMetaRef = useRef<{ streamId: string; seq: number }>({ streamId: '', seq: 0 })
  const reloadTokenRef = useRef(0)
  const replayInFlightRef = useRef(false)
  const approvalEventVerRef = useRef(0)
  const isVisible = routeRoot(location.pathname) === '/moss-bot'

  // Claim only the `'moss-bot'` inline approval scope so external-agent approvals stay visible on the global overlay.
  useInlineApprovalDock(isVisible && approvals.length > 0, 'moss-bot')

  const reloadState = useCallback(async () => {
    const token = ++reloadTokenRef.current
    try {
      const fresh = await call<MossBotState>(Ipc.mossBotState)
      if (token !== reloadTokenRef.current) return
      streamMetaRef.current = { streamId: fresh.streamId, seq: fresh.seq }
      setLoadError(null)
      setState(fresh)
      setActiveThreadId((current) => (fresh.threads.some((t) => t.id === current) ? current : fresh.activeThreadId))
    } catch (error) {
      if (token !== reloadTokenRef.current) return
      const message = error instanceof Error ? error.message : String(error)
      setLoadError(message)
      toast.push(message, 'error')
    }
  }, [toast])

  useEffect(() => {
    if (!settings?.mossBotEnabled) return
    void reloadState()
  }, [reloadState, settings?.mossBotEnabled])

  // Subscribe to monotonic Moss Bot event stream with single-flight gap recovery.
  useEffect(() => {
    if (!settings?.mossBotEnabled) return
    let alive = true
    const off = onEvent<MossBotEventEnvelope>(Events.mossBotEvent, (envelope) => {
      if (!alive) return
      const meta = streamMetaRef.current
      if (!meta.streamId || envelope.streamId !== meta.streamId) {
        void reloadState()
        return
      }
      if (envelope.seq <= meta.seq) return
      if (envelope.seq > meta.seq + 1) {
        if (replayInFlightRef.current) return
        replayInFlightRef.current = true
        const fromSeq = meta.seq
        const expectedStream = meta.streamId
        void call<{ streamId: string; seq: number; events: MossBotEventEnvelope[]; resyncRequired: boolean }>(Ipc.mossBotEventsSince, {
          seq: fromSeq,
        })
          .then((res) => {
            if (!alive) return
            if (res.resyncRequired || res.streamId !== expectedStream) {
              void reloadState()
              return
            }
            setState((prev) => {
              if (!prev || prev.streamId !== res.streamId) return prev
              let next = prev
              for (const ev of res.events) {
                if (ev.seq > next.seq) next = applyBotEvent(next, ev)
              }
              streamMetaRef.current = { streamId: next.streamId, seq: next.seq }
              return next
            })
          })
          .catch(() => void reloadState())
          .finally(() => {
            replayInFlightRef.current = false
          })
        return
      }
      streamMetaRef.current = { streamId: envelope.streamId, seq: envelope.seq }
      if (envelope.payload.kind === 'error') toast.push(envelope.payload.message, 'error')
      setState((prev) => (prev ? applyBotEvent(prev, envelope) : prev))
    })
    return () => {
      alive = false
      off()
    }
  }, [reloadState, settings?.mossBotEnabled, toast])

  // Load and listen for `'moss-bot'` approvals independently of External Agents.
  useEffect(() => {
    if (!settings?.mossBotEnabled) return
    let active = true
    const fetchVer = approvalEventVerRef.current
    const off = onEvent(Events.capabilityApproval, (payload) => {
      approvalEventVerRef.current += 1
      if (active) setApprovals(normalizeApprovals(payload).filter((item) => item.source === 'moss-bot'))
    })
    void call<unknown>(Ipc.mossBotApprovals)
      .then((res) => {
        if (active && approvalEventVerRef.current === fetchVer) {
          setApprovals(normalizeApprovals(res).filter((item) => item.source === 'moss-bot'))
        }
      })
      .catch(() => undefined)
    return () => {
      active = false
      off()
    }
  }, [settings?.mossBotEnabled])

  const handleChatWidth = (next: number): void => {
    setChatWidth(next)
    try {
      localStorage.setItem(CHAT_WIDTH_KEY, String(Math.round(next)))
    } catch {
      // ignore storage quota errors
    }
  }

  const handleSend = async ({ message, steer }: { message: string; steer: boolean }): Promise<void> => {
    const prevDraft = draft
    const prevAttachments = attachments
    const attachmentPaths = prevAttachments.map((item) => item.path)
    setDraft('')
    setAttachments([])
    try {
      await call(Ipc.mossBotSend, {
        threadId: activeThreadId,
        message,
        ...(attachmentPaths.length ? { attachments: attachmentPaths } : {}),
        ...(steer ? { steer: true } : {}),
      })
    } catch (error) {
      // Restore draft and attachments if send was rejected before admission.
      setDraft((current) => (current.trim() ? current : prevDraft))
      setAttachments((current) => (current.length ? current : prevAttachments))
      toast.push(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  const handleStop = async (): Promise<void> => {
    try {
      await call(Ipc.mossBotStop, { threadId: activeThreadId })
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  const handleReset = async (): Promise<void> => {
    try {
      const fresh = await call<MossBotState>(Ipc.mossBotReset)
      reloadTokenRef.current += 1
      streamMetaRef.current = { streamId: fresh.streamId, seq: fresh.seq }
      setState(fresh)
      setActiveThreadId(fresh.activeThreadId)
      toast.push('已清空 Moss Bot 对话', 'success')
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  const handlePickChatImage = async (): Promise<void> => {
    const paths = await call<string[]>(Ipc.pickImages, { title: '选择参考图' }).catch(() => [])
    for (const filePath of paths.slice(0, 4)) {
      try {
        const imported = await call<{ path: string; name: string }>(Ipc.mossBotImportImage, { path: filePath })
        setAttachments((prev) => (prev.some((a) => a.path === imported.path) ? prev : [...prev, imported]))
      } catch (error) {
        toast.push(error instanceof Error ? error.message : String(error), 'error')
      }
    }
  }

  const handleImportBoardImage = async (): Promise<void> => {
    const boardId = state?.activeBoardId
    const paths = await call<string[]>(Ipc.pickImages, { title: '贴图到画板' }).catch(() => [])
    for (const filePath of paths.slice(0, 6)) {
      try {
        const imported = await call<{ path: string; name: string }>(Ipc.mossBotImportImage, { path: filePath })
        await call(Ipc.mossBotCardUpsert, {
          ...(boardId ? { boardId } : {}),
          card: { kind: 'image', title: imported.name, summary: '参考图', body: '', imagePath: imported.path },
        })
      } catch (error) {
        toast.push(error instanceof Error ? error.message : String(error), 'error')
      }
    }
  }

  const activeBoardId = state?.activeBoardId

  const handleUpsertCard = useCallback(
    (card: Partial<MossBotStickyCard>) => {
      void call(Ipc.mossBotCardUpsert, { card, ...(activeBoardId ? { boardId: activeBoardId } : {}) }).catch((error: unknown) =>
        toast.push(error instanceof Error ? error.message : String(error), 'error'),
      )
    },
    [activeBoardId, toast],
  )

  const handleDeleteCard = useCallback(
    (cardId: string) => {
      const originBoardId = state?.activeBoardId
      const deleted = state?.board.cards.find((item) => item.id === cardId)
      const deletedLinks = state?.board.links.filter((link) => link.fromId === cardId || link.toId === cardId) ?? []
      void call(Ipc.mossBotCardDelete, { cardId, ...(originBoardId ? { boardId: originBoardId } : {}) })
        .then(() => {
          if (selectedCardId === cardId) setSelectedCardId(null)
          if (!deleted) return
          toast.push(
            `已删除便利贴「${deleted.title}」`,
            'info',
            {
              label: '撤销',
              onClick: () => {
                void (async () => {
                  try {
                    await call(Ipc.mossBotCardUpsert, {
                      card: cardToUpsertInput(deleted),
                      ...(originBoardId ? { boardId: originBoardId } : {}),
                    })
                    for (const link of deletedLinks) {
                      await call(Ipc.mossBotLinkToggle, {
                        fromId: link.fromId,
                        toId: link.toId,
                        ...(link.label ? { label: link.label } : {}),
                        ...(originBoardId ? { boardId: originBoardId } : {}),
                      })
                    }
                  } catch (error) {
                    toast.push(error instanceof Error ? error.message : '无法恢复便利贴', 'error')
                  }
                })()
              },
            },
            { key: `moss-bot-delete-${deleted.id}` },
          )
        })
        .catch((error: unknown) => toast.push(error instanceof Error ? error.message : String(error), 'error'))
    },
    [selectedCardId, state?.activeBoardId, state?.board.cards, state?.board.links, toast],
  )

  const handleToggleLink = useCallback(
    (fromId: string, toId: string) => {
      void call(Ipc.mossBotLinkToggle, { fromId, toId, ...(activeBoardId ? { boardId: activeBoardId } : {}) }).catch((error: unknown) =>
        toast.push(error instanceof Error ? error.message : String(error), 'error'),
      )
    },
    [activeBoardId, toast],
  )

  const handleSaveTemplate = useCallback(
    (card: MossBotStickyCard) => {
      const fields = (card.fields ?? [])
        .map((field) => ({
          label: field.label.trim(),
          ...(field.multiline ? { multiline: true } : {}),
        }))
        .filter((field) => field.label.length > 0)
      void call(Ipc.mossBotTemplateSave, {
        name: card.title.trim() || card.badge?.trim() || '自定义模板',
        badge: card.badge?.trim() || '自定义',
        tone: card.tone,
        fields,
        ...(card.body.trim() ? { defaultBody: card.body } : {}),
      })
        .then(() => toast.push(`已保存模板「${card.title.trim() || card.badge?.trim() || '自定义模板'}」`, 'success'))
        .catch((error: unknown) => toast.push(error instanceof Error ? error.message : String(error), 'error'))
    },
    [toast],
  )

  const handleDeleteTemplate = useCallback(
    (id: string) => {
      void call(Ipc.mossBotTemplateDelete, { id })
        .then(() => toast.push('已移除自定义模板', 'info'))
        .catch((error: unknown) => toast.push(error instanceof Error ? error.message : String(error), 'error'))
    },
    [toast],
  )

  const handleSendCardToBot = (card: MossBotStickyCard): void => {
    const fieldLines = (card.fields ?? [])
      .filter((f) => f.label.trim() && f.value.trim())
      .map((f) => `- ${f.label.trim()}：${f.value.trim()}`)
    const labelPrefix = card.badge?.trim() ? `[${card.badge.trim()}] ` : ''
    const snippet = [
      `请参考画板便利贴「${labelPrefix}${card.title}」：`,
      ...fieldLines,
      card.body.trim() || (!fieldLines.length ? card.summary.trim() : ''),
      card.negativePrompt ? `不想出现：${card.negativePrompt}` : '',
      card.sizeHint ? `尺寸建议：${card.sizeHint}` : '',
    ]
      .filter(Boolean)
      .join('\n')
    setActiveThreadId('th_main')
    setDraft((prev) => (prev.trim() ? `${prev.trim()}\n\n${snippet}` : snippet))
  }

  const handleOpenRef = (ref: MossBotCardRef): void => {
    if (ref.kind === 'sticky') {
      setSelectedCardId(ref.id)
      setFocusRequest({ cardId: ref.id, nonce: Date.now() })
    } else if (ref.kind === 'worker') {
      setActiveThreadId(ref.id)
    } else {
      void navigate('/studio')
    }
  }

  const handleResolveApproval = async (id: string, decision: 'approve' | 'reject'): Promise<void> => {
    setResolvingApprovals((current) => new Set(current).add(id))
    try {
      const applied = await call<boolean>(Ipc.mossBotResolveApproval, { id, decision })
      setApprovals((current) => current.filter((item) => item.id !== id))
      toast.push(applied === false ? '该审批已过期或已被处理' : decision === 'approve' ? '已批准执行' : '已拒绝这次操作', 'info')
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setResolvingApprovals((current) => {
        const next = new Set(current)
        next.delete(id)
        return next
      })
    }
  }

  if (!state) {
    return (
      <div className="flex h-full items-center justify-center bg-surface p-6">
        {loadError ? (
          <div className="max-w-md">
            <Notice
              tone="danger"
              title="打开 Moss Bot 失败"
              action={
                <Button size="sm" onClick={() => void reloadState()}>
                  重试
                </Button>
              }
            >
              {loadError}
            </Notice>
          </div>
        ) : (
          <LoadingRow label="正在打开 Moss Bot…" />
        )}
      </div>
    )
  }

  const activeMessages = state.messages[activeThreadId] ?? []

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden bg-board" data-moss-bot-page>
      <MossBotChat
        width={chatWidth}
        runtime={state.runtime}
        permissionMode={state.permissionMode}
        enabledSkillCount={state.skills.filter((s) => s.enabled).length}
        threads={state.threads}
        activeThreadId={activeThreadId}
        messages={activeMessages}
        providers={providers}
        languageProviderId={settings?.languageProviderId ?? null}
        mossBotProviderId={settings?.mossBotProviderId ?? null}
        draft={draft}
        attachments={attachments}
        pendingApprovals={approvals}
        resolvingApprovals={resolvingApprovals}
        onDraftChange={setDraft}
        onSelectThread={setActiveThreadId}
        onSend={handleSend}
        onStop={handleStop}
        onReset={handleReset}
        onPickAttachment={handlePickChatImage}
        onRemoveAttachment={(path) => setAttachments((prev) => prev.filter((item) => item.path !== path))}
        onSelectProvider={async (providerId) => {
          await saveSettings({ mossBotProviderId: providerId })
          await reloadState()
        }}
        onSelectPermissionMode={async (mode: MossBotPermissionMode) => {
          try {
            await call(Ipc.mossBotPermissionSet, { mode })
          } catch (error) {
            toast.push(error instanceof Error ? error.message : String(error), 'error')
          }
        }}
        onOpenProviderDialog={() => setProviderDialogOpen(true)}
        onOpenMemory={() => setMemoryOpen(true)}
        onOpenSkills={() => setSkillsOpen(true)}
        onOpenSettings={(section) => void navigate(`/settings/${section}`)}
        onOpenRef={handleOpenRef}
        onResolveApproval={(id, decision) => void handleResolveApproval(id, decision)}
      />

      <StudioDivider label="调整对话区宽度" value={chatWidth} direction={1} onChange={handleChatWidth} />

      <MossBotBoardView
        board={state.board}
        boards={state.boards}
        templates={state.templates}
        selectedCardId={selectedCardId}
        focusRequest={focusRequest}
        onSelectCard={setSelectedCardId}
        onSelectBoard={(boardId) =>
          void call(Ipc.mossBotBoardSelect, { boardId }).catch((error: unknown) =>
            toast.push(error instanceof Error ? error.message : String(error), 'error'),
          )
        }
        onCreateBoard={(title) =>
          void call(Ipc.mossBotBoardCreate, { title }).catch((error: unknown) =>
            toast.push(error instanceof Error ? error.message : String(error), 'error'),
          )
        }
        onUpsertCard={handleUpsertCard}
        onDeleteCard={handleDeleteCard}
        onToggleLink={handleToggleLink}
        onImportImage={() => void handleImportBoardImage()}
        onSaveTemplate={handleSaveTemplate}
        onDeleteTemplate={handleDeleteTemplate}
        onSendToBot={handleSendCardToBot}
        onOpenStudio={() => void navigate('/studio')}
        onOpenWorker={(threadId) => setActiveThreadId(threadId)}
      />

      <MossBotMemorySheet
        open={memoryOpen}
        memory={state.memory}
        onClose={() => setMemoryOpen(false)}
        onSaveProfile={async (profile) => {
          try {
            await call(Ipc.mossBotMemorySaveProfile, { profile })
            toast.push('已保存创作画像', 'success')
          } catch (error) {
            toast.push(error instanceof Error ? error.message : String(error), 'error')
          }
        }}
        onSaveTopic={async (input) => {
          try {
            await call(Ipc.mossBotMemorySaveTopic, input)
            toast.push('已保存主题记忆', 'success')
          } catch (error) {
            toast.push(error instanceof Error ? error.message : String(error), 'error')
          }
        }}
        onForgetTopic={async (slug) => {
          try {
            await call(Ipc.mossBotMemoryForgetTopic, { slug })
            toast.push('已移除主题记忆', 'info')
          } catch (error) {
            toast.push(error instanceof Error ? error.message : String(error), 'error')
          }
        }}
      />

      <MossBotSkillSheet
        open={skillsOpen}
        skills={state.skills}
        onClose={() => setSkillsOpen(false)}
        onToggleSkill={async (slug, enabled) => {
          try {
            await call(Ipc.mossBotSkillToggle, { slug, enabled })
          } catch (error) {
            toast.push(error instanceof Error ? error.message : String(error), 'error')
          }
        }}
        onSaveSkill={async (input) => {
          try {
            await call(Ipc.mossBotSkillSave, input)
            toast.push('已保存自定义技能', 'success')
          } catch (error) {
            toast.push(error instanceof Error ? error.message : String(error), 'error')
          }
        }}
        onDeleteSkill={async (slug) => {
          try {
            await call(Ipc.mossBotSkillDelete, { slug })
            toast.push('已移除自定义技能', 'info')
          } catch (error) {
            toast.push(error instanceof Error ? error.message : String(error), 'error')
          }
        }}
      />

      <ProviderDialog
        open={providerDialogOpen}
        providers={providers}
        onClose={() => setProviderDialogOpen(false)}
        onChanged={reloadState}
        onConnected={() => void reloadState()}
      />
    </div>
  )
}
