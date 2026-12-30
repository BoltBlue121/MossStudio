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
})
