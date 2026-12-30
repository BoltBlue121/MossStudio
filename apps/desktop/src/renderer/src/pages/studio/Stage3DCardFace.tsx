import { useMemo } from 'react'
import { CUBE_EDGES, cameraFocalLengthMm, createDefaultStageScene, projectStage3D, type Stage3DScene } from '@shared/stage3d'

const ENTITY_PALETTE: Record<'character' | 'object' | 'text', string> = {
  character: '#8b6ff0',
  object: '#38bdf8',
  text: '#f59e0b',
}

/**
 * Lightweight live vector viewfinder rendered directly on a `stage3d` card face.
 * Consumes the exact same `projectStage3D()` math used by the Three.js director
 * stage and `captureStageToLayout()`, keeping zero pointer/wheel conflict with the board.
 */
export function Stage3DCardFace({ scene }: { scene?: Stage3DScene }): React.JSX.Element {
  const safeScene = useMemo(() => scene ?? createDefaultStageScene(1024, 1536), [scene])
  const projection = useMemo(() => projectStage3D(safeScene), [safeScene])
  const entityMap = useMemo(() => new Map(safeScene.entities.map((e) => [e.id, e])), [safeScene.entities])
  const focalMm = Math.round(cameraFocalLengthMm(safeScene.camera.fov))

  return (
    <div
      data-stage3d-face
      className="pointer-events-none absolute inset-0 select-none overflow-hidden bg-gradient-to-b from-[#151821] via-[#1a1f2d] to-[#111520]"
    >
      <svg
        viewBox={`0 0 ${safeScene.width} ${safeScene.height}`}
        preserveAspectRatio="xMidYMid meet"
        className="size-full"
        aria-hidden="true"
      >
        <g stroke="rgba(255,255,255,0.06)" strokeWidth={Math.max(1, safeScene.width * 0.0015)}>
          <line x1={safeScene.width / 3} y1={0} x2={safeScene.width / 3} y2={safeScene.height} />
          <line x1={(safeScene.width * 2) / 3} y1={0} x2={(safeScene.width * 2) / 3} y2={safeScene.height} />
          <line x1={0} y1={safeScene.height / 3} x2={safeScene.width} y2={safeScene.height / 3} />
          <line x1={0} y1={(safeScene.height * 2) / 3} x2={safeScene.width} y2={(safeScene.height * 2) / 3} />
        </g>

        {projection.horizon ? (
          <line
            x1={projection.horizon.a.x}
            y1={projection.horizon.a.y}
            x2={projection.horizon.b.x}
            y2={projection.horizon.b.y}
            stroke="rgba(148,163,184,0.35)"
            strokeDasharray="10 8"
            strokeWidth={Math.max(1.5, safeScene.width * 0.002)}
          />
        ) : null}

        {projection.order.map((id) => {
          const item = projection.entities[id]
          const entity = entityMap.get(id)
          if (!item || !entity || !item.visible) return null
          const color = entity.color || ENTITY_PALETTE[entity.kind]
          const [x1, y1, x2, y2] = item.bbox
          const bw = Math.max(1, x2 - x1)
          const bh = Math.max(1, y2 - y1)
          const strokeW = Math.max(2, safeScene.width * 0.003)

          return (
            <g key={id}>
              <rect
                x={x1}
                y={y1}
                width={bw}
                height={bh}
                fill={`${color}1c`}
                stroke={color}
                strokeWidth={strokeW}
                strokeDasharray={item.partial ? '10 6' : undefined}
                rx={Math.max(4, safeScene.width * 0.006)}
              />

              {item.corners ? (
                <g stroke={`${color}88`} strokeWidth={Math.max(1.5, strokeW * 0.6)}>
                  {CUBE_EDGES.map(([a, b], edgeIndex) => {
                    const pa = item.corners?.[a]
                    const pb = item.corners?.[b]
                    if (!pa || !pb) return null
                    return <line key={edgeIndex} x1={pa.x} y1={pa.y} x2={pb.x} y2={pb.y} />
                  })}
                </g>
              ) : null}

              {item.skeleton ? (
                <g>
                  {item.skeleton.openPose18.limbs.map(([a, b], limbIndex) => {
                    const pa = item.skeleton!.openPose18.keypoints[a]
                    const pb = item.skeleton!.openPose18.keypoints[b]
                    if (!pa || !pb) return null
                    return (
                      <line
                        key={limbIndex}
                        x1={pa.x}
                        y1={pa.y}
                        x2={pb.x}
                        y2={pb.y}
                        stroke="#e2e8f0"
                        strokeWidth={Math.max(3, safeScene.width * 0.0055)}
                        strokeLinecap="round"
                      />
                    )
                  })}
                  {item.skeleton.head ? (
                    <ellipse
                      cx={item.skeleton.head.center.x}
                      cy={item.skeleton.head.center.y}
                      rx={Math.max(6, item.skeleton.head.rx)}
                      ry={Math.max(6, item.skeleton.head.ry)}
                      fill="rgba(226,232,240,0.18)"
                      stroke="#f8fafc"
                      strokeWidth={Math.max(2, strokeW * 0.8)}
                    />
                  ) : null}
                  {item.skeleton.openPose18.keypoints.map((kp, kpIdx) =>
                    kp ? <circle key={kpIdx} cx={kp.x} cy={kp.y} r={Math.max(3.5, safeScene.width * 0.005)} fill={color} /> : null,
                  )}
                </g>
              ) : null}

              <g transform={`translate(${x1 + 6}, ${Math.max(24, y1 + 22)})`}>
                <text
                  fill="#f8fafc"
                  fontSize={Math.max(18, Math.round(safeScene.width * 0.022))}
                  fontWeight={600}
                  style={{ paintOrder: 'stroke', stroke: '#0f172a', strokeWidth: Math.max(4, safeScene.width * 0.006) }}
                >
                  {entity.label || entity.roleTag || entity.id}
                </text>
              </g>
            </g>
          )
        })}
      </svg>

      <div className="absolute left-2 top-2 flex flex-wrap items-center gap-1">
        <span className="tabular rounded-md bg-black/65 px-1.5 py-0.5 text-[10px] font-medium text-white/90 backdrop-blur-xs">
          3D · {focalMm}mm · {Math.round(safeScene.camera.orbit)}°/{Math.round(safeScene.camera.pitch)}°
        </span>
        <span className="tabular rounded-md bg-black/55 px-1.5 py-0.5 text-[10px] text-white/75 backdrop-blur-xs">
          {safeScene.entities.filter((e) => e.visible).length} 实体
          {safeScene.shots.length ? ` · ${safeScene.shots.length} 机位` : ''}
        </span>
      </div>
    </div>
  )
}
