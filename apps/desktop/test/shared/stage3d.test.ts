import { describe, expect, it } from 'vitest'
import { compileLayout } from '@renderer/lib/layout'
import {
  CAMERA_PRESETS,
  POSE_PRESETS,
  cameraFocalLengthMm,
  captureStageToLayout,
  computeMannequinSkeleton3D,
  createDefaultStageScene,
  createStageFromLayout,
  getCameraFrame,
  mirrorMannequinPose,
  normalizeCamera,
  normalizeMannequin,
  projectPoint3D,
  projectStage3D,
  stage3DSceneSchema,
  stageCaptureOriginSchema,
  toThreeVec3,
  type Stage3DScene,
  type ThreeCameraSpec,
  type Vec3,
} from '@shared/stage3d'

/**
 * Exact right-handed Three.js PerspectiveCamera projection (lookAt + perspective NDC -> screen px)
 * implemented independently to prove mathematical parity with `projectPoint3D`.
 */
function projectViaThreeCamera(worldPoint: Vec3, spec: ThreeCameraSpec, width: number, height: number): { x: number; y: number } {
  const p = toThreeVec3(worldPoint)
  const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
  const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
  const norm = (a: Vec3): Vec3 => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1
    return [a[0] / l, a[1] / l, a[2] / l]
  }

  // Three.js Camera.lookAt camera basis: zAxis points from target toward camera, xAxis = up × zAxis, yAxis = zAxis × xAxis
  const zAxis = norm(sub(spec.position, spec.lookAt))
  const xAxis = norm(cross(spec.up, zAxis))
  const yAxis = cross(zAxis, xAxis)

  const rel = sub(p, spec.position)
  const cx = dot(rel, xAxis)
  const cy = dot(rel, yAxis)
  const cz = dot(rel, zAxis) // negative in front of camera

  const f = 1 / Math.tan((spec.fov * Math.PI) / 180 / 2)
  const ndcX = (cx * (f / spec.aspect)) / -cz
  const ndcY = (cy * f) / -cz
  return {
    x: ((ndcX + 1) / 2) * width,
    y: ((1 - ndcY) / 2) * height,
  }
}

function twoEntityScene(width = 1280, height = 768): Stage3DScene {
  return {
    version: 1,
    revision: 3,
    width,
    height,
    horizonY: Math.round(height * 0.45),
    camera: normalizeCamera({ enabled: true }),
    entities: [
      {
        id: 'hero',
        kind: 'character',
        label: '主角',
        roleTag: '女主',
        caption: 'silver-haired queen in white gown',
        baseBox: [420, 120, 740, 690],
        body: { anchor: 'world', z: 1.4, thickness: 0.45, yaw: 0 },
        mannequin: normalizeMannequin({ enabled: true, type: 'Female', preset: 'stand' }),
        visible: true,
        locked: false,
      },
      {
        id: 'staff',
        kind: 'object',
        label: '权杖',
        caption: 'silver ornate royal staff with blue gem',
        baseBox: [640, 260, 730, 560],
        body: { anchor: 'world', z: 1.4, thickness: 0.25, yaw: 0 },
        attachment: { holderId: 'hero', joint: 'r_wrist', offset: [0, 0, 0] },
        visible: true,
        locked: false,
      },
    ],
    shots: [
      {
        id: 'shot-low',
        name: '低机位仰拍',
        camera: normalizeCamera({ enabled: true, pitch: -30, orbit: 25 }),
        createdAt: '2026-12-30T12:00:00Z',
      },
    ],
  }
}

