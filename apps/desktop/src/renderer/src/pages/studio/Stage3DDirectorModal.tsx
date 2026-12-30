import * as THREE from 'three'
import { BookmarkPlus, Camera, FlipHorizontal2, ImagePlus, RotateCcw, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CAMERA_LIMITS,
  CAMERA_PRESETS,
  MAX_STAGE_SHOTS,
  POSE_PRESETS,
  cameraFocalLengthMm,
  createDefaultStageScene,
  defaultCamera,
  getCameraFrame,
  mirrorMannequinPose,
  normalizeCamera,
  normalizeMannequin,
  type Stage3DScene,
  type StageCamera,
  type StageEntity,
} from '@shared/stage3d'
import type { ProjectCanvas } from '@shared/types'
import { Button, FieldLabel, IconButton, Input, Pill, Segmented, Select, cn } from '../../components/ui'
import { SliderField } from './InputControls'
import { updateStageCanvasScene } from './stage3dNodes'
import { applyThreeCameraSpec, drawStage2DOverlay, populateThreeStageGroup, type StageRenderChannel } from './stage3dRenderer'

export interface Stage3DDirectorModalProps {
  canvas: ProjectCanvas
  onChange: (update: (canvas: ProjectCanvas) => ProjectCanvas) => void
  onCaptureLayout: (options?: { shotId?: string; includeCameraHints?: boolean }) => void
  onCaptureWithReference: (channel: StageRenderChannel, options?: { shotId?: string; includeCameraHints?: boolean }) => Promise<void>
  onClose: () => void
}

/**
 * Full-screen expandable Three.js director stage mounted OUTSIDE the infinite board's
 * zoom/pan container, giving isolated orbit/pan/dolly controls, real-time MOSS bbox overlay,
 * and pixel-aligned multi-channel capture (`clay` / `depth` / `pose` / `annotated`).
 */
