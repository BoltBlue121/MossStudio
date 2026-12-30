import { describe, expect, it } from 'vitest'
import type { ProjectCanvas } from '@shared/types'
import { createRendererCapabilityHost } from '@renderer/lib/capabilities'
import { registerStudioCapabilities, type StudioCapabilityDeps } from '@renderer/pages/studio/studioCapabilities'

function makeHost() {
  const state: { canvases: ProjectCanvas[]; selectedId: string | null } = { canvases: [], selectedId: null }
  const canvasesRef = {
    get current() {
      return state.canvases
    },
    set current(next: ProjectCanvas[]) {
      state.canvases = next
    },
  }
  const selectedRef = {
    get current() {
      return state.selectedId
    },
    set current(next: string | null) {
      state.selectedId = next
    },
  }
  const host = createRendererCapabilityHost()
  const deps = {
    project: {
      projectId: 'proj-stage-test',
      canvasesRef,
      selectedRef,
      select: (id: string | null) => {
        state.selectedId = id
      },
      setCanvases: (next: ProjectCanvas[] | ((prev: ProjectCanvas[]) => ProjectCanvas[])) => {
        state.canvases = typeof next === 'function' ? next(state.canvases) : next
      },
      updateCanvas: (id: string, updater: (c: ProjectCanvas) => ProjectCanvas) => {
        state.canvases = state.canvases.map((c) => (c.id === id ? updater(c) : c))
      },
      removeCanvas: (id: string) => {
        state.canvases = state.canvases.filter((c) => c.id !== id)
        return 0
      },
      saveNow: async () => ({ id: 'proj-stage-test', updatedAt: new Date().toISOString() }),
    },
    catalog: null,
    settings: null,
    gpuInventory: null,
    remoteHost: null,
    preferredBundleId: null,
    controlAdapters: [],
    controlAdaptersLoaded: true,
    engineReadiness: { ready: true, blockers: [] },
    jobs: [],
    runPrimary: () => undefined,
  } as unknown as StudioCapabilityDeps

  const dispose = registerStudioCapabilities(() => deps, host)
  const callAction = async (name: string, args: Record<string, unknown>) => {
    const res = await host.execute({ id: `c-${Date.now()}`, name, arguments: JSON.stringify(args) }, { mode: 'auto' })
    return { ok: res.ok, parsed: JSON.parse(res.content) as Record<string, unknown> }
  }
  return { state, callAction, dispose }
}

describe('studioCapabilities stage3d handlers (CAS concurrency & idempotent capture)', () => {
  it('creates, inspects, edits camera/entities with expectedRevision CAS, saves shots, and captures idempotently', async () => {
    const { state, callAction, dispose } = makeHost()
    try {
      const created = await callAction('studio.stage3d.create', {
        title: '王座大厅',
        prompt: 'grand gothic throne room',
      })
      expect(created.ok, JSON.stringify(created.parsed)).toBe(true)
      const stageId = created.parsed.id as string
      expect(state.canvases).toHaveLength(1)
      expect(state.canvases[0]!.kind).toBe('stage3d')

      const inspected = await callAction('studio.stage3d.inspect', { canvasId: stageId })
      expect(inspected.ok).toBe(true)
      expect(inspected.parsed.revision).toBe(1)
      const heroId = (inspected.parsed.entities as Array<{ id: string }>)[0]!.id

      const camOk = await callAction('studio.stage3d.set_camera', {
        canvasId: stageId,
        expectedRevision: 1,
        orbit: 35,
        pitch: -20,
      })
      expect(camOk.ok).toBe(true)
      expect(camOk.parsed.revision).toBe(2)

      // Stale revision must be rejected with E_STAGE_CONFLICT
      const conflict = await callAction('studio.stage3d.edit_entity', {
        canvasId: stageId,
        expectedRevision: 1,
        entityId: heroId,
        yaw: 45,
      })
      expect(conflict.ok).toBe(false)
      expect(String(conflict.parsed.error)).toContain('E_STAGE_CONFLICT')

      const poseOk = await callAction('studio.stage3d.edit_entity', {
        canvasId: stageId,
        expectedRevision: 2,
        entityId: heroId,
        posePreset: 'run',
        mirrorPose: true,
        yaw: 20,
      })
      expect(poseOk.ok).toBe(true)

      const shotOk = await callAction('studio.stage3d.save_shot', {
        canvasId: stageId,
        expectedRevision: 3,
        name: '低角度追拍',
      })
      expect(shotOk.ok).toBe(true)
      const shotId = shotOk.parsed.shotId as string

      // Idempotent capture via requestId
      const cap1 = await callAction('studio.stage3d.capture', { canvasId: stageId, shotId, requestId: 'req-shot-1' })
      expect(cap1.ok).toBe(true)
      const cap2 = await callAction('studio.stage3d.capture', { canvasId: stageId, shotId, requestId: 'req-shot-1' })
      expect(cap2.ok).toBe(true)
      expect(cap2.parsed.deduplicated).toBe(true)
      expect(cap2.parsed.id).toBe(cap1.parsed.id)
      expect(state.canvases.filter((c) => c.kind === 'layout')).toHaveLength(1)
    } finally {
      dispose()
    }
  })
})
