import * as THREE from 'three'
import { fitImageSize } from '@shared/imageGeometry'
import {
  CUBE_EDGES,
  OPENPOSE_18_LIMBS,
  cameraFocalLengthMm,
  HEAD_ROWS,
  HEAD_COLUMNS,
  CUBE_FACES,
  resolveStageWorldGeometry,
  stageDepthRange,
  type StageProjectionResult,
  type StageWorldEntity,
  projectStage3D,
  toThreeVec3,
  type Stage3DScene,
  type StageCamera,
  type ThreeCameraSpec,
  type Vec3,
} from '@shared/stage3d'

export type StageRenderChannel = 'clay' | 'depth' | 'pose' | 'annotated'

/** Standard OpenPose BODY_18 limb palette so pose exports work directly with ControlNet OpenPose adapters. */
const OPENPOSE_LIMB_COLORS: readonly string[] = [
  '#ff5500',
  '#ff0000',
  '#ffaa00',
  '#ffff00',
  '#aaff00',
  '#55ff00',
  '#00ff00',
  '#00ff55',
  '#00ffaa',
  '#00ffff',
  '#00aaff',
  '#0055ff',
  '#0000ff',
  '#5500ff',
  '#aa00ff',
  '#ff00ff',
  '#ff00aa',
]

function v3(point: Vec3): THREE.Vector3 {
  const [x, y, z] = toThreeVec3(point)
  return new THREE.Vector3(x, y, z)
}

/**
 * Applies `CameraFrame.three` 1:1 onto a `THREE.PerspectiveCamera`, guaranteeing
 * pixel-exact alignment (< 1e-4 px) with `projectStage3D()` and MOSS `compileLayout()`.
 */
export function applyThreeCameraSpec(camera: THREE.PerspectiveCamera, spec: ThreeCameraSpec): void {
  camera.fov = spec.fov
  camera.aspect = spec.aspect
  camera.near = spec.near
  camera.far = spec.far
  camera.position.set(spec.position[0], spec.position[1], spec.position[2])
  camera.up.set(spec.up[0], spec.up[1], spec.up[2])
  camera.lookAt(spec.lookAt[0], spec.lookAt[1], spec.lookAt[2])
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld(true)
}

function buildCapsuleBetween(a: THREE.Vector3, b: THREE.Vector3, radius: number, material: THREE.Material): THREE.Mesh {
  const dir = new THREE.Vector3().subVectors(b, a)
  const len = dir.length()
  const geo = new THREE.CylinderGeometry(Math.max(1, radius * 0.88), Math.max(1, radius), Math.max(1, len), 12)
  const mesh = new THREE.Mesh(geo, material)
  mesh.position.copy(a).addScaledVector(dir, 0.5)
  if (len > 1e-5) {
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize())
  }
  return mesh
}

function buildBoxFromCorners(corners: readonly Vec3[], material: THREE.Material): THREE.Mesh {
  const pts = corners.map(v3)
  const positions: number[] = []
  for (const [i0, i1, i2, i3] of CUBE_FACES) {
    const p0 = pts[i0]!
    const p1 = pts[i1]!
    const p2 = pts[i2]!
    const p3 = pts[i3]!
    positions.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, p2.x, p2.y, p2.z)
    positions.push(p0.x, p0.y, p0.z, p2.x, p2.y, p2.z, p3.x, p3.y, p3.z)
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.computeVertexNormals()
  return new THREE.Mesh(geo, material)
}

export function disposeStageGroup(group: THREE.Group): void {
  const resources = new Set<THREE.BufferGeometry | THREE.Material>()
  group.traverse((child) => {
    if (!(child instanceof THREE.Mesh || child instanceof THREE.LineSegments)) return
    resources.add(child.geometry)
    for (const material of [child.material].flat()) resources.add(material)
  })
  group.clear()
  for (const resource of resources) resource.dispose()
}

export const referenceLabels = { clay: '白模参考图', depth: '深度图', pose: '姿态骨架图', annotated: '审图标注图' }

function linearDepthMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    toneMapped: false,
    uniforms: { depthRange: { value: new THREE.Vector2() } },
    vertexShader: `varying float cameraDepth;
      void main() {
        vec4 view = modelViewMatrix * vec4(position, 1.0);
        cameraDepth = -view.z;
        gl_Position = projectionMatrix * view;
      }`,
    fragmentShader: `uniform vec2 depthRange;
      varying float cameraDepth;
      void main() {
        float t = clamp((cameraDepth - depthRange.x) / (depthRange.y - depthRange.x), 0.0, 1.0);
        gl_FragColor = vec4(vec3(mix(245.0, 40.0, t) / 255.0), 1.0);
      }`,
  })
}

