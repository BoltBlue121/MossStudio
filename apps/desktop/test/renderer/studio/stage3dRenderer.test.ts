import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import {
  CAMERA_PRESETS,
  resolveStageWorldGeometry,
  projectStage3D,
  computeMannequinSkeleton3D,
  createDefaultStageScene,
  getCameraFrame,
  projectPoint3D,
  toThreeVec3,
} from '@shared/stage3d'
import {
  disposeStageGroup,
  drawStage2DOverlay,
  applyThreeCameraSpec,
  populateThreeStageGroup,
} from '@renderer/pages/studio/stage3dRenderer'

describe('studio/stage3dRenderer Three.js camera and mesh parity', () => {
  it('aligns real THREE.PerspectiveCamera projections (< 1e-3 px) with projectPoint3D across all 13 presets', () => {
    const scene = createDefaultStageScene(1024, 1536)
    const skel = computeMannequinSkeleton3D(scene.entities[0]!, scene)

    for (const preset of CAMERA_PRESETS) {
      const frame = getCameraFrame(scene, preset.camera, { width: 1024, height: 1536 })
      const camera = new THREE.PerspectiveCamera(frame.three.fov, frame.three.aspect, frame.three.near, frame.three.far)
      applyThreeCameraSpec(camera, frame.three)

      for (const worldPt of Object.values(skel.joints)) {
        const direct = projectPoint3D(worldPt, frame)
        if (!direct) continue
        const [tx, ty, tz] = toThreeVec3(worldPt)
        const ndc = new THREE.Vector3(tx, ty, tz).project(camera)
        const sx = ((ndc.x + 1) / 2) * 1024
        const sy = ((1 - ndc.y) / 2) * 1536
        expect(Math.abs(sx - direct.x)).toBeLessThan(1e-3)
        expect(Math.abs(sy - direct.y)).toBeLessThan(1e-3)
      }
    }
  })

  it.each(['auto', 'l_wrist'] as const)('projects actual %s prop and rotated head mesh vertices in the shared frame', (joint) => {
    const scene = createDefaultStageScene()
    scene.camera.orbit = 45
    const hero = scene.entities[0]!
    hero.mannequin = { preset: 'lookback' }
    scene.entities.push({
      ...hero,
      id: 'prop',
      kind: 'object',
      baseBox: [422, 600, 552, 780],
      body: { z: 2 },
      attachment: joint === 'auto' ? undefined : { joint, holderId: hero.id, offset: [8, 4, 2] },
    })
    const projection = projectStage3D(scene)
    const world = resolveStageWorldGeometry(scene)
    const group = new THREE.Group()
    populateThreeStageGroup(group, scene, 'depth')
    group.updateMatrixWorld(true)
    const camera = new THREE.PerspectiveCamera()
    applyThreeCameraSpec(camera, projection.frame.three)
    const item = projection.entities.prop!
    expect(item.attachment?.holderId).toBe(hero.id)
    const box = group.children.at(-1) as THREE.Mesh
    const head = group.children.at(-2) as THREE.Mesh
    const pos = box.geometry.getAttribute('position')
    const vertices = Array.from({ length: pos.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(pos, i).project(camera))
    for (const p of item.corners!) {
      expect(vertices.some((v) => Math.hypot((1 + v.x) * 512 - p!.x, (1 - v.y) * 768 - p!.y) < 0.001)).toBe(true)
    }
    const surface = world[0]!.skeleton!.head.surface.map((p) => new THREE.Vector3(...toThreeVec3(p)))
    const points = head.geometry.getAttribute('position')
    for (let i = 0; i < points.count; i++) {
      const v = new THREE.Vector3().fromBufferAttribute(points, i).applyMatrix4(head.matrixWorld)
      expect(surface.some((p) => p.distanceTo(v) < 0.001)).toBe(true)
    }
    disposeStageGroup(group)
  })

  it('keeps a z=12 prop inside the frustum for a z=0.15 pivot', () => {
    const scene = createDefaultStageScene()
    const hero = scene.entities[0]!
    hero.body = { z: 0.15 }
    scene.entities.push({ ...hero, kind: 'object', id: 'far', body: { z: 12 }, baseBox: [10, 20, 200, 350] })
    const projected = projectStage3D(scene)
    expect(projected.entities.far!.visible).toBe(true)
    const camera = new THREE.PerspectiveCamera()
    applyThreeCameraSpec(camera, projected.frame.three)
    for (const p of resolveStageWorldGeometry(scene)[1]!.cornersWorld)
      expect(new THREE.Vector3(...toThreeVec3(p)).project(camera).z).toBeLessThan(1)
  })

  it('disposes shared resources and grid exactly once and detaches every child', () => {
    const group = new THREE.Group()
    populateThreeStageGroup(group, createDefaultStageScene(), 'clay')
    const children = [...group.children]
    const resources = new Set<THREE.BufferGeometry | THREE.Material>()
    for (const child of children)
      if (child instanceof THREE.Mesh || child instanceof THREE.GridHelper) {
        resources.add(child.geometry)
        for (const material of [child.material].flat()) resources.add(material)
      }
    let count = 0
    for (const resource of resources) resource.addEventListener('dispose', () => count++)
    expect(children.some((c) => c instanceof THREE.GridHelper)).toBe(true)
    disposeStageGroup(group)
    disposeStageGroup(group)
    expect(children.every((c) => !c.parent)).toBe(true)
    expect(count).toBe(resources.size)
    expect(group.children).toHaveLength(0)
  })

  it('omits flat anchors from fallback solids and keeps tags below the HUD', () => {
    const scene = createDefaultStageScene()
    scene.entities = (['backdrop', 'screen'] as const).map((anchor) => ({
      ...scene.entities[0]!,
      id: anchor,
      body: { anchor },
      baseBox: [5, 14, 110, 130],
    }))
    const rects: number[] = []
    const noop = (): void => undefined
    const ctx = {
      fillRect: (_x: number, y: number) => rects.push(y),
      measureText: () => ({ width: 50 }),
      beginPath: noop,
      moveTo: noop,
      lineTo: noop,
      stroke: noop,
      setLineDash: noop,
      strokeRect: noop,
      fillText: noop,
    } as unknown as CanvasRenderingContext2D
    drawStage2DOverlay(ctx, scene, 1024, 1536, 'depth-fallback')
    expect(rects).toEqual([0])
    expect(ctx.fillStyle).toBe('#000000')
    drawStage2DOverlay(ctx, scene, 1024, 1536, 'annotated')
    expect(rects.slice(1, 3).every((y) => y >= 48)).toBe(true)
  })

  it.each([false, true])('spreads linear shader intensities over actual camera-space mesh vertices (pair=%s)', (pair) => {
    const scene = createDefaultStageScene()
    if (pair) scene.entities.push({ ...scene.entities[0]!, id: 'far', body: { z: 3 } })
    const group = new THREE.Group()
    const depth = populateThreeStageGroup(group, scene, 'depth')!
    expect(depth.vertexShader).toContain('cameraDepth = -view.z')
    expect(depth.fragmentShader).toContain('mix(245.0, 40.0, t)')
    const camera = new THREE.PerspectiveCamera()
    applyThreeCameraSpec(camera, getCameraFrame(scene).three)
    const { x: min, y: max } = depth.uniforms.depthRange!.value as THREE.Vector2
    const shades = new Set<number>()
    group.updateMatrixWorld(true)
    for (const mesh of group.children) {
      if (!(mesh instanceof THREE.Mesh)) continue
      const pos = mesh.geometry.getAttribute('position')
      const matrix = new THREE.Matrix4().multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld)
      for (let i = 0; i < pos.count; i++) {
        const d = -new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(matrix).z
        shades.add(Math.round(245 - (205 * (d - min)) / (max - min)))
      }
    }
    expect(Math.min(...shades)).toBeLessThan(65)
    expect(Math.max(...shades)).toBeGreaterThan(225)
    expect(shades.size).toBeGreaterThan(pair ? 15 : 90)
    disposeStageGroup(group)
  })

  it('builds clay and depth Three.js groups cleanly and disposes all meshes when cleared', () => {
    const scene = createDefaultStageScene(1024, 1536)
    const group = new THREE.Group()

    populateThreeStageGroup(group, scene, 'clay', scene.entities[0]!.id)
    expect(group.children.length).toBeGreaterThan(10)

    populateThreeStageGroup(group, scene, 'depth')
    const depthMeshes = group.children.filter((c): c is THREE.Mesh => c instanceof THREE.Mesh)
    expect(depthMeshes.length).toBeGreaterThan(10)
    expect(depthMeshes.every((m) => m.material instanceof THREE.ShaderMaterial)).toBe(true)

    populateThreeStageGroup(group, { ...scene, entities: [] }, 'depth')
    expect(group.children.length).toBe(0)
  })
})
