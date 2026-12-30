import { describe, expect, it } from 'vitest'
import { Ipc } from '@shared/channels'
import { useApp } from '../support/app'

describe('real Electron E2E: Stage3D board card, expandable Three.js director stage, and reference capture', () => {
  const app = useApp()

  it('creates a stage3d card, captures a standalone layout, expands the Three.js director modal, and captures layout + reference image', async () => {
    const page = await app.open({ scenario: 'ready', route: '/studio' })

    // 1. Right-click blank board -> 新建 3D 场景
    const board = page.locator('[data-board]')
    await board.waitFor()
    const box = (await board.boundingBox())!
    await page.mouse.click(box.x + box.width - 120, box.y + 120, { button: 'right' })
    const blankMenu = page.getByRole('menu', { name: '画板' })
    await blankMenu.waitFor()
    await blankMenu.getByRole('menuitem', { name: '新建 3D 场景' }).click()

    const stageCard = page.locator('article[data-canvas-kind="stage3d"]').first()
    await stageCard.waitFor()
    await stageCard.locator('[data-stage3d-face]').waitFor()

    // 2. Left Stage3DPanel appears: add an object, save a camera shot, and capture a standalone layout
    const panel = page.locator('[data-stage3d-panel]')
    await panel.waitFor()
    await panel.locator('[data-stage3d-add-object]').click()
    await panel.getByLabel('新机位书签名称').fill('测试机位')
    await panel.locator('[data-stage3d-save-shot]').click()
    await expect.poll(() => panel.locator('[data-stage3d-shot]').count()).toBe(1)

    const layoutsBefore = await page.locator('article[data-canvas-kind="layout"]').count()
    await panel.locator('[data-stage3d-capture]').click()
    await expect.poll(() => page.locator('article[data-canvas-kind="layout"]').count()).toBe(layoutsBefore + 1)

    // 3. Re-select stage3d card and expand the full-screen Three.js director stage modal
    await stageCard.click()
    await panel.locator('[data-stage3d-open-modal]').click()
    const modal = page.locator('[data-stage3d-modal]')
    await modal.waitFor()

    // Switch render channels (Depth -> Pose -> Clay) without errors
    await modal.getByRole('button', { name: '深度 Depth' }).click()
    await modal.getByRole('button', { name: '骨架 Pose' }).click()
    await modal.getByRole('button', { name: '白模 Clay' }).click()

    // 4. Click 切出画面 + 参考图 -> imports rendered PNG via studioImportImage(bytes) & creates image + linked layout
    const imagesBefore = await page.locator('article[data-canvas-kind="image"]').count()
    await modal.locator('[data-stage3d-modal-capture-ref]').click()
    await expect.poll(() => modal.count(), { timeout: 10_000 }).toBe(0)
    await expect.poll(() => page.locator('article[data-canvas-kind="image"]').count()).toBe(imagesBefore + 1)
    await expect.poll(() => page.locator('article[data-canvas-kind="layout"]').count()).toBe(layoutsBefore + 2)
    await expect
      .poll(async () => (await app.calls<{ projectId: string; bytes?: unknown }>(Ipc.studioImportImage)).length)
      .toBeGreaterThan(0)

    // Master stage3d card remains untouched on the board
    expect(await page.locator('article[data-canvas-kind="stage3d"]').count()).toBe(1)
  })

  it('lints a layout card, applies one-click auto-fix while preserving locked regions, and undoes in one Ctrl+Z', async () => {
    const page = await app.open({ scenario: 'ready', route: '/studio' })

    const layoutCard = page.locator('article[data-canvas-kind="layout"]').first()
    await layoutCard.waitFor()
    await layoutCard.click()

    // LayoutLintBar is visible directly under the default 创作内容 tab
    const lintBar = page.locator('[data-layout-lint]')
    await lintBar.waitFor()

    // Create a text region containing Arabic digits in a Chinese line
    await page.getByRole('button', { name: '新建图层' }).click()
    await page.getByRole('button', { name: '文字', exact: true }).click()
    await page.getByLabel('区域描述').fill('vertical Chinese speech bubble')
    const textInput = page.getByLabel('要显示的文字')
    await textInput.fill('第 15 章的最后防线！')

    // Create a second locked text region with digits to verify locked preservation
    await page.getByRole('button', { name: '新建图层' }).click()
    await page.getByRole('button', { name: '文字', exact: true }).click()
    await page.getByLabel('区域描述').fill('locked Chinese speech bubble')
    await page.getByLabel('要显示的文字').fill('倒计时 3 秒')
    await page.getByRole('button', { name: '锁定区域' }).click()

    // Lint bar must report warnings and expose 一键全部修复 for the unlocked region
    await lintBar.locator('[data-lint-toggle]').click()
    await expect.poll(() => lintBar.locator('[data-lint-issue="ARABIC_DIGITS_IN_BUBBLE"]').count()).toBe(2)
    await expect.poll(() => lintBar.locator('[data-lint-locked]').count()).toBe(1)

    await lintBar.locator('[data-lint-fix-all]').click()

    // Unlocked region fixed, locked region still shows 倒计时 3 秒 and remains locked
    await expect.poll(() => lintBar.locator('[data-lint-issue="ARABIC_DIGITS_IN_BUBBLE"]').count()).toBe(1)
    expect(await page.getByLabel('要显示的文字').inputValue()).toBe('倒计时 3 秒')

    // Single Ctrl+Z undoes the auto-fix back to 2 Arabic-digit warnings
    await page.locator('[data-board]').click({ position: { x: 40, y: 40 } })
    await page.keyboard.press('Control+z')
    await expect.poll(() => lintBar.locator('[data-lint-issue="ARABIC_DIGITS_IN_BUBBLE"]').count()).toBe(2)
  })
})
