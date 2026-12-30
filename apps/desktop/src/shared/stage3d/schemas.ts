import { z } from 'zod'
import { CAMERA_LIMITS } from './presets'

export const MAX_STAGE_ENTITIES = 200
export const MAX_STAGE_SHOTS = 64

const vec3Schema = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()])

const mat3Schema = z.tuple([
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
])

const pixelBox4Schema = z
  .tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()])
  .refine(([x1, y1, x2, y2]) => x2 > x1 && y2 > y1, { message: 'bbox 必须满足 x2 > x1 且 y2 > y1' })

const angleSchema = z.number().finite().min(-180).max(180)

export const jointAnglesSchema = z
  .strictObject({
    bend: angleSchema.optional(),
    turn: angleSchema.optional(),
    tilt: angleSchema.optional(),
    nod: angleSchema.optional(),
    raise: angleSchema.optional(),
    straddle: angleSchema.optional(),
    x: angleSchema.optional(),
    y: angleSchema.optional(),
    z: angleSchema.optional(),
  })
  .partial()

export const stageCameraSchema = z.strictObject({
  enabled: z.boolean(),
  orbit: z.number().finite().min(CAMERA_LIMITS.orbit[0]).max(CAMERA_LIMITS.orbit[1]),
  pitch: z.number().finite().min(CAMERA_LIMITS.pitch[0]).max(CAMERA_LIMITS.pitch[1]),
  roll: z.number().finite().min(CAMERA_LIMITS.roll[0]).max(CAMERA_LIMITS.roll[1]),
  distance: z.number().finite().min(CAMERA_LIMITS.distance[0]).max(CAMERA_LIMITS.distance[1]),
  fov: z.number().finite().min(CAMERA_LIMITS.fov[0]).max(CAMERA_LIMITS.fov[1]),
  pan_x: z.number().finite().min(CAMERA_LIMITS.pan_x[0]).max(CAMERA_LIMITS.pan_x[1]),
  pan_y: z.number().finite().min(CAMERA_LIMITS.pan_y[0]).max(CAMERA_LIMITS.pan_y[1]),
  pan_z: z.number().finite().min(CAMERA_LIMITS.pan_z[0]).max(CAMERA_LIMITS.pan_z[1]),
  liveSync: z.boolean().optional(),
})

export const stageBody3DSchema = z.strictObject({
  anchor: z.enum(['world', 'backdrop', 'screen']).optional(),
  z: z.number().finite().min(0.15).max(12).optional(),
  thickness: z.number().finite().min(0).max(4).optional(),
  yaw: angleSchema.optional(),
  source: z.strictObject({ bbox: pixelBox4Schema, z: z.number().finite().min(0.15).max(12) }).optional(),
  transform: z.strictObject({ matrix: mat3Schema, origin: vec3Schema }).optional(),
})

export const stageMannequinSchema = z.strictObject({
  enabled: z.boolean().optional(),
  type: z.enum(['Female', 'Male', 'Child']).optional(),
  preset: z.string().max(64).optional(),
  autoFit: z.boolean().optional(),
  joints: z.record(z.string(), jointAnglesSchema).optional(),
})

export const stagePropAttachmentSchema = z.strictObject({
  holderId: z.string().max(120),
  joint: z.enum(['auto', 'l_wrist', 'r_wrist', 'pelvis', 'none']),
  offset: vec3Schema,
})

export const stageEntitySchema = z.strictObject({
  id: z.string().min(1).max(120),
  kind: z.enum(['object', 'character', 'text']),
  label: z.string().max(120),
  roleTag: z.string().max(80).optional(),
  caption: z.string().max(4000),
  text: z.string().max(4000).optional(),
  baseBox: pixelBox4Schema,
  body: stageBody3DSchema.optional(),
  mannequin: stageMannequinSchema.optional(),
  attachment: stagePropAttachmentSchema.optional(),
  visible: z.boolean(),
  locked: z.boolean(),
  color: z.string().max(32).optional(),
  group: z.string().max(80).optional(),
})

export const stageShotSchema = z.strictObject({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(120),
  camera: stageCameraSchema,
  createdAt: z.string().min(1).max(64),
  note: z.string().max(400).optional(),
})

const stageDimensionSchema = z
  .number()
  .int()
  .min(64)
  .max(8192)
  .refine((value) => value % 16 === 0, { message: '画布尺寸需要是 16 的倍数' })

export const stage3DSceneSchema = z
  .strictObject({
    version: z.literal(1),
    revision: z.number().int().min(1),
    width: stageDimensionSchema,
    height: stageDimensionSchema,
    horizonY: z.number().finite().min(0).max(8192).optional(),
    camera: stageCameraSchema,
    entities: z.array(stageEntitySchema).max(MAX_STAGE_ENTITIES),
    shots: z.array(stageShotSchema).max(MAX_STAGE_SHOTS),
  })
  .superRefine((scene, ctx) => {
    const entityIds = new Set<string>()
    scene.entities.forEach((entity, index) => {
      if (entityIds.has(entity.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['entities', index, 'id'],
          message: `存在重复的舞台实体 ID：${entity.id}`,
        })
      } else {
        entityIds.add(entity.id)
      }
    })
    const shotIds = new Set<string>()
    scene.shots.forEach((shot, index) => {
      if (shotIds.has(shot.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['shots', index, 'id'],
          message: `存在重复的机位书签 ID：${shot.id}`,
        })
      } else {
        shotIds.add(shot.id)
      }
    })
  })

export const stageCaptureOriginSchema = z.strictObject({
  stageId: z.string().min(1).max(120),
  stageRevision: z.number().int().min(1),
  shotId: z.string().min(1).max(120).optional(),
  camera: stageCameraSchema,
})

export const stageCaptureChannelSchema = z.enum(['layout', 'depth', 'pose', 'canny', 'clay', 'annotated'])
