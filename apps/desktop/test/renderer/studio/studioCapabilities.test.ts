import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { ALL_CAPABILITY_PACKS, createCapabilityRegistry, type BuiltinCapabilityPack } from '@shared/capabilities'
import type { RemoteWorkerModelInventory } from '@shared/remoteWorker'
import type { Catalog, ManagedHost, ProjectCanvas, Settings } from '@shared/types'
import { runExternalToolCall, legacyToolName, registerStudioTools, type StudioToolApi } from '@renderer/lib/agentTools'
import { createRendererCapabilityHost } from '@renderer/lib/capabilities'
import { LOCAL_HOST_ID, registerStudioCapabilities, type StudioCapabilityDeps } from '@renderer/pages/studio/studioCapabilities'
import { createStyleCanvas } from '@renderer/pages/studio/nodes'
import { copyAsLayout } from '@renderer/pages/studio/canvases'
import { nextFreeSpot, overlaps, resultSpot, cardRect } from '@renderer/pages/studio/boardLayout'
import { spotBeside } from '@renderer/pages/studio/runs'
import { catalogWithRemoteInventory, deriveReadiness, isBundleInRemoteInventory, resolveBundle } from '@renderer/pages/studio/readiness'
import { workerAdapterEntries, type WorkerModelPick } from '@renderer/pages/studio/remoteWorkerLoras'
import { externalFocusMessage, externalFocusOf } from '@renderer/pages/studio/useStudioProject'
import { catalogFixture, SFT_BUNDLE_IDS } from '@test/mocks/backend'
import { canvas } from './fixtures'

afterEach(() => registerStudioTools(null))

function deps(
  canvases: ProjectCanvas[],
  selected: string | null,
): StudioCapabilityDeps & { state: { canvases: ProjectCanvas[]; selected: string | null } } {
  const state = { canvases, selected }
  const project = {
    projectId: 'p1',
    projectName: '海报',
    canvasesRef: {
      get current() {
        return state.canvases
      },
    },
    selectedRef: {
      get current() {
        return state.selected
      },
    },
    setCanvases: (next: ProjectCanvas[] | ((previous: ProjectCanvas[]) => ProjectCanvas[])) => {
      state.canvases = typeof next === 'function' ? next(state.canvases) : next
    },
    updateCanvas: (id: string, patch: Partial<ProjectCanvas> | ((item: ProjectCanvas) => ProjectCanvas)) => {
      state.canvases = state.canvases.map((item) =>
        item.id === id ? (typeof patch === 'function' ? patch(item) : { ...item, ...patch }) : item,
      )
    },
    select: (id: string | null) => {
      state.selected = id
    },
    removeCanvas: (id: string) => {
      state.canvases = state.canvases.filter((item) => item.id !== id)
      return 0
    },
  }
  return {
    state,
    project,
    cancelJob: vi.fn(async () => undefined),
    catalog: null,
    preferredBundleId: null,
    engineReadiness: null,
    settings: null,
    update: null,
    remoteHost: null,
    boardFeatures: null,
    controlAdapters: [],
    controlAdaptersLoaded: true,
    gpuInventory: null,
    jobs: [],
    problems: () => [],
  }
}

const call = (name: string, args: Record<string, unknown> = {}, extra: { turnId?: string; mode?: 'auto' | 'advanced' } = {}) => ({
  callId: `c-${name}`,
  name,
  arguments: JSON.stringify(args),
  ...extra,
})

