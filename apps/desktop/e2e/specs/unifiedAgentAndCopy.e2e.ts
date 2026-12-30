import { describe, expect, it } from 'vitest'
import { Ipc } from '@shared/channels'
import { useApp } from '../support/app'

describe('real Electron functional tests: unified external agent controls & Studio copy-on-region UX', () => {
  const app = useApp()

  it('operates ExternalAgentSection in Settings (unified opt-in, 4-tier permissions, presets keeping memory off, project binding, session revoke)', async () => {
    const page = await app.open({
      scenario: 'mossBot',
      route: '/settings/features',
      settings: { externalAgentsEnabled: true, diagnosticsConsentAsked: true },
    })

    // 1. Toggle unifiedAgentToolsEnabled opt-in switch
    const unifiedSwitch = page.getByRole('switch', { name: /启用统一工具层与共享记忆引擎/ })
    await unifiedSwitch.waitFor()
    expect(await unifiedSwitch.getAttribute('aria-checked')).toBe('false')
    await unifiedSwitch.click()
    await expect
      .poll(async () =>
        (await app.calls<{ unifiedAgentToolsEnabled?: boolean }>(Ipc.settingsUpdate)).some((c) => c.unifiedAgentToolsEnabled === true),
      )
      .toBe(true)

    // 2. Preset switching preserves explicit memoryAccess === 'off'
    const paintPreset = page.getByRole('button', { name: '绘画创作', exact: true })
    await paintPreset.click()
    await expect.poll(async () => (await app.calls(Ipc.externalAgentPolicySet)).length).toBeGreaterThan(0)
    const afterPreset = await page.evaluate(() => window.__mock.state.settings.externalAgentPolicy)
    expect(afterPreset?.memoryAccess).toBe('off')

    // 3. 4-tier permission picker changes mode to 'auto'
    const picker = page.locator('[data-permission-picker="external-agent-settings"]')
    await picker.click()
    await page.getByRole('menuitem').filter({ hasText: '标准自主' }).click()
    await expect.poll(() => page.evaluate(() => window.__mock.state.settings.externalAgentPolicy?.permissionMode)).toBe('auto')

    // 4. Expand domain picker and toggle a domain
    await page.getByRole('button', { name: '管理工具域' }).click()
    await page.getByRole('button', { name: '收起域卡' }).waitFor()

    // 5. Bind live MCP session to a real project via dropdown, then revoke it
    const bindSelect = page.locator('[data-session-bind-select="ext-mock-1"]')
    await bindSelect.waitFor()
    await bindSelect.selectOption('p-moss-bot')
    await expect
      .poll(() => app.calls<{ sessionRef: string; projectId: string | null }>(Ipc.externalSessionBind))
      .toEqual([expect.objectContaining({ sessionRef: 'ext-mock-1', projectId: 'p-moss-bot' })])

    await page.locator('[data-session-revoke="ext-mock-1"]').click()
    await expect.poll(() => app.calls(Ipc.externalSessionRevoke)).toEqual([{ id: 'ext-mock-1' }])
    await expect.poll(() => page.locator('[data-external-session="ext-mock-1"]').count()).toBe(0)

    // 6. #18: Disabling 外部 Agent keeps the shared unified engine switch visible for Moss Bot users
    const extSwitch = page.getByRole('switch', { name: /外部 Agent/ })
    await extSwitch.click()
    await expect.poll(() => page.getByRole('switch', { name: /启用统一工具层与共享记忆引擎/ }).isVisible()).toBe(true)
  })

  it('P1-14: copies the currently shown picture (B, not outputs[0]) from header, card menu, and right-click on a multi-output pinned result card', async () => {
    const page = await app.open({ scenario: 'ready', route: '/studio', defer: true })
    await page.evaluate(() => {
      const { canvasFixture, projectFixture } = window.__mock.fixtures
      const pinned = canvasFixture({
        id: 'result-multi',
        kind: 'result',
        title: '多图结果卡',
        prompt: '双图对比',
        x: 240,
        y: 100,
        jobState: 'succeeded',
        outputs: [
          { path: '/fixture/outputs/A.png', width: 1024, height: 1024, seed: 1 },
          { path: '/fixture/outputs/B.png', width: 1024, height: 1024, seed: 2 },
        ],
      } as never)
      window.__mock.state.projects = [
        projectFixture({
          id: 'project-multi',
          name: '多图测试',
          canvases: [pinned],
          selectedCanvasId: 'result-multi',
        }),
      ]
    })
    await app.start()

    const card = page.locator('article[data-canvas-card="result-multi"]')
    await card.waitFor()

    // Switch displayed picture to 2nd thumbnail (B.png)
    const secondThumb = card.getByRole('button', { name: '第 2 张' })
    await secondThumb.waitFor()
    await secondThumb.hover()

    // 1. Header quick-copy -> B.png
    await card.locator('header').getByRole('button', { name: '复制图片：多图结果卡' }).click()
    await expect.poll(() => app.calls<{ path: string }>(Ipc.galleryCopyImage)).toEqual([{ path: '/fixture/outputs/B.png' }])

    // 2. Right-click card face -> 复制图片 -> B.png (must NOT fall back to A.png)
    await card.locator('img').first().click({ button: 'right' })
    const ctxMenu = page.getByRole('menu', { name: '多图结果卡 操作' })
    await ctxMenu.waitFor()
    await ctxMenu.getByRole('menuitem', { name: '复制图片' }).click()
    await expect
      .poll(() => app.calls<{ path: string }>(Ipc.galleryCopyImage))
      .toEqual([{ path: '/fixture/outputs/B.png' }, { path: '/fixture/outputs/B.png' }])

    // 3. Card ⋯ menu -> 复制图片 -> B.png
    await card.locator('header').getByRole('button', { name: '多图结果卡 更多操作' }).click()
    const moreMenu = page.getByRole('menu', { name: '多图结果卡 操作' })
    await moreMenu.waitFor()
    await moreMenu.getByRole('menuitem', { name: '复制图片' }).click()
    await expect
      .poll(() => app.calls<{ path: string }>(Ipc.galleryCopyImage))
      .toEqual([{ path: '/fixture/outputs/B.png' }, { path: '/fixture/outputs/B.png' }, { path: '/fixture/outputs/B.png' }])
  })

  it('copies generated artwork even when a full-canvas region covers the card, and unifies OutputViewer Ctrl+C + ImageLightbox handoff', async () => {
    const page = await app.open({ scenario: 'ready', route: '/studio', defer: true })
    await page.evaluate(() => {
      const { canvasFixture, projectFixture } = window.__mock.fixtures
      const layout = canvasFixture({
        id: 'canvas-1',
        title: '画面 1',
        prompt: '银发女王立绘',
        x: 240,
        y: 80,
        layers: [
          {
            id: 'reg-cover',
            kind: 'character',
            caption: '覆盖全图的角色框',
            bbox: [40, 40, 980, 980],
            visible: true,
            locked: false,
            opacity: 1,
          },
        ],
      })
      const run = canvasFixture({
        id: 'run-1',
        kind: 'result',
        title: '画面 1 · 结果',
        prompt: '银发女王立绘',
        x: 240,
        y: 480,
        sourceCanvasId: 'canvas-1',
        jobState: 'succeeded',
        outputs: [{ path: '/fixture/outputs/run-1-1024x1024.png', width: 1024, height: 1024, seed: 7 }],
      } as never)
      window.__mock.state.projects = [
        projectFixture({
          id: 'project-1',
          name: '测试项目',
          canvases: [layout, run],
          selectedCanvasId: 'canvas-1',
        }),
      ]
    })
    await app.start()

    const card = page.locator('article[data-canvas-card="canvas-1"]')
    await card.waitFor()

    // 1. Header quick-copy button works even though region covers the entire face
    await card.locator('header').getByRole('button', { name: '复制图片：画面 1' }).click()
    await expect.poll(() => app.calls<{ path: string }>(Ipc.galleryCopyImage)).toEqual([{ path: '/fixture/outputs/run-1-1024x1024.png' }])

    // 2. Right-clicking directly ON the covering region box still offers 复制图片
    const regionBox = card.locator('[data-region-id="reg-cover"]')
    await regionBox.waitFor()
    await regionBox.click({ button: 'right' })
    const regionMenu = page.getByRole('menu', { name: '区域' })
    await regionMenu.waitFor()
    expect(await regionMenu.getByRole('menuitem').allTextContents()).toContain('复制图片')
    await regionMenu.getByRole('menuitem', { name: '复制图片' }).click()
    await expect.poll(async () => (await app.calls(Ipc.galleryCopyImage)).length).toBe(2)

    // 3. Card ⋯ menu also offers 复制图片
    await card.locator('header').getByRole('button', { name: '画面 1 更多操作' }).click()
    const cardMenu = page.getByRole('menu', { name: '画面 1 操作' })
    await cardMenu.waitFor()
    expect(await cardMenu.getByRole('menuitem').allTextContents()).toContain('复制图片')
    await page.keyboard.press('Escape')

    // 4. Open OutputViewer from filmstrip dblclick -> Ctrl+C copies -> click 放大预览 opens ImageLightbox seamlessly
    await card.locator('[data-filmstrip] button[aria-label="第 1 张"]').dblclick()
    const viewer = page.getByRole('dialog').last()
    await viewer.waitFor()
    await page.keyboard.press('Control+c')
    await expect.poll(async () => (await app.calls(Ipc.galleryCopyImage)).length).toBe(3)

    await viewer.getByRole('button', { name: '放大预览' }).click()
    const lightbox = page.getByRole('dialog').last()
    await lightbox.getByRole('button', { name: '在文件夹中显示' }).waitFor()
    await lightbox.getByRole('button', { name: '复制图片' }).click()
    await expect.poll(async () => (await app.calls(Ipc.galleryCopyImage)).length).toBe(4)
  })

  it('syncs active Studio project for follow-mode sessions and switches 4-tier external permissions inside CollabPanel', async () => {
    const page = await app.open({
      scenario: 'mossBot',
      route: '/studio',
      settings: { externalAgentsEnabled: true, unifiedAgentToolsEnabled: true, diagnosticsConsentAsked: true },
    })

    // 1. Opening a Studio project publishes active project to main for follow-mode external MCP sessions
    await expect
      .poll(async () =>
        (await app.calls<{ projectId: string | null }>(Ipc.externalActiveProjectSet)).some((c) => c.projectId === 'p-moss-bot'),
      )
      .toBe(true)

    // 2. Open right assistant sidebar -> switch to 协同 (external agent) -> switch 4-tier permission picker
    const assistantBtn = page.getByRole('button', { name: /助手/ }).first()
    if (await assistantBtn.isVisible()) await assistantBtn.click()
    const collabBtn = page.getByRole('button', { name: /外部 Agent|协同/ }).first()
    if (await collabBtn.isVisible()) await collabBtn.click()

    const toolbarPicker = page.locator('[data-permission-picker="external-agent-toolbar"]')
    await toolbarPicker.waitFor()
    await toolbarPicker.click()
    await page.getByRole('menuitem').filter({ hasText: '仅提方案' }).click()
    await expect.poll(() => page.evaluate(() => window.__mock.state.settings.externalAgentPolicy?.permissionMode)).toBe('plan')
  })
})
