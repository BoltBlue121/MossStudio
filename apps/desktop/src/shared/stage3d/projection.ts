import { BASE_FOV, MANNEQUIN_TYPES, OPENPOSE_18_LIMBS, defaultCamera, normalizeCamera, normalizeMannequin, wrapDeg } from './presets'
import type {
  CameraFrame,
  JointAngles,
  Mat3,
  MossBBox4,
  OpenPose18Projection,
  PixelBox4,
  Point2D,
  ProjectedHead,
  ProjectedPoint,
  ProjectedSegment,
  ProjectedSkeleton,
  ProjectedStageEntity,
  Stage3DScene,
  StageBody3D,
  StageCamera,
  StageEntity,
  StageProjectionResult,
  ThreeCameraSpec,
  Vec3,
} from './types'

const rad = (deg: number): number => (deg * Math.PI) / 180
const clamp = (value: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, value))
const num = (value: unknown, fallback = 0): number => (Number.isFinite(Number(value)) ? Number(value) : fallback)

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const mul = (a: Vec3, scalar: number): Vec3 => [a[0] * scalar, a[1] * scalar, a[2] * scalar]
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const norm = (a: Vec3): Vec3 => mul(a, 1 / (Math.hypot(a[0], a[1], a[2]) || 1))

const IDENTITY_MAT3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1]

const mv = (m: Mat3, v: Vec3): Vec3 => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
]

const mm = (a: Mat3, b: Mat3): Mat3 => [
  a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
  a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
  a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
  a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
  a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
  a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
  a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
  a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
  a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
]

function rotation(x = 0, y = 0, z = 0): Mat3 {
  const [cx, sx] = [Math.cos(rad(x)), Math.sin(rad(x))]
  const [cy, sy] = [Math.cos(rad(y)), Math.sin(rad(y))]
  const [cz, sz] = [Math.cos(rad(z)), Math.sin(rad(z))]
  return mm(mm([1, 0, 0, 0, cx, -sx, 0, sx, cx], [cy, 0, sy, 0, 1, 0, -sy, 0, cy]), [cz, -sz, 0, sz, cz, 0, 0, 0, 1])
}

/**
 * Pure right-handed 180° X-axis rotation converting Stage3D world coordinates
 * (`x` right, `y` down, `z` into screen) into Three.js world coordinates (`x` right, `y` up, `-z` into screen).
 * Det = +1, so handedness, distances, angles, and PerspectiveCamera projections match to floating-point precision.
 */
export function toThreeVec3(v: Vec3): Vec3 {
  return [v[0], -v[1], -v[2]]
}

export function fromThreeVec3(v: Vec3): Vec3 {
  return [v[0], -v[1], -v[2]]
}

export const CUBE_EDGES: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 0],
  [4, 5],
  [5, 6],
  [6, 7],
  [7, 4],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
]

export const CUBE_FACES: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 1, 2, 3],
  [7, 6, 5, 4],
  [0, 4, 5, 1],
  [3, 2, 6, 7],
  [0, 3, 7, 4],
  [1, 5, 6, 2],
]

const baseFocal = (height: number): number => height / 2 / Math.tan(rad(BASE_FOV) / 2)

const BACKDROP_PATTERN =
  /sky|background|backdrop|landscape|horizon|mountain|cloud|ocean|天空|晚霞|云|背景|远景|远山|群山|风景|天际|海面|大海/i

function boundsOf2D(points: readonly Point2D[]): PixelBox4 {
  let x1 = Infinity
  let y1 = Infinity
  let x2 = -Infinity
  let y2 = -Infinity
  for (const p of points) {
    if (p.x < x1) x1 = p.x
    if (p.y < y1) y1 = p.y
    if (p.x > x2) x2 = p.x
    if (p.y > y2) y2 = p.y
  }
  return [x1, y1, x2, y2]
}

/** Matches `apps/desktop/src/renderer/src/lib/layout.ts` `clampBox` + `centeredBox` exactly. */
export function clampPixelBox(box: PixelBox4, width: number, height: number): PixelBox4 {
  const [x1, y1, x2, y2] = box
  const left = Math.max(0, Math.min(width - 1, Math.min(x1, x2)))
  const top = Math.max(0, Math.min(height - 1, Math.min(y1, y2)))
  const right = Math.max(left + 1, Math.min(width, Math.max(x1, x2)))
  const bottom = Math.max(top + 1, Math.min(height, Math.max(y1, y2)))
  return [Math.round(left), Math.round(top), Math.round(right), Math.round(bottom)]
}

export function pixelBoxToMossBBox(box: PixelBox4, width: number, height: number): MossBBox4 {
  const [x1, y1, x2, y2] = box
  return [
    Math.floor(Math.round(y1)) - Math.floor(height / 2),
    Math.floor(Math.round(x1)) - Math.floor(width / 2),
    Math.ceil(Math.round(y2)) - Math.floor(height / 2),
    Math.ceil(Math.round(x2)) - Math.floor(width / 2),
  ]
}