export function Stage3DDirectorModal({
  canvas,
  onChange,
  onCaptureLayout,
  onCaptureWithReference,
  onClose,
}: Stage3DDirectorModalProps): React.JSX.Element {
  const committedScene = useMemo(
    () => canvas.stage3d ?? createDefaultStageScene(canvas.width, canvas.height),
    [canvas.stage3d, canvas.width, canvas.height],
  )
  const [draftCamera, setDraftCamera] = useState<StageCamera | null>(null)
  const [channel, setChannel] = useState<StageRenderChannel>('clay')
  const [showMossOverlay, setShowMossOverlay] = useState(true)
  const [selectedEntityId, setSelectedEntityId] = useState<string>(committedScene.entities[0]?.id ?? '')
  const [shotName, setShotName] = useState('')
  const [exporting, setExporting] = useState(false)
  const [webglReady, setWebglReady] = useState(true)

  const liveScene: Stage3DScene = useMemo(
    () => (draftCamera ? { ...committedScene, camera: draftCamera } : committedScene),
    [committedScene, draftCamera],
  )
  const liveSceneRef = useRef(liveScene)
  liveSceneRef.current = liveScene

  const stageWrapRef = useRef<HTMLDivElement>(null)
  const glCanvasRef = useRef<HTMLCanvasElement>(null)
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null)
  const threeRef = useRef<{
    renderer: THREE.WebGLRenderer
    scene: THREE.Scene
    camera: THREE.PerspectiveCamera
    group: THREE.Group
  } | null>(null)
  const dragRef = useRef<{
    mode: 'orbit' | 'pan'
    startX: number
    startY: number
    startCam: StageCamera
    latestCam: StageCamera
  } | null>(null)

  const commitScene = (updater: (current: Stage3DScene) => Stage3DScene): void => {
    onChange((current) => updateStageCanvasScene(current, updater))
  }

  const commitCamera = (next: StageCamera): void => {
    const normalized = normalizeCamera({ ...next, enabled: true })
    commitScene((cur) => ({ ...cur, camera: normalized }))
  }

  // Esc closes the director overlay cleanly back to the board.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onClose])

  // Initialize Three.js renderer once while modal is mounted (gracefully degrades if WebGL unavailable).
  useEffect(() => {
    const glCanvas = glCanvasRef.current
    if (!glCanvas) return
    let disposed = false
    try {
      const renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true, preserveDrawingBuffer: true, alpha: false })
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
      const threeScene = new THREE.Scene()
      threeScene.add(new THREE.AmbientLight(0xffffff, 0.72))
      const key = new THREE.DirectionalLight(0xfff7ed, 0.95)
      key.position.set(1200, 1800, 1400)
      threeScene.add(key)
      const rim = new THREE.DirectionalLight(0x93c5fd, 0.45)
      rim.position.set(-1400, 800, -1000)
      threeScene.add(rim)
      const group = new THREE.Group()
      threeScene.add(group)
      const camera = new THREE.PerspectiveCamera(50, 1, 1, 50000)
      threeRef.current = { renderer, scene: threeScene, camera, group }
      setWebglReady(true)
    } catch {
      threeRef.current = null
      setWebglReady(false)
    }
    return () => {
      if (disposed) return
      disposed = true
      if (threeRef.current) {
        populateThreeStageGroup(threeRef.current.group, { ...liveSceneRef.current, entities: [] }, 'clay')
        threeRef.current.renderer.dispose()
        threeRef.current = null
      }
    }
  }, [])

  // Render live Three.js viewport + aligned MOSS / OpenPose 2D overlay on any scene/camera/channel change.
  useEffect(() => {
    const wrap = stageWrapRef.current
    const overlay = overlayCanvasRef.current
    if (!wrap || !overlay) return

    const renderFrame = (): void => {
      const rect = wrap.getBoundingClientRect()
      const maxW = Math.max(240, rect.width - 32)
      const maxH = Math.max(240, rect.height - 32)
      const aspect = liveScene.width / liveScene.height
      let viewW = maxW
      let viewH = viewW / aspect
      if (viewH > maxH) {
        viewH = maxH
        viewW = viewH * aspect
      }
      const pw = Math.max(64, Math.round(viewW))
      const ph = Math.max(64, Math.round(viewH))

      const glCanvas = glCanvasRef.current
      if (glCanvas) {
        glCanvas.style.width = `${pw}px`
        glCanvas.style.height = `${ph}px`
      }
      overlay.width = pw
      overlay.height = ph
      overlay.style.width = `${pw}px`
      overlay.style.height = `${ph}px`

      const ctx2d = overlay.getContext('2d')
      if (!ctx2d) return
      ctx2d.clearRect(0, 0, pw, ph)

      const three = threeRef.current
      if (three && channel !== 'pose') {
        three.renderer.setSize(pw, ph, false)
        three.renderer.setClearColor(channel === 'depth' ? 0x050505 : 0x161b26, 1)
        populateThreeStageGroup(three.group, liveScene, channel, selectedEntityId)
        const frame = getCameraFrame(liveScene, undefined, { width: pw, height: ph })
        applyThreeCameraSpec(three.camera, frame.three)
        three.renderer.render(three.scene, three.camera)
      } else if (channel === 'pose') {
        drawStage2DOverlay(ctx2d, liveScene, pw, ph, 'pose')
      } else {
        drawStage2DOverlay(ctx2d, liveScene, pw, ph, channel === 'depth' ? 'depth-fallback' : 'clay-fallback')
      }

      if (showMossOverlay && channel !== 'pose') {
        drawStage2DOverlay(ctx2d, liveScene, pw, ph, channel === 'annotated' ? 'annotated' : 'moss-boxes')
      }
    }

    renderFrame()
    const observer = new ResizeObserver(renderFrame)
    observer.observe(wrap)
    return () => observer.disconnect()
  }, [liveScene, channel, showMossOverlay, selectedEntityId, webglReady])

  const activeEntity = liveScene.entities.find((e) => e.id === selectedEntityId) ?? liveScene.entities[0] ?? null
  const focalMm = Math.round(cameraFocalLengthMm(liveScene.camera.fov))

  const updateEntity = (id: string, updater: (entity: StageEntity) => StageEntity): void => {
    commitScene((cur) => ({
      ...cur,
      entities: cur.entities.map((entity) => (entity.id === id ? updater(entity) : entity)),
    }))
  }

  const shotsFull = committedScene.shots.length >= MAX_STAGE_SHOTS
  const saveShot = (): void => {
    if (shotsFull) return
    const name = shotName.trim() || `机位 ${committedScene.shots.length + 1}`
    commitScene((cur) => ({
      ...cur,
      shots: [
        ...cur.shots,
        {
          id: crypto.randomUUID(),
          name,
          camera: structuredClone(liveScene.camera),
          createdAt: new Date().toISOString(),
        },
      ],
    }))
    setShotName('')
  }

  const handleCaptureWithRef = async (): Promise<void> => {
    if (exporting) return
    setExporting(true)
    try {
      const exportChannel: StageRenderChannel = channel === 'annotated' ? 'clay' : channel
      await onCaptureWithReference(exportChannel, { includeCameraHints: true })
    } finally {
      setExporting(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`3D 导演舞台：${canvas.title}`}
      data-stage3d-modal
      className="fixed inset-0 z-50 flex flex-col bg-bg/95 backdrop-blur-sm"
      onWheel={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      {/* Top director toolbar */}
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-line bg-surface px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <span className="text-control font-semibold text-ink">{canvas.title} · 3D 导演舞台</span>
          <Pill tone="accent">
            {liveScene.width}×{liveScene.height} · {focalMm}mm · {Math.round(liveScene.camera.orbit)}°/{Math.round(liveScene.camera.pitch)}°
          </Pill>
          {!webglReady ? <Pill tone="warn">2D 数学预览模式</Pill> : null}
        </div>

        <div className="flex items-center gap-2">
          <Segmented<StageRenderChannel>
            label="渲染视图通道"
            value={channel}
            onChange={setChannel}
            options={[
              { value: 'clay', label: '白模 Clay' },
              { value: 'depth', label: '深度 Depth' },
              { value: 'pose', label: '骨架 Pose' },
              { value: 'annotated', label: '审图 Annotated' },
            ]}
          />

          <label className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-well px-2.5 py-1 text-caption text-ink">
            <input
              type="checkbox"
              checked={showMossOverlay}
              onChange={(event) => setShowMossOverlay(event.target.checked)}
              className="accent-accent"
            />
            MOSS 对齐框
          </label>

          <Button
            size="sm"
            tone="ghost"
            onClick={() => {
              setDraftCamera(null)
              commitCamera(defaultCamera())
            }}
          >
            <RotateCcw className="size-3.5" strokeWidth={1.6} />
            复位
          </Button>

          <Button size="sm" tone="secondary" data-stage3d-modal-capture onClick={() => onCaptureLayout({ includeCameraHints: true })}>
            <Camera className="size-3.5" strokeWidth={1.7} />
            切出画面
          </Button>

          <Button size="sm" tone="primary" disabled={exporting} data-stage3d-modal-capture-ref onClick={() => void handleCaptureWithRef()}>
            <ImagePlus className="size-3.5" strokeWidth={1.7} />
            {exporting ? '渲染导出中…' : '切出画面 + 参考图'}
          </Button>

          <IconButton label="关闭 3D 导演舞台" data-stage3d-modal-close onClick={onClose}>
            <X className="size-4" strokeWidth={1.7} />
          </IconButton>
        </div>
      </header>

      {/* Main workspace: interactive Three.js viewport + compact right inspector */}
      <div className="flex min-h-0 flex-1">
        <div
          ref={stageWrapRef}
          data-stage3d-viewport
          className="relative flex min-h-0 flex-1 cursor-grab items-center justify-center overflow-hidden bg-[#0e121a] active:cursor-grabbing"
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId)
            const mode = event.button === 2 || event.shiftKey ? 'pan' : 'orbit'
            const baseCam = liveSceneRef.current.camera
            dragRef.current = {
              mode,
              startX: event.clientX,
              startY: event.clientY,
              startCam: baseCam,
              latestCam: baseCam,
            }
          }}
          onPointerMove={(event) => {
            const drag = dragRef.current
            if (!drag) return
            const dx = event.clientX - drag.startX
            const dy = event.clientY - drag.startY
            const next =
              drag.mode === 'orbit'
                ? normalizeCamera({
                    ...drag.startCam,
                    enabled: true,
                    orbit: drag.startCam.orbit + dx * 0.45,
                    pitch: drag.startCam.pitch + dy * 0.35,
                  })
                : normalizeCamera({
                    ...drag.startCam,
                    enabled: true,
                    pan_x: drag.startCam.pan_x - dx * 0.0025,
                    pan_y: drag.startCam.pan_y - dy * 0.0025,
                  })
            drag.latestCam = next
            setDraftCamera(next)
          }}
          onPointerUp={(event) => {
            const drag = dragRef.current
            if (!drag) return
            dragRef.current = null
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              event.currentTarget.releasePointerCapture(event.pointerId)
            }
            setDraftCamera(null)
            commitCamera(drag.latestCam)
          }}
          onWheel={(event) => {
            event.preventDefault()
            event.stopPropagation()
            const delta = Math.sign(event.deltaY) * 0.08
            commitCamera(
              normalizeCamera({
                ...liveSceneRef.current.camera,
                enabled: true,
                distance: liveSceneRef.current.camera.distance + delta,
              }),
            )
          }}
        >
          <div className="relative overflow-hidden rounded-lg border border-white/10 shadow-2xl">
            <canvas ref={glCanvasRef} className={cn('block', (!webglReady || channel === 'pose') && 'hidden')} />
            <canvas
              ref={overlayCanvasRef}
              className={cn('block', webglReady && channel !== 'pose' ? 'pointer-events-none absolute inset-0' : 'relative')}
            />
          </div>

          <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-black/65 px-3 py-1 text-micro text-white/80 backdrop-blur-xs">
            左键拖拽：环绕 / 俯仰 · 右键或 Shift+拖拽：平移 · 滚轮：推拉距离 · Esc：返回画板
          </div>
        </div>

        {/* Right director sidebar */}
        <aside className="flex w-[300px] shrink-0 flex-col gap-3 overflow-y-auto border-l border-line bg-surface p-3 studio-scroll">
          <section className="flex flex-col gap-2 rounded-xl bg-well p-2.5">
            <span className="text-caption font-medium text-ink">13 种导演机位预设</span>
            <div className="flex flex-wrap gap-1">
              {CAMERA_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => commitCamera(preset.camera)}
                  className="rounded-md bg-surface px-2 py-1 text-micro text-ink-2 transition-colors hover:bg-raised hover:text-ink"
                >
                  {preset.labelZh}
                </button>
              ))}
            </div>
            <SliderField
              label="水平环绕 (Orbit)"
              value={liveScene.camera.orbit}
              min={CAMERA_LIMITS.orbit[0]}
              max={CAMERA_LIMITS.orbit[1]}
              step={1}
              format={(v) => `${Math.round(v)}°`}
              onChange={(orbit) => commitCamera({ ...liveScene.camera, orbit })}
            />
            <SliderField
              label="俯仰角 (Pitch)"
              value={liveScene.camera.pitch}
              min={CAMERA_LIMITS.pitch[0]}
              max={CAMERA_LIMITS.pitch[1]}
              step={1}
              format={(v) => `${Math.round(v)}°`}
              onChange={(pitch) => commitCamera({ ...liveScene.camera, pitch })}
            />
            <SliderField
              label="滚转 (Roll)"
              value={liveScene.camera.roll}
              min={CAMERA_LIMITS.roll[0]}
              max={CAMERA_LIMITS.roll[1]}
              step={1}
              format={(v) => `${Math.round(v)}°`}
              onChange={(roll) => commitCamera({ ...liveScene.camera, roll })}
            />
            <SliderField
              label="视场角 (FOV)"
              value={liveScene.camera.fov}
              min={CAMERA_LIMITS.fov[0]}
              max={CAMERA_LIMITS.fov[1]}
              step={1}
              format={(v) => `${Math.round(v)}°`}
              onChange={(fov) => commitCamera({ ...liveScene.camera, fov })}
            />
          </section>

          <section className="flex flex-col gap-2 rounded-xl bg-well p-2.5">
            <span className="text-caption font-medium text-ink">机位书签</span>
            <div className="flex items-center gap-1.5">
              <Input
                aria-label="书签名称"
                value={shotName}
                maxLength={120}
                placeholder="保存当前机位…"
                onChange={(event) => setShotName(event.target.value)}
                className="h-7 flex-1 text-micro"
              />
              <Button size="xs" tone="secondary" disabled={shotsFull} onClick={saveShot}>
                <BookmarkPlus className="size-3.5" strokeWidth={1.6} />
                存机位
              </Button>
            </div>
            {committedScene.shots.length ? (
              <div className="flex flex-col gap-1">
                {committedScene.shots.map((shot) => (
                  <button
                    key={shot.id}
                    type="button"
                    onClick={() => commitCamera(shot.camera)}
                    className="truncate rounded-md bg-surface px-2 py-1 text-left text-micro text-ink hover:bg-raised"
                  >
                    {shot.name}
                  </button>
                ))}
              </div>
            ) : null}
          </section>

          {activeEntity ? (
            <section className="flex flex-col gap-2 rounded-xl bg-well p-2.5">
              <div className="flex items-center justify-between gap-1">
                <span className="text-caption font-medium text-ink">实体精调</span>
                <Select
                  aria-label="选择舞台实体"
                  value={activeEntity.id}
                  onValueChange={setSelectedEntityId}
                  className="h-7 max-w-[160px] text-micro"
                >
                  {liveScene.entities.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label || item.id}
                    </option>
                  ))}
                </Select>
              </div>
              {activeEntity.kind === 'character' ? (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between">
                    <FieldLabel htmlFor="modal-pose-select">姿态预设</FieldLabel>
                    <Button
                      size="xs"
                      tone="ghost"
                      onClick={() =>
                        updateEntity(activeEntity.id, (cur) => ({
                          ...cur,
                          mannequin: mirrorMannequinPose(normalizeMannequin(cur.mannequin)),
                        }))
                      }
                    >
                      <FlipHorizontal2 className="size-3" strokeWidth={1.6} />
                      左右镜像
                    </Button>
                  </div>
                  <Select
                    id="modal-pose-select"
                    aria-label="导演台姿态预设"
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
                label="景深 (Z)"
                value={activeEntity.body?.z ?? 1.2}
                min={0.4}
                max={6}
                step={0.1}
                format={(v) => v.toFixed(1)}
                onChange={(z) => updateEntity(activeEntity.id, (cur) => ({ ...cur, body: { ...cur.body, anchor: 'world', z } }))}
              />
              <SliderField
                label="自身朝向 (Yaw)"
                value={activeEntity.body?.yaw ?? 0}
                min={-180}
                max={180}
                step={5}
                format={(v) => `${Math.round(v)}°`}
                onChange={(yaw) => updateEntity(activeEntity.id, (cur) => ({ ...cur, body: { ...cur.body, anchor: 'world', yaw } }))}
              />
            </section>
          ) : null}
        </aside>
      </div>
    </div>
  )
}
