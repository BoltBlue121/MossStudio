import { fitImageSize } from '../imageGeometry'
import type { ProjectCanvas, ProjectLayer } from '../types'
import { defaultCamera, describeCameraHints, describeEntityFacingHint, normalizeCamera, normalizeMannequin } from './presets'
import { estimateEntityBody, projectStage3D } from './projection'
import { stage3DSceneSchema } from './schemas'
import type { PixelBox4, Stage3DScene, StageCaptureChannel, StageCaptureOptions, StageCaptureResult, StageEntity, StageShot } from './types'

export function validatedStageScene(scene: Stage3DScene): Stage3DScene {
  const result = stage3DSceneSchema.safeParse(scene)
  if (!result.success) {
    const issue = result.error.issues[0]!
    throw new Error(`请检查 3D 场景的 ${issue.path.join('.')}：${issue.message}`)
  }
  return result.data
}

export function createDefaultStageScene(width = 1024, height = 1536): Stage3DScene {
  return {
    version: 1,
    revision: 1,
    width,
    height,
    horizonY: Math.round(height * 0.45),
    camera: { ...defaultCamera(), enabled: true },
    entities: [
      {
        id: 'entity-char-1',
        kind: 'character',
        label: '角色 1',
        roleTag: '主角',
        caption: 'character standing in center',
        baseBox: [Math.round(width * 0.32), Math.round(height * 0.16), Math.round(width * 0.68), Math.round(height * 0.88)],
        mannequin: normalizeMannequin({ enabled: true, type: 'Female', preset: 'stand' }),
        visible: true,
        locked: false,
        color: '#7c5ce5',
      },
    ],
    shots: [],
  }
}

/**
 * Non-destructive 2D → 3D promotion: builds a fresh `Stage3DScene` from an existing `layout` canvas
 * using depth estimation (`estimateEntityBody`), leaving the original layout canvas completely untouched.
 */
export function createStageFromLayout(canvas: Pick<ProjectCanvas, 'width' | 'height' | 'layers'>): Stage3DScene {
  assertValidStageDimension(canvas.width, '画面宽度')
  assertValidStageDimension(canvas.height, '画面高度')
  const sceneMeta = { width: canvas.width, height: canvas.height, horizonY: Math.round(canvas.height * 0.45) }
  const entities: StageEntity[] = canvas.layers.map((layer, index) => {
    const baseBox: PixelBox4 = [layer.bbox[0], layer.bbox[1], layer.bbox[2], layer.bbox[3]]
    const draft: StageEntity = {
      id: crypto.randomUUID(),
      kind: layer.kind,
      label: layer.kind === 'character' ? `角色 ${index + 1}` : layer.kind === 'text' ? `文字 ${index + 1}` : `物体 ${index + 1}`,
      caption: layer.caption,
      ...(layer.text !== undefined ? { text: layer.text } : {}),
      baseBox,
      visible: layer.visible,
      locked: layer.locked,
      ...(layer.kind === 'character' ? { mannequin: normalizeMannequin({ enabled: true, type: 'Female', preset: 'stand' }) } : {}),
    }
    return {
      ...draft,
      body: estimateEntityBody(draft, sceneMeta),
    }
  })

  return validatedStageScene({
    version: 1,
    revision: 1,
    width: canvas.width,
    height: canvas.height,
    horizonY: sceneMeta.horizonY,
    camera: { ...defaultCamera(), enabled: true },
    entities,
    shots: [],
  })
}

export function appendStageHint(base: string, hint: string | null): string {
  if (!hint || base.toLowerCase().includes(hint.toLowerCase())) return base
  const candidate = base ? `${base}, ${hint}` : hint
  return candidate.length <= 4000 ? candidate : base
}

function assertValidStageDimension(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 64 || value > 8192 || value % 16 !== 0) {
    throw new Error(`${label}需要是 64–8192 之间且为 16 的倍数（当前为 ${value}）`)
  }
  return value
}

/**
 * Pure capture function: projects a `Stage3DScene` from the chosen camera or saved shot into fresh,
 * independent `ProjectLayer[]` ready for a standard Studio `layout` canvas — without mutating the 3D master scene.
 */
export function captureStageToLayout(scene: Stage3DScene, options: StageCaptureOptions): StageCaptureResult {
  const target = fitImageSize(
    assertValidStageDimension(options.width ?? scene.width, '画面宽度'),
    assertValidStageDimension(options.height ?? scene.height, '画面高度'),
  )

  let selectedShot: StageShot | undefined
  if (options.shotId) {
    selectedShot = scene.shots.find((shot) => shot.id === options.shotId)
    if (!selectedShot) {
      throw new Error(`找不到编号为「${options.shotId}」的机位书签`)
    }
  }

  const resolvedCamera = normalizeCamera({
    ...(selectedShot ? selectedShot.camera : scene.camera),
    ...(options.camera ?? {}),
    enabled: true,
  })

  const projection = projectStage3D(scene, target, resolvedCamera)
  const entityById = new Map(scene.entities.map((entity) => [entity.id, entity]))
  const layers: ProjectLayer[] = []
  const droppedEntityIds: string[] = []
  const hiddenEntityIds: string[] = []
  const partialEntityIds: string[] = []
  const cameraHints = describeCameraHints(resolvedCamera)
  const makeId = options.idFactory ?? (() => crypto.randomUUID())

  let layerIndex = 0
  for (const id of projection.order) {
    const entity = entityById.get(id)
    const projected = projection.entities[id]
    if (!entity || !projected) continue
    if (!entity.visible) {
      hiddenEntityIds.push(id)
      continue
    }
    if (!projected.visible) {
      droppedEntityIds.push(id)
      continue
    }
    if (projected.partial) partialEntityIds.push(id)

    const facingHint = options.includeCameraHints
      ? describeEntityFacingHint(resolvedCamera, entity, projected.skeleton?.head?.direction)
      : null
    const caption = appendStageHint(entity.caption || entity.label, facingHint)
    layers.push({
      id: makeId(entity, layerIndex++),
      kind: entity.kind,
      caption,
      ...(entity.kind === 'text' ? { text: entity.text ?? '' } : {}),
      bbox: [...projected.bbox],
      visible: true,
      locked: false,
      opacity: 1,
    })
  }

  const channels: StageCaptureChannel[] = options.channels?.length ? [...new Set(options.channels)] : ['layout']

  return {
    ...target,
    layers,
    capturedFrom: {
      stageId: options.stageId,
      stageRevision: scene.revision,
      ...(selectedShot ? { shotId: selectedShot.id } : {}),
      camera: resolvedCamera,
    },
    projection,
    droppedEntityIds,
    hiddenEntityIds,
    partialEntityIds,
    cameraHints,
    channels,
  }
}
