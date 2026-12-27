import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ManagedHost, ProjectCanvas, ProjectLayer, Settings } from '@shared/types'
import { loadStore } from '../../helpers/renderer'
import { canvas, layer } from './fixtures'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.setConfig({ testTimeout: 30_000 })

let InspectorPanelComponent: typeof import('@renderer/pages/studio/InspectorPanel').InspectorPanel
let ParamsPanelComponent: typeof import('@renderer/pages/studio/ParamsPanel').ParamsPanel
let ToastProviderComponent: typeof import('@renderer/components/ui').ToastProvider

beforeAll(async () => {
  InspectorPanelComponent = (await import('@renderer/pages/studio/InspectorPanel')).InspectorPanel
  ParamsPanelComponent = (await import('@renderer/pages/studio/ParamsPanel')).ParamsPanel
  ToastProviderComponent = (await import('@renderer/components/ui')).ToastProvider
}, 60_000)

let root: Root | null = null
let container: HTMLElement | null = null

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
  container = null
})

describe('Studio region panel layout stability', () => {
  it('renders 物体/人物/文字 in a full-width Segmented control inside min-w-0 containers and toggles the text input', async () => {
    function Harness(): React.JSX.Element {
      const [layers, setLayers] = useState<ProjectLayer[]>([layer({ id: 'r1', kind: 'object' })])
      return createElement(InspectorPanelComponent, {
        canvas: canvas({ layers }),
        selectedRegionId: 'r1',
        onSelectRegion: () => undefined,
        onChangeLayers: (update) => setLayers((current) => update(current)),
      })
    }

    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(createElement(Harness))
    })

    const group = container.querySelector('[role="group"][aria-label="区域类型"]')
    expect(group).not.toBeNull()
    expect(group!.className).toContain('w-full')
    expect(group!.closest('section')?.className).toContain('min-w-0')
    expect(group!.closest('section')?.parentElement?.className).toContain('min-w-0')

    const buttons = [...group!.querySelectorAll('button')]
    expect(buttons.map((button) => button.textContent)).toEqual(['物体', '人物', '文字'])
    for (const button of buttons) expect(button.className).toContain('flex-1')

    expect(container.querySelector('input[aria-label="要显示的文字"]')).toBeNull()

    await act(async () => {
      buttons[1]!.click()
    })
    expect(container.querySelector('input[aria-label="要显示的文字"]')).toBeNull()

    await act(async () => {
      buttons[2]!.click()
    })
    expect(container.querySelector('input[aria-label="要显示的文字"]')).not.toBeNull()
  })

  it('gives ParamsPanel scrollable panels a stable scrollbar gutter', async () => {
    await loadStore('ready')

    const canvases = [
      canvas({ layers: [layer({ id: 'r1', kind: 'object' })] }),
      canvas({ id: 's1', kind: 'style', title: '风格 1', layers: [] }),
    ]

    for (const currentCanvas of canvases) {
      container = document.createElement('div')
      document.body.append(container)
      root = createRoot(container)
      await act(async () => {
        root!.render(
          createElement(
            ToastProviderComponent,
            null,
            createElement(ParamsPanelComponent, {
              canvas: currentCanvas,
              catalog: null,
              bundle: { bundle: null, installed: false, unavailable: false },
              settings: null,
              gpuInventory: null,
              hosts: [],
              remoteHostId: '',
              onRemoteHostChange: () => undefined,
              blockers: [],
              prompt: null,
              blocked: false,
              going: false,
              queued: 0,
              full: false,
              onChange: () => undefined,
              onPickBundle: () => undefined,
              onOpenAdapters: () => undefined,
              onGenerate: () => undefined,
              onCopyAsLayout: () => undefined,
              onAddCanvas: () => undefined,
              onNavigate: () => undefined,
            }),
          ),
        )
      })

      const scroll = container.querySelector('.studio-scroll.overflow-x-hidden.overflow-y-auto')
      expect(scroll).not.toBeNull()
      expect(scroll!.className).toContain('pr-3.5')
      act(() => root?.unmount())
      container.remove()
      root = null
      container = null
    }
  })

  it('surfaces #studio-location persistently at the top of ParamsPanel across all card states when remote hosts are configured', async () => {
    await loadStore('ready')

    const hosts: ManagedHost[] = [
      {
        id: 'ssh-worker-1',
        name: 'A Very Long Remote GPU Worker Name For Narrow Sidebars',
        kind: 'ssh',
        remoteBackend: 'worker-daemon',
        trainerRoot: '',
        status: 'ok',
        devices: [],
      },
      {
        id: 'ssh-offline',
        name: 'Offline Box',
        kind: 'ssh',
        remoteBackend: 'moss-ssh',
        trainerRoot: '',
        status: 'error',
        devices: [],
      },
    ]

    const renderPanel = async (opts: {
      canvas: ProjectCanvas | null
      settings: Settings | null
      hosts: ManagedHost[]
      remoteHostId?: string
      onRemoteHostChange?: (id: string) => void
    }) => {
      act(() => root?.unmount())
      container?.remove()
      container = document.createElement('div')
      document.body.append(container)
      root = createRoot(container)
      await act(async () => {
        root!.render(
          createElement(
            ToastProviderComponent,
            null,
            createElement(ParamsPanelComponent, {
              canvas: opts.canvas,
              catalog: null,
              bundle: { bundle: null, installed: false, unavailable: false },
              settings: opts.settings,
              gpuInventory: null,
              hosts: opts.hosts,
              remoteHostId: opts.remoteHostId ?? '',
              onRemoteHostChange: opts.onRemoteHostChange ?? (() => undefined),
              blockers: [],
              prompt: null,
              blocked: false,
              going: false,
              queued: 0,
              full: false,
              onChange: () => undefined,
              onPickBundle: () => undefined,
              onOpenAdapters: () => undefined,
              onGenerate: () => undefined,
              onCopyAsLayout: () => undefined,
              onAddCanvas: () => undefined,
              onNavigate: () => undefined,
            }),
          ),
        )
      })
    }

    const enabled = { remoteHostsEnabled: true } as unknown as Settings
    const disabled = { remoteHostsEnabled: false } as unknown as Settings

    // Hidden when feature flag is off or no hosts are configured.
    await renderPanel({ canvas: canvas(), settings: disabled, hosts })
    expect(container!.querySelector('#studio-location')).toBeNull()
    await renderPanel({ canvas: canvas(), settings: enabled, hosts: [] })
    expect(container!.querySelector('#studio-location')).toBeNull()

    // Visible and enabled across empty, image, style, read-only result, and layout cards on default tab.
    const states: Array<ProjectCanvas | null> = [
      null,
      canvas({ id: 'img1', kind: 'image', imagePath: 'p/a.png' }),
      canvas({ id: 'sty1', kind: 'style', title: '风格 1', layers: [] }),
      canvas({ id: 'res1', kind: 'result', title: '结果 1' }),
      canvas({ id: 'lay1', kind: 'layout', title: '画面 1' }),
    ]
    for (const currentCanvas of states) {
      const picked: string[] = []
      await renderPanel({
        canvas: currentCanvas,
        settings: enabled,
        hosts,
        remoteHostId: 'ssh-offline',
        onRemoteHostChange: (id) => picked.push(id),
      })
      const selects = container!.querySelectorAll<HTMLSelectElement>('#studio-location')
      expect(selects).toHaveLength(1)
      const select = selects[0]!
      expect(select.disabled).toBe(false)
      expect(select.value).toBe('ssh-offline')
      expect([...select.options].map((o) => o.textContent)).toEqual([
        '这台电脑',
        'A Very Long Remote GPU Worker Name For Narrow Sidebars',
        'Offline Box（连接不上）',
      ])
      expect(select.parentElement?.className).toContain('min-w-0')
      expect(select.parentElement?.className).toContain('flex-1')

      // Selecting another host or local invokes onRemoteHostChange directly without opening Advanced.
      await act(async () => {
        select.value = 'ssh-worker-1'
        select.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await act(async () => {
        select.value = ''
        select.dispatchEvent(new Event('change', { bubbles: true }))
      })
      expect(picked).toEqual(['ssh-worker-1', ''])
    }

    // Never duplicated when opening the 生成设置 tab and 高级设置 accordion.
    const summaryBtn = container!.querySelector<HTMLButtonElement>('[data-settings-summary]')
    expect(summaryBtn).not.toBeNull()
    await act(async () => summaryBtn!.click())
    const advBtn = [...container!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('高级设置'))
    expect(advBtn).toBeDefined()
    await act(async () => advBtn!.click())
    expect(container!.querySelectorAll('#studio-location')).toHaveLength(1)
  })
})