export function estimateEntityBody(entity: StageEntity, scene: Pick<Stage3DScene, 'width' | 'height' | 'horizonY'>): StageBody3D {
  const W = Math.max(2, num(scene.width, 1024))
  const H = Math.max(2, num(scene.height, 1536))
  const [x1, y1, x2, y2] = entity.baseBox
  const w = Math.max(1, x2 - x1)
  const h = Math.max(1, y2 - y1)
  if (entity.kind === 'text') return { anchor: 'screen', z: 1, thickness: 0.05, yaw: 0 }
  const text = `${entity.caption} ${entity.label} ${entity.roleTag ?? ''}`
  const isBackdropWord = BACKDROP_PATTERN.test(text)
  if ((w >= W * 0.9 && h >= H * 0.6) || (isBackdropWord && w * h > W * H * 0.5) || (w >= W * 0.85 && isBackdropWord)) {
    return { anchor: 'backdrop', z: 6, thickness: 0, yaw: 0 }
  }
  const hy = num(scene.horizonY, H * 0.45)
  const z = y2 > hy + H * 0.05 ? (H - hy) / (y2 - hy) : Math.sqrt((0.18 * W * H) / Math.max(1, w * h))
  return {
    anchor: 'world',
    z: clamp(z, 0.4, 8),
    thickness: entity.kind === 'character' ? 0.45 : w > h * 3 || h > w * 4 ? 0.12 : 0.6,
    yaw: 0,
  }
}

export function normalizeEntityBody(entity: StageEntity, scene: Pick<Stage3DScene, 'width' | 'height' | 'horizonY'>): StageBody3D {
  const estimated = estimateEntityBody(entity, scene)
  const merged = { ...estimated, ...(entity.body ?? {}) }
  return {
    ...merged,
    anchor: merged.anchor === 'backdrop' || merged.anchor === 'screen' ? merged.anchor : 'world',
    z: clamp(num(merged.z, 1), 0.15, 12),
    thickness: clamp(num(merged.thickness, 0.45), 0, 4),
    yaw: wrapDeg(merged.yaw),
  }
}

type WorldInput = Pick<Stage3DScene, 'entities' | 'width' | 'height' | 'horizonY'>

function cameraFrame(
  scene: WorldInput & { camera?: StageCamera },
  cameraOverride?: Partial<StageCamera>,
  outputSize?: { width: number; height: number },
): CameraFrame {
  const W = Math.max(2, Math.round(num(outputSize?.width ?? scene.width, 1024)))
  const H = Math.max(2, Math.round(num(outputSize?.height ?? scene.height, 1536)))
  const worldEntities = scene.entities.filter((item) => item.visible && normalizeEntityBody(item, scene).anchor === 'world')
  const chars = worldEntities.filter((item) => item.kind === 'character')
  const pool = chars.length ? chars : worldEntities
  const area = (item: StageEntity): number => (item.baseBox[2] - item.baseBox[0]) * (item.baseBox[3] - item.baseBox[1])
  const subject = pool.reduce<StageEntity | null>((best, item) => (!best || area(item) > area(best) ? item : best), null)
  const pivotZ = subject ? normalizeEntityBody(subject, scene).z : 1
  const D0 = baseFocal(scene.height) * pivotZ

  const camera = normalizeCamera(cameraOverride ? { ...scene.camera, ...cameraOverride } : scene.camera)
  const o = rad(camera.orbit)
  const p = rad(camera.pitch)
  const r = rad(camera.roll)
  const dir: Vec3 = [Math.sin(o) * Math.cos(p), -Math.sin(p), -Math.cos(o) * Math.cos(p)]
  const fwd = mul(dir, -1)
  const right0 = norm(cross(fwd, [0, -1, 0]))
  const down0 = cross(fwd, right0)
  const right = add(mul(right0, Math.cos(r)), mul(down0, Math.sin(r)))
  const down = sub(mul(down0, Math.cos(r)), mul(right0, Math.sin(r)))
  const pan = add(add(mul(right, camera.pan_x * D0), mul(down, camera.pan_y * D0)), mul(fwd, -camera.pan_z * D0))
  const eye = add(add([0, 0, D0], mul(dir, D0 * camera.distance)), pan)
  const focal = H / 2 / Math.tan(rad(camera.fov) / 2)
  const near = Math.max(1e-3, D0 * 0.02)
  // The binding frame has no far clip; viewing frames bound it after resolving attachments.
  const far = Infinity

  const three: ThreeCameraSpec = {
    position: toThreeVec3(eye),
    lookAt: toThreeVec3(add(eye, mul(fwd, Math.max(1, D0)))),
    up: toThreeVec3(mul(down, -1)),
    fov: camera.fov,
    aspect: W / H,
    near,
    far,
  }

  return { eye, right, down, fwd, focal, width: W, height: H, near, pivot: [0, 0, D0], camera, three }
}

