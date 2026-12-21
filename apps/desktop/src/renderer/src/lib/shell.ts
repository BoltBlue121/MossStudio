import { create } from 'zustand'

export type ActivityTab = 'jobs' | 'notifications' | 'problems'

/** The right-hand panels of the Studio that the right 工具条 opens. */
export type StudioPanelId = 'assistant' | 'gbc'

/** One step of a plan the assistant is waiting to have approved (a tool call, not run yet). */
export interface PlannedStep {
  tool: string
  args: Record<string, unknown>
}

interface ShellState {
  activityOpen: boolean
  activityTab: ActivityTab
  /** Job whose log the Activity panel should show expanded. */
  focusedJobId: string | null
  /** Element in the title bar that pages can render context into (e.g. the project switcher). */
  titlebarSlot: HTMLElement | null
  /** The steps of the assistant's plan waiting for 审批: the board previews them on the selected 画面. */
  planPreview: readonly PlannedStep[] | null
  /**
   * The right-hand Studio panel that is open. It lives here rather than in
   * StudioPage so the app-level right 工具条 can open it from any page.
   */
  studioPanel: StudioPanelId | null
  setStudioPanel: (panel: StudioPanelId | null) => void
  /**
   * Moss Bot mode is a workspace mode, not a route: once opened from the
   * right 工具条 it stays on through tool windows and page changes until the
   * person explicitly turns it off again.
   */
  mossBotMode: boolean
  setMossBotMode: (open: boolean) => void
  setPlanPreview: (steps: readonly PlannedStep[] | null) => void
  openActivity: (tab?: ActivityTab, jobId?: string | null) => void
  closeActivity: () => void
  toggleActivity: () => void
  setActivityTab: (tab: ActivityTab) => void
  focusJob: (jobId: string | null) => void
  setTitlebarSlot: (element: HTMLElement | null) => void
}

/** UI-only state of the app frame: never persisted, never sent to the main process. */
export const useShell = create<ShellState>((set) => ({
  activityOpen: false,
  activityTab: 'jobs',
  focusedJobId: null,
  titlebarSlot: null,
  planPreview: null,
  studioPanel: null,
  setStudioPanel: (studioPanel) => set({ studioPanel }),
  mossBotMode: false,
  setMossBotMode: (mossBotMode) => set({ mossBotMode }),
  setPlanPreview: (planPreview) => set({ planPreview }),
  openActivity: (tab, jobId) =>
    set((state) => ({
      activityOpen: true,
      activityTab: tab ?? state.activityTab,
      focusedJobId: jobId === undefined ? state.focusedJobId : jobId,
    })),
  closeActivity: () => set({ activityOpen: false }),
  toggleActivity: () => set((state) => ({ activityOpen: !state.activityOpen })),
  setActivityTab: (activityTab) => set({ activityTab }),
  focusJob: (focusedJobId) => set({ focusedJobId }),
  setTitlebarSlot: (titlebarSlot) => set({ titlebarSlot }),
}))