describe('Studio capabilities for external Agents', () => {
  it('runs a capability that has no built-in tool, with its own checks, and unregisters on dispose', async () => {
    const host = createRendererCapabilityHost()
    const live = deps([canvas({ id: 'a', title: '画面 1' })], 'a')
    const dispose = registerStudioCapabilities(() => live, host)
    expect(host.hasHandler('studio.cards.create')).toBe(true)
    expect(host.hasHandler('studio.board.diagnose')).toBe(true)
    // Built-in tools keep their own path.
    expect(host.hasHandler('studio.sampling.set')).toBe(false)

    const created = await host.execute({
      id: '1',
      name: 'studio.cards.create',
      arguments: JSON.stringify({ title: '港口', prompt: '灯塔' }),
    })
    expect(created.ok).toBe(true)
    const body = JSON.parse(created.content) as { id: string; summary: string; problems: string[] }
    expect(live.state.canvases.at(-1)).toMatchObject({ id: body.id, title: '港口' })
    expect(live.state.selected).toBe(body.id)
    expect(body.problems).toEqual([])

    const wrong = await host.execute({ id: '2', name: 'studio.cards.duplicate', arguments: JSON.stringify({ canvasId: 'nope' }) })
    expect(JSON.parse(wrong.content)).toEqual({ error: '没有这个画面：nope' })

    const advanced = await host.execute({ id: '3', name: 'studio.cards.tidy', arguments: '{}' }, { mode: 'advanced' })
    expect(JSON.parse(advanced.content)).toHaveProperty('proposed.tool', 'studio.cards.tidy')

    dispose()
    expect(host.hasHandler('studio.cards.create')).toBe(false)
    expect(JSON.parse((await host.execute({ id: '4', name: 'studio.cards.create', arguments: '{}' })).content).error).toContain(
      'Studio 尚未就绪',
    )
  })

  it('sends a capability that supersedes a built-in tool down the built-in path', () => {
    expect(legacyToolName('studio_set_sampler')).toBe('studio_set_sampler')
    expect(legacyToolName('studio.sampling.set')).toBe('studio_set_sampler')
    expect(legacyToolName('studio.cards.create')).toBeNull()
  })

  it('groups and follows every external Agent call, also one that names a built-in tool', async () => {
    const setSampler = vi.fn(() => ({ steps: 20 }))
    const follow = vi.fn(<T>(_call: string, run: () => Promise<T>) => run())
    registerStudioTools({
      state: () => ({ hasSelection: true, editable: true }),
      setSampler,
      problems: () => [],
      followExternal: follow,
    } as unknown as StudioToolApi)
    const host = createRendererCapabilityHost()

    const external = await runExternalToolCall({ ...call('studio.sampling.set', { steps: 37 }), external: true }, host)
    expect(external.ok).toBe(true)
    expect(setSampler).toHaveBeenCalledWith({ steps: 37 })
    expect(follow).toHaveBeenCalledTimes(1)
    expect(follow.mock.calls[0]![0]).toBe('c-studio.sampling.set')
  })
})

describe('externalFocusOf', () => {
  const a = canvas({ id: 'a', title: '画面 1', prompt: '海' })
  const b = canvas({ id: 'b', title: '画面 2' })

  it('follows a card an external Agent added', () => {
    const focus = externalFocusOf({ canvases: [a], selectedId: 'a' }, { canvases: [a, b], selectedId: 'a' })
    expect(focus).toEqual({ canvasId: 'b', title: '画面 2', change: 'added' })
    expect(externalFocusMessage(focus!)).toBe('外部 Agent 新建了「画面 2」')
  })

  it('follows a new selection, and says when the open card was rewritten', () => {
    expect(externalFocusOf({ canvases: [a, b], selectedId: 'a' }, { canvases: [a, b], selectedId: 'b' })?.change).toBe('selected')
    const edited = { ...a, prompt: '山' }
    expect(externalFocusOf({ canvases: [a], selectedId: 'a' }, { canvases: [edited], selectedId: 'a' })).toEqual({
      canvasId: 'a',
      title: '画面 1',
      change: 'edited',
    })
    const regions = {
      ...a,
      layers: [
        {
          ...a.layers[0],
          id: 'r',
          kind: 'object' as const,
          caption: 'x',
          bbox: [0, 0, 1, 1] as [number, number, number, number],
          visible: true,
          locked: false,
          opacity: 1,
        },
      ],
    }
    expect(externalFocusOf({ canvases: [a], selectedId: 'a' }, { canvases: [regions], selectedId: 'a' })?.change).toBe('edited')
  })

  it('stays quiet when nothing the person would miss happened', () => {
    expect(externalFocusOf({ canvases: [a, b], selectedId: 'a' }, { canvases: [a, { ...b, prompt: 'x' }], selectedId: 'a' })).toBeNull()
  })

  it('does not call the cards of a project the call opened or created new', () => {
    expect(externalFocusOf({ canvases: [a], selectedId: 'a', session: 1 }, { canvases: [b], selectedId: 'b', session: 2 })).toBeNull()
    expect(externalFocusOf({ canvases: [a], selectedId: 'a', session: 1 }, { canvases: [a, b], selectedId: 'a', session: 1 })?.change).toBe(
      'added',
    )
  })
})