export function projectPoint3D(point: Vec3, frame: CameraFrame): ProjectedPoint | null {
  const delta = sub(point, frame.eye)
  const z = dot(delta, frame.fwd)
  if (z < frame.near || z > frame.three.far) return null
  return {
    x: frame.width / 2 + (frame.focal * dot(delta, frame.right)) / z,
    y: frame.height / 2 + (frame.focal * dot(delta, frame.down)) / z,
    z,
  }
}

function clipSegment(a: Vec3, b: Vec3, frame: CameraFrame): [ProjectedPoint, ProjectedPoint] | null {
  let pa = a
  let pb = b
  const za = dot(sub(pa, frame.eye), frame.fwd)
  const zb = dot(sub(pb, frame.eye), frame.fwd)
  if (za < frame.near && zb < frame.near) return null
  if (za < frame.near || zb < frame.near) {
    const t = (frame.near - za) / (zb - za)
    const clipped = add(pa, mul(sub(pb, pa), t))
    if (za < frame.near) pa = clipped
    else pb = clipped
  }
  const projA = projectPoint3D(pa, frame)
  const projB = projectPoint3D(pb, frame)
  return projA && projB ? [projA, projB] : null
}

function transformPoint(point: Vec3, body: StageBody3D): Vec3 {
  const t = body.transform ?? { matrix: IDENTITY_MAT3, origin: [0, 0, 0] as Vec3 }
  return add(mv(t.matrix, point), t.origin)
}

export interface WorldEntityGeometry {
  id: string
  anchor: StageBody3D['anchor']
  corners: Vec3[]
  center: Vec3
  dimensions: Vec3
}

export function computeEntityGeometry3D(
  entity: StageEntity,
  scene: WorldInput,
  body = normalizeEntityBody(entity, scene),
): WorldEntityGeometry {
  const W = scene.width
  const H = scene.height
  const box = body.source?.bbox ?? entity.baseBox
  const z = body.source?.z ?? body.z
  const [x1, y1, x2, y2] = box
  const width = (x2 - x1) * z
  const height = (y2 - y1) * z
  const depth = width * body.thickness
  const center: Vec3 = [((x1 + x2) / 2 - W / 2) * z, ((y1 + y2) / 2 - H / 2) * z, baseFocal(H) * z + depth / 2]
  const rot = rotation(0, -body.yaw, 0)
  const cornerOf = (sx: number, sy: number, sz: number): Vec3 =>
    add(center, mv(rot, [(sx * width) / 2, (sy * height) / 2, (sz * depth) / 2]))
  const raw: Vec3[] = [
    cornerOf(-1, -1, -1),
    cornerOf(1, -1, -1),
    cornerOf(1, 1, -1),
    cornerOf(-1, 1, -1),
    cornerOf(-1, -1, 1),
    cornerOf(1, -1, 1),
    cornerOf(1, 1, 1),
    cornerOf(-1, 1, 1),
  ]

  const F = baseFocal(H)
  const baseBounds = boundsOf2D(raw.map((p) => ({ x: W / 2 + (F * p[0]) / p[2], y: H / 2 + (F * p[1]) / p[2] })))
  const sx = (x2 - x1) / Math.max(1e-8, baseBounds[2] - baseBounds[0])
  const sy = (y2 - y1) / Math.max(1e-8, baseBounds[3] - baseBounds[1])
  const tx = x1 - W / 2 - sx * (baseBounds[0] - W / 2)
  const ty = y1 - H / 2 - sy * (baseBounds[1] - H / 2)
  const calibrate = (p: Vec3): Vec3 => transformPoint([sx * p[0] + (tx * p[2]) / F, sy * p[1] + (ty * p[2]) / F, p[2]], body)

  return {
    id: entity.id,
    anchor: body.anchor,
    corners: raw.map(calibrate),
    center: calibrate(center),
    dimensions: [width, height, depth],
  }
}

export interface WorldSkeletonSegment {
  from: string
  to: string
  a: Vec3
  b: Vec3
  radius: number
  radiusVectors: [Vec3, Vec3, Vec3]
}

export interface WorldMannequinSkeleton {
  id: string
  type: string
  joints: Record<string, Vec3>
  segments: WorldSkeletonSegment[]
  head: {
    center: Vec3
    nose: Vec3
    lEye: Vec3
    rEye: Vec3
    lEar: Vec3
    rEar: Vec3
    surface: Vec3[]
    radius: number
    radiusVectors: [Vec3, Vec3, Vec3]
  }
  origin: Vec3
  scale: number
}

function jointRotation(q: JointAngles, kind: 'body' | 'torso' | 'head' | 'limb' | 'hinge' | 'wrist', side = 1): Mat3 {
  let x = 0
  let y = 0
  let z = 0
  if (kind === 'limb') {
    x = -side * (q.straddle ?? 0)
    y = -side * (q.turn ?? 0)
    z = q.raise ?? 0
  } else if (kind === 'hinge') {
    x = q.tilt ?? 0
    y = q.turn ?? 0
    z = q.bend ?? 0
  } else if (kind === 'wrist') {
    x = -side * (q.bend ?? 0)
    y = side * (q.turn ?? 0)
    z = side * (q.tilt ?? 0)
  } else if (kind === 'head') {
    x = -(q.tilt ?? 0) / 2
    y = (q.turn ?? 0) / 2
    z = -(q.nod ?? 0) / 2
  } else {
    x = kind === 'body' ? (q.tilt ?? 0) : -(q.tilt ?? 0)
    y = q.turn ?? 0
    z = -(q.bend ?? 0)
  }
  return rotation(q.x ?? x, q.y ?? y, q.z ?? z)
}

