import { projectCanvasSchema } from '@shared/schemas'
import {
  appendStageHint,
  captureStageToLayout,
  createDefaultStageScene,
  createStageFromLayout,
  validatedStageScene,
  type Stage3DScene,
  type StageCamera,
  type StageCaptureChannel,
  type StageCaptureResult,
} from '@shared/stage3d'
import type { ProjectCanvas } from '@shared/types'
import { nextFreeSpot, type Rect } from './boardLayout'
import { createLayoutCanvas, resizeCanvas, type CanvasSettings } from './canvases'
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

/** Immutable update helper for `stage3d` cards: bumps scene revision and syncs card dimensions. */
export function updateStageCanvasScene(canvas: ProjectCanvas, updater: (scene: Stage3DScene) => Stage3DScene): ProjectCanvas {
  if (canvas.kind !== 'stage3d') return canvas
  const base = stageScene(canvas)
  const nextRaw = updater(structuredClone(base))
  const nextScene = validatedStageScene({
    ...nextRaw,
    revision: Math.max(base.revision + 1, nextRaw.revision),
  })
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
    width: scene.width,
    height: scene.height,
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

  let created: ProjectCanvas = resizeCanvas(
    {
      ...placed,
      title: cardTitle(options.title?.trim() || `${stageCanvas.title} · ${shotName || '切图'}`),
      x: spot.x,
      y: spot.y,
      layers: capture.layers,
      capturedFrom: capture.capturedFrom,
    },
    capture.width,
    capture.height,
  )
  if (mergedCaption) {
    created = withDescription(created, mergedCaption)
  }

  return { created: validatedCanvas(created), capture }
}