describe('remote.hosts.select', () => {
  const remotePack: BuiltinCapabilityPack = {
    protocolVersion: 1,
    id: 'remote.hosts',
    title: '远程主机',
    version: '1.0.0',
    requiresPacks: [],
    actions: [
      {
        id: 'remote.hosts.select',
        title: '切换运行位置',
        description: 'Switch where Studio runs generation.',
        inputSchema: z.strictObject({ hostId: z.string().trim().min(1).max(120) }),
        target: 'renderer',
        scope: 'application',
        effects: ['write'],
        policyFloor: 'auto',
        requires: [],
        headless: 'requires-ui',
        summarize: (args) => `运行位置：${String(args.hostId)}`,
      },
    ],
    contexts: [],
    skills: [],
  }
  const withoutRemote = ALL_CAPABILITY_PACKS.filter((pack) => pack.id !== 'remote.hosts')
  const sshHost = { id: 'gpu-box', name: '显卡机', kind: 'ssh' } as unknown as ManagedHost

  function setup(remoteHostsEnabled = true) {
    const host = createRendererCapabilityHost(createCapabilityRegistry([...withoutRemote, remotePack]))
    const live = deps([canvas({ id: 'a' })], 'a')
    const selected: string[] = []
    live.settings = { remoteHostsEnabled } as unknown as Settings
    live.remoteHosts = [sshHost]
    live.selectRemoteHost = (id) => selected.push(id)
    const dispose = registerStudioCapabilities(() => live, host)
    const run = async (args: Record<string, unknown>) => {
      const result = await host.execute({ id: 'r', name: 'remote.hosts.select', arguments: JSON.stringify(args) })
      return { ok: result.ok, body: JSON.parse(result.content) as Record<string, unknown> }
    }
    return { host, live, selected, dispose, run }
  }

  it('switches to a configured host or back to this computer', async () => {
    const { selected, run, host, dispose } = setup()
    expect(await run({ hostId: 'gpu-box' })).toMatchObject({ ok: true, body: { ok: true, hostId: 'gpu-box' } })
    expect(await run({ hostId: LOCAL_HOST_ID })).toMatchObject({ ok: true, body: { ok: true, hostId: 'local' } })
    expect(selected).toEqual(['gpu-box', 'local'])
    dispose()
    expect(host.hasHandler('remote.hosts.select')).toBe(false)
  })

  it('refuses an unknown host, or any remote host while the feature is off, without switching', async () => {
    const on = setup()
    expect(await on.run({ hostId: 'nope' })).toEqual({ ok: false, body: { error: '没有这个远程主机：nope' } })
    expect((await on.run({})).ok).toBe(false)
    expect(on.selected).toEqual([])
    const off = setup(false)
    expect((await off.run({ hostId: 'gpu-box' })).body.error).toContain('远程主机功能还没打开')
    expect((await off.run({ hostId: 'local' })).ok).toBe(true)
    expect(off.selected).toEqual(['local'])
  })

  it('refreshes remoteHosts once when a newly saved host is not yet in the cached list', async () => {
    const { live, selected, run } = setup()
    const freshHost = { id: 'colab-l4', name: 'Colab L4', kind: 'ssh' } as unknown as ManagedHost
    const refresh = vi.fn(async () => [sshHost, freshHost])
    live.refreshRemoteHosts = refresh
    expect(await run({ hostId: 'colab-l4' })).toMatchObject({ ok: true, body: { ok: true, hostId: 'colab-l4' } })
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(selected).toEqual(['colab-l4'])
    expect(await run({ hostId: 'still-missing' })).toEqual({ ok: false, body: { error: '没有这个远程主机：still-missing' } })
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('registers nothing for remote hosts when the registry has no such pack', () => {
    const host = createRendererCapabilityHost(createCapabilityRegistry(withoutRemote))
    const dispose = registerStudioCapabilities(() => deps([], null), host)
    expect(host.hasHandler('studio.cards.create')).toBe(true)
    expect(host.hasHandler('remote.hosts.select')).toBe(false)
    dispose()
  })
})

describe('studio.projects.import_image', () => {
  it('puts the imported card into the external call step even though it lands after the import awaited', async () => {
    const host = createRendererCapabilityHost()
    const live = deps([canvas({ id: 'a', title: '画面 1' })], 'a')
    const groups: string[] = []
    let open: string | null = null
    const placed: Array<string | null> = []
    live.project = {
      ...live.project,
      setCanvases: (next) => {
        placed.push(open)
        live.state.canvases = typeof next === 'function' ? next(live.state.canvases) : next
      },
      history: {
        within: <T>(group: { key: string }, run: () => T): T => {
          groups.push(group.key)
          open = group.key
          try {
            return run()
          } finally {
            open = null
          }
        },
      } as unknown as NonNullable<StudioCapabilityDeps['project']['history']>,
    }
    live.importImageFile = async () => {
      await Promise.resolve()
      return { path: 'p1/inputs/x.png', width: 512, height: 512 }
    }
    registerStudioCapabilities(() => live, host)
    const result = await host.execute({
      id: 'call-9',
      name: 'studio.projects.import_image',
      arguments: JSON.stringify({ path: 'C:/x.png' }),
    })
    expect(result.ok).toBe(true)
    expect(groups).toEqual(['external:call-9'])
    expect(placed).toEqual(['external:call-9'])
    expect(live.state.selected).toBe(live.state.canvases.at(-1)!.id)
  })
})

describe('pure-SSH remote catalog readiness', () => {
  it('clears remote-path and local-only blockers when the bundle is installed on the SSH host', () => {
    const baseCatalog = {
      models: [
        {
          id: 'dit-int4',
          name: 'DiT INT4',
          role: 'dit',
          format: 'comfyui',
          repo: 'org/dit',
          files: ['dit.safetensors'],
          tags: [],
          installed: false,
        },
        { id: 'te-1', name: 'TE', role: 'text_encoder', format: 'diffusers', repo: 'org/te', files: [], tags: [], installed: false },
        { id: 'vae-1', name: 'VAE', role: 'vae', format: 'diffusers', repo: 'org/vae', files: [], tags: [], installed: false },
        { id: 'cfg-1', name: 'Config', role: 'support', format: 'diffusers', repo: 'org/cfg', files: [], tags: [], installed: false },
      ],
      adapters: [],
      bundles: [
        {
          id: 'moss-sft-int4',
          name: 'MOSS SFT INT4',
          description: 'int4',
          components: { dit: 'dit-int4', textEncoder: 'te-1', vae: 'vae-1' },
          support: 'cfg-1',
        },
      ],
    } as unknown as Catalog

    const overlaid = catalogWithRemoteInventory(baseCatalog, {
      root: '/root/.mossstudio/models',
      files: 4,
      models: [
        { id: 'dit-int4', installed: true, path: '/r/dit' },
        { id: 'te-1', installed: true, path: '/r/te' },
        { id: 'vae-1', installed: true, path: '/r/vae' },
        { id: 'cfg-1', installed: true, path: '/r/cfg' },
      ],
      adapters: [],
    })!
    const choice = resolveBundle(overlaid, 'moss-sft-int4', null)
    expect(choice.installed).toBe(true)

    const result = deriveReadiness({
      canvas: canvas({ prompt: '一只在雨夜发光的橘猫', width: 1024, height: 1024, adapters: [] }),
      catalog: overlaid,
      bundle: choice,
      engine: null,
      setupDone: true,
      remote: { name: 'Colab L4', modelPath: '' },
      remoteBundleInstalled: true,
    })
    expect(result.blockers).toEqual([])
    expect(
      isBundleInRemoteInventory(choice.bundle, {
        root: '/root/.mossstudio/models',
        files: 4,
        models: [
          { id: 'dit-int4', installed: true },
          { id: 'te-1', installed: true },
          { id: 'vae-1', installed: true },
          { id: 'cfg-1', installed: true },
        ],
        adapters: [],
      }),
    ).toBe(true)

    // Legacy manual `host.modelPath` hosts stay routable when remote managed inventory is empty.
    const localCatalog = {
      ...baseCatalog,
      models: baseCatalog.models.map((m) => ({ ...m, installed: true })),
    } as unknown as Catalog
    const manualOverlaid = catalogWithRemoteInventory(
      localCatalog,
      { root: '/root/.mossstudio/models', files: 0, models: [], adapters: [] },
      true,
    )!
    expect(resolveBundle(manualOverlaid, 'moss-sft-int4', null).installed).toBe(true)
    expect(isBundleInRemoteInventory(choice.bundle, { root: '/root/.mossstudio/models', files: 0, models: [], adapters: [] })).toBe(false)
  })

  it('keeps new native cards, re-runs, and beside spots clear of extraOccupied sticky obstacles', () => {
    const sticky = { x: 0, y: 0, w: 300, h: 300 }
    const free = nextFreeSpot([], { width: 1024, height: 1024 }, 4, [sticky])
    expect(overlaps({ x: free.x, y: free.y, w: 256, h: 328 }, sticky)).toBe(false)

    const source = { x: 0, y: 0, width: 1024, height: 1024 }
    const belowSticky = { x: 0, y: 368, w: 256, h: 328 }
    const res = resultSpot(source, [source], [belowSticky])
    expect(overlaps({ x: res.x, y: res.y, w: 256, h: 328 }, belowSticky)).toBe(false)

    const besideSticky = { x: 336, y: 0, w: 256, h: 328 }
    const beside = spotBeside(source, { width: 1024, height: 1024 }, [], [besideSticky])
    expect(overlaps({ x: beside.x, y: beside.y, w: 256, h: 328 }, besideSticky)).toBe(false)

    // `createStyleCanvas` with `near` and `copyAsLayout` for image cards also respect `extraOccupied`.
    const leftSticky = { x: -300, y: 0, w: 260, h: 200 }
    const style = createStyleCanvas([canvas({ id: 'n1', x: 0, y: 0 })], {
      near: { x: 0, y: 0, width: 1024, height: 1024 },
      extraOccupied: [leftSticky],
    })
    expect(overlaps(cardRect(style), leftSticky)).toBe(false)
    const imgCopy = copyAsLayout(
      canvas({ id: 'img1', kind: 'image', imagePath: 'p/a.png', x: 0, y: 0, width: 512, height: 512 }),
      [],
      'img-copy',
      [sticky],
    )
    expect(overlaps(cardRect(imgCopy), sticky)).toBe(false)

    const host = createRendererCapabilityHost()
    const live = deps([], null)
    live.extraOccupied = () => [sticky]
    registerStudioCapabilities(() => live, host)
    return host.execute({ id: 'c-occ', name: 'studio.cards.create', arguments: JSON.stringify({ title: '避开便签' }) }).then((result) => {
      expect(result.ok).toBe(true)
      const created = live.state.canvases.at(-1)!
      expect(overlaps(cardRect(created), sticky)).toBe(false)
    })
  })
})

describe('Worker-aware Studio MCP capabilities', () => {
  const workerHost = {
    id: 'colab-t4',
    name: 'Colab T4',
    kind: 'ssh',
    remoteBackend: 'worker-daemon',
    trainerRoot: '',
    status: 'ok',
    devices: [],
  } as unknown as ManagedHost

  const workerInventory: RemoteWorkerModelInventory = {
    defaultModelId: 'moss-base',
    models: [
      { id: 'moss-base', name: 'MOSS Base', catalogBundleId: 'moss-base', installed: true },
      {
        id: 'moss-heal-bf16',
        name: 'MOSS Heal',
        catalogBundleId: 'moss-heal',
        tier: 'turbo',
        defaults: { steps: 8, cfg: 1 },
        installed: true,
      },
      { id: 'worker-file:mossyume_v02', name: 'MossYume v0.2', installed: true },
      { id: 'missing-model', name: 'Missing', installed: false },
    ],
    components: [],
  }

  function workerSetup(canvases: ProjectCanvas[], selected: string | null) {
    const capHost = createRendererCapabilityHost()
    const live = deps(canvases, selected)
    let pick: WorkerModelPick | null = null
    live.catalog = catalogFixture({ installed: SFT_BUNDLE_IDS })
    live.remoteHost = workerHost
    live.workerModels = workerInventory
    live.getWorkerModelPick = () => pick
    live.selectWorkerModelPick = (_hostId, next) => {
      pick = next
    }
    live.workerAdapters = workerAdapterEntries([
      { id: 'registered.safetensors', name: 'Registered', sizeBytes: 10, registered: true },
      { id: 'unregistered.safetensors', name: 'Unregistered', sizeBytes: 10, registered: false },
    ])
    const dispose = registerStudioCapabilities(() => live, capHost)
    const run = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await capHost.execute({ id: `t-${name}`, name, arguments: JSON.stringify(args) })
      return { ok: result.ok, body: JSON.parse(result.content) as Record<string, unknown> }
    }
    return { live, dispose, run, getPick: () => pick, setPick: (next: WorkerModelPick | null) => (pick = next) }
  }

  it('selects custom and catalog-aliased Worker models, updates sampling, and never stores worker-file ids on the canvas', async () => {
    const { live, run, getPick, dispose } = workerSetup(
      [canvas({ id: 'a', prompt: '灯塔', modelBundleId: 'moss-sft', steps: 20, cfg: 4 })],
      'a',
    )
    try {
      // Switch to few-step model via catalog alias -> adopts 8 steps / CFG 1.
      const heal = await run('studio.sampling.set_model', { modelBundleId: 'moss-heal' })
      expect(heal).toMatchObject({ ok: true, body: { canvasId: 'a', modelBundleId: 'moss-heal-bf16', steps: 8, cfg: 1 } })
      expect(getPick()).toEqual({ id: 'moss-heal-bf16', over: 'moss-sft' })
      expect(live.state.canvases[0]!.modelBundleId).toBe('moss-sft')

      // Switch to custom Worker file -> restores standard sampling even though portable canvas binding stays 'moss-sft'.
      const yume = await run('studio.sampling.set_model', { modelBundleId: 'worker-file:mossyume_v02' })
      expect(yume).toMatchObject({
        ok: true,
        body: { canvasId: 'a', modelBundleId: 'worker-file:mossyume_v02', canvasModelBundleId: 'moss-sft', steps: 20, cfg: 3 },
      })
      expect(live.state.canvases[0]!.modelBundleId).toBe('moss-sft')
      expect(getPick()).toEqual({ id: 'worker-file:mossyume_v02', over: 'moss-sft' })

      // Diagnose immediately observes the live Worker pick without waiting for a React re-render.
      const diag = await run('studio.board.diagnose')
      expect(diag).toMatchObject({
        ok: true,
        body: { ready: true, selected: true, hostId: 'colab-t4', bundleId: 'worker-file:mossyume_v02', blockers: [] },
      })

      // Switch back to moss-base -> overwrites host pick so moss-base actually runs.
      const base = await run('studio.sampling.set_model', { modelBundleId: 'moss-base' })
      expect(base).toMatchObject({ ok: true, body: { modelBundleId: 'moss-base' } })
      expect(getPick()).toEqual({ id: 'moss-base', over: 'moss-sft' })
      expect((await run('studio.board.diagnose')).body.bundleId).toBe('moss-base')
    } finally {
      dispose()
    }
  })

  it('rejects unread, legacy unsupported, empty, unknown, uninstalled, and conflicting background Worker model changes', async () => {
    const { live, run, getPick, setPick, dispose } = workerSetup(
      [canvas({ id: 'a', prompt: '灯塔', modelBundleId: 'moss-sft' }), canvas({ id: 'b', prompt: '港口', modelBundleId: 'moss-sft' })],
      'a',
    )
    try {
      setPick({ id: 'moss-base', over: 'moss-sft' })
      // Unselected canvas requiring a different host pick is rejected without mutating host pick or canvas.
      const bgConflict = await run('studio.sampling.set_model', { canvasId: 'b', modelBundleId: 'worker-file:mossyume_v02' })
      expect(bgConflict.ok).toBe(false)
      expect(bgConflict.body.error).toContain('先选中该画面')
      expect(getPick()).toEqual({ id: 'moss-base', over: 'moss-sft' })

      // Unselected canvas already resolving to the requested model is allowed without changing host pick.
      expect((await run('studio.sampling.set_model', { canvasId: 'b', modelBundleId: 'moss-base' })).ok).toBe(true)

      // Uninstalled / unknown models fail cleanly.
      expect((await run('studio.sampling.set_model', { modelBundleId: 'missing-model' })).ok).toBe(false)
      expect((await run('studio.sampling.set_model', { modelBundleId: 'nope' })).ok).toBe(false)

      // Unread inventory, legacy daemon, and empty inventory give distinct errors.
      live.workerModels = null
      expect((await run('studio.sampling.set_model', { modelBundleId: 'moss-base' })).body.error).toContain('还没有读到')
      live.workerModels = { models: [], components: [], unsupported: true }
      expect((await run('studio.sampling.set_model', { modelBundleId: 'moss-base' })).body.error).toContain('仅支持默认模型')
      live.workerModels = { models: [], components: [] }
      expect((await run('studio.sampling.set_model', { modelBundleId: 'moss-base' })).body.error).toContain('还没有检测到可用模型')
    } finally {
      dispose()
    }
  })

  it('handles Worker models in studio.cards.create without clobbering host picks on background cards', async () => {
    const { live, run, getPick, setPick, dispose } = workerSetup(
      [canvas({ id: 'a', prompt: '灯塔', modelBundleId: 'moss-sft', steps: 8, cfg: 1 })],
      'a',
    )
    try {
      setPick({ id: 'moss-heal-bf16', over: 'moss-sft' })
      // Background card requesting a different custom Worker model is rejected before creating any card.
      const countBefore = live.state.canvases.length
      const bgFail = await run('studio.cards.create', {
        title: '后台卡',
        modelBundleId: 'worker-file:mossyume_v02',
        select: false,
      })
      expect(bgFail.ok).toBe(false)
      expect(live.state.canvases).toHaveLength(countBefore)
      expect(getPick()).toEqual({ id: 'moss-heal-bf16', over: 'moss-sft' })

      // Selected card creation validates, restores standard sampling from Heal, and persists the host pick.
      const created = await run('studio.cards.create', {
        title: '新卡',
        prompt: '花园',
        modelBundleId: 'worker-file:mossyume_v02',
        select: true,
      })
      expect(created).toMatchObject({ ok: true, body: { title: '新卡', modelBundleId: 'worker-file:mossyume_v02' } })
      const newest = live.state.canvases.at(-1)!
      expect(newest.modelBundleId).toBe('moss-sft')
      expect([newest.steps, newest.cfg]).toEqual([20, 3])
      expect(getPick()).toEqual({ id: 'worker-file:mossyume_v02', over: 'moss-sft' })
    } finally {
      dispose()
    }
  })

  it('aligns studio.board.diagnose with Worker readiness, loading features, and queueable runs', async () => {
    const runningResult = canvas({
      id: 'run-1',
      kind: 'result',
      sourceCanvasId: 'a',
      jobId: 'job-1',
      jobState: 'running',
    })
    const { live, run, dispose } = workerSetup(
      [
        canvas({ id: 'a', prompt: '灯塔', sampling: { sampler: 'euler' } }),
        canvas({ id: 'b', prompt: '风格卡测试', adapters: [{ id: 'unregistered.safetensors', strength: 1 }] }),
        runningResult,
      ],
      'a',
    )
    try {
      // Undefined boardFeatures (loading) must NOT falsely reject Worker sampling; same-canvas running job stays queueable.
      live.boardFeatures = undefined
      live.jobs = [{ id: 'job-1', state: 'running' } as never]
      const loadingQueueable = await run('studio.board.diagnose', { canvasId: 'a' })
      expect(loadingQueueable).toMatchObject({
        ok: true,
        body: { ready: true, busy: true, blocked: false, full: false, selected: true, blockers: [] },
      })
      expect(loadingQueueable.body.features).toBeNull()

      // Unregistered Worker LoRA blocks generation on the diagnosed canvas.
      const badLora = await run('studio.board.diagnose', { canvasId: 'b' })
      expect(badLora.body.ready).toBe(false)
      expect(badLora.body.selected).toBe(false)
      expect((badLora.body.blockers as Array<{ id: string }>).map((item) => item.id)).toContain('adapters')

      // Unread Worker model inventory adds the worker-models blocker.
      live.workerModels = null
      const unread = await run('studio.board.diagnose', { canvasId: 'a' })
      expect(unread.body.ready).toBe(false)
      expect((unread.body.blockers as Array<{ id: string }>).map((item) => item.id)).toContain('worker-models')

      // Model-aware Worker with empty or all-uninstalled models also blocks generation with bundleId: null.
      for (const empty of [
        { models: [], components: [] },
        { models: [{ id: 'gone', name: 'Gone', installed: false }], components: [] },
      ] as RemoteWorkerModelInventory[]) {
        live.workerModels = empty
        const blockedEmpty = await run('studio.board.diagnose', { canvasId: 'a' })
        expect(blockedEmpty.body).toMatchObject({ ready: false, bundleId: null })
        expect((blockedEmpty.body.blockers as Array<{ id: string }>).map((item) => item.id)).toContain('worker-models')
      }
    } finally {
      dispose()
    }
  })
})