export function computeMannequinSkeleton3D(
  entity: StageEntity,
  scene: WorldInput,
  body = normalizeEntityBody(entity, scene),
): WorldMannequinSkeleton {
  const mannequin = normalizeMannequin(entity.mannequin)
  const spec = MANNEQUIN_TYPES.find((item) => item.id === mannequin.type) ?? MANNEQUIN_TYPES[0]!
  const q = mannequin.joints
  const W = scene.width
  const H = scene.height
  const box = body.source?.bbox ?? entity.baseBox
  const z = body.source?.z ?? body.z
  const [x1, y1, x2, y2] = box
  const headScale = spec.headScale
  const headY = 4.7 + ((1.8 - spec.height) / 0.65) * 1.1
  const top = 4 + 15 + headY + 8 * headScale
  const bottom = -3 - 15 - 14 - 2
  const scale = ((y2 - y1) * z) / (top - bottom)
  const origin: Vec3 = [((x1 + x2) / 2 - W / 2) * z, (y2 - H / 2) * z + bottom * scale, baseFocal(H) * z]
  const orient = rotation(0, -body.yaw, 0)
  // Right-handed native-to-world mapping (det = +1):
  // native +x (forward) -> world -Z (toward camera), native +y (up) -> world -Y (up),
  // native +z (anatomical right) -> world -X (viewer's screen left when facing camera).
  const nativeToWorld = (p: Vec3): Vec3 => transformPoint(add(origin, mv(orient, mul([-p[2], -p[1], -p[0]], scale))), body)

  const frames: Record<string, { p: Vec3; r: Mat3 }> = {}
  const joints: Record<string, Vec3> = {}
  const segments: WorldSkeletonSegment[] = []

  const node = (id: string, parent: string | null, offset: Vec3, rot: Mat3 = IDENTITY_MAT3, wrapper: Mat3 = IDENTITY_MAT3): void => {
    const f = parent ? frames[parent]! : { p: [0, 0, 0] as Vec3, r: IDENTITY_MAT3 }
    const p = add(f.p, mv(f.r, offset))
    const r = mm(f.r, rot)
    frames[id] = { p, r: mm(r, wrapper) }
    joints[id] = nativeToWorld(p)
  }

  const edge = (from: string, to: string, radius: number): void => {
    const r = radius * scale
    const matrix = body.transform?.matrix ?? IDENTITY_MAT3
    segments.push({
      from,
      to,
      a: joints[from]!,
      b: joints[to]!,
      radius: r,
      radiusVectors: [mv(matrix, [r, 0, 0]), mv(matrix, [0, r, 0]), mv(matrix, [0, 0, r])],
    })
  }

  node('body', null, [0, 0, 0], jointRotation(q.body, 'body'))
  node('pelvis', 'body', [0, 0, 0], jointRotation(q.pelvis, 'torso'))
  node('torso', 'pelvis', [-2, 4, 0], jointRotation(q.torso, 'torso'))
  node('neck', 'torso', [0, 15, 0], jointRotation(q.head, 'head'))
  node('head', 'neck', [1, headY, 0], jointRotation(q.head, 'head'))
  edge('pelvis', 'torso', 4)
  edge('torso', 'neck', 4)
  edge('neck', 'head', 1.5)

  for (const [prefix, side] of [
    ['l', -1],
    ['r', 1],
  ] as const) {
    node(`${prefix}_shoulder`, 'torso', [0, 14, side * spec.shoulder], jointRotation(q[`${prefix}_arm`], 'limb', side), rotation(0, 0, 180))
    node(`${prefix}_elbow`, `${prefix}_shoulder`, [0, 11, 0], jointRotation(q[`${prefix}_elbow`], 'hinge'))
    node(`${prefix}_wrist`, `${prefix}_elbow`, [0, 11, 0], jointRotation(q[`${prefix}_wrist`], 'wrist', side), rotation(0, -side * 90, 0))
    node(`${prefix}_hand`, `${prefix}_wrist`, [0, 3.5, 0])
    node(`${prefix}_hip`, 'pelvis', [-1, -3, side * spec.hip], jointRotation(q[`${prefix}_leg`], 'limb', side), rotation(180, 0, 0))
    node(`${prefix}_knee`, `${prefix}_hip`, [0, 15, 0], jointRotation(q[`${prefix}_knee`], 'hinge'))
    node(`${prefix}_ankle`, `${prefix}_knee`, [0, 14, 0], jointRotation(q[`${prefix}_ankle`], 'wrist', side))
    node(`${prefix}_toe`, `${prefix}_ankle`, [4, 2, 0])

    edge('neck', `${prefix}_shoulder`, 2)
    edge(`${prefix}_shoulder`, `${prefix}_elbow`, 1.7)
    edge(`${prefix}_elbow`, `${prefix}_wrist`, 1.25)
    edge(`${prefix}_wrist`, `${prefix}_hand`, 1)
    edge('pelvis', `${prefix}_hip`, 2.5)
    edge(`${prefix}_hip`, `${prefix}_knee`, 2.2)
    edge(`${prefix}_knee`, `${prefix}_ankle`, 1.7)
    edge(`${prefix}_ankle`, `${prefix}_toe`, 1.2)
  }

  const hf = frames.head!
  const headCenter = add(hf.p, mv(hf.r, [0, 2 * headScale, 0]))
  const headRadii: Vec3 = [4.5 * headScale, 6 * headScale, 3.75 * headScale]
  const surface: Vec3[] = []
  for (let lat = 0; lat <= HEAD_ROWS; lat++) {
    for (let lon = 0; lon < HEAD_COLUMNS; lon++) {
      const a = (Math.PI * lat) / HEAD_ROWS
      const b = (Math.PI * 2 * lon) / HEAD_COLUMNS
      const v: Vec3 = [headRadii[0] * Math.sin(a) * Math.cos(b), headRadii[1] * Math.cos(a), headRadii[2] * Math.sin(a) * Math.sin(b)]
      surface.push(nativeToWorld(add(headCenter, mv(hf.r, v))))
    }
  }

  const headWorld = (local: Vec3): Vec3 => nativeToWorld(add(headCenter, mv(hf.r, local)))
  const center = nativeToWorld(headCenter)
  return {
    id: entity.id,
    type: mannequin.type,
    joints,
    segments,
    head: {
      center,
      // World semi-axes preserve rotation, non-uniform scale and shear.
      radiusVectors: [
        sub(headWorld([headRadii[0], 0, 0]), center),
        sub(headWorld([0, headRadii[1], 0]), center),
        sub(headWorld([0, 0, headRadii[2]]), center),
      ],
      nose: headWorld([headRadii[0] * 1.25, 0, 0]),
      rEye: headWorld([headRadii[0] * 0.95, headRadii[1] * 0.25, headRadii[2] * 0.42]),
      lEye: headWorld([headRadii[0] * 0.95, headRadii[1] * 0.25, -headRadii[2] * 0.42]),
      rEar: headWorld([0, headRadii[1] * 0.15, headRadii[2] * 1.05]),
      lEar: headWorld([0, headRadii[1] * 0.15, -headRadii[2] * 1.05]),
      surface,
      radius: 6 * headScale * scale,
    },
    origin: nativeToWorld([0, 0, 0]),
    scale,
  }
}

