import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, type NavigateFunction } from 'react-router-dom'
import { Events, Ipc } from '@shared/channels'
import type { AiProviderInfo } from '@shared/ai'
import type {
  MossBotAgentMode,
  MossBotAttachment,
  MossBotBookmarkBuiltinId,
  MossBotBookmarkItem,
  MossBotCardRef,
  MossBotContextRef,
  MossBotEventEnvelope,
  MossBotManagementPanel,
  MossBotMemoryOverview,
  MossBotOmpInstallState,
  MossBotPermissionMode,
  MossBotProjectManifest,
  MossBotSessionStats,
  MossBotState,
  MossBotStickyCard,
  MossBotStickyKind,
  MossBotStickyTemplate,
  MossBotThinkingLevel,
  MossBotThread,
} from '@shared/mossBot'
import { DEFAULT_VISIBLE_BOOKMARK_BUILTINS } from '@shared/mossBot'
import type { GpuInventorySnapshot, ManagedHost, ModelBundle, ProjectCanvas, Settings } from '@shared/types'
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
import { MossBotBookmarkItemPanel, type BookmarkDraftInput } from './MossBotBookmarkItemPanel'
import { MossBotChat } from './MossBotChat'
import { MossBotConsolePanel } from './MossBotConsolePanel'
import { MossBotHostPanel } from './MossBotHostPanel'
import { MossBotLibraryPanel } from './MossBotLibraryPanel'
import { MossBotMemoryPanel } from './MossBotMemoryPanel'
import { MossBotModelPanel } from './MossBotModelPanel'
import { MossBotProjectPackModal } from './MossBotProjectPackModal'
import { MossBotSkillPanel } from './MossBotSkillPanel'
import { MossBotStickyInspector } from './MossBotStickyInspector'
import { MossBotTemplatePanel, type TemplateOverrideInput, type TemplateSaveInput } from './MossBotTemplatePanel'
import { MossBotTopBookmarks } from './MossBotTopBookmarks'
import { getBotManagementPanel } from './stickyMeta'
import type { StickyLiveSummary } from './StickyCard'
import {
  DISTILL_PROMPT,
  PERMISSION_SHORT_LABEL,
  applyBotEvent,
  buildBookmarkContextRef,
  buildCanvasContextRef,
  buildQuickStickyDraft,
  buildStickyContextRef,
  buildTemplateStickyDraft,
  cardToUpsertInput,
  diffStickyCardIds,
  findFreeStickySpot,
  projectBoardIdOf,
} from './mossBotWorkspaceHelpers'

export type LeftPanelMode =
  | { kind: 'closed' }
  | { kind: 'frame'; frameId: string; pinned: boolean }
  | { kind: 'sticky'; stickyId: string; pinned: boolean }
  | { kind: 'management'; panel: MossBotManagementPanel; cardId: string | null; pinned: boolean; editTemplateId?: string | null }
  | { kind: 'host'; pinned: boolean }
  | { kind: 'model'; pinned: boolean }
  | { kind: 'bookmark'; bookmarkId: string; pinned: boolean }
  | { kind: 'bookmark-create'; pinned: boolean }

export interface MossBotGlobalStatusOptions {
  remoteEnabled: boolean
  gpuInventory: GpuInventorySnapshot | null
  hosts: readonly ManagedHost[]
  activeHostId: string
  workerLoraCount: number | null
  activeBundle: ModelBundle | null
  bundles: readonly ModelBundle[]
  isWorker: boolean
  loraCount: number
  onSelectHost: (hostId: string) => void
  onTestHost: (hostId: string) => Promise<void>
  onSelectBundle: (bundleId: string) => void
}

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
  leftMode: LeftPanelMode
  onLeftModeChange: (next: LeftPanelMode | ((prev: LeftPanelMode) => LeftPanelMode)) => void
  onCreateCanvasFromSticky: (card: MossBotStickyCard) => void
  onApplyStickyToCanvas?: (card: MossBotStickyCard) => void
  onApplyRegionsFromSticky?: (card: MossBotStickyCard) => void
  onPickGalleryFromSticky?: (card: MossBotStickyCard) => void
  onCreateStyleFromSticky: (card: MossBotStickyCard) => void
  onCreateUpscaleFromSticky: (card: MossBotStickyCard) => void
  onOpenGbc: () => void
  globalStatus?: MossBotGlobalStatusOptions
  project: {
    loaded: boolean
    projectId: string | null
    projectName: string
    canvases: readonly ProjectCanvas[]
    select: (id: string) => void
    createProject?: (name: string) => Promise<string | null>
    openProject?: (id: string) => Promise<unknown>
  }
}

export interface MossBotWorkspaceBinding {
  chat: React.JSX.Element
  leftContent: React.ReactNode
  leftTitle: string
  botOverlay: React.ReactNode
  botWorld: (ctx: { zoom: number }) => React.ReactNode
  botCardActions: (canvas: ProjectCanvas, hasPicture: boolean) => BoardMenuEntry[]
  botBlankMenu: (at: Point) => BoardMenuEntry[]
  onSendCanvasToBot: (canvas: ProjectCanvas) => void
  onInterceptCardSelect: (canvasId: string) => boolean
  extraFitBounds: readonly Rect[]
  onBoardBackgroundClick: () => void
  openNewProjectModal: () => void
  statusDot: 'ok' | 'warn' | 'error'
  permissionShortLabel: string
  isLinking: boolean
  dialogs: React.ReactNode
}

