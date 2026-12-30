import { describe, expect, it } from 'vitest'
import { createDefaultStageScene } from '@shared/stage3d'
import { Ipc } from '@shared/channels'
import { useApp } from '../support/app'

describe('real Electron E2E: Stage3D board card, expandable Three.js director stage, and reference capture', () => {
  const app = useApp()
  async function addStage(page: typeof app.page) {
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
    return { panel, stageCard }
  }

  it.each(['light', 'dark'] as const)('checks real WebGL depth PNG and modal isolation (%s)', async (theme) => {
    const page = await app.open({ scenario: 'ready', route: '/studio', theme })
    const { panel } = await addStage(page)
    const pair = theme === 'dark'
    if (pair) {
      await panel.getByLabel('水平位置', { exact: true }).press('Home')
      await panel.locator('[data-stage3d-add-character]').click()
      await panel.getByLabel('水平位置', { exact: true }).press('End')
      await panel.getByLabel('景深位置 (Z)').press('End')
    }
    await panel.locator('[data-stage3d-open-modal]').click()
    const modal = page.locator('dialog[open][data-stage3d-modal]')
    await modal.waitFor()
    const viewport = modal.locator('[data-stage3d-viewport]')
    await viewport.click()
    for (const key of ['Delete', 'Control+z', 'Control+Enter']) await page.keyboard.press(key)
    expect(await modal.count()).toBe(1)
    expect(await modal.getByLabel('选择舞台实体').count()).toBe(1)
    await modal.getByRole('button', { name: '深度 Depth' }).click()
    await modal.getByRole('button', { name: '切出画面 + 深度图' }).waitFor()
    await expect
      .poll(() =>
        viewport
          .locator('canvas')
          .first()
          .evaluate((el) => {
            const canvas = el as HTMLCanvasElement
            return (
              canvas.width > 100 &&
              !!canvas.getContext('webgl2') &&
              canvas.width === Math.floor(canvas.clientWidth * window.devicePixelRatio)
            )
          }),
      )
      .toBe(true)
    await app.screenshot('stage-depth-' + theme)
    await modal.locator('[data-stage3d-modal-capture-ref]').click()
    await expect.poll(() => modal.count(), { timeout: 15000 }).toBe(0)
    const stats = await page.evaluate(async (channel) => {
      const { bytes } = window.__mock.callsTo(channel).at(-1) as { bytes: Uint8Array }
      const png = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: 'image/png' }))
      const { width, height } = png
      const ctx = new OffscreenCanvas(width, height).getContext('2d')!
      ctx.drawImage(png, 0, 0)
      png.close()
      const data = ctx.getImageData(0, 0, width, height).data
      const shades = new Set<number>()
      let left = 0,
        right = 0
      for (let i = 0; i < data.length; i += 4) {
        const value = data[i]!
        if (value < 40) continue
        if (value !== data[i + 1] || value !== data[i + 2]) throw new Error('non-gray depth')
        shades.add(value)
        if ((i / 4) % width < width / 2) left = Math.max(left, value)
        else right = Math.max(right, value)
      }
      return { width, height, left, right, levels: shades.size, background: data[0] }
    }, Ipc.studioImportImage)
    expect(stats).toMatchObject({ width: 1024, height: 1536, background: 0 })
    expect(stats.left).toBeGreaterThan(210)
    if (pair) {
      expect(stats.right).toBeGreaterThanOrEqual(40)
      expect(stats.right).toBeLessThan(100)
    } else expect(stats.levels).toBeGreaterThan(60)
  })

  it('exports a fitted annotated PNG and matching layout after cancelled and stationary pointers', async () => {
    const page = await app.open({ scenario: 'ready', route: '/studio', defer: true })
    const scene = createDefaultStageScene(4096, 4096)
    scene.entities[0]!.locked = true
    await page.evaluate((stage3d) => {
      const { canvasFixture, projectFixture } = window.__mock.fixtures
      const stage = canvasFixture({ id: 'stage', kind: 'stage3d', width: 4096, height: 4096, stage3d, layers: [] })
      window.__mock.state.projects = [projectFixture({ id: 'project-1', name: '舞台', canvases: [stage], selectedCanvasId: 'stage' })]
    }, scene)
    await app.start()
    const panel = page.locator('[data-stage3d-panel]')
    expect(await panel.getByLabel('实体名称').isDisabled()).toBe(true)
    await panel.locator('[data-stage3d-open-modal]').click()
    const modal = page.locator('dialog[open][data-stage3d-modal]')
    expect(await modal.getByLabel('自身朝向 (Yaw)').isDisabled()).toBe(true)
    const viewport = modal.locator('[data-stage3d-viewport]')
    const orbit = modal.getByLabel('水平环绕 (Orbit)')
    await viewport.click()
    const rect = (await viewport.boundingBox())!
    for (const type of ['pointercancel', 'lostpointercapture']) {
      await page.mouse.move(rect.x + 150, rect.y + 150)
      await page.mouse.down()
      await page.mouse.move(rect.x + 230, rect.y + 150)
      await expect.poll(() => orbit.inputValue()).not.toBe('0')
      await viewport.dispatchEvent(type, { pointerId: 999 })
      expect(await orbit.inputValue()).not.toBe('0')
      await viewport.dispatchEvent(type, { pointerId: 1 })
      await page.mouse.up()
      await expect.poll(() => orbit.inputValue()).toBe('0')
    }
    await modal.getByRole('button', { name: '审图 Annotated' }).click()
    await modal.getByRole('button', { name: '切出画面 + 审图标注图' }).click()
    await expect.poll(() => modal.count(), { timeout: 15000 }).toBe(0)
    const result = await page.evaluate(async (channel) => {
      const { bytes } = window.__mock.callsTo(channel).at(-1) as { bytes: Uint8Array }
      const png = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: 'image/png' }))
      const { width, height } = png
      const ctx = new OffscreenCanvas(width, height).getContext('2d')!
      ctx.drawImage(png, 0, 0)
      png.close()
      return { width, height, edge: Array.from(ctx.getImageData(656, 900, 1, 1).data) }
    }, Ipc.studioImportImage)
    expect(result).toEqual({ width: 2048, height: 2048, edge: [167, 139, 250, 255] })
    await expect
      .poll(() => page.evaluate(() => window.__mock.state.projects[0]?.canvases.find((c) => c.capturedFrom)), { timeout: 10000 })
      .toMatchObject({
        width: 2048,
        height: 2048,
        capturedFrom: { stageRevision: 1, camera: { orbit: 0 } },
        layers: [{ bbox: [656, 328, 1393, 1851] }],
      })
  })

  it('creates a stage3d card, captures a standalone layout, expands the Three.js director modal, and captures layout + reference image', async () => {
    const page = await app.open({ scenario: 'ready', route: '/studio' })

    const { panel, stageCard } = await addStage(page)
    await panel.locator('[data-stage3d-add-text]').click()
    await panel.getByLabel('文字内容').fill('第一句')
    expect(await panel.getByLabel('自身朝向 (Yaw)').isDisabled()).toBe(true)
    await panel.getByLabel('区域宽度').press('ArrowRight')
    await panel.locator('[data-stage3d-add-object]').click()
    expect(await panel.getByLabel('实体名称').getAttribute('maxlength')).toBe('120')
    expect(await panel.getByLabel('实体描述（切出后作为区域描述）').getAttribute('maxlength')).toBe('4000')
    expect(await panel.getByLabel('新机位书签名称').getAttribute('maxlength')).toBe('120')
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
    expect(await modal.getByLabel('书签名称', { exact: true }).getAttribute('maxlength')).toBe('120')

    // Switch render channels (Depth -> Pose -> Clay) without errors
    await modal.getByRole('button', { name: '深度 Depth' }).click()
    await modal.getByRole('button', { name: '骨架 Pose' }).click()
    await modal.getByRole('button', { name: '白模 Clay' }).click()

    await modal.getByRole('button', { name: '切出画面 + 白模参考图' }).waitFor()
    await modal.getByRole('button', { name: '审图 Annotated' }).click()
    await modal.getByRole('button', { name: '切出画面 + 审图标注图' }).waitFor()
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

  it.each(['light', 'dark'] as const)('fixes geometry in one undo step and confirms text separately (%s)', async (theme) => {
    const page = await app.open({ scenario: 'layoutLint', route: '/studio', theme })

    const layoutCard = page.locator('article[data-canvas-kind="layout"]').first()
    await layoutCard.waitFor()
    await layoutCard.click()

    // LayoutLintBar is visible directly under the default 创作内容 tab
    const lintBar = page.locator('[data-layout-lint]')
    await lintBar.waitFor()

    await lintBar.locator('[data-lint-toggle]').click()
    const row = lintBar.locator('[data-lint-issue="ROW_YMIN_MISALIGNED"]')
    const narrow = lintBar.locator('[data-lint-issue="LONG_BUBBLE_TOO_NARROW"]')
    const digits = lintBar.locator('[data-lint-issue="ARABIC_DIGITS_IN_BUBBLE"]')
    expect(await lintBar.locator('[data-lint-issue="EMPTY_SUMMARY_CAPTION"] button').count()).toBe(0)
    await row.getByRole('button').first().click()
    expect(await page.getByLabel('区域描述').inputValue()).toBe('right')
    expect(await narrow.count()).toBe(1)
    await expect.poll(() => lintBar.locator('[data-lint-issue="ARABIC_DIGITS_IN_BUBBLE"]').count()).toBe(2)
    await expect.poll(() => lintBar.locator('[data-lint-locked]').count()).toBe(1)

    await lintBar.locator('[data-lint-fix-all]').click()

    await expect.poll(() => narrow.count()).toBe(0)
    expect(await row.count()).toBe(0)
    expect(await digits.count()).toBe(2)
    expect(await lintBar.getByRole('status').innerText()).toContain('已修复 2 项')
    expect(await lintBar.locator('[data-lint-fix-all]').count()).toBe(0)
    await digits.first().getByRole('button').click()
    expect(await page.getByLabel('要显示的文字').inputValue()).toBe('倒计时 3 秒')
    await page.keyboard.press('Control+z')
    await expect.poll(() => narrow.count()).toBe(1)
    expect(await row.count()).toBe(1)
    await expect.poll(() => lintBar.locator('[data-lint-issue="ARABIC_DIGITS_IN_BUBBLE"]').count()).toBe(2)
    await digits.locator('[data-lint-fix-item]').click()
    await page.getByText(/转换后：第十五章/).waitFor()
    expect(await digits.count()).toBe(2)
    await page.getByRole('button', { name: '确认修改' }).click()
    await expect.poll(() => digits.count()).toBe(1)
    expect(await digits.locator('[data-lint-locked]').count()).toBe(1)
    expect(await page.getByLabel('要显示的文字').inputValue()).toBe('倒计时 3 秒')
  })
})