export function updateStageDepth(material: THREE.ShaderMaterial, world: StageWorldEntity[], projection: StageProjectionResult): void {
  const { minDepth, maxDepth } = stageDepthRange(world, projection.frame, projection.entities)
  material.uniforms.depthRange!.value.set(minDepth, maxDepth)
}

export function populateThreeStageGroup(
  group: THREE.Group,
  scene: Stage3DScene,
  channel: StageRenderChannel,
  selectedEntityId?: string | null,
  world = resolveStageWorldGeometry(scene),
  projection = projectStage3D(scene, undefined, undefined, world),
): THREE.ShaderMaterial | null {
  disposeStageGroup(group)
  const depth = channel === 'depth' && world.some((w) => w.anchor === 'world' && w.entity.visible) ? linearDepthMaterial() : null
  if (depth) updateStageDepth(depth, world, projection)

  // Subtle floor grid on clay/annotated views (never in depth/pose)
  if (channel === 'clay' || channel === 'annotated') {
    const pivotThree = v3(projection.frame.pivot)
    const grid = new THREE.GridHelper(scene.width * 4, 24, 0x475569, 0x263042)
    grid.position.set(pivotThree.x, -scene.height * 0.55, pivotThree.z)
    group.add(grid)
  }

  for (const { entity, anchor, skeleton: skel, cornersWorld } of world) {
    if (!entity.visible || anchor !== 'world') continue
    const isSelected = Boolean(selectedEntityId && entity.id === selectedEntityId)

    if (skel) {
      const mat =
        depth ??
        new THREE.MeshStandardMaterial({
          color: isSelected ? 0xc4b5fd : 0xe2e8f0,
          roughness: 0.58,
          metalness: 0.05,
        })
      const jointMat =
        depth ??
        new THREE.MeshStandardMaterial({
          color: isSelected ? 0x8b5cf6 : 0x94a3b8,
          roughness: 0.45,
          metalness: 0.1,
        })

      for (const seg of skel.segments) {
        group.add(buildCapsuleBetween(v3(seg.a), v3(seg.b), seg.radius, mat))
      }
      for (const pt of Object.values(skel.joints)) {
        const sphere = new THREE.Mesh(new THREE.SphereGeometry(Math.max(4, skel.scale * 1.6), 12, 10), jointMat)
        sphere.position.copy(v3(pt))
        group.add(sphere)
      }
      const headMesh = new THREE.Mesh(new THREE.SphereGeometry(1, HEAD_COLUMNS, HEAD_ROWS), mat)
      const [x, y, z] = skel.head.radiusVectors
      headMesh.matrixAutoUpdate = false
      headMesh.matrix.makeBasis(v3(x), v3(y), v3(z)).setPosition(v3(skel.head.center))
      group.add(headMesh)

      if (!depth) {
        const noseMarker = new THREE.Mesh(
          new THREE.SphereGeometry(Math.max(3, skel.head.radius * 0.18), 8, 8),
          new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.35 }),
        )
        noseMarker.position.copy(v3(skel.head.nose))
        group.add(noseMarker)
      }
      continue
    }

    const boxMat =
      depth ??
      new THREE.MeshStandardMaterial({
        color: isSelected ? 0x7dd3fc : 0xcbd5e1,
        roughness: 0.65,
        metalness: 0.05,
        transparent: channel === 'annotated',
        opacity: channel === 'annotated' ? 0.72 : 1,
        side: THREE.DoubleSide,
      })
    group.add(buildBoxFromCorners(cornersWorld, boxMat))
  }
  return depth
}

