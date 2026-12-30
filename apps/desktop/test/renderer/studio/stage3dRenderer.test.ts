import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import {
  CAMERA_PRESETS,
  computeMannequinSkeleton3D,
  createDefaultStageScene,
  getCameraFrame,
  projectPoint3D,
  toThreeVec3,
} from '@shared/stage3d'
import { applyThreeCameraSpec, populateThreeStageGroup } from '@renderer/pages/studio/stage3dRenderer'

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

  it('builds clay and depth Three.js groups cleanly and disposes all meshes when cleared', () => {
    const scene = createDefaultStageScene(1024, 1536)
    const group = new THREE.Group()

    populateThreeStageGroup(group, scene, 'clay', scene.entities[0]!.id)
    expect(group.children.length).toBeGreaterThan(10)

    populateThreeStageGroup(group, scene, 'depth')
    const depthMeshes = group.children.filter((c): c is THREE.Mesh => c instanceof THREE.Mesh)
    expect(depthMeshes.length).toBeGreaterThan(10)
    expect(depthMeshes.every((m) => m.material instanceof THREE.MeshDepthMaterial)).toBe(true)

    populateThreeStageGroup(group, { ...scene, entities: [] }, 'depth')
    expect(group.children.length).toBe(0)
  })
})
