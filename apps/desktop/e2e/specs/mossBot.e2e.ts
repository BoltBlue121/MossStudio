/**
 * Moss Bot standalone mode (ADR-0018): opt-in zero footprint when off,
 * dedicated/shared model binding, single-dialogue + infinite sticky-note canvas,
 * independent `'moss-bot'` approvals, and visual-rule audit in light & dark themes.
 */
import { describe, expect, it } from 'vitest'
import { settle, useApp } from '../support/app'
import { expectVisualRules } from '../support/visual'

describe('Moss Bot is on by default', () => {
  const app = useApp()

  it('shows the 工具条 entry and starts with the toggle checked', async () => {
    const page = await app.open({ scenario: 'ready', route: '/studio', defer: true })
    await app.start()
    await settle(page, 120)

    const toolRail = page.getByRole('navigation', { name: '工具条' })
    await expect.poll(() => toolRail.getByRole('button', { name: 'Bot' }).count()).toBe(1)
    await page.evaluate(() => {
      window.location.hash = '#/settings/features'
    })
    const toggle = page.getByRole('switch', { name: 'Moss Bot' })
    await toggle.waitFor()
    expect(await toggle.getAttribute('aria-checked')).toBe('true')
  })

  it('adds no Bot entry, makes no moss-bot IPC calls, and hides moss-bot approvals while turned off', async () => {
    const page = await app.open({ scenario: 'ready', route: '/studio', defer: true, settings: { mossBotEnabled: false } })
    await page.evaluate(() => {
      window.__mock.state.agents.approvals = [
        {
          id: 'mb-a1',
          actionId: 'studio.projects.delete',
          packId: 'studio.projects',
          title: '删除项目',
          summary: '删除旧草稿',
          argsPreview: '{}',
          source: 'moss-bot',
          createdAt: '2026-12-21T00:00:00.000Z',
        },
      ]
    })
    await app.start()
    await settle(page, 120)

    const toolRail = page.getByRole('navigation', { name: '工具条' })
    expect(await toolRail.getByRole('button', { name: 'Bot' }).count()).toBe(0)
    expect(await page.locator('[data-global-approval-overlay]').count()).toBe(0)
    expect(await app.calls('moss-bot:state')).toEqual([])
    expect(await app.calls('moss-bot:approvals')).toEqual([])

    await page.evaluate(() => {
      window.location.hash = '#/settings/features'
    })
    const toggle = page.getByRole('switch', { name: 'Moss Bot' })
    await toggle.waitFor()
    expect(await toggle.getAttribute('aria-checked')).toBe('false')
  })

  it('turning Moss Bot on reveals the 工具条 entry and dedicated model override without changing languageProviderId', async () => {
    const page = await app.open({
      scenario: 'ready',
      route: '/settings/features',
      defer: true,
      settings: { mossBotEnabled: false },
    })
    await page.evaluate(() => {
      const { aiProviderFixture } = window.__mock.fixtures
      window.__mock.state.aiProviders = [
        aiProviderFixture({ id: 'p-main', kind: 'openai', name: '主模型', model: 'gpt-4o' }),
        aiProviderFixture({ id: 'p-ds', kind: 'openai', name: 'DeepSeek Flash', model: 'deepseek-flash' }),
      ]
      window.__mock.state.settings.languageProviderId = 'p-main'
    })
    await app.start()

    await page.getByRole('switch', { name: 'Moss Bot' }).click()
    await expect.poll(() => app.calls('settings:update').then((c) => c.at(-1))).toEqual({ mossBotEnabled: true })

    const toolRail = page.getByRole('navigation', { name: '工具条' })
    await expect.poll(() => toolRail.getByRole('button', { name: 'Bot' }).count()).toBe(1)

    await page.evaluate(() => {
      window.location.hash = '#/settings/features'
    })
    const settingsPanel = page.getByRole('complementary', { name: '设置', exact: true })
    await settingsPanel.getByRole('switch', { name: 'Moss Bot' }).waitFor()
    const featuresText = ((await settingsPanel.textContent()) ?? '').toLowerCase()
    expect(featuresText).not.toContain('自定义内核路径')
    expect(featuresText).not.toContain('oh-my-pi')
    await page.evaluate(() => {
      window.location.hash = '#/settings/llm'
    })
    const select = page.getByLabel('Moss Bot 模型')
    await select.waitFor()
    expect(await select.inputValue()).toBe('__follow__')
    await select.selectOption('p-ds')
    await expect.poll(() => app.calls('settings:update').then((c) => c.at(-1))).toEqual({ mossBotProviderId: 'p-ds' })
    expect(await page.evaluate(() => window.__mock.state.settings.languageProviderId)).toBe('p-main')
  })
})

describe('Moss Bot stays in mode while other surfaces open', () => {
  const app = useApp()

  it('keeps Bot mode through Settings, Models, the parser and another page until Bot is clicked again', async () => {
    const page = await app.open({ scenario: 'mossBot', route: '/moss-bot', settings: { gbcEnabled: true } })
    await page.locator('[data-moss-bot-page]').waitFor()
    const hash = (): Promise<string> => page.evaluate(() => window.location.hash)
    const rail = page.getByRole('navigation', { name: '主导航' })
    const tools = page.getByRole('navigation', { name: '工具条' })

    await rail.getByRole('button', { name: '设置' }).click()
    await expect.poll(hash).toBe('#/settings/general')
    const settingsPanel = page.getByRole('complementary', { name: '设置', exact: true })
    await expect.poll(() => settingsPanel.isVisible()).toBe(true)
    expect(await page.locator('[data-moss-bot-page]').count()).toBe(1)
    await settingsPanel.getByRole('button', { name: '关闭设置' }).click()
    await expect.poll(hash).toBe('#/moss-bot')
    await expect.poll(() => page.locator('[data-bot-mode-pill]').isVisible()).toBe(true)

    await rail.getByRole('button', { name: '模型' }).click()
    await expect.poll(hash).toBe('#/models')
    const modelsPanel = page.getByRole('complementary', { name: '模型', exact: true })
    await expect.poll(() => modelsPanel.isVisible()).toBe(true)
    expect(await page.locator('[data-moss-bot-page]').count()).toBe(1)
    await modelsPanel.getByRole('button', { name: '关闭模型' }).click()
    await expect.poll(hash).toBe('#/moss-bot')

    await tools.getByRole('button', { name: '解析', exact: true }).click()
    await expect.poll(() => page.locator('aside[aria-label="解析"]').isVisible()).toBe(true)
    expect(await page.locator('[data-moss-bot-page]').count()).toBe(1)
    expect(await page.locator('[data-bot-mode-pill]').isVisible()).toBe(true)
    await tools.getByRole('button', { name: '解析', exact: true }).click()
    await expect.poll(() => page.locator('aside[aria-label="解析"]').count()).toBe(0)
    await expect.poll(() => page.locator('[data-bot-cabin]').getAttribute('data-open')).toBe('true')

    await rail.getByRole('button', { name: '作品' }).click()
    await expect.poll(hash).toBe('#/library')
    await rail.getByRole('button', { name: '创作' }).click()
    await expect.poll(hash).toBe('#/studio')
    await expect.poll(() => page.locator('[data-bot-mode-pill]').isVisible()).toBe(true)
    await expect.poll(() => page.locator('[data-bot-cabin]').getAttribute('data-open')).toBe('true')

    await tools.getByRole('button', { name: 'Bot' }).click()
    await expect.poll(() => page.locator('[data-bot-mode-pill]').count()).toBe(0)
  })
})

