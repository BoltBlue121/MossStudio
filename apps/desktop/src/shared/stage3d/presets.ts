import type {
  JointAngles,
  MannequinBodyType,
  MannequinJointId,
  ProjectedHead,
  StageCamera,
  StageEntity,
  StageMannequin,
  StageMannequinInput,
} from './types'

export const BASE_FOV = 50

export const CAMERA_LIMITS: Record<
  'orbit' | 'pitch' | 'roll' | 'distance' | 'fov' | 'pan_x' | 'pan_y' | 'pan_z',
  readonly [number, number]
> = {
  orbit: [-180, 180],
  pitch: [-85, 85],
  roll: [-60, 60],
  distance: [0.2, 5],
  fov: [10, 120],
  pan_x: [-3, 3],
  pan_y: [-3, 3],
  pan_z: [-0.9, 3],
}

export const OPENPOSE_18_LIMBS: ReadonlyArray<readonly [number, number]> = [
  [1, 2],
  [1, 5],
  [2, 3],
  [3, 4],
  [5, 6],
  [6, 7],
  [1, 8],
  [8, 9],
  [9, 10],
  [1, 11],
  [11, 12],
  [12, 13],
  [1, 0],
  [0, 14],
  [14, 16],
  [0, 15],
  [15, 17],
]

const clamp = (value: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, value))
const num = (value: unknown, fallback = 0): number => (Number.isFinite(Number(value)) ? Number(value) : fallback)

export function wrapDeg(degrees: number): number {
  return ((((num(degrees) + 180) % 360) + 360) % 360) - 180
}

export function defaultCamera(): StageCamera {
  return {
    enabled: false,
    orbit: 0,
    pitch: 0,
    roll: 0,
    distance: 1,
    fov: BASE_FOV,
    pan_x: 0,
    pan_y: 0,
    pan_z: 0,
  }
}

export function normalizeCamera(value: Partial<StageCamera> & { dist?: number } = {}): StageCamera {
  const base = defaultCamera()
  const merged: StageCamera = { ...base, ...value }
  if (value.dist !== undefined && value.distance === undefined) merged.distance = value.dist
  for (const key of Object.keys(CAMERA_LIMITS) as Array<keyof typeof CAMERA_LIMITS>) {
    const [lo, hi] = CAMERA_LIMITS[key]
    merged[key] = clamp(key === 'orbit' ? wrapDeg(merged[key]) : num(merged[key], base[key]), lo, hi)
  }
  merged.enabled = Boolean(merged.enabled)
  if (value.liveSync !== undefined) merged.liveSync = Boolean(value.liveSync)
  return merged
}

export function isBaseCamera(camera: Partial<StageCamera> | undefined): boolean {
  const normalized = normalizeCamera(camera)
  const base = defaultCamera()
  return (Object.keys(CAMERA_LIMITS) as Array<keyof typeof CAMERA_LIMITS>).every((key) => Math.abs(normalized[key] - base[key]) < 1e-8)
}

/** Three.js uses vertical FOV, so use the 24 mm height of a 35 mm full-frame sensor. */
export function cameraFocalLengthMm(fovDeg: number): number {
  const clamped = clamp(num(fovDeg, BASE_FOV), CAMERA_LIMITS.fov[0], CAMERA_LIMITS.fov[1])
  return 24 / (2 * Math.tan((clamped * Math.PI) / 360))
}

export interface CameraPreset {
  id: string
  labelZh: string
  camera: StageCamera
}

const RAW_CAMERA_PRESETS: ReadonlyArray<readonly [string, string, Partial<StageCamera>]> = [
  ['front', '正面平视', {}],
  ['slight-high', '略微俯拍', { pitch: 15 }],
  ['high', '高机位俯拍', { pitch: 40 }],
  ['bird', '鸟瞰', { pitch: 78, distance: 1.15 }],
  ['low', '低机位仰拍', { pitch: -30 }],
  ['left', '左前 45°', { orbit: -45 }],
  ['right', '右前 45°', { orbit: 45 }],
  ['side', '右侧 90°', { orbit: 90 }],
  ['back', '背面', { orbit: 180 }],
  ['dutch', '荷兰角', { roll: 15 }],
  ['wide', '广角贴近', { fov: 85, distance: 0.55 }],
  ['tele', '长焦压缩', { fov: 22, distance: 2.4 }],
  ['close', '推近特写', { distance: 0.55 }],
]

