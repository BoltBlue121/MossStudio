import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Ipc } from '@shared/channels'
import type { MossBotMemoryOverview } from '@shared/mossBot'
import { useApp } from '@renderer/store'
import { ToastProvider } from '@renderer/components/ui'
import { ExternalAgentSection } from '@renderer/pages/settings/ExternalAgentSection'
import { CollabToolbar } from '@renderer/pages/studio/assistant/CollabToolbar'
import { createCollabClient } from '@renderer/pages/studio/assistant/collabClient'
import { MossBotMemoryPanel } from '@renderer/pages/mossBot/MossBotMemoryPanel'
import { createMockBackend } from '@test/mocks/backend'
import { settingsFixture } from '@test/mocks/backend/fixtures'
import { scenario } from '@test/mocks/backend/scenarios'

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

let root: Root | null = null
let host: HTMLElement | null = null

afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = null
  host = null
})

function mount(node: React.ReactNode): HTMLElement {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => root!.render(createElement(ToastProvider, null, node)))
  return host
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
}

function setTextarea(el: HTMLTextAreaElement, value: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('ExternalAgentSection & draft-safe MossBotMemoryPanel', () => {
  it('updates external agent 4-tier permission mode and memory settings via IPC', async () => {
    const initial = settingsFixture({ externalAgentsEnabled: true })
    const backend = createMockBackend(scenario('ready', { settings: initial }))
    backend.install()
    const prev = useApp.getState().settings
    useApp.setState({ settings: initial })

    try {
      const view = mount(createElement(ExternalAgentSection))
      await settle()

      const picker = view.querySelector<HTMLButtonElement>('[data-permission-picker="external-agent-settings"]')!
      expect(picker.textContent).toContain('逐步确认')

      act(() => picker.click())
      const autoItem = [...document.querySelectorAll('[role="menuitem"]')].find((el) =>
        el.textContent?.includes('标准自主'),
      ) as HTMLButtonElement
      expect(autoItem).toBeTruthy()
      await act(async () => autoItem.click())
      await settle()

      expect(backend.callsTo(Ipc.externalAgentPolicySet)).toHaveLength(1)
      expect(useApp.getState().settings?.externalAgentPolicy?.permissionMode).toBe('auto')
      expect(useApp.getState().settings?.externalAgentPolicy?.revision).toBe(2)

      const writeBtn = [...view.querySelectorAll('button')].find((b) => b.textContent === '读写') as HTMLButtonElement
      await act(async () => writeBtn.click())
      await settle()
      expect(useApp.getState().settings?.externalAgentPolicy?.memoryAccess).toBe('write')
      expect(useApp.getState().settings?.externalAgentPolicy?.revision).toBe(3)
    } finally {
      act(() => root?.unmount())
      root = null
      act(() => useApp.setState({ settings: prev }))
    }
  })

  it('exposes the same 4-tier permission picker on CollabToolbar and persists via IPC', async () => {
    const initial = settingsFixture({ externalAgentsEnabled: true })
    const backend = createMockBackend(scenario('ready', { settings: initial }))
    backend.install()
    const prev = useApp.getState().settings
    useApp.setState({ settings: initial })

    try {
      const view = mount(
        createElement(CollabToolbar, {
          client: createCollabClient(),
          profile: { mode: 'compact', packs: [] },
          onProfileChange: () => undefined,
        }),
      )
      await settle()

      const picker = view.querySelector<HTMLButtonElement>('[data-permission-picker="external-agent-toolbar"]')!
      expect(picker.textContent).toContain('确认')
      act(() => picker.click())
      const readonlyItem = [...document.querySelectorAll('[role="menuitem"]')].find((el) =>
        el.textContent?.includes('只读规划'),
      ) as HTMLButtonElement
      await act(async () => readonlyItem.click())
      await settle()

      expect(useApp.getState().settings?.externalAgentPolicy?.permissionMode).toBe('readonly')
    } finally {
      act(() => root?.unmount())
      root = null
      act(() => useApp.setState({ settings: prev }))
    }
  })

  it('preserves dirty local profile and project summary drafts when external memory updates arrive', () => {
    const noop = vi.fn(async () => undefined)
    const baseMemory: MossBotMemoryOverview = {
      profile: '初始画像',
      topics: [],
      lessons: [],
      activeProjectId: 'proj-a',
      projectSummary: '初始项目摘要',
      projectTopics: [],
      projectLessons: [],
    }

    const renderPanel = (memory: MossBotMemoryOverview) =>
      createElement(MossBotMemoryPanel, {
        memory,
        activeProjectId: 'proj-a',
        activeProjectName: '项目 A',
        onSaveProfile: noop,
        onSaveProjectSummary: noop,
        onSaveTopic: noop,
        onForgetTopic: noop,
        onAddLesson: noop,
        onUpdateLesson: noop,
        onDeleteLesson: noop,
      })

    const view = mount(renderPanel(baseMemory))

    // 1. Clean draft: external summary update syncs automatically with no conflict banner.
    act(() => root!.render(createElement(ToastProvider, null, renderPanel({ ...baseMemory, projectSummary: '外部新摘要' }))))
    const summaryBox = view.querySelector<HTMLTextAreaElement>('textarea[aria-label="项目记忆摘要"]')!
    expect(summaryBox.value).toBe('外部新摘要')
    expect(view.querySelector('[data-memory-summary-conflict]')).toBeNull()

    // 2. Dirty draft: external summary update preserves user draft and offers accept/keep actions.
    setTextarea(summaryBox, '我正在改的草稿')
    expect(summaryBox.value).toBe('我正在改的草稿')

    act(() => root!.render(createElement(ToastProvider, null, renderPanel({ ...baseMemory, projectSummary: '外部再次更新' }))))
    expect(summaryBox.value).toBe('我正在改的草稿')
    expect(view.querySelector('[data-memory-summary-conflict]')).not.toBeNull()

    // 3. Accepting remote replaces draft and clears conflict banner.
    act(() => view.querySelector<HTMLButtonElement>('[data-memory-summary-accept-remote]')!.click())
    expect(summaryBox.value).toBe('外部再次更新')
    expect(view.querySelector('[data-memory-summary-conflict]')).toBeNull()

    // 4. Switch to global scope and verify profile dirty draft protection as well.
    act(() => view.querySelector<HTMLButtonElement>('[data-memory-scope="global"]')!.click())
    const profileBox = view.querySelector<HTMLTextAreaElement>('textarea[aria-label="创作画像"]')!
    setTextarea(profileBox, '未保存的新画像')
    act(() => root!.render(createElement(ToastProvider, null, renderPanel({ ...baseMemory, profile: 'MCP 写入的画像' }))))
    expect(profileBox.value).toBe('未保存的新画像')
    expect(view.querySelector('[data-memory-profile-conflict]')).not.toBeNull()

    act(() => view.querySelector<HTMLButtonElement>('[data-memory-profile-keep-draft]')!.click())
    expect(profileBox.value).toBe('未保存的新画像')
    expect(view.querySelector('[data-memory-profile-conflict]')).toBeNull()
  })
})
