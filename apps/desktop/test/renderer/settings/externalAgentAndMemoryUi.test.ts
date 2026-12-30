import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { MossBotMemoryOverview } from '@shared/mossBot'
import { ToastProvider } from '@renderer/components/ui'
import { MossBotMemoryPanel } from '@renderer/pages/mossBot/MossBotMemoryPanel'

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