export const CAMERA_PRESETS: readonly CameraPreset[] = RAW_CAMERA_PRESETS.map(([id, labelZh, patch]) => ({
  id,
  labelZh,
  camera: normalizeCamera({ ...patch, enabled: true }),
}))

export interface MannequinTypeSpec {
  id: MannequinBodyType
  labelZh: string
  height: number
  shoulder: number
  hip: number
  headScale: number
}

export const MANNEQUIN_TYPES: readonly MannequinTypeSpec[] = [
  { id: 'Female', labelZh: '女性', height: 1.65, shoulder: 5, hip: 4, headScale: 1.5 / 2.15 },
  { id: 'Male', labelZh: '男性', height: 1.8, shoulder: 6, hip: 4, headScale: 1.5 / 2.3 },
  { id: 'Child', labelZh: '儿童', height: 1.15, shoulder: 5, hip: 3.5, headScale: 1.5 / 1.65 },
]

export interface MannequinJointSpec {
  id: MannequinJointId
  labelZh: string
  controls: ReadonlyArray<'bend' | 'turn' | 'tilt' | 'nod' | 'raise' | 'straddle'>
}

export const MANNEQUIN_JOINTS: readonly MannequinJointSpec[] = [
  { id: 'body', labelZh: '整体', controls: ['bend', 'turn', 'tilt'] },
  { id: 'pelvis', labelZh: '骨盆', controls: ['bend', 'turn', 'tilt'] },
  { id: 'torso', labelZh: '躯干', controls: ['bend', 'turn', 'tilt'] },
  { id: 'head', labelZh: '头部', controls: ['nod', 'turn', 'tilt'] },
  ...(['l', 'r'] as const).flatMap((side): MannequinJointSpec[] => [
    { id: `${side}_arm`, labelZh: `${side === 'l' ? '左' : '右'}肩`, controls: ['raise', 'straddle', 'turn'] },
    { id: `${side}_elbow`, labelZh: `${side === 'l' ? '左' : '右'}肘`, controls: ['bend', 'turn', 'tilt'] },
    { id: `${side}_wrist`, labelZh: `${side === 'l' ? '左' : '右'}腕`, controls: ['bend', 'turn', 'tilt'] },
    { id: `${side}_leg`, labelZh: `${side === 'l' ? '左' : '右'}髋`, controls: ['raise', 'straddle', 'turn'] },
    { id: `${side}_knee`, labelZh: `${side === 'l' ? '左' : '右'}膝`, controls: ['bend', 'turn', 'tilt'] },
    { id: `${side}_ankle`, labelZh: `${side === 'l' ? '左' : '右'}踝`, controls: ['bend', 'turn', 'tilt'] },
  ]),
]

export interface PosePreset {
  id: string
  labelZh: string
  joints: Partial<Record<MannequinJointId, JointAngles>>
}

