import { BookmarkPlus, Camera, Eye, EyeOff, Maximize2, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import {
  CAMERA_LIMITS,
  CAMERA_PRESETS,
  MAX_STAGE_ENTITIES,
  MAX_STAGE_SHOTS,
  POSE_PRESETS,
  cameraFocalLengthMm,
  createDefaultStageScene,
  normalizeCamera,
  normalizeEntityBody,
  normalizeMannequin,
  type Stage3DScene,
  type StageCamera,
  type StageEntity,
} from '@shared/stage3d'

type StageEntityKind = StageEntity['kind']
import type { ProjectCanvas } from '@shared/types'
import { Button, FieldLabel, IconButton, Input, Pill, Select, Textarea, cn } from '../../components/ui'
import { SliderField } from './InputControls'
import { canvasDescription, withDescription } from './prompt'
import { addStageEntity, removeStageEntity, updateStageEntity, updateStageCanvasScene } from './stage3dNodes'

export interface Stage3DPanelProps {
  canvas: ProjectCanvas
  onChange: (update: (canvas: ProjectCanvas) => ProjectCanvas) => void
  onCapture: (options?: { shotId?: string; includeCameraHints?: boolean }) => void
  onOpenStage?: () => void
}

const KIND_LABELS: Record<StageEntityKind, string> = {
  character: '角色',
  object: '物体',
  text: '文字',
}

/** Left inspector panel for a `stage3d` master scene card: camera, shots, entities, and one-click capture. */
export function Stage3DPanel({ canvas, onChange, onCapture, onOpenStage }: Stage3DPanelProps): React.JSX.Element {
  const scene = canvas.stage3d ?? createDefaultStageScene(canvas.width, canvas.height)
  const [selectedEntityId, setSelectedEntityId] = useState<string>(scene.entities[0]?.id ?? '')
  const [includeHints, setIncludeHints] = useState(true)
  const [shotName, setShotName] = useState('')
  const entitiesFull = scene.entities.length >= MAX_STAGE_ENTITIES
  const shotsFull = scene.shots.length >= MAX_STAGE_SHOTS

  const patchScene = (updater: (current: Stage3DScene) => Stage3DScene): void => {
    onChange((current) => updateStageCanvasScene(current, updater))
  }

  const patchCamera = (patch: Partial<StageCamera>): void => {
    patchScene((current) => ({
      ...current,
      camera: normalizeCamera({ ...current.camera, ...patch, enabled: true }),
    }))
  }

  const addEntity = (kind: StageEntityKind): void => {
    if (entitiesFull) return
    const count = scene.entities.filter((e) => e.kind === kind).length + 1
    const id = crypto.randomUUID()
    const cx = scene.width * (0.28 + ((scene.entities.length * 0.14) % 0.44))
    const w = kind === 'character' ? scene.width * 0.34 : scene.width * 0.24
    const h = kind === 'character' ? scene.height * 0.68 : scene.height * 0.26
    const y1 = kind === 'character' ? scene.height * 0.18 : scene.height * 0.48
    const created: StageEntity = {
      id,
      kind,
      label: `${KIND_LABELS[kind]} ${count}`,
      caption: kind === 'character' ? 'character standing' : kind === 'text' ? 'speech text' : 'scene prop',
      ...(kind === 'text' ? { text: '台词' } : {}),
      baseBox: [
        Math.max(0, Math.round(cx - w / 2)),
        Math.max(0, Math.round(y1)),
        Math.min(scene.width, Math.round(cx + w / 2)),
        Math.min(scene.height, Math.round(y1 + h)),
      ],
      body: { anchor: kind === 'text' ? 'screen' : 'world', z: Math.min(12, 1.2 + scene.entities.length * 0.2), thickness: 0.45, yaw: 0 },
      ...(kind === 'character' ? { mannequin: normalizeMannequin({ enabled: true, type: 'Female', preset: 'stand' }) } : {}),
      visible: true,
      locked: false,
    }
    patchScene((current) => addStageEntity(current, created))
    setSelectedEntityId(id)
  }

  const updateEntity = (id: string, updater: (entity: StageEntity) => StageEntity): void => {
    patchScene((current) => updateStageEntity(current, id, updater))
  }

  const removeEntity = (id: string): void => {
    patchScene((current) => removeStageEntity(current, id))
    if (selectedEntityId === id) {
      setSelectedEntityId(scene.entities.find((e) => e.id !== id)?.id ?? '')
    }
  }

  const saveShot = (): void => {
    if (shotsFull) return
    const name = shotName.trim() || `机位 ${scene.shots.length + 1}`
    const id = crypto.randomUUID()
    patchScene((current) => ({
      ...current,
      shots: [
        ...current.shots,
        {
          id,
          name,
          camera: structuredClone(current.camera),
          createdAt: new Date().toISOString(),
        },
      ],
    }))
    setShotName('')
  }

  const activeEntity = scene.entities.find((e) => e.id === selectedEntityId) ?? scene.entities[0] ?? null
  const body = activeEntity ? normalizeEntityBody(activeEntity, scene) : null
  const spatialDisabled = activeEntity?.locked || body?.anchor !== 'world'
  const [x, y, right, bottom] = activeEntity?.baseBox ?? [0, 0, 0, 0]
  const w = right - x,
    h = bottom - y
  const boxControls = [
    ['水平位置', x, 0, scene.width - w],
    ['垂直位置', y, 0, scene.height - h],
    ['区域宽度', w, 1, scene.width - x],
    ['区域高度', h, 1, scene.height - y],
  ] as const
  const focalMm = Math.round(cameraFocalLengthMm(scene.camera.fov))

  return (
    <div data-stage3d-panel className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3.5 py-3 studio-scroll">
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-control font-semibold text-ink">3D 导演场景</span>
          <Pill tone="accent">
            {scene.width}×{scene.height} · {focalMm}mm
          </Pill>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            tone="primary"
            size="sm"
            className="flex-1"
            data-stage3d-capture
            onClick={() => onCapture({ includeCameraHints: includeHints })}
          >
            <Camera className="size-3.5" strokeWidth={1.7} />
            切出画面
          </Button>
          {onOpenStage ? (
            <Button tone="secondary" size="sm" data-stage3d-open-modal onClick={onOpenStage}>
              <Maximize2 className="size-3.5" strokeWidth={1.7} />
              进入舞台
            </Button>
          ) : null}
        </div>
        <label className="flex cursor-pointer items-center gap-1.5 text-micro text-ink-2">
          <input
            type="checkbox"
            checked={includeHints}
            onChange={(event) => setIncludeHints(event.target.checked)}
            className="accent-accent"
          />
          切出时自动附加机位视角词（如低机位、背影等）
        </label>
      </div>

      <div className="flex flex-col gap-1.5">
        <FieldLabel htmlFor="stage3d-scene-desc">场景整体描述（切出画面时继承）</FieldLabel>
        <Textarea
          id="stage3d-scene-desc"
          maxLength={4000}
          rows={2}
          value={canvasDescription(canvas)}
          placeholder="例如：palace throne hall, dramatic shafts of sunlight"
          onChange={(event) => onChange((current) => withDescription(current, event.target.value))}
        />
      </div>

      <section className="flex flex-col gap-2 rounded-xl bg-well p-2.5">
        <span className="text-caption font-medium text-ink">机位预设与微调</span>
        <div className="flex flex-wrap gap-1">
          {CAMERA_PRESETS.slice(0, 8).map((preset) => (
            <button
              key={preset.id}
              type="button"
              data-stage3d-cam-preset={preset.id}
              onClick={() => patchCamera(preset.camera)}
              className="rounded-md bg-surface px-2 py-1 text-micro text-ink-2 transition-colors hover:bg-raised hover:text-ink"
            >
              {preset.labelZh}
            </button>
          ))}
        </div>
        <SliderField
          label="水平环绕 (Orbit)"
          value={scene.camera.orbit}
          min={CAMERA_LIMITS.orbit[0]}
          max={CAMERA_LIMITS.orbit[1]}
          step={1}
          format={(v) => `${Math.round(v)}°`}
          onChange={(orbit) => patchCamera({ orbit })}
        />
        <SliderField
          label="俯仰角 (Pitch)"
          value={scene.camera.pitch}
          min={CAMERA_LIMITS.pitch[0]}
          max={CAMERA_LIMITS.pitch[1]}
          step={1}
          format={(v) => `${Math.round(v)}°`}
          onChange={(pitch) => patchCamera({ pitch })}
        />
        <SliderField
          label="机位距离"
          value={scene.camera.distance}
          min={CAMERA_LIMITS.distance[0]}
          max={CAMERA_LIMITS.distance[1]}
          step={0.05}
          format={(v) => `${v.toFixed(2)}×`}
          onChange={(distance) => patchCamera({ distance })}
        />
        <SliderField
          label="视场角 (FOV)"
          value={scene.camera.fov}
          min={CAMERA_LIMITS.fov[0]}
          max={CAMERA_LIMITS.fov[1]}
          step={1}
          format={(v) => `${Math.round(v)}°`}
          onChange={(fov) => patchCamera({ fov })}
        />
      </section>

      <section className="flex flex-col gap-2 rounded-xl bg-well p-2.5">
        <span className="text-caption font-medium text-ink">机位书签（{scene.shots.length}）</span>
        <div className="flex items-center gap-1.5">
          <Input
            aria-label="新机位书签名称"
            value={shotName}
            maxLength={120}
            placeholder="例如：仰拍特写"
            onChange={(event) => setShotName(event.target.value)}
            className="h-7 flex-1 text-micro"
          />
          <Button size="xs" tone="secondary" data-stage3d-save-shot disabled={shotsFull} onClick={saveShot}>
            <BookmarkPlus className="size-3.5" strokeWidth={1.6} />
            保存
          </Button>
        </div>
        {scene.shots.length ? (
          <div className="flex flex-col gap-1">
            {scene.shots.map((shot) => (
              <div
                key={shot.id}
                data-stage3d-shot={shot.id}
                className="flex items-center justify-between gap-1 rounded-lg bg-surface px-2 py-1"
              >
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate text-left text-micro font-medium text-ink hover:text-accent"
                  onClick={() => patchCamera(shot.camera)}
                >
                  {shot.name}
                </button>
                <Button size="xs" tone="ghost" onClick={() => onCapture({ shotId: shot.id, includeCameraHints: includeHints })}>
                  切出
                </Button>
                <IconButton
                  label={`删除机位 ${shot.name}`}
                  className="size-6 text-ink-2 hover:text-danger"
                  onClick={() => patchScene((current) => ({ ...current, shots: current.shots.filter((item) => item.id !== shot.id) }))}
                >
                  <Trash2 className="size-3" strokeWidth={1.6} />
                </IconButton>
              </div>
            ))}
          </div>
        ) : null}
      </section>

      <section className="flex flex-col gap-2 rounded-xl bg-well p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <span className="text-caption font-medium text-ink">场景实体（{scene.entities.length}）</span>
          <div className="flex items-center gap-1">
            <Button size="xs" tone="ghost" data-stage3d-add-character disabled={entitiesFull} onClick={() => addEntity('character')}>
              <Plus className="size-3" strokeWidth={1.6} />
              角色
            </Button>
            <Button size="xs" tone="ghost" data-stage3d-add-object disabled={entitiesFull} onClick={() => addEntity('object')}>
              <Plus className="size-3" strokeWidth={1.6} />
              物体
            </Button>
            <Button size="xs" tone="ghost" data-stage3d-add-text disabled={entitiesFull} onClick={() => addEntity('text')}>
              <Plus className="size-3" />
              文字
            </Button>
          </div>
        </div>

        <div className="flex flex-col gap-1">
          {scene.entities.map((entity) => {
            const isSelected = activeEntity?.id === entity.id
            return (
              <div
                key={entity.id}
                data-stage3d-entity={entity.id}
                className={cn(
                  'flex items-center justify-between gap-1 rounded-lg px-2 py-1 text-micro transition-colors',
                  isSelected ? 'bg-accent-soft text-ink' : 'bg-surface text-ink-2 hover:text-ink',
                )}
              >
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate text-left font-medium"
                  onClick={() => setSelectedEntityId(entity.id)}
                >
                  [{KIND_LABELS[entity.kind]}] {entity.label || entity.id}
                </button>
                <IconButton
                  disabled={entity.locked}
                  label={entity.visible ? '隐藏实体' : '显示实体'}
                  className="size-6"
                  onClick={() => updateEntity(entity.id, (cur) => ({ ...cur, visible: !cur.visible }))}
                >
                  {entity.visible ? <Eye className="size-3" strokeWidth={1.6} /> : <EyeOff className="size-3" strokeWidth={1.6} />}
                </IconButton>
                <IconButton
                  disabled={entity.locked || scene.entities.some((e) => e.locked && e.attachment?.holderId === entity.id)}
                  label={`删除 ${entity.label}`}
                  className="size-6 hover:text-danger"
                  onClick={() => removeEntity(entity.id)}
                >
                  <Trash2 className="size-3" strokeWidth={1.6} />
                </IconButton>
              </div>
            )
          })}
        </div>

        {activeEntity ? (
          <div className="flex flex-col gap-2 pt-2">
            <Input
              disabled={activeEntity.locked}
              aria-label="实体名称"
              value={activeEntity.label}
              maxLength={120}
              onChange={(event) => updateEntity(activeEntity.id, (cur) => ({ ...cur, label: event.target.value }))}
              className="h-7 text-micro"
            />
            <Textarea
              disabled={activeEntity.locked}
              aria-label="实体描述（切出后作为区域描述）"
              rows={2}
              value={activeEntity.caption}
              maxLength={4000}
              onChange={(event) => updateEntity(activeEntity.id, (cur) => ({ ...cur, caption: event.target.value }))}
              placeholder="切出为普通画图卡片后，这段描述会自动写入对应的 MOSS 区域框"
            />
            {activeEntity.locked ? <Pill>已锁定</Pill> : null}
            {activeEntity.kind === 'text' ? (
              <Textarea
                aria-label="文字内容"
                disabled={activeEntity.locked}
                value={activeEntity.text ?? ''}
                rows={2}
                maxLength={4000}
                onChange={(event) => updateEntity(activeEntity.id, (cur) => ({ ...cur, text: event.target.value }))}
              />
            ) : null}
            {boxControls.map(([label, value, min, max], i) => (
              <SliderField
                key={label}
                label={label}
                min={min}
                max={Math.max(min, max)}
                step={1}
                value={value}
                format={(v) => String(Math.round(v))}
                disabled={activeEntity.locked || max <= min}
                onChange={(v) =>
                  updateEntity(activeEntity.id, (cur) => {
                    const nx = i === 0 ? v : x,
                      ny = i === 1 ? v : y
                    return { ...cur, baseBox: [nx, ny, nx + (i === 2 ? v : w), ny + (i === 3 ? v : h)] }
                  })
                }
              />
            ))}
            {activeEntity.kind === 'character' ? (
              <div className="flex flex-col gap-1">
                <FieldLabel htmlFor="stage3d-pose-select">角色姿态预设</FieldLabel>
                <Select
                  disabled={spatialDisabled}
                  id="stage3d-pose-select"
                  aria-label="角色姿态预设"
                  value={activeEntity.mannequin?.preset ?? 'stand'}
                  onValueChange={(preset) =>
                    updateEntity(activeEntity.id, (cur) => ({
                      ...cur,
                      mannequin: normalizeMannequin({ enabled: true, type: cur.mannequin?.type ?? 'Female', preset }),
                    }))
                  }
                  className="h-7 text-micro"
                >
                  {POSE_PRESETS.map((pose) => (
                    <option key={pose.id} value={pose.id}>
                      {pose.labelZh}
                    </option>
                  ))}
                </Select>
              </div>
            ) : null}
            <SliderField
              label="景深位置 (Z)"
              disabled={spatialDisabled}
              value={body?.z ?? 1.2}
              min={0.15}
              max={12}
              step={0.05}
              format={(v) => v.toFixed(2)}
              onChange={(z) => updateEntity(activeEntity.id, (cur) => ({ ...cur, body: { ...cur.body, z } }))}
            />
            <SliderField
              label="自身朝向 (Yaw)"
              disabled={spatialDisabled}
              value={body?.yaw ?? 0}
              min={-180}
              max={180}
              step={5}
              format={(v) => `${Math.round(v)}°`}
              onChange={(yaw) => updateEntity(activeEntity.id, (cur) => ({ ...cur, body: { ...cur.body, yaw } }))}
            />
          </div>
        ) : null}
      </section>
    </div>
  )
}
