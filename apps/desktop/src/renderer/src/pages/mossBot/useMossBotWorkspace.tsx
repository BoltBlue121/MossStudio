import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { NavigateFunction } from 'react-router-dom'
import { Events, Ipc } from '@shared/channels'
import type { AiProviderInfo } from '@shared/ai'
import type {
  MossBotAttachment,
  MossBotCardRef,
  MossBotEventEnvelope,
  MossBotPermissionMode,
  MossBotState,
  MossBotStickyCard,
  MossBotStickyKind,
  MossBotStickyTemplate,
} from '@shared/mossBot'
import type { ProjectCanvas, Settings } from '@shared/types'
import { Notice } from '../../components/common/Notice'
import { ProviderDialog } from '../../components/common/ProviderDialog'
import { Button, LoadingRow, useToast } from '../../components/ui'
import { call, onEvent } from '../../lib/api'
import { useProviders } from '../../lib/useProviders'
import { useInlineApprovalDock } from '../studio/assistant/ApprovalDock'
import { normalizeApprovals, type PendingApproval } from '../studio/assistant/collabClient'
import type { BoardHandle } from '../studio/Board'
import type { Rect } from '../studio/boardLayout'
import type { BoardMenuEntry } from '../studio/BoardMenu'
import type { Point } from '../studio/wires'
import { stickyDimensions } from './boardMath'
import { BotBoardToolbar, BotBoardWorld } from './MossBotBoardLayer'
import { MossBotChat } from './MossBotChat'
import { MossBotMemorySheet } from './MossBotMemorySheet'
import { MossBotSkillSheet } from './MossBotSkillSheet'
import { MossBotTemplateSheet, type TemplateSaveInput } from './MossBotTemplateSheet'
import {
  DISTILL_PROMPT,
  PERMISSION_SHORT_LABEL,
  applyBotEvent,
  buildQuickStickyDraft,
  buildTemplateStickyDraft,
  cardToUpsertInput,
  diffStickyCardIds,
  findFreeStickySpot,
  formatCanvasSnippet,
  formatStickySnippet,
  projectBoardIdOf,
} from './mossBotWorkspaceHelpers'

export interface UseMossBotWorkspaceOptions {
  enabled: boolean
  botMode: boolean
  shown: boolean
  /** True only when the right Moss Bot chat sidebar is actually rendered on screen. */
  chatVisible?: boolean
  settings: Settings | null
  saveSettings: (patch: Partial<Settings>) => Promise<void>
  navigate: NavigateFunction
  boardRef: React.RefObject<BoardHandle | null>
  project: {
    loaded: boolean
    projectId: string | null
    projectName: string
    canvases: readonly ProjectCanvas[]
    select: (id: string) => void
  }
}

export interface MossBotWorkspaceBinding {
  chat: React.JSX.Element
  botOverlay: React.ReactNode
  botWorld: (ctx: { zoom: number }) => React.ReactNode
  botCardActions: (canvas: ProjectCanvas, hasPicture: boolean) => BoardMenuEntry[]
  botBlankMenu: (at: Point) => BoardMenuEntry[]
  onSendCanvasToBot: (canvas: ProjectCanvas) => void
  onInterceptCardSelect: (canvasId: string) => boolean
  extraFitBounds: readonly Rect[]
  onBoardBackgroundClick: () => void
  statusDot: 'ok' | 'warn' | 'error'
  permissionShortLabel: string
  isLinking: boolean
  dialogs: React.ReactNode
}