const RAW_POSE_PRESETS: ReadonlyArray<readonly [string, string, Partial<Record<MannequinJointId, JointAngles>>]> = [
  ['stand', '站立标准', {}],
  ['profile', '侧脸平静注视', { body: { turn: 80 }, head: { turn: 10 } }],
  [
    'counter',
    '用力反击/压制',
    {
      body: { bend: 18, turn: -25 },
      torso: { turn: 35 },
      r_arm: { raise: 100, straddle: 20 },
      r_elbow: { bend: 15 },
      l_arm: { raise: 45 },
      l_elbow: { bend: 115 },
      l_leg: { raise: 20, straddle: 24 },
      r_leg: { raise: -25, straddle: 20 },
      l_knee: { bend: 30 },
    },
  ],
  [
    'draw',
    '拔刀对峙',
    {
      body: { turn: -30 },
      torso: { turn: 20 },
      r_arm: { raise: 55, straddle: -25 },
      r_elbow: { bend: 90 },
      l_arm: { raise: 25, straddle: 15 },
      l_elbow: { bend: 70 },
      l_leg: { raise: 15, straddle: 22 },
      r_leg: { raise: -15, straddle: 22 },
      l_knee: { bend: 20 },
      r_knee: { bend: 15 },
    },
  ],
  [
    'weapon',
    '双手持武',
    {
      l_arm: { raise: 70, straddle: -15, turn: 20 },
      r_arm: { raise: 75, straddle: -15, turn: 20 },
      l_elbow: { bend: 55 },
      r_elbow: { bend: 55 },
      torso: { turn: -10 },
      l_leg: { straddle: 15 },
      r_leg: { straddle: 15 },
    },
  ],
  [
    'run',
    '奔跑冲刺',
    {
      body: { bend: 22 },
      l_leg: { raise: 65 },
      r_leg: { raise: -38 },
      l_knee: { bend: 25 },
      r_knee: { bend: 100 },
      l_arm: { raise: -35 },
      r_arm: { raise: 55 },
      l_elbow: { bend: 85 },
      r_elbow: { bend: 90 },
    },
  ],
  [
    'jump',
    '跳跃滞空',
    {
      body: { bend: -10, tilt: 12 },
      l_arm: { raise: 150, straddle: 35 },
      r_arm: { raise: 125, straddle: 45 },
      l_elbow: { bend: 20 },
      r_elbow: { bend: 35 },
      l_leg: { raise: 45, straddle: 20 },
      r_leg: { raise: -20, straddle: 15 },
      l_knee: { bend: 105 },
      r_knee: { bend: 125 },
    },
  ],
  [
    'guard',
    '防御后仰',
    {
      body: { bend: -25 },
      l_arm: { raise: 65, straddle: 15 },
      r_arm: { raise: 55, straddle: 10 },
      l_elbow: { bend: 115 },
      r_elbow: { bend: 110 },
      l_leg: { raise: 10, straddle: 16 },
      r_leg: { raise: -15, straddle: 16 },
      l_knee: { bend: 20 },
      r_knee: { bend: 30 },
    },
  ],
  [
    'lookback',
    '回眸注视',
    { body: { turn: 150 }, torso: { turn: -20 }, head: { turn: -65, tilt: 8 }, l_arm: { raise: -10 }, r_arm: { raise: 10 } },
  ],
  [
    'sit',
    '坐姿休息',
    {
      l_leg: { raise: 90, straddle: 10 },
      r_leg: { raise: 90, straddle: 10 },
      l_knee: { bend: 90 },
      r_knee: { bend: 90 },
      l_arm: { raise: 30 },
      r_arm: { raise: 30 },
      l_elbow: { bend: 35 },
      r_elbow: { bend: 35 },
      torso: { bend: 8 },
    },
  ],
  [
    'punch',
    '俯身冲拳',
    {
      body: { bend: 40, turn: -25 },
      torso: { turn: 35 },
      r_arm: { raise: 110 },
      r_elbow: { bend: 0 },
      l_arm: { raise: -20 },
      l_elbow: { bend: 110 },
      l_leg: { raise: 35, straddle: 18 },
      r_leg: { raise: -35, straddle: 18 },
      l_knee: { bend: 35 },
      r_knee: { bend: 15 },
      head: { nod: -20 },
    },
  ],
  [
    'proud',
    '背手傲立',
    {
      torso: { bend: -6 },
      head: { nod: -12 },
      l_arm: { raise: -30, straddle: -8 },
      r_arm: { raise: -30, straddle: -8 },
      l_elbow: { bend: 70 },
      r_elbow: { bend: 70 },
      l_leg: { straddle: 12 },
      r_leg: { straddle: 12 },
    },
  ],
]

export const POSE_PRESETS: readonly PosePreset[] = RAW_POSE_PRESETS.map(([id, labelZh, joints]) => ({ id, labelZh, joints }))

function neutralJoints(): Record<MannequinJointId, JointAngles> {
  const out = {} as Record<MannequinJointId, JointAngles>
  for (const spec of MANNEQUIN_JOINTS) {
    const entry: JointAngles = {}
    for (const control of spec.controls) {
      entry[control] = control === 'straddle' ? 7 : control === 'bend' && spec.id.endsWith('_elbow') ? 15 : 0
    }
    out[spec.id] = entry
  }
  return out
}

