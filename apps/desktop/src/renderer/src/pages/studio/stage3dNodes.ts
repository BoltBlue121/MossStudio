import { projectCanvasSchema } from '@shared/schemas'
import {
  appendStageHint,
  captureStageToLayout,
  createDefaultStageScene,
  createStageFromLayout,
  validatedStageScene,
  normalizeEntityBody,
  normalizeCamera,
  type StageEntity,
  type Stage3DScene,
  type StageCamera,
  type StageCaptureChannel,
  type StageCaptureResult,
} from '@shared/stage3d'
import type { ProjectCanvas } from '@shared/types'
import { nextFreeSpot, type Rect } from './boardLayout'
import { createLayoutCanvas, type CanvasSettings } from './canvases'
import { nextNodeTitle } from './defaults'
import { canvasDescription, withDescription } from './prompt'
import { boardCanvases, spotBeside } from './runs'

export const DEFAULT_STAGE_SIZE = { width: 1024, height: 1536 } as const

export function validatedCanvas(canvas: ProjectCanvas): ProjectCanvas {
  const result = projectCanvasSchema.safeParse(canvas)
  if (!result.success) {
    const issue = result.error.issues[0]!
    throw new Error(`请检查画面「${canvas.title}」的 ${issue.path.join('.')}：${issue.message}`)
  }
  return canvas
}

function stageScene(canvas: ProjectCanvas): Stage3DScene {
  if (canvas.kind !== 'stage3d' || !canvas.stage3d) throw new Error('缺少 3D 场景数据，请重新打开项目检查')
  return canvas.stage3d
}

function cardTitle(title: string): string {
  return title.slice(0, 200).replace(/[\uD800-\uDBFF]$/, '')
}

/** Create a brand-new `stage3d` master scene card on the Studio board. */
export function createStageCanvas(
  existing: readonly ProjectCanvas[],
  options: {
    at?: { x: number; y: number }
    near?: Pick<ProjectCanvas, 'x' | 'y' | 'width' | 'height'>
    scene?: Stage3DScene
    title?: string
    id?: string
    extraOccupied?: readonly Rect[]
  } = {},
): ProjectCanvas {
  const scene = validatedStageScene(options.scene ?? createDefaultStageScene(DEFAULT_STAGE_SIZE.width, DEFAULT_STAGE_SIZE.height))
  const size = { width: scene.width, height: scene.height }
  const spot = options.at
    ? { x: Math.round(options.at.x), y: Math.round(options.at.y) }
    : options.near
      ? spotBeside(options.near, size, boardCanvases(existing), options.extraOccupied)
      : nextFreeSpot(boardCanvases(existing), size, 4, options.extraOccupied)

  return validatedCanvas({
    id: options.id ?? crypto.randomUUID(),
    kind: 'stage3d',
    stage3d: scene,
    title:
      cardTitle(options.title?.trim() ?? '') ||
      nextNodeTitle(
        '3D 场景',
        existing.map((item) => item.title),
      ),
    x: Math.round(spot.x),
    y: Math.round(spot.y),
    width: scene.width,
    height: scene.height,
    summary: { caption: '', meta: [], canvas: 'single' },
    layers: [],
    prompt: '',
    negative: '',
    seed: 0,
    steps: 1,
    cfg: 0,
  })
}

/**
 * Non-destructive 2D -> 3D promotion: builds a fresh `stage3d` card beside an existing `layout` card,
 * keeping the original layout card completely untouched.
 */
export function createStageFromLayoutCanvas(
  source: ProjectCanvas,
  existing: readonly ProjectCanvas[],
  options: { id?: string; extraOccupied?: readonly Rect[] } = {},
): ProjectCanvas {
  const scene = createStageFromLayout(source)
  const created = createStageCanvas(existing, {
    near: source,
    scene,
    title: `${source.title} · 3D`,
    id: options.id,
    extraOccupied: options.extraOccupied,
  })
  const desc = canvasDescription(source)
  return desc ? validatedCanvas(withDescription(created, desc)) : created
}

export function addStageEntity(scene: Stage3DScene, entity: StageEntity): Stage3DScene {
  return { ...scene, entities: [...scene.entities, entity] }
}

export function updateStageEntity(
  scene: Stage3DScene,
  id: string,
  update: (entity: StageEntity) => StageEntity,
  placement?: { anchor?: NonNullable<StageEntity['body']>['anchor']; resetSource: boolean },
): Stage3DScene {
  const entity = scene.entities.find((e) => e.id === id)
  if (!entity) throw new Error('找不到 3D 舞台实体：' + id)
  if (entity.locked) throw new Error('实体已锁定：' + entity.label)
  const body = normalizeEntityBody(entity, scene)
  const next = update({ ...entity, body: { ...body } })
  const source = body.source
  const moved = next.baseBox !== entity.baseBox
  const z = next.body?.z ?? body.z
  const updated = {
    ...next,
    body: {
      ...body,
      ...next.body,
      anchor: placement?.anchor ?? body.anchor,
      ...(source ? { source: { bbox: moved ? next.baseBox : source.bbox, z: z !== body.z ? z : source.z } } : {}),
    },
  }
  if (placement?.resetSource) delete updated.body.source
  return { ...scene, entities: scene.entities.map((e) => (e === entity ? updated : e)) }
}

export function removeStageEntity(scene: Stage3DScene, id: string): Stage3DScene {
  if (!scene.entities.some((e) => e.id === id)) throw new Error('找不到 3D 舞台实体：' + id)
  if (scene.entities.some((e) => e.locked && (e.id === id || e.attachment?.holderId === id))) throw new Error('实体或挂接的道具已锁定')
  const entities = scene.entities
    .filter((e) => e.id !== id)
    .map((e) => (e.attachment?.holderId === id ? { ...e, attachment: undefined } : e))
  return { ...scene, entities }
}