describe('shared/stage3d projection, Three.js parity, and capture', () => {
  it('matches Studio compileLayout() with 0 coordinate mismatches across all 13 cameras × 12 poses (156 combinations)', () => {
    const base = twoEntityScene(1280, 768)
    let totalCombos = 0
    let partialCount = 0

    for (const camPreset of CAMERA_PRESETS) {
      for (const posePreset of POSE_PRESETS) {
        totalCombos += 1
        const scene: Stage3DScene = {
          ...base,
          camera: camPreset.camera,
          entities: base.entities.map((entity) =>
            entity.id === 'hero'
              ? { ...entity, mannequin: normalizeMannequin({ enabled: true, type: 'Female', preset: posePreset.id }) }
              : entity,
          ),
        }

        const captured = captureStageToLayout(scene, {
          stageId: 'stage-main',
          width: 1280,
          height: 768,
          includeCameraHints: true,
          channels: ['layout', 'depth', 'pose'],
        })

        expect(captured.layers.length).toBeGreaterThan(0)
        if (captured.partialEntityIds.length > 0) partialCount += 1

        const compiled = compileLayout({
          width: 1280,
          height: 768,
          summary: { caption: 'palace scene', meta: [], canvas: 'single' },
          items: captured.layers.map((layer) => ({
            id: layer.id,
            label: layer.kind,
            caption: layer.caption,
            text: layer.text,
            bbox: layer.bbox,
          })),
        })

        expect(compiled.ok, `failed for cam=${camPreset.id} pose=${posePreset.id}: ${compiled.errors.join('; ')}`).toBe(true)
        const parsed = JSON.parse(compiled.prompt) as {
          items: Array<{ bbox: [number, number, number, number] }>
          bbox_coord_space: string
          bbox_format: string
        }
        expect(parsed.bbox_coord_space).toBe('abs_centralized')
        expect(parsed.bbox_format).toBe('yxyx')

        const visibleOrder = captured.projection.order.filter((id) => captured.projection.entities[id]?.visible)
        expect(parsed.items.length).toBe(visibleOrder.length)
        visibleOrder.forEach((entityId, index) => {
          expect(parsed.items[index]!.bbox).toEqual(captured.projection.entities[entityId]!.mossBbox)
        })
      }
    }

    expect(totalCombos).toBe(156)
    expect(partialCount).toBeGreaterThan(0)
  })

  it('produces Three.js PerspectiveCamera specs mathematically identical (< 1e-4 px) to projectPoint3D', () => {
    const scene = twoEntityScene(1280, 768)
    for (const preset of CAMERA_PRESETS) {
      const frame = getCameraFrame(scene, preset.camera, { width: 1280, height: 768 })
      const skeleton = computeMannequinSkeleton3D(scene.entities[0]!, scene)
      for (const worldPt of Object.values(skeleton.joints)) {
        const direct = projectPoint3D(worldPt, frame)
        if (!direct) continue
        const viaThree = projectViaThreeCamera(worldPt, frame.three, 1280, 768)
        expect(Math.abs(viaThree.x - direct.x)).toBeLessThan(1e-4)
        expect(Math.abs(viaThree.y - direct.y)).toBeLessThan(1e-4)
      }
    }
  })

  it('keeps the 3D master scene immutable across repeated multi-camera captures and shot bookmarks', () => {
    const master = twoEntityScene(1024, 1536)
    const before = JSON.stringify(master)

    const capFront = captureStageToLayout(master, { stageId: 'stage-1', camera: CAMERA_PRESETS[0]!.camera })
    const capShot = captureStageToLayout(master, { stageId: 'stage-1', shotId: 'shot-low', includeCameraHints: true })
    const capBack = captureStageToLayout(master, {
      stageId: 'stage-1',
      camera: CAMERA_PRESETS.find((c) => c.id === 'back')!.camera,
      includeCameraHints: true,
    })

    expect(JSON.stringify(master)).toBe(before)
    expect(capShot.capturedFrom.shotId).toBe('shot-low')
    expect(capShot.cameraHints).toContain('low-angle view')
    expect(capBack.layers.some((l) => l.caption.includes('from behind'))).toBe(true)
    expect(capFront.layers[0]!.bbox).not.toEqual(capShot.layers[0]!.bbox)
    expect(() => captureStageToLayout(master, { stageId: 'stage-1', shotId: 'missing' })).toThrow()
  })

  it('emits valid 18-keypoint OpenPose projections, moves attached props with wrists, and mirrors poses symmetrically', () => {
    const scene = twoEntityScene(1024, 1536)
    const raised = normalizeMannequin({
      enabled: true,
      type: 'Female',
      preset: 'stand',
      joints: { r_arm: { raise: 120, straddle: 25 }, r_elbow: { bend: 40 } },
    })
    const mirrored = mirrorMannequinPose(raised)
    expect(mirrored.joints.l_arm.raise).toBe(120)
    expect(mirrored.joints.l_elbow.bend).toBe(40)

    const baseProj = projectStage3D(scene)
    const raisedScene: Stage3DScene = {
      ...scene,
      entities: scene.entities.map((e) => (e.id === 'hero' ? { ...e, mannequin: raised } : e)),
    }
    const raisedProj = projectStage3D(raisedScene)

    // Prop attached to r_wrist moves up significantly when right arm raises.
    expect(raisedProj.entities.staff!.bbox[1]).toBeLessThan(baseProj.entities.staff!.bbox[1])
    expect(raisedProj.entities.staff!.attachment).toEqual({ holderId: 'hero', joint: 'r_wrist' })

    const openPose = raisedProj.entities.hero!.skeleton!.openPose18
    expect(openPose.keypoints).toHaveLength(18)
    expect(openPose.keypoints.filter(Boolean).length).toBe(18)
    for (const [a, b] of openPose.limbs) {
      expect(a).toBeGreaterThanOrEqual(0)
      expect(a).toBeLessThan(18)
      expect(b).toBeGreaterThanOrEqual(0)
      expect(b).toBeLessThan(18)
    }
  })

  it('promotes 2D layouts non-destructively and validates strict Zod schemas', () => {
    const defaultScene = createDefaultStageScene(1024, 1536)
    expect(stage3DSceneSchema.safeParse(defaultScene).success).toBe(true)
    expect(cameraFocalLengthMm(50)).toBeCloseTo(25.734, 2)

    const promoted = createStageFromLayout({
      width: 1024,
      height: 1024,
      layers: [
        {
          id: 'bg',
          kind: 'object',
          caption: 'sky sunset clouds background',
          bbox: [0, 0, 1024, 1024],
          visible: true,
          locked: false,
          opacity: 1,
        },
        { id: 'hero', kind: 'character', caption: 'knight girl', bbox: [320, 160, 700, 920], visible: true, locked: false, opacity: 1 },
        {
          id: 'bubble',
          kind: 'text',
          caption: 'speech bubble',
          text: '站住',
          bbox: [60, 60, 260, 220],
          visible: true,
          locked: false,
          opacity: 1,
        },
      ],
    })
    expect(stage3DSceneSchema.safeParse(promoted).success).toBe(true)
    expect(promoted.entities[0]!.body?.anchor).toBe('backdrop')
    expect(promoted.entities[1]!.body?.anchor).toBe('world')
    expect(promoted.entities[2]!.body?.anchor).toBe('screen')

    const captured = captureStageToLayout(promoted, { stageId: 'stage-promoted' })
    const longIdCapture = captureStageToLayout(promoted, { stageId: 's'.repeat(120) })
    expect(longIdCapture.layers.every((l) => l.id.length <= 120)).toBe(true)
    expect(new Set(longIdCapture.layers.map((l) => l.id)).size).toBe(longIdCapture.layers.length)
    expect(() => createStageFromLayout({ width: 1025, height: 1024, layers: [] })).toThrow(/16 的倍数/)
    expect(stageCaptureOriginSchema.safeParse(captured.capturedFrom).success).toBe(true)
  })

  it('rejects non-multiple-of-16 dimensions and duplicate entity or shot IDs', () => {
    const badSize = { ...createDefaultStageScene(1024, 1536), width: 1001, height: 777 }
    expect(stage3DSceneSchema.safeParse(badSize).success).toBe(false)
    expect(() => captureStageToLayout(badSize, { stageId: 'stage-bad-size' })).toThrow(/16 的倍数/)
    expect(() => captureStageToLayout(createDefaultStageScene(1024, 1536), { stageId: 'stage-bad-opt', width: 1001 })).toThrow(/16 的倍数/)

    const dupEntityScene = twoEntityScene(1024, 1536)
    dupEntityScene.entities.push({ ...dupEntityScene.entities[0]!, label: '重复角色' })
    expect(stage3DSceneSchema.safeParse(dupEntityScene).success).toBe(false)
    expect(() => projectStage3D(dupEntityScene)).toThrow(/重复/)

    const dupShotScene = twoEntityScene(1024, 1536)
    dupShotScene.shots.push({ ...dupShotScene.shots[0]!, name: '重复书签' })
    expect(stage3DSceneSchema.safeParse(dupShotScene).success).toBe(false)
  })

  it('preserves anatomical OpenPose18 left/right orientation for front and rear views and continuous depth order at orbit=0', () => {
    const front = createDefaultStageScene(1024, 1536)
    const frontPose = projectStage3D(front).entities['entity-char-1']!.skeleton!.openPose18.keypoints
    // Facing viewer: anatomical right (indices 2, 8, 14, 16) is on viewer screen-left (< 512),
    // anatomical left (indices 5, 11, 15, 17) is on viewer screen-right (> 512).
    expect(frontPose[2]!.x).toBeLessThan(frontPose[5]!.x)
    expect(frontPose[8]!.x).toBeLessThan(frontPose[11]!.x)
    expect(frontPose[14]!.x).toBeLessThan(frontPose[15]!.x)
    expect(frontPose[16]!.x).toBeLessThan(frontPose[17]!.x)
    expect(frontPose[2]!.x).toBeLessThan(512)
    expect(frontPose[5]!.x).toBeGreaterThan(512)

    // Turned 180° away from viewer: anatomical right moves to viewer screen-right (> 512).
    const backFacing: Stage3DScene = {
      ...front,
      entities: front.entities.map((e) => ({ ...e, body: { anchor: 'world', z: 1.4, thickness: 0.45, yaw: 180 } })),
    }
    const backPose = projectStage3D(backFacing).entities['entity-char-1']!.skeleton!.openPose18.keypoints
    expect(backPose[2]!.x).toBeGreaterThan(backPose[5]!.x)
    expect(backPose[8]!.x).toBeGreaterThan(backPose[11]!.x)

    // Depth sort is continuous between orbit=0° and orbit=0.01° (farther entity always first).
    const depthScene: Stage3DScene = {
      ...front,
      entities: [
        { ...front.entities[0]!, id: 'near', body: { anchor: 'world', z: 1.0, thickness: 0.45, yaw: 0 } },
        { ...front.entities[0]!, id: 'far', body: { anchor: 'world', z: 2.5, thickness: 0.45, yaw: 0 } },
      ],
    }
    const atZero = projectStage3D(depthScene, undefined, { orbit: 0 }).order
    const atEps = projectStage3D(depthScene, undefined, { orbit: 0.01 }).order
    expect(atZero).toEqual(['far', 'near'])
    expect(atEps).toEqual(['far', 'near'])
  })

  it.each([
    [-90, 'right'],
    [90, 'left'],
  ] as const)('uses the projected lookback gaze at %i degrees', (orbit, side) => {
    const scene = createDefaultStageScene()
    scene.entities[0]!.mannequin = { preset: 'lookback' }
    const capture = captureStageToLayout(scene, { stageId: 's', camera: { orbit }, includeCameraHints: true })
    const { a, b } = capture.projection.entities['entity-char-1']!.skeleton!.head!.direction!
    expect(Math.sign(b.x - a.x)).toBe(-Math.sign(orbit))
    expect(capture.layers[0]!.caption).toContain('facing ' + side)
    const front = captureStageToLayout(scene, { stageId: 's', includeCameraHints: true })
    expect(front.layers[0]!.caption).toContain('from behind, facing')
    scene.entities[0]!.mannequin = { preset: 'stand' }
    expect(
      captureStageToLayout(scene, { stageId: 's', camera: { orbit: 0.001 }, includeCameraHints: true }).layers[0]!.caption,
    ).not.toContain('facing')
  })

  it('infers explicit left/right side facing hints matching Three.js yaw sign for face-to-face staging', () => {
    const base = createDefaultStageScene(1536, 1024)
    const faceToFace: Stage3DScene = {
      ...base,
      camera: { ...base.camera, enabled: true, orbit: 0, pitch: -8 },
      entities: [
        { ...base.entities[0]!, id: 'left-char', caption: 'saintess', body: { anchor: 'world', z: 1.3, thickness: 0.45, yaw: 76 } },
        { ...base.entities[0]!, id: 'right-char', caption: 'knight', body: { anchor: 'world', z: 1.4, thickness: 0.45, yaw: -76 } },
      ],
    }
    const cap = captureStageToLayout(faceToFace, { stageId: 'stage-f2f', includeCameraHints: true })
    const leftLayer = cap.layers.find((l) => l.caption.startsWith('saintess'))!
    const rightLayer = cap.layers.find((l) => l.caption.startsWith('knight'))!
    expect(leftLayer.caption).toContain('side view, facing right')
    expect(rightLayer.caption).toContain('side view, facing left')
  })
})