export function normalizeMannequin(value: StageMannequinInput | string | undefined = {}): StageMannequin {
  const input: StageMannequinInput = typeof value === 'string' ? { preset: value } : value || {}
  const bodyType = MANNEQUIN_TYPES.find((item) => item.id.toLowerCase() === String(input.type || 'Female').toLowerCase())?.id ?? 'Female'
  const preset = POSE_PRESETS.find((item) => item.id === input.preset || item.labelZh === input.preset) ?? POSE_PRESETS[0]!
  const joints = neutralJoints()

  for (const spec of MANNEQUIN_JOINTS) {
    const source: JointAngles = { ...(preset.joints[spec.id] ?? {}), ...(input.joints?.[spec.id] ?? {}) }
    for (const control of spec.controls) {
      joints[spec.id][control] = clamp(num(source[control], joints[spec.id][control]), -180, 180)
    }
    for (const axis of ['x', 'y', 'z'] as const) {
      if (source[axis] !== undefined) joints[spec.id][axis] = clamp(num(source[axis]), -180, 180)
    }
  }

  return {
    enabled: input.enabled !== false,
    type: bodyType,
    preset: preset.id,
    autoFit: input.autoFit !== false,
    joints,
  }
}

export function mirrorMannequinPose(value: StageMannequinInput | undefined): StageMannequin {
  const normalized = normalizeMannequin(value)
  const mirrored = {} as Record<MannequinJointId, JointAngles>
  for (const spec of MANNEQUIN_JOINTS) {
    const otherId: MannequinJointId = spec.id.startsWith('l_')
      ? (`r_${spec.id.slice(2)}` as MannequinJointId)
      : spec.id.startsWith('r_')
        ? (`l_${spec.id.slice(2)}` as MannequinJointId)
        : spec.id
    const copy: JointAngles = { ...normalized.joints[otherId] }
    if (!spec.id.includes('_')) {
      copy.turn = -(copy.turn || 0) || 0
      copy.tilt = -(copy.tilt || 0) || 0
    }
    if (copy.x !== undefined) copy.x = -copy.x || 0
    if (copy.y !== undefined) copy.y = -copy.y || 0
    mirrored[spec.id] = copy
  }
  return { ...normalized, preset: '', joints: mirrored }
}

/** Optional camera framing hints inferred strictly from camera geometry (no content invention). */
export function describeCameraHints(camera: StageCamera): string[] {
  const c = normalizeCamera(camera)
  const hints: string[] = []
  if (c.pitch >= 65) hints.push("bird's-eye view")
  else if (c.pitch >= 22) hints.push('high-angle view')
  else if (c.pitch <= -18) hints.push('low-angle view')
  if (Math.abs(c.roll) >= 8) hints.push('dutch angle')
  if (c.fov >= 75) hints.push('wide-angle lens')
  else if (c.fov <= 28) hints.push('telephoto lens')
  if (c.distance <= 0.65) hints.push('close-up framing')
  return hints
}

/** Body framing and projected gaze can disagree, especially in a look-back pose. */
export function describeEntityFacingHint(camera: StageCamera, entity: StageEntity, direction?: ProjectedHead['direction']): string | null {
  if (entity.kind !== 'character') return null
  const c = normalizeCamera(camera)
  const bodyYaw = entity.body?.yaw ?? 0
  const body = normalizeMannequin(entity.mannequin).joints.body
  const bodyTurn = body.y ?? body.turn ?? 0
  const signed = wrapDeg(c.orbit - bodyYaw - bodyTurn)
  const rel = Math.abs(signed)
  const framing = rel >= 135 ? 'from behind' : rel >= 60 && rel <= 120 ? 'side view' : null
  const dx = direction ? direction.b.x - direction.a.x : 0
  const gaze = Math.abs(dx) < 0.5 ? null : dx > 0 ? 'facing right' : 'facing left'
  return [framing, gaze].filter(Boolean).join(', ') || null
}
