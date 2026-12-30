import { describe, expect, it } from 'vitest'
import { schemas } from '@shared/schemas'
import { CAMERA_PRESETS } from '@shared/stage3d'
import { compileLayout } from '@renderer/lib/layout'
import { canConnect } from '@renderer/pages/studio/connect'
import { copyAsLayout, createLayoutCanvas, defaultSettings } from '@renderer/pages/studio/canvases'
import { givesPicture } from '@renderer/pages/studio/runs'
import {
  captureStageCanvasToLayout,
  createStageCanvas,
  createStageFromLayoutCanvas,
  updateStageCanvasScene,
} from '@renderer/pages/studio/stage3dNodes'

describe('studio/stage3dNodes card lifecycle, persistence, and capture', () => {
  it('creates, updates, duplicates, and validates stage3d cards under projectSave schema', () => {
    const stage = createStageCanvas([])
    expect(stage.kind).toBe('stage3d')
    expect(stage.layers).toEqual([])
    expect(stage.stage3d?.version).toBe(1)

    const lowCam = CAMERA_PRESETS.find((c) => c.camera.pitch < 0)!.camera
    const updated = updateStageCanvasScene(stage, (scene) => ({
      ...scene,
      camera: lowCam,
      shots: [
        {
          id: 'shot-1',
          name: '低机位仰拍',
          camera: lowCam,
          createdAt: '2026-12-31T00:00:00Z',
        },
      ],
    }))
    expect(updated.stage3d?.revision).toBe(2)

    const duplicated = copyAsLayout(updated, [updated])
    expect(duplicated.kind).toBe('stage3d')
    expect(duplicated.id).not.toBe(updated.id)
    expect(duplicated.stage3d?.shots).toHaveLength(1)

    const payload = {
      id: 'proj-stage-1',
      name: '3D 舞台项目',
      canvases: [updated, duplicated],
      selectedCanvasId: updated.id,
    }
    expect(schemas.projectSave.safeParse(payload).success).toBe(true)
  })

  it('captures an independent, compileLayout-valid layout card without mutating or coupling to the stage3d master', () => {
    const stage = updateStageCanvasScene(createStageCanvas([]), (scene) => ({
      ...scene,
      camera: CAMERA_PRESETS.find((c) => c.id === 'back')!.camera,
    }))
    const stageBefore = JSON.stringify(stage)

    const { created, capture } = captureStageCanvasToLayout(stage, [stage], defaultSettings(), {
      includeCameraHints: true,
    })

    // Stage master card stays 100% immutable
    expect(JSON.stringify(stage)).toBe(stageBefore)

    // Captured layout card is standalone, never uses sourceCanvasId, keeps capturedFrom provenance
    expect(created.kind).toBe('layout')
    expect(created.sourceCanvasId).toBeUndefined()
    expect(created.capturedFrom?.stageId).toBe(stage.id)
    expect(created.capturedFrom?.stageRevision).toBe(stage.stage3d?.revision)
    expect(created.layers.length).toBeGreaterThan(0)
    expect(created.layers[0]!.caption).toContain('from behind')

    // Passes Studio compileLayout() with exact MOSS coordinate alignment
    const compiled = compileLayout({
      width: created.width,
      height: created.height,
      summary: { caption: created.summary.caption || 'stage capture', meta: [], canvas: 'single' },
      items: created.layers.map((layer) => ({
        id: layer.id,
        label: layer.kind,
        caption: layer.caption,
        text: layer.text,
        bbox: layer.bbox,
      })),
    })
    expect(compiled.ok, compiled.errors.join('; ')).toBe(true)
    const parsed = JSON.parse(compiled.prompt) as { items: Array<{ bbox: number[] }> }
    expect(parsed.items[0]!.bbox).toEqual(capture.projection.entities[capture.projection.order[0]!]!.mossBbox)

    // Project with both cards passes persistence schema; deleting stage leaves layout intact
    expect(schemas.projectSave.safeParse({ id: 'p1', name: 'P', canvases: [created], selectedCanvasId: created.id }).success).toBe(true)
  })

  it('promotes a 2D layout non-destructively and blocks wiring stage3d cards as pictures', () => {
    const layout = createLayoutCanvas([], defaultSettings())
    const withLayer = {
      ...layout,
      prompt: 'palace hall',
      summary: { caption: 'palace hall', meta: [], canvas: 'single' as const },
      layers: [
        {
          id: 'l-hero',
          kind: 'character' as const,
          caption: 'silver-haired queen',
          bbox: [300, 140, 720, 920] as [number, number, number, number],
          visible: true,
          locked: false,
          opacity: 1,
        },
      ],
    }

    const stage = createStageFromLayoutCanvas(withLayer, [withLayer])
    expect(stage.kind).toBe('stage3d')
    expect(stage.stage3d?.entities).toHaveLength(1)
    expect(stage.stage3d?.entities[0]!.caption).toBe('silver-haired queen')

    // Stage3D cannot be wired as a picture source into a layout card
    expect(givesPicture(stage, [withLayer, stage])).toBe(false)
    expect(canConnect([withLayer, stage], stage.id, withLayer).ok).toBe(false)
  })
})