/** Draw OpenPose18 or MOSS alignment overlay onto a 2D canvas using the exact same `projectStage3D()` coordinates. */
export function drawStage2DOverlay(
  ctx: CanvasRenderingContext2D,
  scene: Stage3DScene,
  width: number,
  height: number,
  mode: 'pose' | 'annotated' | 'moss-boxes' | 'clay-fallback' | 'depth-fallback',
  cameraOverride?: Partial<StageCamera>,
  world = resolveStageWorldGeometry(scene),
  projection = projectStage3D(scene, { width, height }, cameraOverride, world),
): void {
  const entityMap = new Map(scene.entities.map((e) => [e.id, e]))

  if (mode === 'pose') {
    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, width, height)
    for (const id of projection.order) {
      const item = projection.entities[id]
      if (!item?.visible || !item.skeleton) continue
      const { keypoints } = item.skeleton.openPose18
      const lineW = Math.max(4, Math.round(Math.min(width, height) * 0.008))
      OPENPOSE_18_LIMBS.forEach(([a, b], idx) => {
        const pa = keypoints[a]
        const pb = keypoints[b]
        if (!pa || !pb) return
        ctx.strokeStyle = OPENPOSE_LIMB_COLORS[idx % OPENPOSE_LIMB_COLORS.length]!
        ctx.lineWidth = lineW
        ctx.lineCap = 'round'
        ctx.beginPath()
        ctx.moveTo(pa.x, pa.y)
        ctx.lineTo(pb.x, pb.y)
        ctx.stroke()
      })
      for (const kp of keypoints) {
        if (!kp) continue
        ctx.fillStyle = '#ffffff'
        ctx.beginPath()
        ctx.arc(kp.x, kp.y, lineW * 0.65, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    return
  }

  if (mode === 'clay-fallback' || mode === 'depth-fallback') {
    ctx.fillStyle = mode === 'depth-fallback' ? '#000000' : '#181d29'
    ctx.fillRect(0, 0, width, height)
    const { minDepth, maxDepth } = stageDepthRange(world, projection.frame, projection.entities)
    const fill = (depth: number): string => {
      const gray = Math.round(245 - 205 * Math.max(0, Math.min(1, (depth - minDepth) / (maxDepth - minDepth))))
      return mode === 'depth-fallback' ? 'rgb(' + gray + ',' + gray + ',' + gray + ')' : '#d6dce6'
    }
    for (const id of projection.order) {
      const item = projection.entities[id]
      if (!item?.visible || item.anchor !== 'world') continue
      if (item.skeleton) {
        for (const seg of item.skeleton.segments) {
          ctx.strokeStyle = fill(seg.depth)
          ctx.lineWidth = Math.max(6, seg.radius * 1.7)
          ctx.lineCap = 'round'
          ctx.beginPath()
          ctx.moveTo(seg.a.x, seg.a.y)
          ctx.lineTo(seg.b.x, seg.b.y)
          ctx.stroke()
        }
        if (item.skeleton.head) {
          ctx.fillStyle = fill(item.skeleton.head.center.z)
          ctx.beginPath()
          for (const p of item.skeleton.head.outline) ctx.lineTo(p.x, p.y)
          ctx.fill()
        }
      } else {
        const [x1, y1, x2, y2] = item.bbox
        ctx.fillStyle = fill(item.depth)
        ctx.fillRect(x1, y1, x2 - x1, y2 - y1)
      }
    }
    return
  }

  // `moss-boxes` or `annotated` overlay
  if (projection.horizon) {
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)'
    ctx.setLineDash([8, 6])
    ctx.lineWidth = Math.max(1.5, width * 0.0018)
    ctx.beginPath()
    ctx.moveTo(projection.horizon.a.x, projection.horizon.a.y)
    ctx.lineTo(projection.horizon.b.x, projection.horizon.b.y)
    ctx.stroke()
    ctx.setLineDash([])
  }

  const focalMm = Math.round(cameraFocalLengthMm(projection.frame.camera.fov))
  const hud = `${width}×${height} · ${focalMm}mm · orbit ${Math.round(projection.frame.camera.orbit)}° pitch ${Math.round(projection.frame.camera.pitch)}°`
  const hudFont = `600 ${Math.min(22, Math.max(14, Math.round(width * 0.018)))}px sans-serif`
  ctx.font = hudFont
  const hudWidth = Math.min(width - 24, ctx.measureText(hud).width + 20)
  for (const id of projection.order) {
    const item = projection.entities[id]
    const entity = entityMap.get(id)
    if (!item?.visible || !entity) continue
    const color = entity.kind === 'character' ? '#a78bfa' : entity.kind === 'text' ? '#fbbf24' : '#38bdf8'
    const [x1, y1, x2, y2] = item.bbox
    ctx.strokeStyle = color
    ctx.lineWidth = Math.max(2, width * 0.0025)
    ctx.setLineDash(item.partial ? [10, 6] : [])
    ctx.strokeRect(x1, y1, x2 - x1, y2 - y1)
    ctx.setLineDash([])

    if (mode === 'annotated' && item.corners) {
      ctx.strokeStyle = `${color}88`
      ctx.lineWidth = Math.max(1, width * 0.0015)
      for (const [a, b] of CUBE_EDGES) {
        const pa = item.corners[a]
        const pb = item.corners[b]
        if (!pa || !pb) continue
        ctx.beginPath()
        ctx.moveTo(pa.x, pa.y)
        ctx.lineTo(pb.x, pb.y)
        ctx.stroke()
      }
    }

    const fontPx = Math.max(14, Math.round(width * 0.02))
    ctx.font = `600 ${fontPx}px sans-serif`
    ctx.fillStyle = '#0f172a'
    const tag = `${entity.label || entity.id}`
    const tw = ctx.measureText(tag).width
    const above = Math.max(0, y1 - fontPx - 8)
    const tagY = mode === 'annotated' && above < 48 && x1 < 12 + hudWidth && x1 + tw + 12 > 12 ? Math.max(48, y1 + 2) : above
    ctx.fillRect(x1, tagY, tw + 12, fontPx + 8)
    ctx.fillStyle = '#f8fafc'
    ctx.fillText(tag, x1 + 6, tagY + fontPx + 2)
  }

  if (mode === 'annotated') {
    ctx.font = hudFont
    ctx.fillStyle = 'rgba(15, 23, 42, 0.78)'
    ctx.fillRect(12, 12, hudWidth, 36)
    ctx.fillStyle = '#f8fafc'
    ctx.fillText(hud, 22, 36, Math.max(1, hudWidth - 20))
  }
}

async function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('无法编码 3D 舞台参考图 PNG')
  return new Uint8Array(await blob.arrayBuffer())
}

