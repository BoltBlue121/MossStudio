import { describe, expect, it } from 'vitest'
import { schemas } from '@shared/schemas'
import { CAMERA_PRESETS, createDefaultStageScene, projectStage3D } from '@shared/stage3d'
import { compileLayout } from '@renderer/lib/layout'
import { canConnect } from '@renderer/pages/studio/connect'
import { copyAsLayout, createLayoutCanvas, defaultSettings } from '@renderer/pages/studio/canvases'
import { givesPicture } from '@renderer/pages/studio/runs'
import {
  prepareStageReference,
  updateStageEntity,
  removeStageEntity,
  captureStageCanvasToLayout,
  createStageCanvas,
  createStageFromLayoutCanvas,
  updateStageCanvasScene,
} from '@renderer/pages/studio/stage3dNodes'

describe('studio/stage3dNodes card lifecycle, persistence, and capture', () => {
  it('projects and places at the fitted target before creating layers', () => {
    const scene = createDefaultStageScene(4096, 4096)
    const stage = createStageCanvas([], { scene })
    const { created, capture } = captureStageCanvasToLayout(stage, [stage], defaultSettings())
    const target = { width: 2048, height: 2048 }
    expect(created).toMatchObject(target)
    expect(capture.projection).toMatchObject(target)
    expect(created.layers[0]!.bbox).toEqual(projectStage3D(scene, target).entities['entity-char-1']!.bbox)
    expect(created.layers[0]!.bbox).toEqual([656, 328, 1393, 1851])
  })

  it('rejects locked edits and deletion and keeps source geometry and anchor in sync', () => {
    const scene = createDefaultStageScene()
    const entity = scene.entities[0]!
    entity.locked = true
    expect(() => updateStageEntity(scene, entity.id, (e) => ({ ...e, visible: false }))).toThrow(/锁定/)
    expect(() => removeStageEntity(scene, entity.id)).toThrow(/锁定/)
    const lockedStage = createStageCanvas([], { scene })
    expect(() => updateStageCanvasScene(lockedStage, (cur) => ({ ...cur, entities: [] }))).toThrow(/锁定/)
    entity.locked = false
    entity.body = { anchor: 'screen', source: { bbox: entity.baseBox, z: 1 } }
    const next = updateStageEntity(scene, entity.id, (e) => ({ ...e, baseBox: [10, 20, 80, 90], body: { anchor: 'world', z: 3 } }))
    expect(next.entities[0]!.body).toMatchObject({ anchor: 'screen', source: { bbox: [10, 20, 80, 90], z: 3 } })
    expect(projectStage3D(next).entities[entity.id]!.bbox).toEqual([10, 20, 80, 90])
    const stage = createStageCanvas([])
    const moved = updateStageCanvasScene(stage, (cur) => ({ ...cur, camera: { ...cur.camera, orbit: 10 } }))
    expect(moved.stage3d!.entities).toBe(stage.stage3d!.entities)
  })

  it.each(['session', 'delete', 'edit', 'project'])('guards pending PNG import against %s', async (change) => {
    const stage = createStageCanvas([])
    const project = { sessionKey: 1, projectId: 'p', canvasesRef: { current: [stage] } }
    const camera = { ...stage.stage3d!.camera, orbit: 32 }
    const pair = await prepareStageReference(
      stage,
      camera,
      () => project,
      async () => null,
      async (scene, resolved) => {
        expect(scene.revision).toBe(1)
        expect(resolved.orbit).toBe(32)
        return new Uint8Array([1])
      },
      async (id) => {
        expect(id).toBe('p')
        await Promise.resolve()
        if (change === 'session') project.sessionKey++
        if (change === 'delete') project.canvasesRef.current = []
        if (change === 'project') project.projectId = 'other'
        camera.orbit = 90
        stage.stage3d!.revision++
        stage.stage3d!.entities = []
        return 'asset'
      },
    )
    if (change !== 'edit') expect(pair).toBeNull()
    else {
      const { created } = captureStageCanvasToLayout(pair!.snapshot, [stage], defaultSettings(), { camera: pair!.resolvedCamera })
      expect(created.capturedFrom).toMatchObject({ stageRevision: 1, camera: { orbit: 32 } })
      expect(created.layers).toHaveLength(1)
    }
  })

  it('requires a matching scene on save and rejects bad drafts without leaking changes', () => {
    const stage = createStageCanvas([])
    const scene = stage.stage3d!
    const snapshot = structuredClone(stage)
    for (const invalid of [
      { ...stage, stage3d: undefined },
      { ...stage, width: 1025 },
      { ...stage, height: 1024 },
    ]) {
      expect(schemas.projectSave.safeParse({ id: 'p', name: 'test', canvases: [invalid] }).success).toBe(false)
    }
    const shot = { id: 's', name: 'shot', camera: scene.camera, createdAt: 'today' }
    const entity = scene.entities[0]!
    for (const draft of [
      ...[{ body: { z: 12.2 } }, { label: 'a'.repeat(121) }, { caption: 'a'.repeat(4001) }].map((patch) => ({
        ...scene,
        entities: [{ ...entity, ...patch }],
      })),
      { ...scene, entities: Array.from({ length: 201 }, (_, i) => ({ ...entity, id: String(i) })) },
      { ...scene, shots: Array.from({ length: 65 }, (_, i) => ({ ...shot, id: String(i) })) },
      { ...scene, shots: [{ ...shot, name: 'a'.repeat(121) }] },
      { ...scene, width: 4112 },
    ]) {
      expect(() => createStageCanvas([], { scene: draft })).toThrow()
      expect(() =>
        updateStageCanvasScene(stage, (current) => {
          current.entities[0]!.caption = 'mutated'
          return draft
        }),
      ).toThrow()
      expect(stage).toEqual(snapshot)
    }
  })

  it('keeps maximum-length prose, ids and titles saveable across promotion and back capture', () => {
    const prose = '文'.repeat(4000)
    const source = createLayoutCanvas([], defaultSettings())
    source.title = '长'.repeat(200)
    source.prompt = source.summary.caption = prose
    source.layers = [
      { id: 'x'.repeat(120), kind: 'character', caption: prose, bbox: [300, 140, 720, 920], visible: true, locked: false, opacity: 1 },
    ]
    expect(() => createStageFromLayoutCanvas({ ...source, width: 1025 }, [])).toThrow(/16 的倍数/)
    const stage = createStageFromLayoutCanvas(source, [source], { id: 's'.repeat(120) })
    const back = CAMERA_PRESETS.find((c) => c.id === 'back')!.camera
    const { created } = captureStageCanvasToLayout(stage, [source, stage], defaultSettings(), { camera: back })
    expect(stage.stage3d!.entities[0]!.id.length).toBeLessThan(120)
    expect(created.layers[0]!.caption).toBe(prose)
    expect(created.summary.caption).toBe(prose)
    expect(created.prompt).toBe(prose)
    expect(created.title).toHaveLength(200)
    expect(
      schemas.projectSave.safeParse({ id: 'p', name: 'test', canvases: [source, stage, created], selectedCanvasId: created.id }).success,
    ).toBe(true)
  })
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