export function useMossBotWorkspace(options: UseMossBotWorkspaceOptions): MossBotWorkspaceBinding | null {
  const {
    enabled,
    botMode,
    shown,
    chatVisible = botMode,
    settings,
    saveSettings,
    navigate,
    boardRef,
    leftMode,
    onLeftModeChange,
    onCreateCanvasFromSticky,
    onApplyStickyToCanvas,
    onApplyRegionsFromSticky,
    onPickGalleryFromSticky,
    onCreateStyleFromSticky,
    onCreateUpscaleFromSticky,
    onOpenGbc,
    globalStatus,
    project,
  } = options
  const toast = useToast()
  const location = useLocation()
  const { providers } = useProviders()
  const requestedThreadId = useMemo(() => new URLSearchParams(location.search).get('threadId'), [location.search])

  const [state, setState] = useState<MossBotState | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [agentModeChanging, setAgentModeChanging] = useState(false)
  const [activeThreadId, setActiveThreadId] = useState('th_main')
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null)
  const [linkingFromId, setLinkingFromId] = useState<string | null>(null)
  const [draftsByThread, setDraftsByThread] = useState<Record<string, string>>({})
  const [attachmentsByThread, setAttachmentsByThread] = useState<Record<string, MossBotAttachment[]>>({})
  const [contextRefsByThread, setContextRefsByThread] = useState<Record<string, MossBotContextRef[]>>({})
  const [pendingImportsByThread, setPendingImportsByThread] = useState<Record<string, number>>({})
  const [providerDialogOpen, setProviderDialogOpen] = useState(false)
  const [newProjectModalOpen, setNewProjectModalOpen] = useState(false)
  const lastProjectThreadIdRef = useRef<string | null>(null)
  const activatedQueryThreadRef = useRef<string | null>(null)
  const [approvals, setApprovals] = useState<PendingApproval[]>([])
  const [ompInstall, setOmpInstall] = useState<MossBotOmpInstallState | null>(null)
  const autoInstallAttemptedRef = useRef(false)
  const ompInstallInFlightRef = useRef(false)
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
  const resetGenRef = useRef(0)
  const workerOriginThreadRef = useRef<string>('th_main')
  const approvalEventVerRef = useRef(0)
  const boardSyncTokenRef = useRef(0)
  const boardSelectInFlightRef = useRef(false)
  const expectedBoardIdRef = useRef<string | null>(null)
  const activeBoardIdRef = useRef<string | undefined>(undefined)
  activeBoardIdRef.current = state?.activeBoardId
  const activeProjectIdRef = useRef<string | null>(null)
  activeProjectIdRef.current = project.projectId
  const memoryRefreshSeqRef = useRef(0)
  const projectGenRef = useRef(0)

  const refreshMemoryForActiveProject = useCallback(() => {
    const seq = ++memoryRefreshSeqRef.current
    const gen = projectGenRef.current
    const pid = activeProjectIdRef.current ?? undefined
    void call<MossBotMemoryOverview>(Ipc.mossBotMemoryProjectGet, pid ? { projectId: pid } : {})
      .then((memory) => {
        if (seq !== memoryRefreshSeqRef.current || gen !== projectGenRef.current || !memory) return
        if ((pid ?? null) !== (activeProjectIdRef.current ?? null)) return
        if (pid && memory.activeProjectId !== pid) return
        setState((prev) => (prev ? { ...prev, memory } : prev))
      })
      .catch(() => undefined)
  }, [])

  // Invalidate any in-flight memory fetch whenever the active Studio project transitions.
  useEffect(() => {
    projectGenRef.current += 1
    memoryRefreshSeqRef.current += 1
    if (enabled && project.loaded) {
      refreshMemoryForActiveProject()
    }
  }, [enabled, project.loaded, project.projectId, refreshMemoryForActiveProject])
  const draft = draftsByThread[activeThreadId] ?? ''
  const attachments = useMemo(() => attachmentsByThread[activeThreadId] ?? [], [attachmentsByThread, activeThreadId])
  const contextRefs = useMemo(() => contextRefsByThread[activeThreadId] ?? [], [contextRefsByThread, activeThreadId])
  const pendingImports = (pendingImportsByThread[activeThreadId] ?? 0) > 0
  const setDraft = useCallback(
    (next: string | ((prev: string) => string), targetThreadId?: string) => {
      const tid = targetThreadId ?? activeThreadId
      setDraftsByThread((prev) => {
        const current = prev[tid] ?? ''
        const value = typeof next === 'function' ? next(current) : next
        if (value === current) return prev
        return { ...prev, [tid]: value }
      })
    },
    [activeThreadId],
  )
  const setAttachments = useCallback(
    (next: MossBotAttachment[] | ((prev: MossBotAttachment[]) => MossBotAttachment[]), targetThreadId?: string) => {
      const tid = targetThreadId ?? activeThreadId
      setAttachmentsByThread((prev) => {
        const current = prev[tid] ?? []
        const value = typeof next === 'function' ? next(current) : next
        return { ...prev, [tid]: value }
      })
    },
    [activeThreadId],
  )
  const setContextRefs = useCallback(
    (next: MossBotContextRef[] | ((prev: MossBotContextRef[]) => MossBotContextRef[]), targetThreadId?: string) => {
      const tid = targetThreadId ?? activeThreadId
      setContextRefsByThread((prev) => {
        const current = prev[tid] ?? []
        const value = typeof next === 'function' ? next(current) : next
        return { ...prev, [tid]: value }
      })
    },
    [activeThreadId],
  )
  const addContextRef = useCallback(
    (ref: MossBotContextRef, instruction?: string) => {
      setActiveThreadId('th_main')
      setContextRefs((prev) => {
        const exists = prev.findIndex((item) => item.kind === ref.kind && item.targetId === ref.targetId)
        if (exists >= 0) return prev.map((item, i) => (i === exists ? ref : item))
        return prev.length >= 12 ? [...prev.slice(1), ref] : [...prev, ref]
      }, 'th_main')
      if (instruction?.trim()) {
        setDraft((prev) => (prev.trim() ? `${prev.trim()}\n${instruction.trim()}` : instruction.trim()), 'th_main')
      }
    },
    [setContextRefs, setDraft],
  )

  // Claim `'moss-bot'` inline approval scope ONLY when the chat dock is actually visible and ready.
  useInlineApprovalDock(enabled && shown && chatVisible && state !== null && !loadError && approvals.length > 0, 'moss-bot')

  const reloadState = useCallback(async () => {
    const token = ++reloadTokenRef.current
    try {
      const fresh = await call<MossBotState>(Ipc.mossBotState)
      if (token !== reloadTokenRef.current) return
      const currentMeta = streamMetaRef.current
      if (currentMeta.streamId && fresh.streamId === currentMeta.streamId && fresh.seq < currentMeta.seq) return
      streamMetaRef.current = { streamId: fresh.streamId, seq: fresh.seq }
      setLoadError(null)
      setState(fresh)
      setActiveThreadId((current) => {
        if (current === 'th_maintenance' && !fresh.selfEditEnabled) return 'th_main'
        if (fresh.threads.some((t) => t.id === current)) return current
        return !fresh.selfEditEnabled && fresh.activeThreadId === 'th_maintenance' ? 'th_main' : fresh.activeThreadId
      })
    } catch (error) {
      if (token !== reloadTokenRef.current) return
      const message = error instanceof Error ? error.message : String(error)
      setLoadError(message)
      toast.push(message, 'error')
    }
  }, [toast])

  // Immediately leave maintenance thread whenever `selfEditEnabled` turns false from any event or snapshot.
  const selfEditActive = state?.selfEditEnabled ?? false
  useEffect(() => {
    if (state && !selfEditActive && activeThreadId === 'th_maintenance') {
      setActiveThreadId('th_main')
    }
  }, [activeThreadId, selfEditActive, state])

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

  useEffect(() => {
    if (location.pathname !== '/moss-bot' || !requestedThreadId) {
      activatedQueryThreadRef.current = null
      return
    }
    if (!enabled || !shown || !state || activatedQueryThreadRef.current === requestedThreadId) return

    const thread = state.threads.find((item) => item.id === requestedThreadId && item.role === 'concierge')
    activatedQueryThreadRef.current = requestedThreadId
    if (!thread) {
      toast.push('找不到这个对话', 'error')
      return
    }

    setActiveThreadId(thread.id)
    void call<MossBotThread>(Ipc.mossBotThreadActivate, { threadId: thread.id })
      .then((activeThread) => setActiveThreadId(activeThread.id))
      .catch((error: unknown) => {
        activatedQueryThreadRef.current = null
        setActiveThreadId(state.activeThreadId)
        toast.push(error instanceof Error ? error.message : String(error), 'error')
      })
  }, [enabled, location.pathname, requestedThreadId, shown, state, toast])

  // Clear stale linking mode when leaving Bot mode.
  useEffect(() => {
    if (!botMode) {
      setLinkingFromId(null)
      setSelectedCardId(null)
    }
  }, [botMode])

  const hasState = state !== null
  const currentActiveBoardId = state?.activeBoardId

  // Sync the active Bot project manifest, durable `thp-*` thread, and active sticky-note board to the Studio project.
  useEffect(() => {
    if (!enabled || !botMode || !project.loaded || !project.projectId || !hasState) {
      expectedBoardIdRef.current = null
      boardSyncTokenRef.current += 1
      lastProjectThreadIdRef.current = null
      return
    }
    const projectId = project.projectId
    const fallbackBoardId = projectBoardIdOf(projectId)
    expectedBoardIdRef.current = fallbackBoardId
    const syncToken = ++boardSyncTokenRef.current
    boardSelectInFlightRef.current = true
    void call<{ manifest: MossBotProjectManifest; thread: MossBotThread }>(Ipc.mossBotProjectGet, {
      projectId,
      title: project.projectName || '项目便利贴',
    })
      .then(async (projRes) => {
        if (syncToken !== boardSyncTokenRef.current) return
        const targetBoardId = projRes.manifest.activeBoardId || fallbackBoardId
        expectedBoardIdRef.current = targetBoardId
        lastProjectThreadIdRef.current = projRes.thread.id
        setState((prev) => {
          if (!prev) return prev
          const exists = prev.threads.some((t) => t.id === projRes.thread.id)
          const threads = exists
            ? prev.threads.map((t) => (t.id === projRes.thread.id ? projRes.thread : t))
            : [...prev.threads, projRes.thread]
          return {
            ...prev,
            projectManifest: projRes.manifest,
            threads,
            messages: prev.messages[projRes.thread.id] ? prev.messages : { ...prev.messages, [projRes.thread.id]: [] },
          }
        })
        setActiveThreadId((curr) => (curr === 'th_maintenance' ? curr : projRes.thread.id))
        if (currentActiveBoardId === targetBoardId && !boardSelectInFlightRef.current) return
        const boardRes = await call<{ activeBoardId: string; boards: MossBotState['boards']; board: MossBotState['board'] }>(
          Ipc.mossBotBoardSelect,
          {
            boardId: targetBoardId,
            title: projRes.manifest.boards.find((b) => b.id === targetBoardId)?.title ?? (project.projectName || '项目便利贴'),
          },
        )
        if (syncToken !== boardSyncTokenRef.current) return
        boardSelectInFlightRef.current = false
        setSelectedCardId(null)
        setLinkingFromId(null)
        setState((prev) => {
          if (!prev) return prev
          if (prev.activeBoardId === boardRes.board.id && prev.board.revision > boardRes.board.revision) {
            return { ...prev, boards: boardRes.boards }
          }
          return { ...prev, activeBoardId: boardRes.activeBoardId, boards: boardRes.boards, board: boardRes.board }
        })
      })
      .catch((error: unknown) => {
        if (syncToken !== boardSyncTokenRef.current) return
        boardSelectInFlightRef.current = false
        toast.push(error instanceof Error ? error.message : String(error), 'error')
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, botMode, project.loaded, project.projectId, project.projectName, hasState, toast])

  // Subscribe to monotonic Moss Bot event stream with subscription-scoped single-flight gap recovery.
  useEffect(() => {
    if (!enabled) return
    let alive = true
    let replayInFlight = false
    let needsReplay = false
    const toastedErrorKeys = new Set<string>()
    const toastEnvelopeError = (ev: MossBotEventEnvelope): void => {
      if (ev.payload.kind !== 'error') return
      const key = `${ev.streamId}:${ev.seq}`
      if (toastedErrorKeys.has(key)) return
      toastedErrorKeys.add(key)
      if (toastedErrorKeys.size > 200) {
        const first = toastedErrorKeys.values().next().value
        if (first) toastedErrorKeys.delete(first)
      }
      toast.push(ev.payload.message, 'error')
    }
    const runReplay = (): void => {
      if (!alive || replayInFlight) return
      const fromSeq = streamMetaRef.current.seq
      const expectedStream = streamMetaRef.current.streamId
      if (!expectedStream) {
        void reloadState()
        return
      }
      replayInFlight = true
      void call<{ streamId: string; seq: number; events: MossBotEventEnvelope[]; resyncRequired: boolean }>(Ipc.mossBotEventsSince, {
        seq: fromSeq,
      })
        .then((res) => {
          if (!alive) return
          if (res.resyncRequired || res.streamId !== expectedStream) {
            needsReplay = false
            void reloadState()
            return
          }
          const freshErrors = res.events.filter((ev) => ev.seq > streamMetaRef.current.seq && ev.payload.kind === 'error')
          const shouldRefreshMemory = res.events.some(
            (ev) =>
              ev.seq > streamMetaRef.current.seq &&
              ev.payload.kind === 'memory-invalidated' &&
              (ev.payload.scope === 'global' || !ev.payload.projectId || ev.payload.projectId === activeProjectIdRef.current),
          )
          setState((prev) => {
            if (!prev || prev.streamId !== res.streamId) return prev
            let next = prev
            for (const ev of res.events) {
              if (ev.seq > next.seq) next = applyBotEvent(next, ev, expectedBoardIdRef.current)
            }
            streamMetaRef.current = { streamId: next.streamId, seq: next.seq }
            return next
          })
          for (const ev of freshErrors) toastEnvelopeError(ev)
          if (shouldRefreshMemory) refreshMemoryForActiveProject()
        })
        .catch(() => {
          needsReplay = false
          if (alive) void reloadState()
        })
        .finally(() => {
          replayInFlight = false
          if (alive && needsReplay) {
            needsReplay = false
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
      if (envelope.seq > meta.seq + 1 || replayInFlight) {
        needsReplay = true
        runReplay()
        return
      }
      streamMetaRef.current = { streamId: envelope.streamId, seq: envelope.seq }
      if (envelope.payload.kind === 'omp-install-progress') setOmpInstall(envelope.payload.state)
      if (
        envelope.payload.kind === 'memory-invalidated' &&
        (envelope.payload.scope === 'global' || !envelope.payload.projectId || envelope.payload.projectId === activeProjectIdRef.current)
      ) {
        refreshMemoryForActiveProject()
      }
      toastEnvelopeError(envelope)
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
      needsReplay = false
      off()
    }
  }, [enabled, pulseCards, refreshMemoryForActiveProject, reloadState, toast])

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
    async ({
      message,
      steer,
      keepComposer,
      attachments: explicitAttachments,
      contextRefs: explicitContextRefs,
    }: {
      message: string
      steer: boolean
      keepComposer?: boolean
      attachments?: string[]
      contextRefs?: MossBotContextRef[]
    }): Promise<void> => {
      const tid = activeThreadId
      const prevDraft = draftsByThread[tid] ?? ''
      const prevAttachments = attachmentsByThread[tid] ?? []
      const prevContextRefs = contextRefsByThread[tid] ?? []
      const attachmentPaths = explicitAttachments ?? (keepComposer ? [] : prevAttachments.map((item) => item.path))
      const refsToSend = explicitContextRefs ?? (keepComposer ? [] : prevContextRefs)
      if (!keepComposer) {
        setDraft('', tid)
        setAttachments([], tid)
        setContextRefs([], tid)
      }
      try {
        await call(Ipc.mossBotSend, {
          threadId: tid,
          message,
          ...(attachmentPaths.length ? { attachments: attachmentPaths } : {}),
          ...(refsToSend.length ? { contextRefs: refsToSend } : {}),
          ...(steer ? { steer: true } : {}),
        })
      } catch (error) {
        if (!keepComposer) {
          setDraft((current) => (current.trim() ? current : prevDraft), tid)
          setAttachments((current) => (current.length ? current : prevAttachments), tid)
          setContextRefs((current) => (current.length ? current : prevContextRefs), tid)
        }
        toast.push(error instanceof Error ? error.message : String(error), 'error')
      }
    },
    [activeThreadId, attachmentsByThread, contextRefsByThread, draftsByThread, setAttachments, setContextRefs, setDraft, toast],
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
      resetGenRef.current += 1
      const fresh = await call<MossBotState>(Ipc.mossBotReset)
      reloadTokenRef.current += 1
      streamMetaRef.current = { streamId: fresh.streamId, seq: fresh.seq }
      setState(fresh)
      setActiveThreadId(fresh.activeThreadId)
      setDraftsByThread({})
      setAttachmentsByThread({})
      setContextRefsByThread({})
      setPendingImportsByThread({})
      toast.push('已清空 Moss Bot 对话', 'success')
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error')
    }
  }, [toast])

  const handleSelectAgentMode = useCallback(
    async (mode: MossBotAgentMode) => {
      if (!state || mode === state.agentMode || agentModeChanging) return
      setAgentModeChanging(true)
      try {
        await call(Ipc.mossBotAgentModeSet, { mode })
        setState((current) => (current ? { ...current, agentMode: mode } : current))
        if (mode === 'chat') setContextRefsByThread({})
      } catch (error) {
        toast.push(error instanceof Error ? error.message : String(error), 'error')
      } finally {
        setAgentModeChanging(false)
      }
    },
    [agentModeChanging, state, toast],
  )

  const handlePickChatImage = useCallback(async () => {
    const tid = activeThreadId
    const startGen = resetGenRef.current
    const paths = await call<string[]>(Ipc.pickImages, { title: '选择参考图' }).catch(() => [])
    if (!paths.length || resetGenRef.current !== startGen) return
    setPendingImportsByThread((prev) => ({ ...prev, [tid]: (prev[tid] ?? 0) + 1 }))
    try {
      for (const filePath of paths.slice(0, 4)) {
        if (resetGenRef.current !== startGen) return
        try {
          const imported = await call<{ path: string; name: string }>(Ipc.mossBotImportImage, { path: filePath })
          if (resetGenRef.current !== startGen) return
          setAttachments((prev) => (prev.some((a) => a.path === imported.path) ? prev : [...prev, imported]), tid)
        } catch (error) {
          toast.push(error instanceof Error ? error.message : String(error), 'error')
        }
      }
    } finally {
      if (resetGenRef.current === startGen) {
        setPendingImportsByThread((prev) => {
          const next = Math.max(0, (prev[tid] ?? 1) - 1)
          return { ...prev, [tid]: next }
        })
      }
    }
  }, [activeThreadId, setAttachments, toast])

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
    (card: Partial<MossBotStickyCard>, opts?: { selectCreated?: boolean }) => {
      const targetBoardId = resolveMutationBoardId()
      if (targetBoardId === null && expectedBoardIdRef.current) return
      void call<{ card?: MossBotStickyCard }>(Ipc.mossBotCardUpsert, { card, ...(targetBoardId ? { boardId: targetBoardId } : {}) })
        .then((res) => {
          if (!opts?.selectCreated || !res?.card) return
          const created = res.card
          setSelectedCardId(created.id)
          const panel = getBotManagementPanel(created.templateId)
          if (panel) {
            onLeftModeChange((prev) => ({
              kind: 'management',
              panel,
              cardId: created.id,
              pinned: prev.kind === 'closed' ? false : prev.pinned,
            }))
          } else {
            onLeftModeChange((prev) => ({
              kind: 'sticky',
              stickyId: created.id,
              pinned: prev.kind === 'closed' ? false : prev.pinned,
            }))
          }
        })
        .catch((error: unknown) => toast.push(error instanceof Error ? error.message : String(error), 'error'))
    },
    [onLeftModeChange, resolveMutationBoardId, toast],
  )

  const handleDeleteCard = useCallback(
    (cardId: string) => {
      const originBoardId = resolveMutationBoardId()
      if (originBoardId === null && expectedBoardIdRef.current) return
      const deleted = state?.board.cards.find((item) => item.id === cardId)
      const deletedLinks = state?.board.links.filter((link) => link.fromId === cardId || link.toId === cardId) ?? []
      void call(Ipc.mossBotCardDelete, { cardId, ...(originBoardId ? { boardId: originBoardId } : {}) })
        .then(() => {
          setSelectedCardId((current) => (current === cardId ? null : current))
          setLinkingFromId((current) => (current === cardId ? null : current))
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
    [resolveMutationBoardId, state?.board.cards, state?.board.links, toast],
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

  const openManagementPanel = useCallback(
    (panel: MossBotManagementPanel, cardId?: string | null, editTemplateId?: string | null) => {
      const matched =
        cardId !== undefined ? cardId : (state?.board.cards.find((c) => getBotManagementPanel(c.templateId) === panel)?.id ?? null)
      setSelectedCardId(matched)
      onLeftModeChange((prev) => ({
        kind: 'management',
        panel,
        cardId: matched,
        pinned: prev.kind === 'closed' ? false : prev.pinned,
        editTemplateId: editTemplateId ?? null,
      }))
    },
    [onLeftModeChange, state?.board.cards],
  )

  const toggleManagementPanel = useCallback(
    (panel: MossBotManagementPanel) => {
      if (leftMode.kind === 'management' && leftMode.panel === panel && !leftMode.editTemplateId) {
        setSelectedCardId(null)
        onLeftModeChange({ kind: 'closed' })
        return
      }
      openManagementPanel(panel)
    },
    [leftMode, onLeftModeChange, openManagementPanel],
  )

  const toggleBuiltinBookmark = useCallback(
    (id: MossBotBookmarkBuiltinId) => {
      if (id === 'host') {
        if (leftMode.kind === 'host') {
          onLeftModeChange({ kind: 'closed' })
          return
        }
        setSelectedCardId(null)
        onLeftModeChange((prev) => ({ kind: 'host', pinned: prev.kind === 'closed' ? false : prev.pinned }))
        return
      }
      if (id === 'model') {
        if (leftMode.kind === 'model') {
          onLeftModeChange({ kind: 'closed' })
          return
        }
        setSelectedCardId(null)
        onLeftModeChange((prev) => ({ kind: 'model', pinned: prev.kind === 'closed' ? false : prev.pinned }))
        return
      }
      toggleManagementPanel(id)
    },
    [leftMode.kind, onLeftModeChange, toggleManagementPanel],
  )

  const handleSetBuiltinVisible = useCallback(
    (id: MossBotBookmarkBuiltinId, visible: boolean) => {
      const current = state?.bookmarks?.visibleBuiltins ?? [...DEFAULT_VISIBLE_BOOKMARK_BUILTINS]
      const next = visible ? (current.includes(id) ? current : [...current, id]) : current.filter((item) => item !== id)
      void call(Ipc.mossBotBookmarksSetBuiltins, { visibleBuiltins: next }).catch((error: unknown) =>
        toast.push(error instanceof Error ? error.message : String(error), 'error'),
      )
    },
    [state?.bookmarks?.visibleBuiltins, toast],
  )

  const toggleBookmarkItem = useCallback(
    (bookmarkId: string) => {
      if (leftMode.kind === 'bookmark' && leftMode.bookmarkId === bookmarkId) {
        onLeftModeChange({ kind: 'closed' })
        return
      }
      setSelectedCardId(null)
      onLeftModeChange((prev) => ({ kind: 'bookmark', bookmarkId, pinned: prev.kind === 'closed' ? false : prev.pinned }))
    },
    [leftMode, onLeftModeChange],
  )

  const handleSaveBookmark = useCallback(
    async (input: BookmarkDraftInput) => {
      try {
        const res = await call<{ item: MossBotBookmarkItem }>(Ipc.mossBotBookmarkUpsert, input)
        toast.push(input.id ? `已更新书签「${res.item.title}」` : `已添加到顶端书签「${res.item.title}」`, 'success')
        onLeftModeChange((prev) => ({ kind: 'bookmark', bookmarkId: res.item.id, pinned: prev.kind === 'closed' ? false : prev.pinned }))
      } catch (error) {
        toast.push(error instanceof Error ? error.message : String(error), 'error')
      }
    },
    [onLeftModeChange, toast],
  )

  const handleRemoveBookmark = useCallback(
    async (id: string) => {
      try {
        await call(Ipc.mossBotBookmarkRemove, { id })
        if (leftMode.kind === 'bookmark' && leftMode.bookmarkId === id) onLeftModeChange({ kind: 'closed' })
        toast.push('已移除顶端书签', 'info')
      } catch (error) {
        toast.push(error instanceof Error ? error.message : String(error), 'error')
      }
    },
    [leftMode, onLeftModeChange, toast],
  )

  const handleTogglePinStickyBookmark = useCallback(
    (card: MossBotStickyCard) => {
      const boardId = state?.activeBoardId
      if (!boardId) return
      const existing = state?.bookmarks?.items.find(
        (item) => item.kind === 'pinned-sticky' && item.boardId === boardId && item.stickyId === card.id,
      )
      if (existing) {
        void handleRemoveBookmark(existing.id)
        return
      }
      void call<{ item: MossBotBookmarkItem }>(Ipc.mossBotBookmarkUpsert, {
        kind: 'pinned-sticky',
        title: (card.title.trim() || '便利贴').slice(0, 24),
        detail: (card.summary || card.body || '').slice(0, 1000),
        tone: card.tone,
        stickyId: card.id,
        boardId,
      })
        .then(() => toast.push(`已钉到顶端书签「${card.title}」`, 'success'))
        .catch((error: unknown) => toast.push(error instanceof Error ? error.message : String(error), 'error'))
    },
    [handleRemoveBookmark, state?.activeBoardId, state?.bookmarks?.items, toast],
  )

  const handleSelectStickyCard = useCallback(
    (cardId: string | null) => {
      setSelectedCardId(cardId)
      if (!cardId) return
      const card = state?.board.cards.find((c) => c.id === cardId)
      const panel = getBotManagementPanel(card?.templateId)
      if (panel) {
        openManagementPanel(panel, cardId)
        return
      }
      onLeftModeChange((prev) => ({
        kind: 'sticky',
        stickyId: cardId,
        pinned: prev.kind === 'closed' ? false : prev.pinned,
      }))
    },
    [onLeftModeChange, openManagementPanel, state?.board.cards],
  )

  const handleSaveTemplateFromSheet = useCallback(
    async (input: TemplateSaveInput) => {
      try {
        await call(Ipc.mossBotTemplateSave, input)
        toast.push(input.id ? `已更新种类「${input.name}」` : `已新建种类「${input.name}」`, 'success')
      } catch (error) {
        toast.push(error instanceof Error ? error.message : String(error), 'error')
      }
    },
    [toast],
  )

  const handleSaveTemplateOverride = useCallback(
    async (input: TemplateOverrideInput) => {
      try {
        await call(Ipc.mossBotTemplateOverrideSave, input)
      } catch (error) {
        toast.push(error instanceof Error ? error.message : String(error), 'error')
      }
    },
    [toast],
  )

  const handleResetTemplateOverride = useCallback(
    async (id: string) => {
      try {
        await call(Ipc.mossBotTemplateOverrideReset, { id })
        toast.push('已恢复默认设置', 'info')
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
        setActiveThreadId(nextEnabled ? 'th_maintenance' : 'th_main')
        toast.push(nextEnabled ? '已进入维护模式（独立进程）' : '已退出维护模式', 'info')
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
    (kind: MossBotStickyKind, at?: Point) => handleUpsertCard(buildQuickStickyDraft(kind, nextQuickSpot(at)), { selectCreated: true }),
    [handleUpsertCard, nextQuickSpot],
  )

  const handleAddTemplateCard = useCallback(
    (template: MossBotStickyTemplate, at?: Point) =>
      handleUpsertCard(buildTemplateStickyDraft(template, nextQuickSpot(at)), { selectCreated: true }),
    [handleUpsertCard, nextQuickSpot],
  )

  const appendDraft = useCallback(
    (snippet: string) => {
      setActiveThreadId('th_main')
      setDraft((prev) => (prev.trim() ? `${prev.trim()}\n\n${snippet}` : snippet), 'th_main')
    },
    [setDraft],
  )

  const handleSendCardToBot = useCallback(
    (card: MossBotStickyCard, instruction?: string) => addContextRef(buildStickyContextRef(card), instruction),
    [addContextRef],
  )

  const handleSendCanvasToBot = useCallback(
    (canvas: ProjectCanvas, instruction?: string) => addContextRef(buildCanvasContextRef(canvas), instruction),
    [addContextRef],
  )

  const handleFocusContextRef = useCallback(
    (ref: MossBotContextRef) => {
      if (ref.kind === 'sticky') {
        handleSelectStickyCard(ref.targetId)
        const card = state?.board.cards.find((item) => item.id === ref.targetId)
        if (card) {
          const dim = stickyDimensions(card)
          boardRef.current?.focusRect({ x: card.x, y: card.y, w: dim.w, h: dim.h })
        }
      } else if (ref.kind === 'canvas') {
        project.select(ref.targetId)
        boardRef.current?.reveal(ref.targetId)
      } else {
        onLeftModeChange((prev) => ({
          kind: 'bookmark',
          bookmarkId: ref.targetId,
          pinned: prev.kind === 'closed' ? false : prev.pinned,
        }))
      }
    },
    [boardRef, handleSelectStickyCard, onLeftModeChange, project, state?.board.cards],
  )

  const handleDistillFromMemory = useCallback(() => {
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
        handleSelectStickyCard(ref.id)
        const card = state?.board.cards.find((item) => item.id === ref.id)
        if (card) {
          const dim = stickyDimensions(card)
          boardRef.current?.focusRect({ x: card.x, y: card.y, w: dim.w, h: dim.h })
        }
      } else if (ref.kind === 'worker') {
        const currentRole = state?.threads.find((t) => t.id === activeThreadId)?.role
        if (currentRole && currentRole !== 'worker') workerOriginThreadRef.current = activeThreadId
        setActiveThreadId(ref.id)
      } else {
        project.select(ref.id)
        boardRef.current?.reveal(ref.id)
      }
    },
    [activeThreadId, boardRef, handleSelectStickyCard, project, state?.board.cards, state?.threads],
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
      const genTemplate = state?.templates.find((tpl) => tpl.id === 'tpl-studio-gen')
      return [
        { label: '新建便利贴', onSelect: () => handleAddQuickCard('note', at) },
        { label: '新建清单', onSelect: () => handleAddQuickCard('checklist', at) },
        {
          label: '新建画面配方',
          onSelect: () => (genTemplate ? handleAddTemplateCard(genTemplate, at) : handleAddQuickCard('prompt', at)),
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

  const liveSummaries = useMemo<Partial<Record<MossBotManagementPanel, StickyLiveSummary>>>(() => {
    if (!state) return {}
    const lessons = state.memory.lessons ?? []
    const hasProfile = Boolean(state.memory.profile.trim())
    const profileSnippet = state.memory.profile.trim().split(/\r?\n/)[0]?.slice(0, 60)
    const enabledSkills = state.skills.filter((s) => s.enabled).length
    const draftSkills = state.skills.filter((s) => !s.builtin && s.source === 'distilled' && !s.enabled).length
    const studioCount = state.templates.filter((t) => t.builtin && t.category !== 'bot').length
    const botCount = state.templates.filter((t) => t.builtin && t.category === 'bot').length
    const customCount = state.templates.filter((t) => !t.builtin).length
    const hiddenCount = state.templates.filter((t) => t.hidden).length
    const permLabel = PERMISSION_SHORT_LABEL[state.permissionMode]
    return {
      memory: {
        headline: `资料 ${hasProfile ? '已填' : '空'} · 主题 ${state.memory.topics.length} · 经验 ${lessons.length}`,
        lines: [profileSnippet || '点击在左侧搜索、编辑与管理全局记忆'],
        status: '全局',
      },
      skills: {
        headline: `已启用 ${enabledSkills} / ${state.skills.length} 项技能`,
        lines: [draftSkills ? `${draftSkills} 个记忆提炼草稿待审阅启用` : '点击在左侧启停与管理技能规范'],
        ...(draftSkills ? { status: `${draftSkills} 草稿` } : {}),
      },
      templates: {
        headline: `${studioCount} 功能 · ${botCount} Bot页 · ${customCount} 自定义`,
        lines: [hiddenCount ? `工具栏已隐藏 ${hiddenCount} 项` : '点击管理显隐、编辑内置或新建自定义种类'],
        status: '目录',
      },
      console: {
        headline: state.runtime.providerName ?? '未连接模型',
        lines: [
          `许可：${permLabel} · 编辑模式：${state.selfEditEnabled ? '已开启' : '关闭'}`,
          `${state.runtime.activeToolCount} 项能力已接入`,
        ],
        status: state.selfEditEnabled ? '编辑中' : permLabel,
      },
    }
  }, [state])

  const handleSelectThinkingLevel = useCallback(
    async (level: MossBotThinkingLevel) => {
      try {
        await call(Ipc.mossBotThinkingSet, { level })
      } catch (error) {
        toast.push(error instanceof Error ? error.message : String(error), 'error')
      }
    },
    [toast],
  )

  const handleInstallOmp = useCallback(() => {
    if (ompInstallInFlightRef.current) return
    ompInstallInFlightRef.current = true
    setOmpInstall({ phase: 'downloading', bytes: 0, totalBytes: 0, percent: 0 })
    void call<MossBotOmpInstallState>(Ipc.mossBotOmpInstall)
      .then((res) => {
        setOmpInstall(res)
        if (res.phase === 'done') void reloadState()
      })
      .catch((error: unknown) => {
        setOmpInstall({
          phase: 'error',
          bytes: 0,
          totalBytes: 0,
          percent: 0,
          error: error instanceof Error ? error.message : String(error),
        })
      })
      .finally(() => {
        ompInstallInFlightRef.current = false
      })
  }, [reloadState])

  // Auto-prepare the built-in kernel once per session when missing (e.g. dev checkout) unless a custom path is explicitly set.
  useEffect(() => {
    if (!enabled || !botMode || !state || state.runtime.ompFound) return
    if (settings?.mossBotOmpPath?.trim() || autoInstallAttemptedRef.current) return
    if (ompInstall && ompInstall.phase !== 'idle') return
    autoInstallAttemptedRef.current = true
    handleInstallOmp()
  }, [enabled, botMode, state, settings?.mossBotOmpPath, ompInstall, handleInstallOmp])

  const handleRefreshStats = useCallback(async () => {
    try {
      const fresh = await call<MossBotSessionStats | null>(Ipc.mossBotStatsGet, { threadId: activeThreadId })
      if (fresh) {
        setState((prev) => (prev ? { ...prev, stats: { ...(prev.stats ?? {}), [fresh.threadId]: fresh } } : prev))
      }
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error')
    }
  }, [activeThreadId, toast])

  const handleCompact = useCallback(async () => {
    try {
      const res = await call<{ ok: boolean; skipped?: boolean; message: string; stats: MossBotSessionStats | null }>(Ipc.mossBotCompact, {
        threadId: activeThreadId,
      })
      if (res.stats) {
        setState((prev) => (prev ? { ...prev, stats: { ...(prev.stats ?? {}), [res.stats!.threadId]: res.stats! } } : prev))
      }
      toast.push(res.message, res.ok ? 'success' : res.skipped ? 'info' : 'error')
    } catch (error) {
      toast.push(error instanceof Error ? error.message : String(error), 'error')
    }
  }, [activeThreadId, toast])

  if (!enabled) return null

  const activeMessages = state ? (state.messages[activeThreadId] ?? []) : []
  const activeStats = state?.stats?.[activeThreadId] ?? state?.stats?.th_main ?? null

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
      agentMode={state.agentMode}
      agentModeChanging={agentModeChanging}
      permissionMode={state.permissionMode}
      thinkingLevel={state.thinkingLevel ?? 'off'}
      stats={activeStats}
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
      contextRefs={contextRefs}
      pendingImports={pendingImports}
      pendingApprovals={approvals}
      resolvingApprovals={resolvingApprovals}
      onDraftChange={setDraft}
      onSelectThread={setActiveThreadId}
      projectThreadId={lastProjectThreadIdRef.current}
      onSwitchToLobby={() => setActiveThreadId('th_main')}
      onReturnToProject={() => {
        if (lastProjectThreadIdRef.current) setActiveThreadId(lastProjectThreadIdRef.current)
      }}
      onBackFromWorker={() => {
        const target = workerOriginThreadRef.current
        setActiveThreadId(target === 'th_maintenance' && !state.selfEditEnabled ? 'th_main' : target)
      }}
      onSend={sendMessage}
      onStop={handleStop}
      onReset={handleReset}
      onPickAttachment={handlePickChatImage}
      onRemoveAttachment={(path) => setAttachments((prev) => prev.filter((item) => item.path !== path))}
      onRemoveContextRef={(id) => setContextRefs((prev) => prev.filter((item) => item.id !== id))}
      onClearContextRefs={() => setContextRefs([])}
      onFocusContextRef={handleFocusContextRef}
      onSelectProvider={async (providerId) => {
        await saveSettings({ mossBotProviderId: providerId })
        await reloadState()
      }}
      onSelectAgentMode={handleSelectAgentMode}
      onSelectPermissionMode={async (mode: MossBotPermissionMode) => {
        try {
          await call(Ipc.mossBotPermissionSet, { mode })
        } catch (error) {
          toast.push(error instanceof Error ? error.message : String(error), 'error')
        }
      }}
      onSelectThinkingLevel={handleSelectThinkingLevel}
      onOpenConsole={() => openManagementPanel('console')}
      onSetSelfEdit={handleSetSelfEdit}
      ompInstall={ompInstall}
      onInstallOmp={handleInstallOmp}
      onOpenProviderDialog={() => setProviderDialogOpen(true)}
      onOpenSettings={(section) => void navigate(`/settings/${section}`)}
      onOpenRef={handleOpenRef}
      onResolveApproval={(id, decision) => void handleResolveApproval(id, decision)}
    />
  )

  const activeBuiltinBookmark: MossBotBookmarkBuiltinId | null =
    leftMode.kind === 'host' ? 'host' : leftMode.kind === 'model' ? 'model' : leftMode.kind === 'management' ? leftMode.panel : null
  const activeBookmarkItemId = leftMode.kind === 'bookmark' ? leftMode.bookmarkId : null
  const bookmarksState = state?.bookmarks ?? { visibleBuiltins: [...DEFAULT_VISIBLE_BOOKMARK_BUILTINS], items: [] }
  const activeRemoteHost =
    globalStatus?.remoteEnabled && globalStatus.activeHostId
      ? (globalStatus.hosts.find((h) => h.id === globalStatus.activeHostId) ?? null)
      : null
  const hostBookmarkLabel = activeRemoteHost ? activeRemoteHost.name : '本机'
  const hostBookmarkStatus: 'ok' | 'warn' | 'error' = activeRemoteHost
    ? activeRemoteHost.status === 'ok'
      ? 'ok'
      : activeRemoteHost.status === 'error'
        ? 'error'
        : 'warn'
    : 'ok'
  const modelBookmarkLabel = globalStatus?.activeBundle ? globalStatus.activeBundle.name.split(/\s+/)[0] || '已就绪' : '未就绪'
  const permissionShortLabel = state ? PERMISSION_SHORT_LABEL[state.permissionMode] : ''
  const memoryCount = state
    ? state.memory.topics.length +
      (state.memory.lessons?.length ?? 0) +
      (state.memory.projectTopics?.length ?? 0) +
      (state.memory.projectLessons?.length ?? 0)
    : 0
  const enabledSkillCount = state ? state.skills.filter((s) => s.enabled).length : 0
  const visibleTemplateCount = state ? state.templates.filter((t) => !t.hidden && t.category !== 'bot').length : 0

  const botOverlay = state ? (
    <>
      <MossBotTopBookmarks
        open={botMode}
        visibleBuiltins={bookmarksState.visibleBuiltins}
        items={bookmarksState.items}
        activeBuiltin={activeBuiltinBookmark}
        activeItemId={activeBookmarkItemId}
        hostLabel={hostBookmarkLabel}
        hostStatus={hostBookmarkStatus}
        modelLabel={modelBookmarkLabel}
        libraryCount={state.projectManifest?.boards.length ?? 1}
        memoryCount={memoryCount}
        enabledSkillCount={enabledSkillCount}
        visibleTemplateCount={visibleTemplateCount}
        permissionShortLabel={permissionShortLabel}
        selfEditEnabled={state.selfEditEnabled}
        onToggleBuiltin={toggleBuiltinBookmark}
        onSetBuiltinVisible={handleSetBuiltinVisible}
        onToggleItem={toggleBookmarkItem}
        onCreateBookmark={() => {
          setSelectedCardId(null)
          onLeftModeChange((prev) => ({ kind: 'bookmark-create', pinned: prev.kind === 'closed' ? false : prev.pinned }))
        }}
      />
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
        onManageTemplates={() => openManagementPanel('templates')}
      />
    </>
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
        liveSummaries={liveSummaries}
        onSelectCard={handleSelectStickyCard}
        onStartOrToggleLink={handleStartOrToggleLink}
        onUpsertCard={handleUpsertCard}
        onSendToBot={(card) => handleSendCardToBot(card)}
        onOpenWorker={(threadId) => setActiveThreadId(threadId)}
      />
    ) : null

  const selectedSticky = state && leftMode.kind === 'sticky' ? (state.board.cards.find((c) => c.id === leftMode.stickyId) ?? null) : null

  let leftContent: React.ReactNode = null
  let leftTitle = '窗口详情'
  if (state && leftMode.kind === 'host' && globalStatus) {
    leftTitle = '算力机器'
    leftContent = (
      <MossBotHostPanel
        remoteEnabled={globalStatus.remoteEnabled}
        gpuInventory={globalStatus.gpuInventory}
        hosts={globalStatus.hosts}
        activeHostId={globalStatus.activeHostId}
        workerLoraCount={globalStatus.workerLoraCount}
        onSelectHost={globalStatus.onSelectHost}
        onTestHost={globalStatus.onTestHost}
        onOpenSettings={(route) => void navigate(route)}
      />
    )
  } else if (state && leftMode.kind === 'model' && globalStatus) {
    leftTitle = '默认出图模型'
    leftContent = (
      <MossBotModelPanel
        activeBundle={globalStatus.activeBundle}
        bundles={globalStatus.bundles}
        isWorker={globalStatus.isWorker}
        hostLabel={hostBookmarkLabel}
        loraCount={globalStatus.loraCount}
        onSelectBundle={globalStatus.onSelectBundle}
        onOpenModels={() => void navigate('/models')}
      />
    )
  } else if (state && leftMode.kind === 'bookmark-create') {
    leftTitle = '新建顶端提醒'
    leftContent = (
      <MossBotBookmarkItemPanel
        item={null}
        activeBoardId={state.activeBoardId}
        stickyExistsOnActiveBoard={false}
        onSave={handleSaveBookmark}
      />
    )
  } else if (state && leftMode.kind === 'bookmark') {
    const bookmarkItem = bookmarksState.items.find((it) => it.id === leftMode.bookmarkId) ?? null
    const existsOnBoard = Boolean(
      bookmarkItem?.kind === 'pinned-sticky' &&
      bookmarkItem.boardId === state.activeBoardId &&
      bookmarkItem.stickyId &&
      state.board.cards.some((c) => c.id === bookmarkItem.stickyId),
    )
    leftTitle = bookmarkItem ? bookmarkItem.title : '顶端书签'
    leftContent = bookmarkItem ? (
      <MossBotBookmarkItemPanel
        item={bookmarkItem}
        activeBoardId={state.activeBoardId}
        stickyExistsOnActiveBoard={existsOnBoard}
        onSave={handleSaveBookmark}
        onRemove={handleRemoveBookmark}
        onSendToBot={(item) => addContextRef(buildBookmarkContextRef(item), '请协助处理这段顶端书签')}
        onOpenPinnedSticky={(stickyId) => {
          handleSelectStickyCard(stickyId)
          const card = state.board.cards.find((item) => item.id === stickyId)
          if (card) {
            const dim = stickyDimensions(card)
            boardRef.current?.focusRect({ x: card.x, y: card.y, w: dim.w, h: dim.h })
          }
        }}
      />
    ) : (
      <div className="p-3">
        <Notice tone="info" title="该书签已移除">
          请点击顶端其他书签继续浏览。
        </Notice>
      </div>
    )
  } else if (state && leftMode.kind === 'management') {
    if (leftMode.panel === 'library') {
      leftTitle = '项目资料库'
      leftContent = (
        <MossBotLibraryPanel
          projectName={project.projectName}
          manifest={state.projectManifest ?? null}
          activeBoardId={state.activeBoardId}
          memory={state.memory}
          onSelectBoard={async (boardId) => {
            if (!project.projectId) return
            try {
              const res = await call<{
                manifest: MossBotProjectManifest
                board: MossBotState['board']
                boards: MossBotState['boards']
              }>(Ipc.mossBotProjectBoardSelect, { projectId: project.projectId, boardId })
              expectedBoardIdRef.current = res.board.id
              setSelectedCardId(null)
              setLinkingFromId(null)
              setState((prev) =>
                prev ? { ...prev, projectManifest: res.manifest, activeBoardId: res.board.id, board: res.board, boards: res.boards } : prev,
              )
            } catch (error) {
              toast.push(error instanceof Error ? error.message : String(error), 'error')
            }
          }}
          onAddBoard={async (title) => {
            if (!project.projectId) return
            try {
              const res = await call<{
                manifest: MossBotProjectManifest
                board: MossBotState['board']
                boards: MossBotState['boards']
              }>(Ipc.mossBotProjectBoardAdd, { projectId: project.projectId, title, projectTitle: project.projectName })
              expectedBoardIdRef.current = res.board.id
              setSelectedCardId(null)
              setLinkingFromId(null)
              setState((prev) =>
                prev ? { ...prev, projectManifest: res.manifest, activeBoardId: res.board.id, board: res.board, boards: res.boards } : prev,
              )
              toast.push(`已新建画板「${title}」`, 'success')
            } catch (error) {
              toast.push(error instanceof Error ? error.message : String(error), 'error')
            }
          }}
          onSetPacks={async (packs) => {
            if (!project.projectId) return
            try {
              const res = await call<{ manifest: MossBotProjectManifest }>(Ipc.mossBotProjectPacksSet, {
                projectId: project.projectId,
                packs,
                title: project.projectName,
              })
              setState((prev) => (prev ? { ...prev, projectManifest: res.manifest } : prev))
              toast.push('已更新工具集（热挂载生效，不中断前缀缓存）', 'info')
            } catch (error) {
              toast.push(error instanceof Error ? error.message : String(error), 'error')
            }
          }}
          onFoldNow={async () => {
            if (!project.projectId) return
            try {
              const res = await call<{ manifest: MossBotProjectManifest }>(Ipc.mossBotProjectFoldNow, { projectId: project.projectId })
              setState((prev) => (prev ? { ...prev, projectManifest: res.manifest } : prev))
              toast.push('已固化工具集并将在下次对话重建前缀缓存', 'success')
            } catch (error) {
              toast.push(error instanceof Error ? error.message : String(error), 'error')
            }
          }}
          onOpenMemory={() => openManagementPanel('memory')}
        />
      )
    } else if (leftMode.panel === 'memory') {
      leftTitle = '分层记忆'
      leftContent = (
        <MossBotMemoryPanel
          memory={state.memory}
          activeProjectId={project.projectId ?? undefined}
          activeProjectName={project.projectName}
          onDistillFromMemory={handleDistillFromMemory}
          onSaveProfile={async (profile) => {
            try {
              await call(Ipc.mossBotMemorySaveProfile, { profile })
              toast.push('已保存创作画像', 'success')
            } catch (error) {
              toast.push(error instanceof Error ? error.message : String(error), 'error')
            }
          }}
          onSaveProjectSummary={async (projectId, summary) => {
            try {
              await call(Ipc.mossBotMemorySummarySave, { projectId, summary })
              toast.push('已保存项目摘要', 'success')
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
          onForgetTopic={async (slug, options) => {
            try {
              await call(Ipc.mossBotMemoryForgetTopic, { slug, ...options })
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
          onDeleteLesson={async (id, options) => {
            try {
              await call(Ipc.mossBotMemoryLessonDelete, { id, ...options })
              toast.push('已移除经验沉淀', 'info')
            } catch (error) {
              toast.push(error instanceof Error ? error.message : String(error), 'error')
            }
          }}
        />
      )
    } else if (leftMode.panel === 'skills') {
      leftTitle = '技能与规范'
      leftContent = (
        <MossBotSkillPanel
          skills={state.skills}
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
      )
    } else if (leftMode.panel === 'templates') {
      leftTitle = '便利贴种类'
      leftContent = (
        <MossBotTemplatePanel
          templates={state.templates}
          initialEditId={leftMode.editTemplateId ?? null}
          onUseTemplate={(tpl) => handleAddTemplateCard(tpl)}
          onSaveTemplate={handleSaveTemplateFromSheet}
          onDeleteTemplate={async (id) => handleDeleteTemplate(id)}
          onSaveOverride={handleSaveTemplateOverride}
          onResetOverride={handleResetTemplateOverride}
        />
      )
    } else {
      leftTitle = 'Bot 控制台'
      leftContent = (
        <MossBotConsolePanel
          runtime={state.runtime}
          permissionMode={state.permissionMode}
          thinkingLevel={state.thinkingLevel ?? 'off'}
          running={state.threads.find((t) => t.id === activeThreadId)?.status === 'running'}
          stats={activeStats}
          selfEditEnabled={state.selfEditEnabled}
          enabledSkillCount={state.skills.filter((s) => s.enabled).length}
          stickyCount={state.board.cards.length}
          providers={providers as AiProviderInfo[]}
          languageProviderId={settings?.languageProviderId ?? null}
          mossBotProviderId={settings?.mossBotProviderId ?? null}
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
          onSelectThinkingLevel={handleSelectThinkingLevel}
          onRefreshStats={handleRefreshStats}
          onCompact={handleCompact}
          onSetSelfEdit={handleSetSelfEdit}
          onOpenProviderDialog={() => setProviderDialogOpen(true)}
          onReset={handleReset}
        />
      )
    }
  } else if (state && selectedSticky) {
    leftTitle = '便利贴详情'
    leftContent = (
      <MossBotStickyInspector
        card={selectedSticky}
        links={state.board.links}
        allStickies={state.board.cards}
        canvases={project.canvases}
        templates={state.templates}
        settings={settings}
        linkingFromId={linkingFromId}
        pinnedToTop={bookmarksState.items.some(
          (item) => item.kind === 'pinned-sticky' && item.boardId === state.activeBoardId && item.stickyId === selectedSticky.id,
        )}
        onUpdate={(patch) => handleUpsertCard({ id: selectedSticky.id, ...patch })}
        actions={{
          onCreateCanvasFromSticky,
          onApplyStickyToCanvas,
          onApplyRegionsFromSticky,
          onPickGalleryFromSticky,
          onCreateStyleFromSticky,
          onCreateUpscaleFromSticky,
          onOpenRoute: (route) => void navigate(route),
          onOpenGbc,
          onOpenStudioCanvas: (canvasId) => {
            project.select(canvasId)
            boardRef.current?.reveal(canvasId)
          },
          onSendToBot: handleSendCardToBot,
          onOpenTemplateEditor: (templateId) => openManagementPanel('templates', null, templateId ?? null),
          onSaveAsCustomTemplate: handleSaveTemplate,
          onTogglePinBookmark: handleTogglePinStickyBookmark,
          onStartLink: handleStartOrToggleLink,
          onUnlink: (fromId, toId) => handleToggleLink(fromId, toId),
          onDelete: (cardId) => {
            handleDeleteCard(cardId)
            onLeftModeChange({ kind: 'closed' })
          },
        }}
      />
    )
  }

  const dialogs = state ? (
    <>
      <ProviderDialog
        open={providerDialogOpen}
        providers={providers}
        onClose={() => setProviderDialogOpen(false)}
        onChanged={reloadState}
        onConnected={() => void reloadState()}
      />
      <MossBotProjectPackModal
        open={newProjectModalOpen}
        onClose={() => setNewProjectModalOpen(false)}
        onConfirm={({ name, preset, packs }) => {
          if (!project.createProject) return
          void project
            .createProject(name)
            .then(async (id) => {
              if (!id) return
              await call(Ipc.mossBotProjectInit, { projectId: id, title: name, preset, packs })
              await project.openProject?.(id)
              toast.push(`已创建项目「${name}」`, 'success')
            })
            .catch((error: unknown) => toast.push(error instanceof Error ? error.message : String(error), 'error'))
        }}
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

  return {
    chat,
    leftContent,
    leftTitle,
    botOverlay,
    botWorld,
    botCardActions,
    botBlankMenu,
    onSendCanvasToBot: (canvas) => handleSendCanvasToBot(canvas),
    onInterceptCardSelect,
    extraFitBounds,
    onBoardBackgroundClick,
    openNewProjectModal: () => setNewProjectModalOpen(true),
    statusDot,
    permissionShortLabel,
    isLinking: linkingFromId !== null,
    dialogs,
  }
}
