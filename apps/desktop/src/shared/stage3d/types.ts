import type { ProjectLayer, ProjectLayerKind } from '../types'

/** 2D pixel point in top-left canvas space (`x` right, `y` down). */
export interface Point2D {
  x: number
  y: number
}

/** 3D vector in Stage3D world space (`x` right, `y` down, `z` into screen). */
export type Vec3 = [number, number, number]

/** Row-major 3×3 matrix stored as a 9-number tuple. */
export type Mat3 = [number, number, number, number, number, number, number, number, number]

/** Axis-aligned pixel bounding box `[x1, y1, x2, y2]` matching `ProjectLayer.bbox`. */
export type PixelBox4 = [number, number, number, number]

/** Centered MOSS-Image bounding box `[y_min, x_min, y_max, x_max]`. */
export type MossBBox4 = [number, number, number, number]

export type StageAnchor = 'world' | 'backdrop' | 'screen'

export type MannequinBodyType = 'Female' | 'Male' | 'Child'

export type MannequinJointId =
  | 'body'
  | 'pelvis'
  | 'torso'
  | 'head'
  | 'l_arm'
  | 'l_elbow'
  | 'l_wrist'
  | 'l_leg'
  | 'l_knee'
  | 'l_ankle'
  | 'r_arm'
  | 'r_elbow'
  | 'r_wrist'
  | 'r_leg'
  | 'r_knee'
  | 'r_ankle'

export interface JointAngles {
  bend?: number
  turn?: number
  tilt?: number
  nod?: number
  raise?: number
  straddle?: number
  x?: number
  y?: number
  z?: number
}

export interface StageCamera {
  enabled: boolean
  orbit: number
  pitch: number
  roll: number
  distance: number
  fov: number
  pan_x: number
  pan_y: number
  pan_z: number
  liveSync?: boolean
}

export interface StageAffineTransform {
  matrix: Mat3
  origin: Vec3
}

export interface StageBodySource {
  bbox: PixelBox4
  z: number
}

export interface StageBody3D {
  anchor: StageAnchor
  z: number
  thickness: number
  yaw: number
  source?: StageBodySource
  transform?: StageAffineTransform
}

export interface StageMannequin {
  enabled: boolean
  type: MannequinBodyType
  preset: string
  autoFit?: boolean
  joints: Record<MannequinJointId, JointAngles>
}

export type StageAttachmentJoint = 'auto' | 'l_wrist' | 'r_wrist' | 'pelvis' | 'none'

export interface StagePropAttachment {
  holderId: string
  joint: StageAttachmentJoint
  offset: Vec3
}

export interface StageMannequinInput {
  enabled?: boolean
  type?: MannequinBodyType
  preset?: string
  autoFit?: boolean
  joints?: Partial<Record<MannequinJointId, JointAngles>>
}

export interface StageEntity {
  id: string
  kind: ProjectLayerKind
  label: string
  roleTag?: string
  caption: string
  text?: string
  /** Base 2D footprint in stage reference pixels `[x1, y1, x2, y2]` before camera projection. */
  baseBox: PixelBox4
  body?: Partial<StageBody3D>
  mannequin?: StageMannequinInput
  attachment?: StagePropAttachment
  visible: boolean
  locked: boolean
  color?: string
  group?: string
}

export interface StageShot {
  id: string
  name: string
  camera: StageCamera
  createdAt: string
  note?: string
}

export interface Stage3DScene {
  version: 1
  revision: number
  /** Reference pixel size at which `entities[].baseBox` were authored. */
  width: number
  height: number
  horizonY?: number
  camera: StageCamera
  entities: StageEntity[]
  shots: StageShot[]
}

/** Provenance stored on a `layout` canvas captured from a `stage3d` master card. */
export interface StageCaptureOrigin {
  stageId: string
  stageRevision: number
  shotId?: string
  camera: StageCamera
}

/** Output channels a single Three.js camera capture can render in pixel alignment with MOSS boxes. */
export type StageCaptureChannel = 'layout' | 'depth' | 'pose' | 'canny' | 'clay' | 'annotated'

/** Right-handed Three.js PerspectiveCamera parameters guaranteed to match `CameraFrame` projection. */
export interface ThreeCameraSpec {
  position: Vec3
  lookAt: Vec3
  up: Vec3
  fov: number
  aspect: number
  near: number
  far: number
}

export interface CameraFrame {
  eye: Vec3
  right: Vec3
  down: Vec3
  fwd: Vec3
  focal: number
  width: number
  height: number
  near: number
  pivot: Vec3
  camera: StageCamera
  three: ThreeCameraSpec
}

export interface ProjectedPoint {
  x: number
  y: number
  z: number
}

export interface ProjectedSegment {
  from: string
  to: string
  a: ProjectedPoint
  b: ProjectedPoint
  radius: number
  depth: number
}

export interface ProjectedHead {
  center: ProjectedPoint
  rx: number
  ry: number
  outline: Point2D[]
  direction: { a: ProjectedPoint; b: ProjectedPoint } | null
}

/** Standard COCO / OpenPose 18-keypoint 2D projection for `control: pose` rendering. */
export interface OpenPose18Projection {
  keypoints: Array<Point2D | null>
  limbs: ReadonlyArray<readonly [number, number]>
}

export interface ProjectedSkeleton {
  joints: Record<string, ProjectedPoint | null>
  segments: ProjectedSegment[]
  head: ProjectedHead | null
  bbox: PixelBox4 | null
  openPose18: OpenPose18Projection
}

export interface ProjectedStageEntity {
  id: string
  kind: ProjectLayerKind
  anchor: StageAnchor
  /** Unclipped projected screen bounds `[x1, y1, x2, y2]` before clamping to canvas. */
  raw: PixelBox4
  /** Clamped pixel bounds `[x1, y1, x2, y2]` within `[0..width, 0..height]`. */
  bbox: PixelBox4
  /** Centered MOSS-Image integer `[y_min, x_min, y_max, x_max]` matching `layout.ts`. */
  mossBbox: MossBBox4
  visible: boolean
  partial: boolean
  depth: number
  corners: Array<ProjectedPoint | null> | null
  skeleton: ProjectedSkeleton | null
  attachment: { holderId: string; joint: string } | null
}

export interface StageProjectionResult {
  width: number
  height: number
  frame: CameraFrame
  entities: Record<string, ProjectedStageEntity>
  order: string[]
  horizon: { a: Point2D; b: Point2D } | null
  vanishingPoint: Point2D | null
}

export interface StageCaptureOptions {
  stageId: string
  width?: number
  height?: number
  shotId?: string
  camera?: Partial<StageCamera>
  includeCameraHints?: boolean
  channels?: readonly StageCaptureChannel[]
  idFactory?: (entity: StageEntity, index: number) => string
}

export interface StageCaptureResult {
  width: number
  height: number
  layers: ProjectLayer[]
  capturedFrom: StageCaptureOrigin
  projection: StageProjectionResult
  droppedEntityIds: string[]
  hiddenEntityIds: string[]
  partialEntityIds: string[]
  cameraHints: string[]
  channels: StageCaptureChannel[]
}