function convexHull(points: readonly Point2D[]): Point2D[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y)
  if (sorted.length < 3) return sorted
  const turn = (a: Point2D, b: Point2D, c: Point2D): number => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
  const lo: Point2D[] = []
  const hi: Point2D[] = []
  for (const pt of sorted) {
    while (lo.length > 1 && turn(lo[lo.length - 2]!, lo[lo.length - 1]!, pt) <= 0) lo.pop()
    lo.push(pt)
  }
  for (const pt of [...sorted].reverse()) {
    while (hi.length > 1 && turn(hi[hi.length - 2]!, hi[hi.length - 1]!, pt) <= 0) hi.pop()
    hi.push(pt)
  }
  return [...lo.slice(0, -1), ...hi.slice(0, -1)]
}

function toPoint2D(point: ProjectedPoint | null | undefined): Point2D | null {
  return point ? { x: point.x, y: point.y } : null
}

export function projectOpenPose18(
  skeleton: WorldMannequinSkeleton,
  projectedJoints: Record<string, ProjectedPoint | null>,
  frame: CameraFrame,
): OpenPose18Projection {
  const nose = toPoint2D(projectPoint3D(skeleton.head.nose, frame))
  const rEye = toPoint2D(projectPoint3D(skeleton.head.rEye, frame))
  const lEye = toPoint2D(projectPoint3D(skeleton.head.lEye, frame))
  const rEar = toPoint2D(projectPoint3D(skeleton.head.rEar, frame))
  const lEar = toPoint2D(projectPoint3D(skeleton.head.lEar, frame))
  const j = (id: string): Point2D | null => toPoint2D(projectedJoints[id])

  // COCO / OpenPose 18 order:
  // 0:Nose, 1:Neck, 2:RShoulder, 3:RElbow, 4:RWrist, 5:LShoulder, 6:LElbow, 7:LWrist,
  // 8:RHip, 9:RKnee, 10:RAnkle, 11:LHip, 12:LKnee, 13:LAnkle, 14:REye, 15:LEye, 16:REar, 17:LEar
  const keypoints: Array<Point2D | null> = [
    nose,
    j('neck'),
    j('r_shoulder'),
    j('r_elbow'),
    j('r_wrist'),
    j('l_shoulder'),
    j('l_elbow'),
    j('l_wrist'),
    j('r_hip'),
    j('r_knee'),
    j('r_ankle'),
    j('l_hip'),
    j('l_knee'),
    j('l_ankle'),
    rEye,
    lEye,
    rEar,
    lEar,
  ]
  return { keypoints, limbs: OPENPOSE_18_LIMBS }
}