describe('Moss Bot unified three-column board and dialogue', () => {
  const app = useApp()

  it('renders ParamsPanel, shared Board with native + sticky cards, cross-layer links, memory distillation UI, and right chat', async () => {
    const page = await app.open({ scenario: 'mossBot', route: '/moss-bot' })
    await page.locator('[data-moss-bot-page]').waitFor()

    // Three-column layout: left ParamsPanel (starts collapsed in Bot mode), center shared Board, right MossBotChat.
    await page.locator('aside[aria-label="生成设置"]').waitFor({ state: 'attached' })
    await page.locator('[data-moss-bot-board] [data-board]').waitFor()
    await page.locator('[data-bot-cabin][aria-label="Moss Bot 对话"] [data-moss-bot-chat]').waitFor()

    // Unmistakable Bot visual identity: top accent bar, blueprint dot grid, bottom-center dock, accent chat header.
    expect(await page.locator('[data-bot-mode-pill]').textContent()).toContain('Bot 协作 · 自主')
    expect(await page.locator('[data-bot-dot-grid]').getAttribute('data-active')).toBe('true')
    // Left details sidebar starts COLLAPSED in Bot mode for a spacious notebook spread!
    expect(await page.locator('aside[aria-label="生成设置"]').getAttribute('data-collapsed')).toBe('true')
    expect(await page.locator('[data-bot-cabin]').getAttribute('data-open')).toBe('true')
    await page.locator('[data-bot-board-toolbar]').waitFor()
    await page.locator('[data-bot-bookmarks]').waitFor()
    await page.locator('[data-moss-bot-header]').waitFor()

    // Top-edge peeking notebook bookmarks sit flush at top-0 above Toolbar without overlapping,
    // and stay fixed in viewport coordinates when zooming/panning the infinite canvas.
    const bookmarksBar = page.locator('[data-bot-bookmarks]')
    const toolbar = page.getByRole('toolbar', { name: '画布工具' })
    const memoryTab = page.locator('[data-bot-bookmark="memory"]')
    const skillsTab = page.locator('[data-bot-bookmark="skills"]')
    const templatesTab = page.locator('[data-bot-bookmark="templates"]')
    const consoleTab = page.locator('[data-bot-bookmark="console"]')
    await memoryTab.waitFor()
    await skillsTab.waitFor()
    await templatesTab.waitFor()
    await consoleTab.waitFor()
    const beforeTabBox = await memoryTab.boundingBox()
    const toolbarBox = await toolbar.boundingBox()
    expect(beforeTabBox).not.toBeNull()
    expect(toolbarBox).not.toBeNull()
    expect(beforeTabBox!.y + beforeTabBox!.height).toBeLessThanOrEqual(toolbarBox!.y)
    await toolbar.getByRole('button', { name: '放大' }).click()
    await page.mouse.move(toolbarBox!.x + 40, toolbarBox!.y + 160)
    await page.mouse.down({ button: 'middle' })
    await page.mouse.move(toolbarBox!.x + 140, toolbarBox!.y + 220)
    await page.mouse.up({ button: 'middle' })
    await settle(page, 100)
    const afterTabBox = await memoryTab.boundingBox()
    expect(afterTabBox).not.toBeNull()
    expect(Math.round(afterTabBox!.y)).toBe(Math.round(beforeTabBox!.y))
    expect(Math.round(afterTabBox!.x)).toBe(Math.round(beforeTabBox!.x))
    expect(await bookmarksBar.getAttribute('data-open')).toBe('true')
    await toolbar.getByRole('button', { name: '适应窗口' }).first().click()
    await settle(page, 80)

    // Open Host status panel via the new default `host` top bookmark; toggle `model` bookmark on via `+` manager.
    const hostTab = page.locator('[data-bot-bookmark="host"]')
    await hostTab.waitFor()
    await hostTab.click()
    await page.locator('[data-left-panel="host"]').waitFor()
    expect(await page.locator('[data-left-panel="host"]').textContent()).toContain('本机')
    await hostTab.click()
    await expect.poll(() => page.locator('aside[aria-label="生成设置"]').getAttribute('data-collapsed')).toBe('true')

    expect(await page.locator('[data-bot-bookmark="model"]').count()).toBe(0)
    await page.locator('[data-bot-bookmarks-add]').click()
    await page.getByRole('switch', { name: '显示顶端书签 出图模型' }).click()
    await page.keyboard.press('Escape')
    const modelTab = page.locator('[data-bot-bookmark="model"]')
    await modelTab.waitFor()
    await modelTab.click()
    await page.locator('[data-left-panel="model"]').waitFor()
    expect(await page.locator('[data-left-panel="model"]').textContent()).toContain('默认出图模型')
    await modelTab.click()

    // Create a persistent user reminder bookmark from `+` manager, verify it appears on top rail, then remove it.
    await page.locator('[data-bot-bookmarks-add]').click()
    await page.locator('[data-bot-bookmark-create-btn]').click()
    const createBookmarkPanel = page.locator('[data-left-panel="bookmark-create"]')
    await createBookmarkPanel.waitFor()
    await createBookmarkPanel.getByLabel('书签标题').fill('导出定稿检查')
    await createBookmarkPanel.getByLabel('短提示标签').fill('出图前')
    await createBookmarkPanel.getByLabel('书签说明').fill('核对人物边缘与色彩')
    await createBookmarkPanel.locator('[data-bookmark-save-btn]').click()
    await page.locator('[data-left-panel="bookmark"]').waitFor()
    const createdBookmarkTab = page.locator('[data-bot-bookmark-item]').filter({ hasText: '导出定稿检查' })
    await createdBookmarkTab.waitFor()
    await page.locator('[data-bookmark-remove-btn]').click()
    await expect.poll(() => createdBookmarkTab.count()).toBe(0)

    // Hide `model` bookmark again so default test layout stays compact before card interactions.
    await page.locator('[data-bot-bookmarks-add]').click()
    await page.getByRole('switch', { name: '显示顶端书签 出图模型' }).click()
    await page.keyboard.press('Escape')

    // Clicking a top peeking bookmark opens the matching Left Sidebar panel, and clicking it again closes it.
    await consoleTab.click()
    await page.locator('[data-left-panel="console"]').waitFor()
    expect(await consoleTab.getAttribute('aria-pressed')).toBe('true')
    await consoleTab.click()
    await expect.poll(() => page.locator('aside[aria-label="生成设置"]').getAttribute('data-collapsed')).toBe('true')
    expect(await consoleTab.getAttribute('aria-pressed')).toBe('false')

    // Clicking a native canvas card auto-reveals the floating left details sidebar; manual toggle pins/collapses deterministically.
    const nativeCard = page.locator('article[data-canvas-card="canvas-poster"]')
    await nativeCard.waitFor()
    await nativeCard.click()
    await expect.poll(() => page.locator('aside[aria-label="生成设置"]').getAttribute('data-collapsed')).toBeNull()
    expect(await page.locator('aside[aria-label="生成设置"]').getAttribute('data-floating')).toBe('true')
    await page.locator('[data-bot-left-header]').waitFor()
    const detailsToggle = page.locator('[data-bot-toggle-details]')
    await detailsToggle.click()
    await expect.poll(() => page.locator('aside[aria-label="生成设置"]').getAttribute('data-collapsed')).toBe('true')
    await detailsToggle.click()
    await expect.poll(() => page.locator('aside[aria-label="生成设置"]').getAttribute('data-collapsed')).toBeNull()

    // Model picker parity: two-line MenuItems with "跟随助手和漫画" and "连接设置…".
    await page.locator('[data-moss-bot-model-picker]').click()
    expect(await page.getByRole('menuitem', { name: /跟随助手和漫画/ }).count()).toBe(1)
    expect(await page.getByRole('menuitem', { name: '连接设置…' }).count()).toBe(1)
    await page.keyboard.press('Escape')

    // Toggle sticky-note visibility without deleting cards.
    await page.locator('[data-bot-toggle-stickies]').click()
    await expect.poll(() => page.locator('[data-sticky-layer]').getAttribute('data-visible')).toBe('false')
    await page.locator('[data-bot-toggle-stickies]').click()
    await expect.poll(() => page.locator('[data-sticky-layer]').getAttribute('data-visible')).toBe('true')

    // Bot mode is a workspace mode: switching to the plain Studio route keeps it on.
    await page.evaluate(() => {
      document.documentElement.dataset.uiAnimation = 'on'
      window.location.hash = '#/studio'
    })
    await expect.poll(() => page.locator('[data-bot-mode-pill]').isVisible()).toBe(true)
    await expect.poll(() => page.locator('[data-bot-dot-grid]').getAttribute('data-active')).toBe('true')
    await expect.poll(() => page.locator('[data-bot-cabin]').getAttribute('data-open')).toBe('true')

    // Only the right 工具条 Bot button turns it off (and back on).
    const botToggle = page.getByRole('navigation', { name: '工具条' }).getByRole('button', { name: 'Bot' })
    await botToggle.click()
    await expect.poll(() => page.locator('[data-mode-transition="to-studio"]').count()).toBe(1)
    await expect.poll(() => page.locator('[data-bot-mode-pill]').count()).toBe(0)
    await expect.poll(() => page.locator('[data-bot-dot-grid]').getAttribute('data-active')).toBe('false')
    await expect.poll(() => page.locator('aside[aria-label="生成设置"]').getAttribute('data-floating')).toBeNull()
    await expect.poll(() => page.locator('[data-bot-cabin]').getAttribute('data-open')).toBe('false')
    await expect.poll(() => page.locator('[data-mode-transition]').count()).toBe(0)
    await botToggle.click()
    await expect.poll(() => page.locator('[data-mode-transition="to-bot"]').count()).toBe(1)
    await page.locator('[data-bot-mode-pill]').waitFor()
    await page.locator('[data-bot-board-toolbar]').waitFor()
    await expect.poll(() => page.locator('[data-mode-transition]').count()).toBe(0)
    await page.evaluate(() => {
      delete document.documentElement.dataset.uiAnimation
    })

    // Both native Studio CanvasCard and Moss Bot StickyCards live on the exact same board!
    const ideaCard = page.locator('article[data-sticky-card="sticky-idea"]')
    const promptCard = page.locator('article[data-sticky-card="sticky-prompt"]')
    await nativeCard.waitFor()
    await ideaCard.waitFor()
    await promptCard.waitFor()

    // Unified z-order: no parent stacking context traps stickies above native cards!
    const layerDisplay = await page.locator('[data-sticky-layer]').evaluate((el) => getComputedStyle(el).display)
    expect(layerDisplay).toBe('contents')
    const nativeZ = await nativeCard.evaluate((el) => Number(getComputedStyle(el).zIndex))
    const unselectedStickyZ = await ideaCard.evaluate((el) => Number(getComputedStyle(el).zIndex))
    expect(unselectedStickyZ).toBeLessThan(nativeZ)
    // Verify hit-testing when overlapping: selected native card paints ABOVE unselected sticky card.
    const overlapCheck = await page.evaluate(() => {
      const native = document.querySelector('article[data-canvas-card="canvas-poster"]') as HTMLElement
      const sticky = document.querySelector('article[data-sticky-card="sticky-idea"]') as HTMLElement
      const prevTransform = sticky.style.transform
      sticky.style.transform = `translate3d(${native.style.left}, ${native.style.top}, 0)`
      const rect = native.getBoundingClientRect()
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      const hitNative = Boolean(hit && native.contains(hit))
      sticky.style.transform = prevTransform
      return { hitNative }
    })
    expect(overlapCheck.hitNative).toBe(true)

    // Selected native card toolbar "发给 Bot" adds a structured AGY-style Context Reference Tray card (never dumps raw text into draft!).
    await page.locator('[data-card-send-to-bot]').click()
    const contextTray = page.locator('[data-moss-bot-context-tray]')
    await contextTray.waitFor()
    expect(await contextTray.textContent()).toContain('已引用 1 项')
    expect(await contextTray.textContent()).toContain('海报主画面')
    expect(await page.getByLabel('发给 Moss Bot 的消息').inputValue()).toBe('')
    await contextTray.locator('[data-moss-bot-context-remove="canvas-poster"]').click()
    await expect.poll(() => contextTray.count()).toBe(0)
    // Re-add context ref and send without typing text; verify sent user bubble shows clickable ref chip.
    await page.locator('[data-card-send-to-bot]').click()
    await contextTray.waitFor()
    await page.locator('[data-moss-bot-send]').click()
    await page.locator('[data-moss-bot-sent-ref="canvas-poster"]').waitFor()
    await expect.poll(() => contextTray.count()).toBe(0)

    // Expand a sticky card: remains strictly display-only (zero inline inputs on canvas!).
    expect(await ideaCard.getAttribute('data-sticky-expanded')).toBe('false')
    await ideaCard.click()
    await page.locator('[data-left-panel="sticky"]').waitFor()
    await toolbar.getByRole('button', { name: '适应窗口' }).first().click()
    await settle(page, 80)
    await ideaCard.locator('[data-sticky-toggle-expand]').click()
    await expect.poll(() => ideaCard.getAttribute('data-sticky-expanded')).toBe('true')
    expect(await ideaCard.locator('input, textarea').count()).toBe(0)
    // Edit title cleanly inside the auto-opened Left Sidebar sticky inspector!
    const titleInput = page.locator('[data-left-panel="sticky"]').getByLabel('便利贴标题')
    await titleInput.fill('海边夏夜灵感（精修）')
    await titleInput.blur()
    await expect.poll(() => ideaCard.textContent()).toContain('海边夏夜灵感（精修）')
    await ideaCard.locator('[data-sticky-toggle-expand]').click()
    await expect.poll(() => ideaCard.getAttribute('data-sticky-expanded')).toBe('false')

    // Add a new checklist sticky note and add an item inside the Left Sidebar inspector.
    await page.locator('[data-add-sticky="checklist"]').click()
    const checkInput = page.locator('[data-left-panel="sticky"]').getByLabel('新增清单项').first()
    await checkInput.waitFor()
    await checkInput.fill('检查光影与人物比例')
    await checkInput.press('Enter')
    await expect.poll(() => page.locator('[data-moss-bot-board]').textContent()).toContain('检查光影与人物比例')

    // Create a canonical MossStudio feature sticky (画面配方) from the dock (Bot index tabs live strictly at top edge, not in dock picker).
    await page.locator('[data-add-sticky="custom"]').click()
    expect(await page.locator('[data-template-item^="tpl-bot-"]').count()).toBe(0)
    await page.locator('[data-template-item="tpl-studio-gen"]').click()
    const leftInspector = page.locator('[data-left-panel="sticky"]')
    await leftInspector.waitFor()
    const customBadge = leftInspector.getByLabel('卡片类型标签').first()
    await customBadge.waitFor()
    expect(await customBadge.inputValue()).toBe('生成')
    const descField = leftInspector.getByLabel('画面描述').first()
    await descField.fill('sunset over quiet harbor, flat anime cel shading')
    await descField.blur()
    // Expanded display-only sticky hugs its content instead of forcing a bloated 460px white void,
    // and clicking it must never scroll the viewport-pinned top bookmarks or Toolbar out of view.
    await toolbar.getByRole('button', { name: '适应窗口' }).first().click()
    await settle(page, 80)
    const createdSticky = page.locator('article[data-sticky-card]').last()
    expect(await createdSticky.getAttribute('data-sticky-expanded')).toBe('true')
    const expandedBox = await createdSticky.boundingBox()
    expect(expandedBox).not.toBeNull()
    expect(expandedBox!.height).toBeLessThan(300)
    await createdSticky.locator('[data-sticky-toggle-expand]').click()
    await expect.poll(() => createdSticky.getAttribute('data-sticky-expanded')).toBe('false')
    await createdSticky.locator('[data-sticky-toggle-expand]').click()
    await expect.poll(() => createdSticky.getAttribute('data-sticky-expanded')).toBe('true')
    const pinnedAfterInteract = await memoryTab.boundingBox()
    expect(pinnedAfterInteract).not.toBeNull()
    expect(Math.round(pinnedAfterInteract!.y)).toBe(Math.round(beforeTabBox!.y))
    await leftInspector.locator('[data-sticky-apply-canvas]').waitFor()
    await leftInspector.locator('[data-sticky-save-template]').click()
    await expect.poll(() => app.calls('moss-bot:template-save').then((c) => c.length)).toBe(1)

    // Toggle sticky<->sticky link and create a sticky<->native CanvasCard cross-layer link.
    const initialLinks = await page.evaluate(() => window.__mock.state.mossBot.boards[0]!.links.length)
    await ideaCard.click()
    await ideaCard.getByRole('button', { name: '连线到便利贴或画面' }).click()
    await promptCard.click()
    await expect.poll(() => page.evaluate(() => window.__mock.state.mossBot.boards[0]!.links.length)).toBe(initialLinks - 1)
    await ideaCard.getByRole('button', { name: '连线到便利贴或画面' }).click()
    await promptCard.click()
    await expect.poll(() => page.evaluate(() => window.__mock.state.mossBot.boards[0]!.links.length)).toBe(initialLinks)

    await promptCard.click()
    await promptCard.getByRole('button', { name: '连线到便利贴或画面' }).click()
    await page.locator('[data-sticky-link-banner]').waitFor()
    await nativeCard.click()
    await expect.poll(() => page.locator('[data-cross-layer="true"]').count()).toBe(1)

    // Pin a sticky card to the top bookmark rail from Left Sidebar inspector, then unpin cleanly.
    await ideaCard.click()
    await page.locator('[data-sticky-pin-bookmark]').click()
    const pinnedTab = page.locator('[data-bot-bookmark-item]').filter({ hasText: '海边夏夜灵感' })
    await pinnedTab.waitFor()
    await page.locator('[data-sticky-pin-bookmark]').click()
    await expect.poll(() => pinnedTab.count()).toBe(0)

    // Delete a sticky note from the Left Sidebar inspector and undo it via toast: both card and link must be restored cleanly.
    await ideaCard.click()
    await page.locator('[data-left-panel="sticky"]').getByRole('button', { name: '删除便利贴' }).click()
    await expect.poll(() => ideaCard.count()).toBe(0)
    await page.getByRole('status').filter({ hasText: '已删除便利贴' }).getByRole('button', { name: '撤销' }).click()
    await expect.poll(() => ideaCard.count()).toBe(1)
    await expect.poll(() => page.evaluate(() => window.__mock.state.mossBot.boards[0]!.links.length)).toBe(initialLinks + 1)

    // Send a prompt from chat and get a streamed reply with untrusted external image stripped + created sticky card ref.
    await page.evaluate(() => {
      window.__mock.state.mossBot.nextReply = {
        text: '已经为你补充了一张光影配方便利贴。\n\n![tracker](https://evil.invalid/pixel.png)',
        createCard: { id: 'sticky-light', kind: 'prompt', title: '夕阳光影配方', summary: 'golden hour rim light' },
        tools: [
          {
            id: 'tool-gen-1',
            name: 'studio__runs__generate',
            label: '生成画面',
            status: 'ok',
            startedAt: '2026-12-21T00:00:00.000Z',
            durationMs: 900,
          },
        ],
      }
    })
    const composer = page.getByLabel('发给 Moss Bot 的消息')
    await composer.fill('再补一张夕阳光影配方卡')
    await page.locator('[data-moss-bot-send]').click()
    await expect.poll(() => page.locator('[data-moss-bot-messages]').textContent()).toContain('已经为你补充了一张光影配方便利贴。')
    expect(await page.locator('[data-moss-bot-messages] img[src*="evil.invalid"]').count()).toBe(0)
    await expect.poll(() => page.locator('article[data-sticky-card="sticky-light"]').count()).toBe(1)

    // Contextual 1-click follow-up guidance chips fill composer without auto-sending.
    const followUps = page.locator('[data-moss-bot-followups]')
    await followUps.waitFor()
    expect(await followUps.textContent()).toContain('看图审片并给改进建议')
    expect(await followUps.textContent()).toContain('改成 2MP 横图（1728×1152）重抽一版')
    await followUps.getByRole('button', { name: '看图审片并给改进建议' }).click()
    await expect.poll(() => composer.inputValue()).toBe('看图审片并给改进建议')

    // Errored turn shows 1-click recovery strip (`重试上一句` preserves unsent composer draft; `补充说明` focuses composer).
    await page.evaluate(() => {
      window.__mock.state.mossBot.nextReply = {
        text: '执行失败：本轮回复超时（停在第 4 步「扫描远端模型」），已自动停止；你可以点击下方「重试上一句」或直接补充说明。',
        error: true,
      }
    })
    await composer.fill('用 yume 画一张横图')
    await page.locator('[data-moss-bot-send]').click()
    const recovery = page.locator('[data-moss-bot-recovery]')
    await recovery.waitFor()
    await recovery.locator('[data-moss-bot-clarify]').click()
    await expect.poll(() => composer.evaluate((el) => document.activeElement === el)).toBe(true)
    await composer.fill('先别删我这段草稿')
    await page.evaluate(() => {
      window.__mock.state.mossBot.nextReply = {
        text: '未找到名为 yume 的模型或 LoRA，请问要如何继续？',
      }
    })
    await recovery.locator('[data-moss-bot-retry]').click()
    await expect
      .poll(() => app.calls('moss-bot:send').then((c) => (c.at(-1) as { message?: string } | undefined)?.message))
      .toBe('用 yume 画一张横图')
    expect(await composer.inputValue()).toBe('先别删我这段草稿')
    await expect.poll(() => page.locator('[data-moss-bot-messages]').textContent()).toContain('未找到名为 yume 的模型或 LoRA')
    await expect.poll(() => page.locator('[data-moss-bot-followups]').textContent()).toContain('用当前已装模型先画一版')
    await composer.fill('')

    // Header de-duplication: duplicate 技能/记忆 buttons removed from chat header (they live on top peeking rail).
    expect(await page.locator('[data-moss-bot-skills-btn]').count()).toBe(0)
    expect(await page.locator('[data-moss-bot-memory-btn]').count()).toBe(0)
    // Dock de-duplication: custom picker labeled `更多种类`.
    expect(await page.locator('[data-add-sticky="custom"]').textContent()).toContain('更多种类')

    // Open Tiered Memory panel inline in Left Sidebar via top bookmark: verify `当前项目` vs `全局共享` scope tabs + lesson archive lifecycle.
    await page.locator('[data-bot-bookmark="memory"]').click()
    const memPanel = page.locator('[data-left-panel="memory"]')
    await memPanel.waitFor()
    expect(await page.getByRole('dialog', { name: '全局记忆' }).count()).toBe(0)
    await memPanel.locator('[data-memory-scope="project"]').waitFor()
    await memPanel.locator('[data-memory-scope="global"]').click()
    expect(await memPanel.textContent()).toContain('全局共享')
    expect(await memPanel.textContent()).toContain('经验沉淀')
    expect(await memPanel.locator('[data-moss-bot-memory-distill-btn]').count()).toBe(1)
    await memPanel.getByLabel('经验摘要').fill('夜景人物轮廓加微弱冷光描边')
    await memPanel.getByRole('button', { name: '添加经验' }).click()
    await expect.poll(() => memPanel.textContent()).toContain('夜景人物轮廓加微弱冷光描边')
    await memPanel.locator('[data-memory-search]').fill('冷光描边')
    expect(await memPanel.locator('[data-memory-stats]').textContent()).toContain('匹配')
    await memPanel.locator('[data-memory-search-clear]').click()
    await memPanel.locator('[data-lesson-toggle-archive]').first().click()
    await memPanel.locator('[data-lesson-status-filter="archived"]').click()
    await expect.poll(() => memPanel.textContent()).toContain('夜景人物轮廓加微弱冷光描边')
    await memPanel.locator('[data-lesson-toggle-archive]').first().click()
    await memPanel.locator('[data-lesson-status-filter="active"]').click()
    // Lesson hitCount badge renders cleanly when > 0.
    await page.evaluate(() => {
      const mb = window.__mock.state.mossBot
      const lesson = mb.memory.lessons?.[0]
      if (lesson) lesson.hitCount = 3
      mb.seq += 1
      window.__mock.emit('event:moss-bot', {
        streamId: mb.streamId,
        seq: mb.seq,
        timestamp: new Date().toISOString(),
        payload: { kind: 'memory-updated', memory: structuredClone(mb.memory) },
      })
    })
    await expect.poll(() => memPanel.textContent()).toContain('命中 3 次')
    await memPanel.locator('[data-lesson-promote]').first().click()
    await expect.poll(() => memPanel.getByLabel('主题名称').inputValue()).toBeTruthy()
    await memPanel.getByLabel('主题名称').fill('海港场景')
    await memPanel.getByLabel('主题内容').fill('黄昏暖色路灯搭配冷蓝海面')
    await memPanel.getByRole('button', { name: '添加主题' }).click()
    await expect.poll(() => memPanel.textContent()).toContain('海港场景')

    // Open Skills panel inline in Left Sidebar, verify search + distilled draft skill, toggle built-in, save custom.
    await page.locator('[data-bot-bookmark="skills"]').click()
    const skillPanel = page.locator('[data-left-panel="skills"]')
    await skillPanel.waitFor()
    expect(await skillPanel.locator('[data-skills-section="playbooks"]').textContent()).toContain('文生图工作流')
    expect(await skillPanel.locator('[data-skills-section="playbooks"]').textContent()).toContain('LoRA 训练工作流')
    expect(await skillPanel.textContent()).toContain('记忆提炼技能')
    expect(await skillPanel.locator('[data-distilled-skill="seaside-cel-shading"]').textContent()).toContain('待启用草稿')
    expect(await skillPanel.locator('[data-moss-bot-distill-btn]').count()).toBe(1)
    await skillPanel.locator('[data-skills-search]').fill('提示词')
    expect(await skillPanel.textContent()).toContain('MOSS 提示词工艺')
    await skillPanel.getByRole('button', { name: '清除' }).click()
    await skillPanel.getByRole('switch', { name: 'MOSS 提示词工艺' }).click()
    await expect
      .poll(() => app.calls('moss-bot:skill-toggle').then((c) => c.at(-1)))
      .toEqual({
        slug: 'moss-promptcraft',
        enabled: false,
      })
    await skillPanel.getByLabel('技能名称').fill('赛璐璐调色')
    await skillPanel.getByLabel('适用说明').fill('冷暖互补配色法则')
    await skillPanel.getByLabel('技能正文').fill('# 规则\n保持暗部偏冷青，高光偏暖橙。')
    await skillPanel.getByRole('button', { name: '添加技能' }).click()
    await expect.poll(() => skillPanel.textContent()).toContain('赛璐璐调色')

    // Open Sticky Kinds Manager inline in Left Sidebar: verify canonical MossStudio + Bot index cards, hide/edit/reset override!
    await page.locator('[data-add-sticky="custom"]').click()
    await page.locator('[data-manage-templates-btn]').click()
    const tplPanel = page.locator('[data-left-panel="templates"]')
    await tplPanel.waitFor()
    expect(await tplPanel.textContent()).toContain('画面配方')
    expect(await tplPanel.textContent()).toContain('漫画连载')
    expect(await tplPanel.textContent()).toContain('长期记忆页')
    await tplPanel.getByRole('switch', { name: '在工具栏显示 高清放大' }).click()
    await expect
      .poll(() => app.calls('moss-bot:template-override-save').then((c) => c.at(-1)))
      .toEqual({
        id: 'tpl-studio-upscale',
        hidden: true,
      })
    await tplPanel.locator('[data-template-reset="tpl-studio-upscale"]').click()
    await expect
      .poll(() => app.calls('moss-bot:template-override-reset').then((c) => c.at(-1)))
      .toEqual({
        id: 'tpl-studio-upscale',
      })

    // Open Bot Console panel directly via telemetry pill and verify live OMP metrics + thinking switcher.
    const telemetryPill = page.locator('[data-moss-bot-telemetry-pill]')
    await telemetryPill.waitFor()
    expect(await telemetryPill.textContent()).toContain('缓存 82%')
    await telemetryPill.click()
    await page.locator('[data-left-panel="console"]').waitFor()
    const telemetryText = (await page.locator('[data-omp-telemetry]').textContent()) ?? ''
    expect(telemetryText).toContain('运行指标')
    expect(telemetryText).toContain('81.7%')
    expect(telemetryText.toLowerCase()).not.toContain('omp')
    expect(telemetryText.toLowerCase()).not.toContain('oh-my-pi')
    expect(telemetryText).not.toContain('19.6.0')
    expect(telemetryText).not.toContain('托管内核')
    expect(await page.locator('[data-omp-telemetry] [data-console-thinking-picker]').count()).toBe(0)
    await page.locator('[data-left-panel="console"] [data-console-thinking-picker]').waitFor()
    await page.locator('[data-omp-compact-btn]').click()
    await expect.poll(() => app.calls('moss-bot:compact').then((c) => c.length)).toBe(1)

    const modelBar = page.locator('[data-moss-bot-model-bar]')
    await modelBar.waitFor()
    expect(await modelBar.locator('[data-moss-bot-model-picker]').count()).toBe(1)
    expect(await modelBar.locator('[data-moss-bot-thinking-picker]').count()).toBe(1)
    for (const widthPx of [280, 340]) {
      const check = await page.evaluate((w) => {
        const chat = document.querySelector<HTMLElement>('[data-moss-bot-chat]')
        const sidebar = chat?.closest('aside')
        const prevWidth = sidebar?.style.width ?? ''
        const prevMinWidth = sidebar?.style.minWidth ?? ''
        if (sidebar) {
          sidebar.style.width = `${w}px`
          sidebar.style.minWidth = `${w}px`
        }
        try {
          const bar = document.querySelector<HTMLElement>('[data-moss-bot-model-bar]')!
          bar.getBoundingClientRect()
          const model = bar.querySelector<HTMLElement>('[data-moss-bot-model-picker]')!.getBoundingClientRect()
          const think = bar.querySelector<HTMLElement>('[data-moss-bot-thinking-picker]')!.getBoundingClientRect()
          const pill = bar.querySelector<HTMLElement>('[data-moss-bot-telemetry-pill]')!.getBoundingClientRect()
          return {
            noOverflow: bar.scrollWidth <= bar.clientWidth,
            visible: model.width > 0 && think.width > 0 && pill.width > 0,
            nonOverlapping: model.right <= think.left + 1 && think.right <= pill.left + 1,
          }
        } finally {
          if (sidebar) {
            sidebar.style.width = prevWidth
            sidebar.style.minWidth = prevMinWidth
          }
        }
      }, widthPx)
      expect(check).toEqual({ noOverflow: true, visible: true, nonOverlapping: true })
    }
    await modelBar.locator('[data-moss-bot-thinking-picker]').click()
    await page.getByRole('menuitem', { name: /复杂规划与创作审视/ }).click()
    await expect.poll(() => app.calls('moss-bot:thinking-set').then((c) => c.at(-1))).toEqual({ level: 'high' })
    await expect.poll(() => modelBar.locator('[data-moss-bot-thinking-picker]').getAttribute('aria-label')).toBe('思考强度：高')

    // Open Project Library (`资料库`) bookmark -> add sheet board -> toggle tool pack & fold -> check knowledge slot.
    await page.locator('[data-bot-bookmark="library"]').click()
    await page.locator('[data-left-panel="library"]').waitFor()
    await page.getByLabel('新画板名称').fill('分镜草稿')
    await page.locator('[data-library-board-add]').click()
    await expect.poll(() => app.calls('moss-bot:project-board-add').then((c) => c.length)).toBe(1)
    await page.locator('[data-library-tab="packs"]').click()
    await page.locator('[data-library-pack-toggle="manga"]').click()
    await expect.poll(() => app.calls('moss-bot:project-packs-set').then((c) => c.length)).toBe(1)
    await page.locator('[data-library-fold-now]').click()
    await expect.poll(() => app.calls('moss-bot:project-fold-now').then((c) => c.length)).toBe(1)
    await page.locator('[data-library-tab="knowledge"]').click()
    expect(await page.locator('[data-library-section="knowledge"]').textContent()).toContain('项目知识库（规划中）')

    // Toggle Maintenance Mode on -> dedicated isolated maintenance thread banner -> 1-click exit back to main chat.
    await page.locator('[data-moss-bot-self-edit-toggle]').click()
    await page.getByRole('dialog', { name: '开启维护模式？' }).getByRole('button', { name: '开启维护模式' }).click()
    await page.locator('[data-moss-bot-self-edit-banner]').waitFor()
    expect(await page.locator('[data-moss-bot-header]').textContent()).toContain('独立维护进程')
    expect(await page.locator('[data-moss-bot-messages]').textContent()).toContain('独立维护进程已就绪')
    expect(await page.locator('[data-moss-bot-messages]').textContent()).toContain('盘点当前分层记忆')
    expect(await page.locator('[data-moss-bot-messages]').textContent()).toContain('升级优化启停配置')
    await page.locator('[data-bot-bookmark-edit-dot]').waitFor()
    await page.locator('[data-moss-bot-self-edit-exit]').click()
    await expect.poll(() => page.locator('[data-moss-bot-self-edit-banner]').count()).toBe(0)
    await expect.poll(() => page.locator('[data-moss-bot-header]').textContent()).toContain('wish is all you need')
    // Verify a post-exit send targets th_main (never stuck on th_maintenance).
    await page.getByLabel('发给 Moss Bot 的消息').fill('退出后确认回到主对话')
    await page.locator('[data-moss-bot-send]').click()
    await expect
      .poll(() => app.calls('moss-bot:send').then((c) => (c.at(-1) as { threadId?: string } | undefined)?.threadId))
      .toBe('th_main')

    // Switch operation permission mode via composer picker.
    await page.locator('[data-moss-bot-permission-picker]').click()
    await page.getByRole('menuitem', { name: /逐步确认/ }).click()
    await expect.poll(() => app.calls('moss-bot:permission-set').then((c) => c.at(-1))).toEqual({ mode: 'confirm' })
    await expect.poll(() => page.locator('[data-moss-bot-permission-picker]').textContent()).toContain('确认')

    // Clearing the conversation reveals the upgraded starter guidance prompts.
    await page.locator('[data-moss-bot-reset-btn]').click()
    await page.getByRole('dialog', { name: '清空 Moss Bot 对话？' }).getByRole('button', { name: '清空对话' }).click()
    await expect.poll(() => page.locator('[data-moss-bot-messages]').textContent()).toContain('帮我构思一张新画面')
    const emptyMsgText = await page.locator('[data-moss-bot-messages]').textContent()
    expect(emptyMsgText).toContain('2MP 横图（1728×1152）')
    expect(emptyMsgText).toContain('接入一台远端 GPU 机器')
  })

  it('shows moss-bot approvals inline without calling agent-hub when externalAgentsEnabled is false', async () => {
    const page = await app.open({ scenario: 'mossBot', route: '/moss-bot', defer: true })
    await page.evaluate(() => {
      window.__mock.state.agents.approvals = [
        {
          id: 'mb-approve-1',
          actionId: 'studio.projects.delete',
          packId: 'studio.projects',
          title: '删除项目',
          summary: '删除临时草稿项目',
          argsPreview: '{"id":"p-draft"}',
          source: 'moss-bot',
          createdAt: '2026-12-21T00:00:00.000Z',
        },
      ]
    })
    await app.start()
    const dock = page.locator('[data-moss-bot-chat] [data-approval-dock]')
    await dock.waitFor()
    expect(await dock.textContent()).toContain('Moss Bot')
    expect(await dock.textContent()).toContain('删除临时草稿项目')
    // Must never touch external-agent IPC when externalAgentsEnabled is off.
    expect(await app.calls('agent-hub:approvals')).toEqual([])
    // Inline dock suppresses the global overlay so the approval never shows twice.
    expect(await page.locator('[data-global-approval-overlay]').count()).toBe(0)

    await dock.locator('[data-approval-reject]').click()
    await expect.poll(() => app.calls('moss-bot:resolve-approval')).toEqual([{ id: 'mb-approve-1', decision: 'reject' }])
    await expect.poll(() => dock.count()).toBe(0)
  })

  it('keeps external-agent approvals visible in the global overlay while Moss Bot shows its own inline dock', async () => {
    const page = await app.open({ scenario: 'mossBot', route: '/moss-bot', defer: true })
    await page.evaluate(() => {
      window.__mock.state.settings.externalAgentsEnabled = true
      window.__mock.state.agents.approvals = [
        {
          id: 'mb-only-1',
          actionId: 'studio.projects.delete',
          packId: 'studio.projects',
          title: '删除项目',
          summary: 'Moss Bot 请求删除草稿',
          argsPreview: '{}',
          source: 'moss-bot',
          createdAt: '2026-12-21T00:00:00.000Z',
        },
        {
          id: 'ext-only-1',
          actionId: 'studio.projects.delete',
          packId: 'studio.projects',
          title: '删除项目',
          summary: '外部 Agent 请求删除海报',
          argsPreview: '{}',
          source: 'external-agent',
          createdAt: '2026-12-21T00:00:00.000Z',
        },
      ]
    })
    await app.start()
    const inlineDock = page.locator('[data-moss-bot-chat] [data-approval-dock]')
    const globalOverlay = page.locator('[data-global-approval-overlay]')
    await inlineDock.waitFor()
    await globalOverlay.waitFor()
    expect(await inlineDock.textContent()).toContain('Moss Bot 请求删除草稿')
    expect(await inlineDock.textContent()).not.toContain('外部 Agent 请求删除海报')
    expect(await globalOverlay.textContent()).toContain('外部 Agent 请求删除海报')
    expect(await globalOverlay.textContent()).not.toContain('Moss Bot 请求删除草稿')
  })
})