/**
 * Renders the chosen Stage3D channel (`clay` / `depth` / `pose` / `annotated`) at fitted layout resolution
 * to PNG bytes ready for `Ipc.studioImportImage`. Uses Three.js WebGL when available and falls back cleanly
 * to the approximate Canvas 2D renderer in headless/no-WebGL environments.
 */
export async function renderStageChannelToPngBytes(
  scene: Stage3DScene,
  channel: StageRenderChannel,
  cameraOverride?: Partial<StageCamera>,
): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  const { width, height } = fitImageSize(scene.width, scene.height)
  const world = resolveStageWorldGeometry(scene)
  const projection = projectStage3D(scene, { width, height }, cameraOverride, world)
  const outCanvas = document.createElement('canvas')
  outCanvas.width = width
  outCanvas.height = height
  const ctx2d = outCanvas.getContext('2d')
  if (!ctx2d) throw new Error('无法初始化离屏画布上下文')

  const draw = (mode: Parameters<typeof drawStage2DOverlay>[4]): void =>
    drawStage2DOverlay(ctx2d, scene, width, height, mode, cameraOverride, world, projection)
  if (channel === 'pose') {
    draw('pose')
    return { bytes: await canvasToPngBytes(outCanvas), width, height }
  }

  const group = new THREE.Group()
  let renderer: THREE.WebGLRenderer | undefined
  try {
    const glCanvas = document.createElement('canvas')
    glCanvas.width = width
    glCanvas.height = height
    renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true, preserveDrawingBuffer: true, alpha: false })
    renderer.setSize(width, height, false)
    renderer.setPixelRatio(1)
    renderer.setClearColor(channel === 'depth' ? 0x000000 : 0x161b26, 1)

    const threeScene = new THREE.Scene()
    if (channel !== 'depth') {
      threeScene.add(new THREE.AmbientLight(0xffffff, 0.72))
      const key = new THREE.DirectionalLight(0xfff7ed, 0.95)
      key.position.set(1200, 1800, 1400)
      threeScene.add(key)
      const rim = new THREE.DirectionalLight(0x93c5fd, 0.45)
      rim.position.set(-1400, 800, -1000)
      threeScene.add(rim)
    }
    populateThreeStageGroup(group, scene, channel, null, world, projection)
    threeScene.add(group)

    const camera = new THREE.PerspectiveCamera()
    applyThreeCameraSpec(camera, projection.frame.three)
    renderer.render(threeScene, camera)
    ctx2d.drawImage(glCanvas, 0, 0, width, height)
  } catch {
    draw(channel === 'depth' ? 'depth-fallback' : 'clay-fallback')
  } finally {
    disposeStageGroup(group)
    renderer?.dispose()
    renderer?.forceContextLoss()
  }
  if (channel === 'annotated') draw('annotated')

  return { bytes: await canvasToPngBytes(outCanvas), width, height }
}