export function projectMannequinSkeleton3D(skeleton: WorldMannequinSkeleton, frame: CameraFrame): ProjectedSkeleton {
  const joints: Record<string, ProjectedPoint | null> = {}
  for (const [id, worldPoint] of Object.entries(skeleton.joints)) {
    joints[id] = projectPoint3D(worldPoint, frame)
  }
  const segments: ProjectedSegment[] = []
  const all: Point2D[] = []

  for (const seg of skeleton.segments) {
    const ends = clipSegment(seg.a, seg.b, frame)
    if (!ends) continue
    const [a, b] = ends
    const depth = (a.z + b.z) / 2
    const samples: Point2D[] = []
    for (const endpoint of [seg.a, seg.b]) {
      for (const vec of seg.radiusVectors) {
        for (const sign of [-1, 1] as const) {
          const proj = projectPoint3D(add(endpoint, mul(vec, sign)), frame)
          if (proj) samples.push(proj)
        }
      }
    }
    const sb = samples.length ? boundsOf2D(samples) : boundsOf2D([a, b])
    const radius = Math.max(
      Math.abs(sb[0] - Math.min(a.x, b.x)),
      Math.abs(sb[1] - Math.min(a.y, b.y)),
      Math.abs(sb[2] - Math.max(a.x, b.x)),
      Math.abs(sb[3] - Math.max(a.y, b.y)),
    )
    segments.push({ from: seg.from, to: seg.to, a, b, radius, depth })
    all.push(...samples, a, b)
  }

  const surface = skeleton.head.surface.map((p) => projectPoint3D(p, frame)).filter((p): p is ProjectedPoint => p !== null)
  const center = projectPoint3D(skeleton.head.center, frame)
  const nose = projectPoint3D(skeleton.head.nose, frame)
  let head: ProjectedHead | null = null
  if (surface.length && center) {
    const b = boundsOf2D(surface)
    head = {
      center,
      rx: (b[2] - b[0]) / 2,
      ry: (b[3] - b[1]) / 2,
      outline: convexHull(surface),
      direction: nose ? { a: center, b: nose } : null,
    }
    all.push(...surface)
  }

  return {
    joints,
    segments,
    head,
    bbox: all.length ? boundsOf2D(all) : null,
    openPose18: projectOpenPose18(skeleton, joints, frame),
  }
}

function boxOverlapArea(a: PixelBox4, b: PixelBox4): number {
  return Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]))
}

interface ResolvedAttachment {
  holderId: string
  joint: 'l_wrist' | 'r_wrist' | 'pelvis'
  point: Vec3
  offset: Vec3
  explicit: boolean
}

function resolvePropAttachment(
  entity: StageEntity,
  scene: WorldInput,
  worldSkeletons: Record<string, WorldMannequinSkeleton>,
  baseFrame: CameraFrame,
): ResolvedAttachment | null {
  if (entity.kind !== 'object') return null
  const explicit = entity.attachment
  if (explicit?.joint === 'none') return null
  const box = entity.baseBox
  const area = Math.max(1, (box[2] - box[0]) * (box[3] - box[1]))

  let holder = explicit?.holderId ? scene.entities.find((item) => item.id === explicit.holderId) : undefined
  if (!holder && (!explicit || explicit.joint === 'auto' || explicit.holderId === 'auto')) {
    let bestScore = 0.1
    for (const candidate of scene.entities) {
      if (!candidate.visible || candidate.kind !== 'character' || !worldSkeletons[candidate.id]) continue
      const hb = candidate.baseBox
      const ha = (hb[2] - hb[0]) * (hb[3] - hb[1])
      if (ha <= area) continue
      const score = boxOverlapArea(box, hb) / area + (entity.group && candidate.group === entity.group ? 0.25 : 0)
      if (score > bestScore) {
        bestScore = score
        holder = candidate
      }
    }
  }

  const skeleton = holder ? worldSkeletons[holder.id] : undefined
  if (!holder || !skeleton) return null
  let joint: 'l_wrist' | 'r_wrist' | 'pelvis'
  if (explicit?.joint === 'l_wrist' || explicit?.joint === 'r_wrist' || explicit?.joint === 'pelvis') {
    joint = explicit.joint
  } else {
    const cx = (box[0] + box[2]) / 2
    const cy = (box[1] + box[3]) / 2
    const dist = (id: 'l_wrist' | 'r_wrist'): number => {
      const proj = projectPoint3D(skeleton.joints[id]!, baseFrame)
      return proj ? Math.hypot(proj.x - cx, proj.y - cy) : Infinity
    }
    joint = dist('l_wrist') < dist('r_wrist') ? 'l_wrist' : 'r_wrist'
  }

  return {
    holderId: holder.id,
    joint,
    point: skeleton.joints[joint]!,
    offset: explicit?.offset ?? [0, 0, 0],
    explicit: Boolean(explicit && explicit.holderId && explicit.holderId !== 'auto'),
  }
}