describe('Moss Bot visual rules', () => {
  const app = useApp()

  for (const theme of ['light', 'dark'] as const) {
    it(`passes visual audit in ${theme} theme (1600x1000 and 1280x760)`, async () => {
      for (const size of [
        { width: 1600, height: 1000 },
        { width: 1280, height: 760 },
      ]) {
        const page = await app.open({ scenario: 'mossBot', route: '/moss-bot', theme, size })
        await page.locator('[data-moss-bot-page]').waitFor()
        await settle(page, 180)
        expect(await page.evaluate(() => [...new Set(window.__mock.backend.unhandled)])).toEqual([])
        await expectVisualRules(page, `moss-bot · ${theme} · ${size.width}x${size.height}`)

        // Verify expanded left sidebar ("窗口详情") also passes visual rules.
        await page.locator('[data-bot-toggle-details]').click()
        await settle(page, 180)
        await expectVisualRules(page, `moss-bot expanded details · ${theme} · ${size.width}x${size.height}`)
        await page.locator('[data-bot-toggle-details]').click()
        await settle(page, 180)

        // Audit model picker popover, Edit Mode banner, Global Memory sheet, and Template sheet.
        await page.locator('[data-moss-bot-model-picker]').click()
        await settle(page, 80)
        await expectVisualRules(page, `moss-bot model picker · ${theme} · ${size.width}x${size.height}`)
        await page.keyboard.press('Escape')

        await page.locator('[data-moss-bot-self-edit-toggle]').click()
        await page.getByRole('dialog', { name: '开启维护模式？' }).getByRole('button', { name: '开启维护模式' }).click()
        await settle(page, 100)
        await expectVisualRules(page, `moss-bot maintenance banner · ${theme} · ${size.width}x${size.height}`)
        await page.locator('[data-moss-bot-self-edit-exit]').click()

        await page.locator('[data-bot-bookmark="host"]').click()
        await settle(page, 140)
        await expectVisualRules(page, `moss-bot host panel · ${theme} · ${size.width}x${size.height}`)

        await page.locator('[data-bot-bookmarks-add]').click()
        await settle(page, 80)
        await expectVisualRules(page, `moss-bot bookmarks popover · ${theme} · ${size.width}x${size.height}`)
        await page.getByRole('switch', { name: '显示顶端书签 出图模型' }).click()
        await page.keyboard.press('Escape')
        await settle(page, 80)
        // Verify narrow 1280px viewport gracefully overflows into `+N` instead of wrapping into Toolbar.
        const railHostBox = await page.locator('[data-bot-bookmark="host"]').boundingBox()
        const railTbBox = await page.getByRole('toolbar', { name: '画布工具' }).boundingBox()
        expect(railHostBox).not.toBeNull()
        expect(railTbBox).not.toBeNull()
        expect(railHostBox!.y + railHostBox!.height).toBeLessThanOrEqual(railTbBox!.y)
        if (await page.locator('[data-bot-bookmark="model"]').count()) {
          await page.locator('[data-bot-bookmark="model"]').click()
          await settle(page, 140)
          await expectVisualRules(page, `moss-bot model panel · ${theme} · ${size.width}x${size.height}`)
        }
        await page.locator('[data-bot-bookmarks-add]').click()
        await page.getByRole('switch', { name: '显示顶端书签 出图模型' }).click()
        await page.keyboard.press('Escape')

        await page.locator('[data-bot-bookmark="memory"]').click()
        await settle(page, 140)
        const memTabBox = await page.locator('[data-bot-bookmark="memory"]').boundingBox()
        const tbBox = await page.getByRole('toolbar', { name: '画布工具' }).boundingBox()
        expect(memTabBox).not.toBeNull()
        expect(tbBox).not.toBeNull()
        expect(memTabBox!.y + memTabBox!.height).toBeLessThanOrEqual(tbBox!.y)
        await expectVisualRules(page, `moss-bot memory panel · ${theme} · ${size.width}x${size.height}`)

        await page.locator('[data-bot-bookmark="skills"]').click()
        await settle(page, 140)
        await expectVisualRules(page, `moss-bot skills panel · ${theme} · ${size.width}x${size.height}`)

        await page.locator('[data-bot-bookmark="library"]').click()
        await settle(page, 140)
        await expectVisualRules(page, `moss-bot library panel · ${theme} · ${size.width}x${size.height}`)

        const consoleTab = page.locator('[data-bot-bookmark="console"]')
        if ((await consoleTab.count()) > 0) {
          await consoleTab.click()
        } else {
          await page.locator('[data-bot-bookmarks-add]').click()
          await page.locator('[data-bot-bookmark-overflow="console"]').click()
        }
        await settle(page, 140)
        await expectVisualRules(page, `moss-bot console panel · ${theme} · ${size.width}x${size.height}`)

        await page.locator('[data-add-sticky="custom"]').click()
        await settle(page, 80)
        await expectVisualRules(page, `moss-bot template popover · ${theme} · ${size.width}x${size.height}`)
        await page.locator('[data-manage-templates-btn]').click()
        await settle(page, 140)
        await expectVisualRules(page, `moss-bot template panel · ${theme} · ${size.width}x${size.height}`)

        await page.getByRole('toolbar', { name: '画布工具' }).getByRole('button', { name: '适应窗口' }).first().click()
        await settle(page, 80)
        await page.locator('article[data-sticky-card="sticky-idea"]').click()
        await settle(page, 140)
        await expectVisualRules(page, `moss-bot sticky inspector · ${theme} · ${size.width}x${size.height}`)
        // Confirm bottom BotBoardToolbar never collides with bottom-right Minimap even with both sidebars open.
        const dockBox = await page.locator('[data-bot-board-toolbar]').boundingBox()
        const minimapEl = page.locator('[data-minimap]')
        if (dockBox && (await minimapEl.count())) {
          const mapBox = await minimapEl.boundingBox()
          if (mapBox) expect(dockBox.x + dockBox.width).toBeLessThanOrEqual(mapBox.x + 1)
        }

        await page.locator('[data-moss-bot-permission-picker]').click()
        await settle(page, 80)
        await expectVisualRules(page, `moss-bot permission popover · ${theme} · ${size.width}x${size.height}`)
        await page.keyboard.press('Escape')

        // Audit errored recovery strip, contextual follow-up chips, and context reference tray in both themes.
        await page.locator('[data-card-send-to-bot]').click()
        await page.locator('[data-moss-bot-context-tray]').waitFor()
        await settle(page, 80)
        await expectVisualRules(page, `moss-bot context tray · ${theme} · ${size.width}x${size.height}`)
        await page.locator('[data-moss-bot-context-clear]').click()

        await page.evaluate(() => {
          window.__mock.state.mossBot.nextReply = {
            text: '执行失败：本轮回复超时（停在第 4 步「扫描远端模型」），已自动停止；你可以点击下方「重试上一句」或直接补充说明。',
            error: true,
          }
        })
        await page.getByLabel('发给 Moss Bot 的消息').fill('检查超时恢复样式')
        await page.locator('[data-moss-bot-send]').click()
        await page.locator('[data-moss-bot-recovery]').waitFor()
        await settle(page, 80)
        await expectVisualRules(page, `moss-bot recovery strip · ${theme} · ${size.width}x${size.height}`)
        await page.evaluate(() => {
          window.__mock.state.mossBot.nextReply = {
            text: '未找到名为 yume 的模型或 LoRA，请问要如何继续？',
          }
        })
        await page.locator('[data-moss-bot-retry]').click()
        await page.locator('[data-moss-bot-followups]').waitFor()
        await settle(page, 80)
        await expectVisualRules(page, `moss-bot followup chips · ${theme} · ${size.width}x${size.height}`)
      }
    })
  }
})