// Immutable snapshots are shared by history steps. Keep the allocation floor outside serialized scene data.
const revisionFloors = new WeakMap<Stage3DScene, number>()
function highWater(scene: Stage3DScene): number {
  return Math.max(scene.revision, revisionFloors.get(scene) ?? 0)
}

export function restoreStageRevision(current: Stage3DScene, restored: Stage3DScene): void {
  revisionFloors.set(restored, Math.max(highWater(current), highWater(restored)))
}

/** Immutable update helper for `stage3d` cards: bumps scene revision and syncs card dimensions. */
export function updateStageCanvasScene(canvas: ProjectCanvas, updater: (scene: Stage3DScene) => Stage3DScene): ProjectCanvas {
  if (canvas.kind !== 'stage3d') return canvas
  const base = stageScene(canvas)
  const draft = structuredClone(base)
  const nextRaw = updater(draft)
  const nextScene = validatedStageScene({
    ...nextRaw,
    revision: highWater(base) + 1,
  })
  // Validation clones the tree; restore structural sharing for camera and bookmark edits.
  if (JSON.stringify(nextRaw.entities) === JSON.stringify(base.entities)) {
    nextScene.entities = base.entities
  } else if (base.entities.some((e) => e.locked)) {
    const byId = new Map(nextRaw.entities.map((entity) => [entity.id, entity]))
    for (const entity of base.entities) {
      if (entity.locked && JSON.stringify(byId.get(entity.id)) !== JSON.stringify(entity)) throw new Error('实体已锁定：' + entity.label)
    }
  }
  return validatedCanvas({
    ...canvas,
    width: nextScene.width,
    height: nextScene.height,
    stage3d: nextScene,
  })
}

/**
 * Cuts a standalone, fully editable `layout` canvas out of a `stage3d` master scene.
 * Preserves one-way `capturedFrom` provenance (never touches `sourceCanvasId`) and never mutates the stage card.
 */
export function captureStageCanvasToLayout(
  stageCanvas: ProjectCanvas,
  existing: readonly ProjectCanvas[],
  settings: CanvasSettings,
  options: {
    shotId?: string
    width?: number
    height?: number
    camera?: Partial<StageCamera>
    includeCameraHints?: boolean
    channels?: StageCaptureChannel[]
    id?: string
    title?: string
    extraOccupied?: readonly Rect[]
  } = {},
): { created: ProjectCanvas; capture: StageCaptureResult } {
  const scene = stageScene(validatedCanvas(stageCanvas))
  const capture = captureStageToLayout(scene, {
    stageId: stageCanvas.id,
    width: options.width,
    height: options.height,
    shotId: options.shotId,
    camera: options.camera,
    includeCameraHints: options.includeCameraHints ?? true,
    channels: options.channels ?? ['layout'],
  })

  const shotName = options.shotId ? scene.shots.find((s) => s.id === options.shotId)?.name : undefined
  const placed = createLayoutCanvas(
    existing,
    { ...settings, width: capture.width, height: capture.height },
    options.id,
    options.extraOccupied,
  )
  const spot = spotBeside(stageCanvas, { width: capture.width, height: capture.height }, boardCanvases(existing), options.extraOccupied)

  const baseCaption = canvasDescription(stageCanvas)
  const hintSuffix = options.includeCameraHints !== false && capture.cameraHints.length ? capture.cameraHints.join(', ') : ''
  const mergedCaption = appendStageHint(baseCaption, hintSuffix)

  let created: ProjectCanvas = {
    ...placed,
    title: cardTitle(options.title?.trim() || `${stageCanvas.title} · ${shotName || '切图'}`),
    x: spot.x,
    y: spot.y,
    layers: capture.layers,
    capturedFrom: capture.capturedFrom,
  }
  if (mergedCaption) {
    created = withDescription(created, mergedCaption)
  }

  return { created: validatedCanvas(created), capture }
}

interface CaptureProject {
  sessionKey: number
  projectId: string | null
  canvasesRef: { current: readonly ProjectCanvas[] }
}

/** Snapshot before even saving a new project. A later edit may change the master, not this pair. */
export async function prepareStageReference<T>(
  stage: ProjectCanvas,
  camera: StageCamera,
  current: () => CaptureProject,
  save: () => Promise<string | null>,
  render: (scene: Stage3DScene, camera: StageCamera) => Promise<Uint8Array>,
  importPng: (projectId: string, bytes: Uint8Array) => Promise<T>,
) {
  const { sessionKey, projectId: initialId } = current()
  const snapshot = structuredClone(stage)
  const scene = stageScene(snapshot)
  const resolvedCamera = normalizeCamera({ ...camera, enabled: true })
  const projectId = initialId ?? (await save())
  const valid = (): boolean => {
    const live = current()
    return (
      live.sessionKey === sessionKey &&
      (live.projectId === projectId || (initialId === null && live.projectId === null)) &&
      live.canvasesRef.current.some((c) => c.kind === 'stage3d' && c.stage3d && c.id === snapshot.id)
    )
  }
  if (!valid()) return null
  if (!projectId) throw new Error('项目尚未保存好，暂时无法保存 3D 参考图')
  const bytes = await render(scene, resolvedCamera)
  if (!valid()) return null
  const imported = await importPng(projectId, bytes)
  return valid() ? { snapshot, resolvedCamera, imported, valid } : null
}