function finalizeProjectedBox(
  raw: PixelBox4 | null,
  width: number,
  height: number,
  visibleEntity: boolean,
): { raw: PixelBox4; bbox: PixelBox4; mossBbox: MossBBox4; visible: boolean; partial: boolean } {
  if (!raw) {
    return { raw: [0, 0, 0, 0], bbox: [0, 0, 0, 0], mossBbox: [0, 0, 0, 0], visible: false, partial: true }
  }
  const clampedFloat: PixelBox4 = [clamp(raw[0], 0, width), clamp(raw[1], 0, height), clamp(raw[2], 0, width), clamp(raw[3], 0, height)]
  const visible = visibleEntity && clampedFloat[2] - clampedFloat[0] >= 1 && clampedFloat[3] - clampedFloat[1] >= 1
  const bbox = visible ? clampPixelBox(clampedFloat, width, height) : ([0, 0, 0, 0] as PixelBox4)
  const partial = raw.some((v, i) => Math.abs(v - clampedFloat[i]!) > 1e-6)
  return {
    raw,
    bbox,
    mossBbox: visible ? pixelBoxToMossBBox(bbox, width, height) : [0, 0, 0, 0],
    visible,
    partial,
  }
}

export const HEAD_ROWS = 8
export const HEAD_COLUMNS = 16
export interface StageWorldEntity {
  entity: StageEntity
  anchor: StageBody3D['anchor']
  cornersWorld: Vec3[]
  centerWorld: Vec3
  skeleton?: WorldMannequinSkeleton
  attachment: ProjectedStageEntity['attachment']
}

/** Bind props in the authored frame, independent of the viewing camera. */
export function resolveStageWorldGeometry(scene: WorldInput): StageWorldEntity[] {
  const baseFrame = cameraFrame(scene, defaultCamera())
  const worldSkeletons: Record<string, WorldMannequinSkeleton> = Object.create(null)
  const seenIds = new Set<string>()
  for (const entity of scene.entities) {
    if (seenIds.has(entity.id)) {
      throw new Error(`舞台场景中存在重复的实体 ID：${entity.id}`)
    }
    seenIds.add(entity.id)
    const body = normalizeEntityBody(entity, scene)
    if (entity.kind === 'character' && entity.mannequin?.enabled !== false && body.anchor === 'world') {
      worldSkeletons[entity.id] = computeMannequinSkeleton3D(entity, scene, body)
    }
  }

  return scene.entities.map((entity) => {
    const geo = computeEntityGeometry3D(entity, scene)
    const attach = geo.anchor === 'world' ? resolvePropAttachment(entity, scene, worldSkeletons, baseFrame) : null
    let cornersWorld = geo.corners
    let centerWorld = geo.center
    if (attach) {
      const scale = attach.explicit ? 1 : Math.max(0.01, attach.point[2] / Math.max(1e-6, geo.center[2]))
      const offset: Vec3 = attach.explicit ? add(sub(attach.point, geo.center), attach.offset) : [0, 0, 0]
      cornersWorld = geo.corners.map((p) => add(mul(p, scale), offset))
      centerWorld = add(mul(geo.center, scale), offset)
    }
    return {
      entity,
      anchor: geo.anchor,
      cornersWorld,
      centerWorld,
      skeleton: worldSkeletons[entity.id],
      attachment: attach ? { holderId: attach.holderId, joint: attach.joint } : null,
    }
  })
}

export function stageDepthRange(
  world: readonly StageWorldEntity[],
  frame: CameraFrame,
  visible?: StageProjectionResult['entities'],
): { minDepth: number; maxDepth: number } {
  let minDepth = Infinity
  let maxDepth = -Infinity
  const include = (p: Vec3, radius = 0): void => {
    const d = dot(sub(p, frame.eye), frame.fwd)
    if (d + radius < frame.near) return
    minDepth = Math.min(minDepth, Math.max(frame.near, d - radius))
    maxDepth = Math.max(maxDepth, d + radius)
  }
  for (const { entity, anchor, cornersWorld, skeleton } of world) {
    if (anchor !== 'world' || !entity.visible || (visible && !visible[entity.id]?.visible)) continue
    // Layout envelopes participate in clipping but are not depth solids.
    if (!skeleton || !visible) for (const point of cornersWorld) include(point)
    if (!skeleton) continue
    for (const seg of skeleton.segments) {
      const radius = Math.max(1, seg.radius, Math.hypot(...seg.radiusVectors.map((v) => dot(v, frame.fwd))))
      include(seg.a, radius)
      include(seg.b, radius)
    }
    for (const p of Object.values(skeleton.joints)) include(p, Math.max(4, skeleton.scale * 1.6))
    for (const p of skeleton.head.surface) include(p)
    if (!visible) include(skeleton.head.nose, Math.max(3, skeleton.head.radius * 0.18))
  }
  if (!Number.isFinite(minDepth)) return { minDepth: frame.near, maxDepth: frame.near + 1 }
  return { minDepth, maxDepth: Math.max(minDepth + 0.001, maxDepth) }
}

