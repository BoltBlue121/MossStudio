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
    problems: (id?: string) => (id ? [id] : []),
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
  it('respects locks and screen-space text boxes through the capability host', async () => {
    const { state, callAction, dispose } = makeHost()
    try {
      await callAction('studio.stage3d.create', {})
      const scene = state.canvases[0]!.stage3d!
      const hero = scene.entities[0]!
      hero.locked = true
      const action = 'studio.stage3d.edit_entity'
      expect((await callAction(action, { entityId: hero.id, visible: false })).parsed.error).toContain('锁定')
      expect(state.canvases[0]!.stage3d!.revision).toBe(1)
      const box = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }
      const result = await callAction(action, { createKind: 'text', box, text: '台词' })
      expect(result.ok).toBe(true)
      const entityId = result.parsed.entityId
      expect((await callAction(action, { entityId, text: '新台词', box: { ...box, x: 0.2 } })).ok).toBe(true)
      expect(state.canvases[0]!.stage3d!.entities[1]).toMatchObject({
        text: '新台词',
        body: { anchor: 'screen' },
        baseBox: [205, 307, 512, 922],
      })
    } finally {
      dispose()
    }
  })

  it('refuses capacity overflows without writing a new revision', async () => {
    const { state, callAction, dispose } = makeHost()
    try {
      await callAction('studio.stage3d.create', {})
      const scene = state.canvases[0]!.stage3d!
      scene.entities = Array.from({ length: 200 }, (_, i) => ({ ...scene.entities[0]!, id: String(i) }))
      scene.shots = Array.from({ length: 64 }, (_, i) => ({ id: String(i), camera: scene.camera, name: 'view', createdAt: 'today' }))
      const before = structuredClone(state.canvases)
      expect((await callAction('studio.stage3d.edit_entity', { createKind: 'object' })).parsed.error).toContain('200')
      expect((await callAction('studio.stage3d.save_shot', { name: 'extra' })).parsed.error).toContain('64')
      expect(state.canvases).toEqual(before)
    } finally {
      dispose()
    }
  })

  it('lints the wired description without persisting it, including post-fix checks', async () => {
    const { state, callAction, dispose } = makeHost()
    try {
      await callAction('studio.cards.create', { title: 'local' })
      const local = state.canvases[0]!
      local.prompt = local.summary.caption = ''
      local.width = 1025
      state.canvases.push({ ...local, id: 'style', kind: 'style', prompt: 'watercolor' })
      local.inputs = { styles: { links: [{ canvasId: 'style' }] } }
      const args = { canvasId: local.id }
      const lint = await callAction('studio.board.lint', args)
      expect(lint.parsed.errorCount).toBe(1)
      const fixed = await callAction('studio.board.apply_fix', { ...args, fixAll: true })
      expect(fixed.parsed.report).toMatchObject({ ok: true })
      expect(fixed.parsed.problems).toEqual([local.id])
      expect(state.canvases[0]).toMatchObject({ prompt: '', summary: { caption: '' }, width: 1024 })
    } finally {
      dispose()
    }
  })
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

  it('lints a layout canvas and applies safe fixes while strictly preserving locked regions', async () => {
    const { state, callAction, dispose } = makeHost()
    try {
      const created = await callAction('studio.cards.create', {
        title: '构图体检测试卡',
        prompt: 'a crisp two-panel manga layout',
        width: 1024,
        height: 1536,
      })
      expect(created.ok).toBe(true)
      const layoutId = created.parsed.id as string

      state.canvases = state.canvases.map((c) =>
        c.id === layoutId
          ? {
              ...c,
              layers: [
                {
                  id: 'locked-text',
                  kind: 'text',
                  caption: 'locked bubble',
                  text: '倒计时 9 秒',
                  bbox: [60, 80, 220, 320],
                  visible: true,
                  locked: true,
                  opacity: 1,
                },
                {
                  id: 'free-text',
                  kind: 'text',
                  caption: 'free bubble',
                  text: '第 15 章的决战现在正式打响，绝不退缩！',
                  bbox: [700, 80, 850, 360],
                  visible: true,
                  locked: false,
                  opacity: 1,
                },
              ],
            }
          : c,
      )

      const linted = await callAction('studio.board.lint', { canvasId: layoutId })
      expect(linted.ok).toBe(true)
      expect((linted.parsed.issues as Array<{ code: string }>).map((i) => i.code)).toEqual(
        expect.arrayContaining(['ARABIC_DIGITS_IN_BUBBLE', 'LONG_BUBBLE_TOO_NARROW']),
      )

      const snapshot = structuredClone(state.canvases)
      for (const args of [{}, { fixAll: false }, { fixId: 'issue', fixAll: true }]) {
        expect((await callAction('studio.board.apply_fix', { canvasId: layoutId, ...args })).ok).toBe(false)
        expect(state.canvases).toEqual(snapshot)
      }
      const fixed = await callAction('studio.board.apply_fix', { canvasId: layoutId, fixAll: true })
      expect(fixed.ok).toBe(true)
      expect(fixed.parsed.changed).toBe(true)
      expect(fixed.parsed.skippedLockedLayerIds).toContain('locked-text')

      const updated = state.canvases.find((c) => c.id === layoutId)!
      expect(updated.layers.find((l) => l.id === 'locked-text')!.text).toBe('倒计时 9 秒')
      expect(updated.layers.find((l) => l.id === 'free-text')!.text).toBe('第 15 章的决战现在正式打响，绝不退缩！')
      const issue = (linted.parsed.issues as Array<{ id: string; layerId: string; code: string }>).find(
        (i) => i.layerId === 'free-text' && i.code === 'ARABIC_DIGITS_IN_BUBBLE',
      )!
      expect((await callAction('studio.board.apply_fix', { canvasId: layoutId, fixId: issue.id })).parsed.changed).toBe(true)
      expect(state.canvases.find((c) => c.id === layoutId)!.layers[1]!.text).toBe('第十五章的决战现在正式打响，绝不退缩！')
      const freeBox = updated.layers.find((l) => l.id === 'free-text')!.bbox
      expect(freeBox[2] - freeBox[0]).toBeGreaterThanOrEqual(220)
    } finally {
      dispose()
    }
  })
})