export function useMossBotWorkspace(options: UseMossBotWorkspaceOptions): MossBotWorkspaceBinding | null {
  const { enabled, botMode, shown, chatVisible = botMode, settings, saveSettings, navigate, boardRef, project } = options
  const toast = useToast()
  const { providers } = useProviders()

  const [state, setState] = useState<MossBotState | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [activeThreadId, setActiveThreadId] = useState('th_main')
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null)
  const [linkingFromId, setLinkingFromId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [attachments, setAttachments] = useState<MossBotAttachment[]>([])
  const [memoryOpen, setMemoryOpen] = useState(false)
  const [skillsOpen, setSkillsOpen] = useState(false)
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [providerDialogOpen, setProviderDialogOpen] = useState(false)
  const [approvals, setApprovals] = useState<PendingApproval[]>([])
  const [resolvingApprovals, setResolvingApprovals] = useState<ReadonlySet<string>>(new Set())
  const [stickiesVisible, setStickiesVisible] = useState(true)
  const [recentlyUpdatedIds, setRecentlyUpdatedIds] = useState<ReadonlySet<string>>(new Set())
  const pulseTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())

  const pulseCards = useCallback((ids: readonly string[]) => {
    if (!ids.length) return
    setRecentlyUpdatedIds((prev) => {
      const next = new Set(prev)
      for (const id of ids) next.add(id)
      return next
    })
    for (const id of ids) {
      const existing = pulseTimersRef.current.get(id)
      if (existing) clearTimeout(existing)
      pulseTimersRef.current.set(
        id,
        setTimeout(() => {
          pulseTimersRef.current.delete(id)
          setRecentlyUpdatedIds((prev) => {
            if (!prev.has(id)) return prev
            const next = new Set(prev)
            next.delete(id)
            return next
          })
        }, 2500),
      )
    }
  }, [])

  useEffect(() => {
    const timers = pulseTimersRef.current
    return () => {
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
    }
  }, [])

  const streamMetaRef = useRef<{ streamId: string; seq: number }>({ streamId: '', seq: 0 })
  const reloadTokenRef = useRef(0)
  const replayInFlightRef = useRef(false)
  const needsReplayRef = useRef(false)
  const approvalEventVerRef = useRef(0)
  const boardSyncTokenRef = useRef(0)
  const boardSelectInFlightRef = useRef(false)
  const expectedBoardIdRef = useRef<string | null>(null)
  const activeBoardIdRef = useRef<string | undefined>(undefined)
  activeBoardIdRef.current = state?.activeBoardId

  // Claim `'moss-bot'` inline approval scope ONLY when the chat dock is actually visible and ready.
  useInlineApprovalDock(enabled && shown && chatVisible && state !== null && !loadError && approvals.length > 0, 'moss-bot')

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
    if (!enabled) {
      setState(null)
      setApprovals([])
      setLinkingFromId(null)
      setSelectedCardId(null)
      return
    }
    void reloadState()
  }, [enabled, reloadState])

  // Clear stale linking mode when leaving Bot mode.
  useEffect(() => {
    if (!botMode) {
      setLinkingFromId(null)
      setSelectedCardId(null)
    }
  }, [botMode])

  const hasState = state !== null
  const currentActiveBoardId = state?.activeBoardId

  // Sync the active Bot sticky-note board to the currently open Studio project.
  useEffect(() => {
    if (!enabled || !botMode || !project.loaded || !project.projectId || !hasState) {
      expectedBoardIdRef.current = null
      boardSyncTokenRef.current += 1
      return
    }
    const targetBoardId = projectBoardIdOf(project.projectId)
    expectedBoardIdRef.current = targetBoardId
    // Always bump token before returning early so an in-flight A->B->A switch cannot overwrite A.
    const syncToken = ++boardSyncTokenRef.current
    // Re-select even when renderer still shows A if another board selection IPC is still in flight.
    if (currentActiveBoardId === targetBoardId && !boardSelectInFlightRef.current) return
    boardSelectInFlightRef.current = true
    void call<{ activeBoardId: string; boards: MossBotState['boards']; board: MossBotState['board'] }>(Ipc.mossBotBoardSelect, {
      boardId: targetBoardId,
      title: project.projectName || '项目便利贴',
    })
      .then((res) => {
        if (syncToken !== boardSyncTokenRef.current) return
        boardSelectInFlightRef.current = false
        setSelectedCardId(null)
        setLinkingFromId(null)
        setState((prev) => (prev ? { ...prev, activeBoardId: res.activeBoardId, boards: res.boards, board: res.board } : prev))
      })
      .catch((error: unknown) => {
        if (syncToken !== boardSyncTokenRef.current) return
        boardSelectInFlightRef.current = false
        toast.push(error instanceof Error ? error.message : String(error), 'error')
      })
  }, [enabled, botMode, project.loaded, project.projectId, project.projectName, currentActiveBoardId, hasState, toast])

  // Subscribe to monotonic Moss Bot event stream with single-flight gap recovery.
  useEffect(() => {
    if (!enabled) return
    let alive = true
    const runReplay = (): void => {
      if (!alive || replayInFlightRef.current) return
      const fromSeq = streamMetaRef.current.seq
      const expectedStream = streamMetaRef.current.streamId
      if (!expectedStream) {
        void reloadState()
        return
      }
      replayInFlightRef.current = true
      void call<{ streamId: string; seq: number; events: MossBotEventEnvelope[]; resyncRequired: boolean }>(Ipc.mossBotEventsSince, {
        seq: fromSeq,
      })
        .then((res) => {
          if (!alive) return
          if (res.resyncRequired || res.streamId !== expectedStream) {
            needsReplayRef.current = false
            void reloadState()
            return
          }
          setState((prev) => {
            if (!prev || prev.streamId !== res.streamId) return prev
            let next = prev
            for (const ev of res.events) {
              if (ev.seq > next.seq) next = applyBotEvent(next, ev, expectedBoardIdRef.current)
            }
            streamMetaRef.current = { streamId: next.streamId, seq: next.seq }
            return next
          })
        })
        .catch(() => {
          needsReplayRef.current = false
          void reloadState()
        })
        .finally(() => {
          replayInFlightRef.current = false
          if (alive && needsReplayRef.current) {
            needsReplayRef.current = false
            runReplay()
          }
        })
    }
    const off = onEvent<MossBotEventEnvelope>(Events.mossBotEvent, (envelope) => {
      if (!alive) return
      const meta = streamMetaRef.current
      if (!meta.streamId || envelope.streamId !== meta.streamId) {
        void reloadState()
        return
      }
      if (envelope.seq <= meta.seq) return
      if (envelope.seq > meta.seq + 1 || replayInFlightRef.current) {
        needsReplayRef.current = true
        runReplay()
        return
      }
      streamMetaRef.current = { streamId: envelope.streamId, seq: envelope.seq }
      if (envelope.payload.kind === 'error') toast.push(envelope.payload.message, 'error')
      const eventBoard = envelope.payload.kind === 'board-updated' ? envelope.payload.board : null
      setState((prev) => {
        if (!prev) return prev
        if (eventBoard && eventBoard.id === prev.activeBoardId) {
          const changed = diffStickyCardIds(prev.board.cards, eventBoard.cards)
          if (changed.length) pulseCards(changed)
        }
        return applyBotEvent(prev, envelope, expectedBoardIdRef.current)
      })
    })
    return () => {
      alive = false
      needsReplayRef.current = false
      off()
    }
  }, [enabled, pulseCards, reloadState, toast])

  // Load and listen for `'moss-bot'` approvals independently of External Agents.
  useEffect(() => {
    if (!enabled) return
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
  }, [enabled])

  const sendMessage = useCallback(
    async ({ message, steer }: { message: string; steer: boolean }): Promise<void> => {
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
        setDraft((current) => (current.trim() ? current : prevDraft))
        setAttachments((current) => (current.length ? current : prevAttachments))
        toast.push(error instanceof Error ? error.message : String(error), 'error')
      }
    },
    [activeThreadId, attachments, draft, toast],
  )

  const handleStop = useCallback(async () => {
    try {
      await call(Ipc.mossBotStop, { threadId: activeThreadId })
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error')
    }
  }, [activeThreadId, toast])

  const handleReset = useCallback(async () => {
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
  }, [toast])

  const handlePickChatImage = useCallback(async () => {
    const paths = await call<string[]>(Ipc.pickImages, { title: '选择参考图' }).catch(() => [])
    for (const filePath of paths.slice(0, 4)) {
      try {
        const imported = await call<{ path: string; name: string }>(Ipc.mossBotImportImage, { path: filePath })
        setAttachments((prev) => (prev.some((a) => a.path === imported.path) ? prev : [...prev, imported]))
      } catch (error) {
        toast.push(error instanceof Error ? error.message : String(error), 'error')
      }
    }
  }, [toast])

  const resolveMutationBoardId = useCallback((): string | null => {
    const expected = expectedBoardIdRef.current
    const active = activeBoardIdRef.current
    if (expected && active !== expected) {
      toast.push('画板正在切换，请稍后再试', 'info')
      return null
    }
    return expected ?? active ?? null
  }, [toast])

  const handleImportBoardImage = useCallback(async () => {
    const targetBoardId = resolveMutationBoardId()
    if (targetBoardId === null && expectedBoardIdRef.current) return
    const paths = await call<string[]>(Ipc.pickImages, { title: '贴图到画板' }).catch(() => [])
    for (const filePath of paths.slice(0, 6)) {
      try {
        const imported = await call<{ path: string; name: string }>(Ipc.mossBotImportImage, { path: filePath })
        await call(Ipc.mossBotCardUpsert, {
          ...(targetBoardId ? { boardId: targetBoardId } : {}),
          card: { kind: 'image', title: imported.name, summary: '参考图', body: '', imagePath: imported.path },
        })
      } catch (error) {
        toast.push(error instanceof Error ? error.message : String(error), 'error')
      }
    }
  }, [resolveMutationBoardId, toast])

  const handleUpsertCard = useCallback(
    (card: Partial<MossBotStickyCard>) => {
      const targetBoardId = resolveMutationBoardId()
      if (targetBoardId === null && expectedBoardIdRef.current) return
      void call(Ipc.mossBotCardUpsert, { card, ...(targetBoardId ? { boardId: targetBoardId } : {}) }).catch((error: unknown) =>
        toast.push(error instanceof Error ? error.message : String(error), 'error'),
      )
    },
    [resolveMutationBoardId, toast],
  )

  const handleDeleteCard = useCallback(
    (cardId: string) => {
      const originBoardId = resolveMutationBoardId()
      if (originBoardId === null && expectedBoardIdRef.current) return
      const deleted = state?.board.cards.find((item) => item.id === cardId)
      const deletedLinks = state?.board.links.filter((link) => link.fromId === cardId || link.toId === cardId) ?? []
      void call(Ipc.mossBotCardDelete, { cardId, ...(originBoardId ? { boardId: originBoardId } : {}) })
        .then(() => {
          if (selectedCardId === cardId) setSelectedCardId(null)
          if (linkingFromId === cardId) setLinkingFromId(null)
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
    [linkingFromId, resolveMutationBoardId, selectedCardId, state?.board.cards, state?.board.links, toast],
  )

  const handleToggleLink = useCallback(
    (fromId: string, toId: string, label?: string) => {
      const targetBoardId = resolveMutationBoardId()
      if (targetBoardId === null && expectedBoardIdRef.current) return
      void call(Ipc.mossBotLinkToggle, {
        fromId,
        toId,
        ...(label ? { label } : {}),
        ...(targetBoardId ? { boardId: targetBoardId } : {}),
      }).catch((error: unknown) => toast.push(error instanceof Error ? error.message : String(error), 'error'))
    },
    [resolveMutationBoardId, toast],
  )

  const handleStartOrToggleLink = useCallback(
    (cardId: string) => {
      if (!linkingFromId) {
        setLinkingFromId(cardId)
        return
      }
      if (linkingFromId === cardId) {
        setLinkingFromId(null)
        return
      }
      handleToggleLink(linkingFromId, cardId)
      setLinkingFromId(null)
    },
    [handleToggleLink, linkingFromId],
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

  const handleSaveTemplateFromSheet = useCallback(
    async (input: TemplateSaveInput) => {
      try {
        await call(Ipc.mossBotTemplateSave, input)
        toast.push(input.id ? `已更新模板「${input.name}」` : `已保存模板「${input.name}」`, 'success')
      } catch (error) {
        toast.push(error instanceof Error ? error.message : String(error), 'error')
      }
    },
    [toast],
  )

  const handleSetSelfEdit = useCallback(
    async (nextEnabled: boolean) => {
      try {
        await call(Ipc.mossBotSelfEditSet, { enabled: nextEnabled })
        toast.push(nextEnabled ? '已开启编辑模式' : '已退出编辑模式', 'info')
      } catch (error) {
        toast.push(error instanceof Error ? error.message : String(error), 'error')
      }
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

  const nextQuickSpot = useCallback(
    (at?: Point): Point =>
      findFreeStickySpot(
        at ?? boardRef.current?.viewportCenter() ?? { x: 240, y: 120 },
        project.canvases,
        state?.board.cards ?? [],
        Boolean(at),
      ),
    [boardRef, project.canvases, state?.board.cards],
  )

  const handleAddQuickCard = useCallback(
    (kind: MossBotStickyKind, at?: Point) => handleUpsertCard(buildQuickStickyDraft(kind, nextQuickSpot(at))),
    [handleUpsertCard, nextQuickSpot],
  )

  const handleAddTemplateCard = useCallback(
    (template: MossBotStickyTemplate, at?: Point) => handleUpsertCard(buildTemplateStickyDraft(template, nextQuickSpot(at))),
    [handleUpsertCard, nextQuickSpot],
  )

  const appendDraft = useCallback((snippet: string) => {
    setActiveThreadId('th_main')
    setDraft((prev) => (prev.trim() ? `${prev.trim()}\n\n${snippet}` : snippet))
  }, [])

  const handleSendCardToBot = useCallback((card: MossBotStickyCard) => appendDraft(formatStickySnippet(card)), [appendDraft])

  const handleSendCanvasToBot = useCallback(
    (canvas: ProjectCanvas, instruction?: string) => appendDraft(formatCanvasSnippet(canvas, instruction)),
    [appendDraft],
  )

  const handleDistillFromMemory = useCallback(() => {
    setSkillsOpen(false)
    setMemoryOpen(false)
    setActiveThreadId('th_main')
    const ready = state ? state.runtime.ompFound && Boolean(state.runtime.providerId) && !state.runtime.error : false
    if (ready) {
      void call(Ipc.mossBotSend, { threadId: 'th_main', message: DISTILL_PROMPT }).catch((error: unknown) =>
        toast.push(error instanceof Error ? error.message : String(error), 'error'),
      )
    } else {
      appendDraft(DISTILL_PROMPT)
    }
  }, [appendDraft, state, toast])

  const handleOpenRef = useCallback(
    (ref: MossBotCardRef) => {
      if (ref.kind === 'sticky') {
        setSelectedCardId(ref.id)
        const card = state?.board.cards.find((item) => item.id === ref.id)
        if (card) {
          const dim = stickyDimensions(card)
          boardRef.current?.focusRect({ x: card.x, y: card.y, w: dim.w, h: dim.h })
        }
      } else if (ref.kind === 'worker') {
        setActiveThreadId(ref.id)
      } else {
        project.select(ref.id)
        boardRef.current?.reveal(ref.id)
      }
    },
    [boardRef, project, state?.board.cards],
  )

  const handleResolveApproval = useCallback(
    async (id: string, decision: 'approve' | 'reject') => {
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
    },
    [toast],
  )

  const extraFitBounds = useMemo<Rect[]>(
    () =>
      (state?.board.cards ?? []).map((card) => {
        const dim = stickyDimensions(card)
        return { x: card.x, y: card.y, w: dim.w, h: dim.h }
      }),
    [state?.board.cards],
  )

  const botCardActions = useCallback(
    (canvas: ProjectCanvas, hasPicture: boolean): BoardMenuEntry[] => {
      const entries: BoardMenuEntry[] = [
        { label: '发给 Bot', onSelect: () => handleSendCanvasToBot(canvas) },
        { label: '让 Bot 润色描述', onSelect: () => handleSendCanvasToBot(canvas, '请润色以下画布卡片的描述') },
        { label: '让 Bot 拆成区域', onSelect: () => handleSendCanvasToBot(canvas, '请把以下画布卡片拆解为空间构图区域') },
      ]
      if (hasPicture) {
        entries.push({
          label: '让 Bot 看图审片',
          onSelect: () => handleSendCanvasToBot(canvas, '请审视以下画布卡片的成图效果并给出改进建议'),
        })
      }
      return entries
    },
    [handleSendCanvasToBot],
  )

  const botBlankMenu = useCallback(
    (at: Point): BoardMenuEntry[] => {
      const charTemplate = state?.templates.find((tpl) => tpl.id === 'tpl-character')
      return [
        { label: '新建便利贴', onSelect: () => handleAddQuickCard('note', at) },
        { label: '新建清单', onSelect: () => handleAddQuickCard('checklist', at) },
        {
          label: '新建角色卡',
          onSelect: () => (charTemplate ? handleAddTemplateCard(charTemplate, at) : handleAddQuickCard('custom', at)),
        },
      ]
    },
    [handleAddQuickCard, handleAddTemplateCard, state?.templates],
  )

  const onInterceptCardSelect = useCallback(
    (canvasId: string): boolean => {
      if (!linkingFromId) return false
      handleToggleLink(linkingFromId, canvasId, '关联画面')
      setLinkingFromId(null)
      return true
    },
    [handleToggleLink, linkingFromId],
  )

  const onBoardBackgroundClick = useCallback(() => {
    setSelectedCardId(null)
    setLinkingFromId(null)
  }, [])

  if (!enabled) return null

  const activeMessages = state ? (state.messages[activeThreadId] ?? []) : []

  const chat = !state ? (
    <div data-moss-bot-chat className="flex h-full min-h-0 flex-1 items-center justify-center bg-panel p-4">
      {loadError ? (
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
      ) : (
        <LoadingRow label="正在打开 Moss Bot…" />
      )}
    </div>
  ) : (
    <MossBotChat
      runtime={state.runtime}
      permissionMode={state.permissionMode}
      selfEditEnabled={state.selfEditEnabled}
      enabledSkillCount={state.skills.filter((s) => s.enabled).length}
      threads={state.threads}
      activeThreadId={activeThreadId}
      messages={activeMessages}
      providers={providers as AiProviderInfo[]}
      languageProviderId={settings?.languageProviderId ?? null}
      mossBotProviderId={settings?.mossBotProviderId ?? null}
      draft={draft}
      attachments={attachments}
      pendingApprovals={approvals}
      resolvingApprovals={resolvingApprovals}
      onDraftChange={setDraft}
      onSelectThread={setActiveThreadId}
      onSend={sendMessage}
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
      onSetSelfEdit={handleSetSelfEdit}
      onOpenProviderDialog={() => setProviderDialogOpen(true)}
      onOpenMemory={() => setMemoryOpen(true)}
      onOpenSkills={() => setSkillsOpen(true)}
      onOpenSettings={(section) => void navigate(`/settings/${section}`)}
      onOpenRef={handleOpenRef}
      onResolveApproval={(id, decision) => void handleResolveApproval(id, decision)}
    />
  )

  const botOverlay = state ? (
    <BotBoardToolbar
      open={botMode}
      stickyCount={state.board.cards.length}
      stickiesVisible={stickiesVisible}
      onToggleStickies={() => {
        if (stickiesVisible) {
          setLinkingFromId(null)
          setSelectedCardId(null)
        }
        setStickiesVisible(!stickiesVisible)
      }}
      templates={state.templates}
      linkingFromId={linkingFromId}
      onCancelLink={() => setLinkingFromId(null)}
      onAddQuickCard={(kind) => handleAddQuickCard(kind)}
      onAddTemplateCard={(tpl) => handleAddTemplateCard(tpl)}
      onImportImage={() => void handleImportBoardImage()}
      onDeleteTemplate={handleDeleteTemplate}
      onManageTemplates={() => setTemplatesOpen(true)}
    />
  ) : null

  const botWorld = ({ zoom }: { zoom: number }): React.ReactNode =>
    state ? (
      <BotBoardWorld
        zoom={zoom}
        board={state.board}
        canvases={project.canvases}
        selectedCardId={selectedCardId}
        linkingFromId={linkingFromId}
        stickiesVisible={stickiesVisible}
        recentlyUpdatedIds={recentlyUpdatedIds}
        onSelectCard={setSelectedCardId}
        onStartOrToggleLink={handleStartOrToggleLink}
        onUpsertCard={handleUpsertCard}
        onDeleteCard={handleDeleteCard}
        onSendToBot={handleSendCardToBot}
        onSaveTemplate={handleSaveTemplate}
        onOpenStudioCanvas={(canvasId) => {
          project.select(canvasId)
          boardRef.current?.reveal(canvasId)
        }}
        onOpenWorker={(threadId) => setActiveThreadId(threadId)}
      />
    ) : null

  const dialogs = state ? (
    <>
      <MossBotMemorySheet
        open={memoryOpen}
        memory={state.memory}
        selfEditEnabled={state.selfEditEnabled}
        onToggleSelfEdit={(next) => void handleSetSelfEdit(next)}
        onClose={() => setMemoryOpen(false)}
        onDistillFromMemory={handleDistillFromMemory}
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
        onAddLesson={async (input) => {
          try {
            await call(Ipc.mossBotMemoryLessonAdd, input)
            toast.push('已添加经验沉淀', 'success')
          } catch (error) {
            toast.push(error instanceof Error ? error.message : String(error), 'error')
          }
        }}
        onUpdateLesson={async (input) => {
          try {
            await call(Ipc.mossBotMemoryLessonUpdate, input)
            toast.push('已更新经验沉淀', 'success')
          } catch (error) {
            toast.push(error instanceof Error ? error.message : String(error), 'error')
          }
        }}
        onDeleteLesson={async (id) => {
          try {
            await call(Ipc.mossBotMemoryLessonDelete, { id })
            toast.push('已移除经验沉淀', 'info')
          } catch (error) {
            toast.push(error instanceof Error ? error.message : String(error), 'error')
          }
        }}
      />

      <MossBotSkillSheet
        open={skillsOpen}
        skills={state.skills}
        selfEditEnabled={state.selfEditEnabled}
        onToggleSelfEdit={(next) => void handleSetSelfEdit(next)}
        onClose={() => setSkillsOpen(false)}
        onDistillFromMemory={handleDistillFromMemory}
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

      <MossBotTemplateSheet
        open={templatesOpen}
        templates={state.templates}
        onClose={() => setTemplatesOpen(false)}
        onUseTemplate={(tpl) => handleAddTemplateCard(tpl)}
        onSaveTemplate={handleSaveTemplateFromSheet}
        onDeleteTemplate={async (id) => handleDeleteTemplate(id)}
      />

      <ProviderDialog
        open={providerDialogOpen}
        providers={providers}
        onClose={() => setProviderDialogOpen(false)}
        onChanged={reloadState}
        onConnected={() => void reloadState()}
      />
    </>
  ) : null

  const statusDot: 'ok' | 'warn' | 'error' = !state
    ? 'warn'
    : !state.runtime.ompFound || !state.runtime.providerId
      ? 'warn'
      : state.runtime.error
        ? 'error'
        : 'ok'
  const permissionShortLabel = state ? PERMISSION_SHORT_LABEL[state.permissionMode] : ''

  return {
    chat,
    botOverlay,
    botWorld,
    botCardActions,
    botBlankMenu,
    onSendCanvasToBot: (canvas) => handleSendCanvasToBot(canvas),
    onInterceptCardSelect,
    extraFitBounds,
    onBoardBackgroundClick,
    statusDot,
    permissionShortLabel,
    isLinking: linkingFromId !== null,
    dialogs,
  }
}