export function getCameraFrame(
  scene: Stage3DScene,
  cameraOverride?: Partial<StageCamera>,
  outputSize?: { width: number; height: number },
  world = resolveStageWorldGeometry(scene),
): CameraFrame {
  const frame = cameraFrame(scene, cameraOverride, outputSize)
  frame.three.far = Math.max(frame.near * 2000, stageDepthRange(world, frame).maxDepth * 1.01)
  return frame
}

/**
 * Pure non-destructive projection of a `Stage3DScene` under either its active camera or an explicit camera override.
 * Never mutates the scene; outputs exact pixel bboxes aligned with both `layout.ts` and `CameraFrame.three`.
 */
export function projectStage3D(
  scene: Stage3DScene,
  outputSize?: { width: number; height: number },
  cameraOverride?: Partial<StageCamera>,
  geometry = resolveStageWorldGeometry(scene),
): StageProjectionResult {
  const effectiveCam = normalizeCamera(cameraOverride ? { ...scene.camera, ...cameraOverride } : scene.camera)
  const activeCamera = effectiveCam.enabled ? effectiveCam : defaultCamera()
  const frame = getCameraFrame(scene, activeCamera, outputSize, geometry)
  const scaleX = frame.width / scene.width
  const scaleY = frame.height / scene.height
  const projectedEntities: Record<string, ProjectedStageEntity> = Object.create(null)

  for (const { entity, anchor, cornersWorld, centerWorld, attachment, skeleton: skeletonWorld } of geometry) {
    if (anchor !== 'world') {
      const scaledBox: PixelBox4 = [
        entity.baseBox[0] * scaleX,
        entity.baseBox[1] * scaleY,
        entity.baseBox[2] * scaleX,
        entity.baseBox[3] * scaleY,
      ]
      const finalized = finalizeProjectedBox(scaledBox, frame.width, frame.height, entity.visible)
      projectedEntities[entity.id] = {
        id: entity.id,
        kind: entity.kind,
        anchor,
        ...finalized,
        depth: anchor === 'backdrop' ? Infinity : 0,
        corners: null,
        skeleton: null,
        attachment: null,
      }
      continue
    }

    const corners = cornersWorld.map((p) => projectPoint3D(p, frame))
    const clipped = CUBE_EDGES.flatMap(([a, b]) => clipSegment(cornersWorld[a]!, cornersWorld[b]!, frame) ?? [])
    const skeleton = skeletonWorld ? projectMannequinSkeleton3D(skeletonWorld, frame) : null

    let raw: PixelBox4 | null = clipped.length ? boundsOf2D(clipped) : null
    if (skeleton?.bbox && entity.mannequin?.autoFit !== false) {
      const sb = skeleton.bbox
      raw = raw ? [Math.min(raw[0], sb[0]), Math.min(raw[1], sb[1]), Math.max(raw[2], sb[2]), Math.max(raw[3], sb[3])] : sb
    }

    const finalized = finalizeProjectedBox(raw, frame.width, frame.height, entity.visible)
    const depthPoint = projectPoint3D(centerWorld, frame)
    projectedEntities[entity.id] = {
      id: entity.id,
      kind: entity.kind,
      anchor: 'world',
      ...finalized,
      depth: depthPoint?.z ?? -1,
      corners,
      skeleton,
      attachment,
    }
  }

  const back = scene.entities.filter((it) => projectedEntities[it.id]!.anchor === 'backdrop')
  const screen = scene.entities.filter((it) => projectedEntities[it.id]!.anchor === 'screen')
  const world = scene.entities.filter((it) => projectedEntities[it.id]!.anchor === 'world')
  if (effectiveCam.enabled) {
    world.sort((a, b) => {
      const diff = projectedEntities[b.id]!.depth - projectedEntities[a.id]!.depth
      return Math.abs(diff) > 1e-6 ? diff : 0
    })
  }

  const projectDirection = (dir: Vec3): Point2D | null => {
    const z = dot(dir, frame.fwd)
    if (z <= 1e-6) return null
    return {
      x: frame.width / 2 + (frame.focal * dot(dir, frame.right)) / z,
      y: frame.height / 2 + (frame.focal * dot(dir, frame.down)) / z,
    }
  }
  const hd = norm([frame.fwd[0], 0, frame.fwd[2]])
  const side = norm(cross([0, -1, 0], hd))
  const ha = projectDirection(add(hd, mul(side, 0.6)))
  const hb = projectDirection(sub(hd, mul(side, 0.6)))

  return {
    width: frame.width,
    height: frame.height,
    frame,
    entities: projectedEntities,
    order: [...back, ...world, ...screen].map((it) => it.id),
    horizon: ha && hb ? { a: ha, b: hb } : null,
    vanishingPoint: projectDirection([0, 0, 1]),
  }
}
