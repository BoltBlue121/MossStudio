import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Ipc } from '@shared/channels'
import type { MossBotMemoryOverview } from '@shared/mossBot'
import { useApp } from '@renderer/store'
import { ToastProvider } from '@renderer/components/ui'
import { ExternalAgentSection } from '@renderer/pages/settings/ExternalAgentSection'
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

function setTextarea(el: HTMLTextAreaElement, value: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
}

function selectValue(el: HTMLSelectElement, value: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

describe('ExternalAgentSection permissions, preset opt-in preservation, and session binding', () => {
  it('switches 4-tier permissions, preserves explicit memory denial across presets, binds project and revokes live sessions', async () => {
    const initial = settingsFixture({ externalAgentsEnabled: true })
    const backend = createMockBackend(scenario('mossBot', { settings: initial }))
    backend.install()
    const prev = useApp.getState().settings
    useApp.setState({ settings: initial })

    try {
      const view = mount(createElement(ExternalAgentSection))
      await settle()

      // 1. Default memoryAccess is 'off' (P1-20); switching presets preserves explicit memory denial.
      expect(useApp.getState().settings?.externalAgentPolicy?.memoryAccess).toBe('off')
      const paintPreset = [...view.querySelectorAll('button')].find((b) => b.textContent === '绘画创作') as HTMLButtonElement
      await act(async () => paintPreset.click())
      await settle()
      expect(useApp.getState().settings?.externalAgentPolicy?.memoryAccess).toBe('off')
      expect(useApp.getState().settings?.externalAgentPolicy?.domainIds).not.toContain('memory')

      // 2. 4-tier permission picker updates externalAgentPolicy via optimistic CAS IPC.
      const picker = view.querySelector<HTMLButtonElement>('[data-permission-picker="external-agent-settings"]')!
      expect(picker.textContent).toContain('逐步确认')
      act(() => picker.click())
      const autoItem = [...document.querySelectorAll('[role="menuitem"]')].find((el) =>
        el.textContent?.includes('标准自主'),
      ) as HTMLButtonElement
      await act(async () => autoItem.click())
      await settle()
      expect(useApp.getState().settings?.externalAgentPolicy?.permissionMode).toBe('auto')

      // 3. Explicit project binding dropdown binds and updates the stateful mock session (P1-16 & P1-23).
      const bindSelect = view.querySelector<HTMLSelectElement>('[data-session-bind-select="ext-mock-1"]')!
      expect(bindSelect).toBeTruthy()
      const firstProjectId = [...bindSelect.options].find((o) => o.value !== '')?.value
      expect(firstProjectId).toBeTruthy()
      selectValue(bindSelect, firstProjectId!)
      await settle()
      expect(backend.callsTo(Ipc.externalSessionBind)).toEqual([
        expect.objectContaining({ sessionRef: 'ext-mock-1', projectId: firstProjectId }),
      ])

      // 4. Revoking the session removes it via IPC and Events.externalSessionsChanged.
      const revokeBtn = view.querySelector<HTMLButtonElement>('[data-session-revoke="ext-mock-1"]')!
      await act(async () => revokeBtn.click())
      await settle()
      expect(backend.callsTo(Ipc.externalSessionRevoke)).toEqual([{ id: 'ext-mock-1' }])
      expect(view.querySelector('[data-external-session="ext-mock-1"]')).toBeNull()
    } finally {
      act(() => root?.unmount())
      root = null
      act(() => useApp.setState({ settings: prev }))
    }
  })
})

describe('draft-safe MossBotMemoryPanel', () => {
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

  const renderPanel = (memory: MossBotMemoryOverview, activeProjectId = 'proj-a') =>
    createElement(MossBotMemoryPanel, {
      memory,
      activeProjectId,
      activeProjectName: `项目 ${activeProjectId}`,
      onSaveProfile: noop,
      onSaveProjectSummary: noop,
      onSaveTopic: noop,
      onForgetTopic: noop,
      onAddLesson: noop,
      onUpdateLesson: noop,
      onDeleteLesson: noop,
    })

  it('preserves dirty local profile and project summary drafts when external memory updates arrive', () => {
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

  it('disables saving project summary while displayed memory belongs to a different project (A->B race guard)', () => {
    const view = mount(renderPanel(baseMemory, 'proj-b'))
    const saveBtn = [...view.querySelectorAll('button')].find((b) => b.textContent === '保存摘要') as HTMLButtonElement
    expect(saveBtn).toBeTruthy()
    expect(saveBtn.disabled).toBe(true)

    // Once proj-b memory arrives, saving becomes enabled again.
    act(() =>
      root!.render(
        createElement(ToastProvider, null, renderPanel({ ...baseMemory, activeProjectId: 'proj-b', projectSummary: 'B 摘要' }, 'proj-b')),
      ),
    )
    expect(saveBtn.disabled).toBe(false)
  })
})