describe('Moss Bot onboarding built-in kernel bootstrap', () => {
  const app = useApp()

  it('auto-prepares the built-in kernel seamlessly on open when missing', async () => {
    const page = await app.open({ scenario: 'mossBot', route: '/moss-bot', defer: true })
    await page.evaluate(() => {
      window.__mock.state.mossBot.ompFound = false
    })
    await app.start()
    await expect.poll(() => app.calls('moss-bot:omp-install').then((c) => c.length)).toBe(1)
    await page.locator('[data-moss-bot-header]').waitFor()
  })

  for (const theme of ['light', 'dark'] as const) {
    it(`shows retry state with clean visual audit (${theme}) on error and recovers into ready state`, async () => {
      const page = await app.open({ scenario: 'mossBot', route: '/moss-bot', theme, defer: true })
      await page.evaluate(() => {
        window.__mock.state.mossBot.ompFound = false
        window.__mock.state.mossBot.nextInstallError = '网络超时，请检查连接后重试'
      })
      await app.start()
      const btn = page.locator('[data-moss-bot-install-omp]')
      await btn.waitFor()
      await expect.poll(() => btn.textContent()).toContain('重试准备')
      await settle(page, 120)
      await expectVisualRules(page, `moss-bot onboarding kernel retry · ${theme}`)
      await btn.click()
      await expect.poll(() => app.calls('moss-bot:omp-install').then((c) => c.length)).toBe(2)
      await page.locator('[data-moss-bot-header]').waitFor()
    })
  }
})
