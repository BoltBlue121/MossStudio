import { afterEach, describe, expect, it, vi } from 'vitest'
import { Events, Ipc } from '@shared/channels'
import {
  applyPlan,
  applyStudioDescription,
  executeStudioTool,
  formatStudioContext,
  installExternalToolBridge,
  installStudioToolBridge,
  readStudioSnapshot,
  registerStudioTools,
  type StudioSnapshot,
  type StudioToolApi,
} from '@renderer/lib/agentTools'
import { addRegion } from '@renderer/pages/studio/canvases'
import { compileCanvasPrompt, withPrompts } from '@renderer/pages/studio/prompt'
import { createMockBackend } from '../../mocks/backend'
import { flush } from '../../helpers/renderer'
import { canvas } from '../studio/fixtures'

function snapshot(patch: Partial<StudioSnapshot> = {}): StudioSnapshot {
  return { title: 'Poster', description: 'A poster', width: 1024, height: 768, regions: [], ...patch }
}

function api(patch: Partial<StudioToolApi> = {}): StudioToolApi {
  return {
    state: () => ({ hasSelection: true, editable: true }),
    readContext: vi.fn(() => ({ prompt: 'p' })),
    snapshot: vi.fn(() => snapshot()),
    setPrompt: vi.fn((prompt?: string) => ({ written: prompt?.length ?? 0 })),
    setSampler: vi.fn((values) => ({ applied: values })),
    addLayer: vi.fn(() => ({ added: 'layer-1', bbox: [0, 0, 1, 1] as [number, number, number, number], index: 1 })),
    addTextLayer: vi.fn(() => ({ added: 'layer-2', bbox: [0, 0, 1, 1] as [number, number, number, number], index: 2 })),
    updateLayer: vi.fn(() => ({ updated: 'layer-1', index: 1 })),
    removeLayer: vi.fn(() => ({ removed: 'layer-1', index: 1 })),
    createScenes: vi.fn((scenes: Array<{ title: string }>) => ({
      created: scenes.map((scene, index) => ({ id: `canvas-${index}`, title: scene.title })),
    })),
    selectCanvas: vi.fn((id: string) => ({ selected: id, title: 'Canvas' })),
    readCanvas: vi.fn((id: string) => ({ id, title: 'Canvas', selected: false })),
    generate: vi.fn(async () => ({ queued: true, jobId: 'j' })),
    problems: vi.fn(() => []),
    ...patch,
  }
}

const run = (name: string, args: unknown = {}) =>
  executeStudioTool({ id: 'c1', name, arguments: typeof args === 'string' ? args : JSON.stringify(args) })
const parse = (content: string) => JSON.parse(content) as Record<string, unknown>

afterEach(() => registerStudioTools(null))

describe('lib/agentTools executeStudioTool', () => {
  it('fails every tool before Studio registers', async () => {
    const result = await run('studio_read_context')
    expect(result.ok).toBe(false)
    expect(parse(result.content).error).toMatch(/Studio 尚未就绪/)
  })

  it('reads context without annotating the result', async () => {
    registerStudioTools(api())
    expect(await run('studio_read_context')).toEqual({ ok: true, content: JSON.stringify({ prompt: 'p' }) })
  })

  it('writes a non-blank description and reports what still blocks generation', async () => {
    const tools = api({ problems: vi.fn(() => ['先写一句描述']) })
    registerStudioTools(tools)
    const result = await run('studio_set_prompt', { prompt: '  a red fox  ' })
    expect(result.ok).toBe(true)
    expect(tools.setPrompt).toHaveBeenCalledWith('a red fox')
    expect(parse(result.content)).toEqual({
      written: 9,
      summary: '描述改为「a red fox」',
      problems: ['先写一句描述'],
    })
    for (const args of [{ prompt: '   ' }, { prompt: 42 }, {}]) {
      const failed = await run('studio_set_prompt', args)
      expect(failed.ok).toBe(false)
      expect(parse(failed.content).error).toMatch(/参数不对：prompt/)
    }
    expect(tools.setPrompt).toHaveBeenCalledTimes(1)
  })

  it('sets and clears the negative prompt independently of the description', async () => {
    let item = canvas({ prompt: 'original', negative: 'old' })
    registerStudioTools(
      api({
        setPrompt: (prompt, negative) => {
          item = withPrompts(item, prompt, negative)
          return { written: prompt?.length ?? 0 }
        },
      }),
    )
    const result = await run('studio_set_prompt', { negative: '  blur  ' })
    expect(result.ok).toBe(true)
    expect(parse(result.content).summary).toBe('反向提示词改为「blur」')
    expect(item).toMatchObject({ prompt: 'original', negative: 'blur' })
    expect((await run('studio_set_prompt', { prompt: 'new' })).ok).toBe(true)
    expect(item).toMatchObject({ prompt: 'new', summary: { caption: 'new' }, negative: 'blur' })
    expect((await run('studio_set_prompt', { prompt: 'updated', negative: 'fog' })).ok).toBe(true)
    expect(item).toMatchObject({ prompt: 'updated', negative: 'fog' })
    const cleared = await run('studio_set_prompt', { negative: '' })
    expect(parse(cleared.content).summary).toBe('清空反向提示词')
    expect(item).toMatchObject({ prompt: 'updated', negative: '' })
  })

  it('passes only the sampler fields that were given, and refuses a bad type', async () => {
    const tools = api()
    registerStudioTools(tools)
    await run('studio_set_sampler', { width: 768, seed: 3, cfg: 4.5 })
    expect(tools.setSampler).toHaveBeenCalledWith({ width: 768, seed: 3, cfg: 4.5 })
    expect((await run('studio_set_sampler', { steps: '20' })).ok).toBe(false)
    const empty = await run('studio_set_sampler', {})
    expect(empty.ok).toBe(false)
    expect(parse(empty.content).error).toBe('没有可更新的字段')
  })

  it('adds object and character regions', async () => {
    const tools = api()
    registerStudioTools(tools)
    expect((await run('studio_add_layer', { label: 'banner', caption: 'x' })).ok).toBe(false)
    expect((await run('studio_add_layer', { label: 'object', caption: '  ' })).ok).toBe(false)
    const partialbox = await run('studio_add_layer', { label: 'object', caption: 'tree', bbox: { x: 1, y: 2, w: 3 } })
    expect(partialbox.ok).toBe(false)
    await run('studio_add_layer', { label: 'character', caption: ' hero ', bbox: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } })
    expect(tools.addLayer).toHaveBeenCalledWith({ label: 'character', caption: 'hero', bbox: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } })
  })

  it('sends a text region to its own tool, with both strings', async () => {
    const tools = api()
    registerStudioTools(tools)
    const legacy = await run('studio_add_layer', { label: 'text', caption: 'large gold title' })
    expect(legacy.ok).toBe(false)
    expect(parse(legacy.content)).toMatchObject({ fix: { tool: 'studio_add_text_layer' } })
    expect(tools.addLayer).not.toHaveBeenCalled()

    const result = await run('studio_add_text_layer', { caption: ' large gold serif title ', text: ' 新年快乐 ' })
    expect(result.ok).toBe(true)
    expect(tools.addTextLayer).toHaveBeenCalledWith({ caption: 'large gold serif title', text: '新年快乐', bbox: undefined })
    expect(parse(result.content)).toMatchObject({ summary: '文字「新年快乐」' })
  })

  it('turns a question into a card the chat shows, without touching the canvas', async () => {
    const tools = api()
    registerStudioTools(tools)
    const result = await run('studio_ask_user', {
      question: '构图用哪种？',
      why: '这个决定影响整张图',
      options: [
        { id: 'a', label: '三分法' },
        { id: 'b', label: '居中', detail: '更稳' },
      ],
    })
    expect(result.ok).toBe(true)
    const card = parse(result.content).card as Record<string, unknown>
    expect(card).toMatchObject({
      kind: 'choice',
      title: '构图用哪种？',
      why: '这个决定影响整张图',
      options: [
        { id: 'a', label: '三分法' },
        { id: 'b', label: '居中', detail: '更稳' },
      ],
    })
    expect(card.id).toMatch(/^card-/)
    expect(parse(result.content).problems).toBeUndefined()
    expect(tools.addLayer).not.toHaveBeenCalled()
    expect(tools.setPrompt).not.toHaveBeenCalled()
  })

  it('asks without a selected canvas, but never with one option', async () => {
    registerStudioTools(api({ state: () => ({ hasSelection: false, editable: false }) }))
    const two = await run('studio_ask_user', {
      question: '用哪种？',
      options: [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' },
      ],
    })
    expect(two.ok).toBe(true)
    expect((await run('studio_ask_user', { question: 'q', options: [{ id: 'a', label: 'A' }] })).ok).toBe(false)
  })

  it('asks for approval with its own card and two fixed actions', async () => {
    registerStudioTools(api())
    const result = await run('studio_ask_approval', {
      question: '现在开始生成 6 张？',
      why: '会占用几分钟显卡',
      approveLabel: '开始生成',
      rejectLabel: '先不生成',
    })
    expect(result.ok).toBe(true)
    const card = parse(result.content).card as Record<string, unknown>
    expect(card).toMatchObject({
      kind: 'confirm',
      title: '现在开始生成 6 张？',
      why: '会占用几分钟显卡',
      options: [
        { id: 'approve', label: '开始生成' },
        { id: 'reject', label: '先不生成' },
      ],
    })
  })

  it('refuses an either-or question on a confirm card and points at the choice card', async () => {
    registerStudioTools(api())
    const result = await run('studio_ask_approval', { question: '只跑镜 6，还是 6 镜一起？' })
    expect(result.ok).toBe(false)
    expect(result.content).toContain('studio_ask_user')
  })

  it('builds a set of scenes and switches the selected canvas', async () => {
    const tools = api()
    registerStudioTools(tools)
    const scenes = [
      { title: '封面', prompt: 'a cover' },
      { title: '内页', prompt: 'an inside page' },
    ]
    const result = await run('studio_create_scenes', { scenes })
    expect(result.ok).toBe(true)
    expect(tools.createScenes).toHaveBeenCalledWith(scenes)
    expect(parse(result.content).created).toEqual([
      { id: 'canvas-0', title: '封面' },
      { id: 'canvas-1', title: '内页' },
    ])
    await run('studio_select_canvas', { id: 'canvas-1' })
    expect(tools.selectCanvas).toHaveBeenCalledWith('canvas-1')
  })

  it('reads another canvas without selecting it', async () => {
    const tools = api()
    registerStudioTools(tools)
    const result = await run('studio_read_canvas', { id: 'canvas-7' })
    expect(result.ok).toBe(true)
    expect(tools.readCanvas).toHaveBeenCalledWith('canvas-7')
    expect(tools.selectCanvas).not.toHaveBeenCalled()
    expect(parse(result.content)).toMatchObject({ id: 'canvas-7' })
  })

  it('fails a read of a canvas that is not in the project', async () => {
    registerStudioTools(
      api({
        readCanvas: vi.fn(() => {
          throw new Error('没有这个画面：nope')
        }),
      }),
    )
    const result = await run('studio_read_canvas', { id: 'nope' })
    expect(result.ok).toBe(false)
    expect(result.content).toContain('没有这个画面')
  })

  it('updates and removes regions by their 1-based index', async () => {
    const tools = api()
    registerStudioTools(tools)
    await run('studio_update_layer', { index: 2, caption: 'a new caption', bbox: { x: 0, y: 0, w: 0.5, h: 0.5 } })
    expect(tools.updateLayer).toHaveBeenCalledWith({
      index: 2,
      patch: { caption: 'a new caption', bbox: { x: 0, y: 0, w: 0.5, h: 0.5 } },
    })
    await run('studio_remove_layer', { index: 3 })
    expect(tools.removeLayer).toHaveBeenCalledWith(3)
    expect((await run('studio_update_layer', { index: 0 })).ok).toBe(false)
  })

  it('refuses to edit when nothing is selected or the selection is a result', async () => {
    registerStudioTools(api({ state: () => ({ hasSelection: false, editable: false }) }))
    const nothing = await run('studio_set_prompt', { prompt: 'x' })
    expect(nothing.ok).toBe(false)
    expect(parse(nothing.content).error).toBe('先在画布上选中一个画面')

    const tools = api({ state: () => ({ hasSelection: true, editable: false }) })
    registerStudioTools(tools)
    const result = await run('studio_generate', {})
    expect(result.ok).toBe(false)
    expect(parse(result.content).error).toMatch(/选中的是生成结果/)
    expect(tools.generate).not.toHaveBeenCalled()
  })

  it('generates with an optional prompt and defaults the result', async () => {
    const tools = api({ generate: vi.fn(async () => undefined) })
    registerStudioTools(tools)
    expect(parse((await run('studio_generate', { prompt: 'x' })).content)).toMatchObject({ queued: true })
    await run('studio_generate', {})
    expect(tools.generate).toHaveBeenNthCalledWith(1, 'x')
    expect(tools.generate).toHaveBeenNthCalledWith(2, undefined)
  })

  it('treats malformed or non-object arguments as empty', async () => {
    registerStudioTools(api())
    expect((await run('studio_set_prompt', '{broken')).ok).toBe(false)
    expect((await run('studio_set_prompt', '"just a string"')).ok).toBe(false)
    expect((await run('studio_read_context', '   ')).ok).toBe(true)
  })

  it('reports unknown tools and converts thrown errors into failures', async () => {
    registerStudioTools(
      api({
        readContext: () => {
          throw new Error('canvas gone')
        },
        generate: async () => {
          throw 'plain'
        },
      }),
    )
    expect(parse((await run('rm_rf')).content).error).toBe('未知工具 rm_rf')
    expect(parse((await run('studio_read_context')).content).error).toBe('canvas gone')
    expect(parse((await run('studio_generate')).content).error).toBe('plain')
  })
})

describe('text regions built by the tools', () => {
  it('compile as soon as the words are there', () => {
    const { canvas: built } = addRegion(canvas({ prompt: 'a new year card' }), {
      kind: 'text',
      caption: 'large gold serif title along the top',
      text: '新年快乐',
      bbox: { x: 0.04, y: 0.04, w: 0.44, h: 0.15 },
    })
    const result = compileCanvasPrompt(built)
    expect(result.ok).toBe(true)
    const payload = JSON.parse(result.prompt) as { items: Array<{ label: string; text?: string }> }
    expect(payload.items[0]).toMatchObject({ label: 'text', text: '新年快乐' })
  })

  it('block generation while the words are missing, and say so', () => {
    const { canvas: built } = addRegion(canvas({ prompt: 'a new year card' }), { kind: 'text', caption: 'large gold serif title' })
    const result = compileCanvasPrompt(built)
    expect(result.ok).toBe(false)
    expect(result.errors).toEqual(['文字区域 1 还没有填写要显示的文字'])
  })
})

describe('advanced mode', () => {
  const planCard = {
    id: 'card-1',
    kind: 'plan' as const,
    title: '改两处',
    createdAt: '2026-01-01T00:00:00.000Z',
    steps: [
      { tool: 'studio_set_prompt', args: { prompt: 'a poster' }, label: '描述' },
      { tool: 'studio_add_text_layer', args: { caption: 'title', text: '新年' }, label: '文字「新年」' },
    ],
  }

  it('holds a write as a plan step instead of changing the canvas', async () => {
    const tools = api()
    registerStudioTools(tools)
    const result = await executeStudioTool(
      { id: 'c1', name: 'studio_add_text_layer', arguments: JSON.stringify({ caption: 'title', text: '新年' }) },
      { mode: 'advanced' },
    )
    expect(result.ok).toBe(true)
    expect(parse(result.content)).toEqual({
      proposed: { tool: 'studio_add_text_layer', args: { caption: 'title', text: '新年' }, label: '文字「新年」' },
    })
    expect(tools.addTextLayer).not.toHaveBeenCalled()
  })

  it('holds a set of scenes as one plan step too', async () => {
    const tools = api()
    registerStudioTools(tools)
    const result = await executeStudioTool(
      { id: 'c1', name: 'studio_create_scenes', arguments: JSON.stringify({ scenes: [{ title: '封面', prompt: 'a cover' }] }) },
      { mode: 'advanced' },
    )
    const proposed = parse(result.content).proposed as Record<string, unknown>
    expect(proposed).toMatchObject({ tool: 'studio_create_scenes', label: '新建 1 个画面：封面' })
    expect(tools.createScenes).not.toHaveBeenCalled()
  })

  it('still reads and asks in advanced mode', async () => {
    registerStudioTools(api())
    const read = await executeStudioTool({ id: 'c1', name: 'studio_read_context', arguments: '' }, { mode: 'advanced' })
    expect(parse(read.content)).toEqual({ prompt: 'p' })
    const ask = await executeStudioTool(
      {
        id: 'c2',
        name: 'studio_ask_user',
        arguments: JSON.stringify({
          question: 'q',
          options: [
            { id: 'a', label: 'A' },
            { id: 'b', label: 'B' },
          ],
        }),
      },
      { mode: 'advanced' },
    )
    expect(parse(ask.content).card).toMatchObject({ kind: 'choice' })
  })

  it('applies a plan through the same handlers, in order', async () => {
    const tools = api()
    registerStudioTools(tools)
    expect(await applyPlan(planCard)).toEqual({ applied: 2, problems: [] })
    expect(tools.setPrompt).toHaveBeenCalledWith('a poster')
    expect(tools.addTextLayer).toHaveBeenCalledWith({ caption: 'title', text: '新年', bbox: undefined })
  })

  it('refuses a plan with an unknown tool or with arguments that do not parse', async () => {
    registerStudioTools(api())
    await expect(applyPlan({ ...planCard, steps: [{ tool: 'rm_rf', args: {}, label: 'x' }] })).rejects.toThrow('方案里有未知工具')
    await expect(
      applyPlan({ ...planCard, steps: [{ tool: 'studio_add_text_layer', args: { caption: 'c' }, label: 'x' }] }),
    ).rejects.toThrow(/参数不对：text/)
  })

  it('refuses to apply a plan before the Studio is ready', async () => {
    await expect(applyPlan(planCard)).rejects.toThrow('Studio 尚未就绪')
  })

  it('applies a plan as one undo step', async () => {
    const groups: Array<{ key: string; call?: string }> = []
    const tools = api({
      oneStep: (key, call, run) => {
        groups.push({ key, call })
        return run()
      },
    })
    registerStudioTools(tools)
    await applyPlan(planCard)
    expect(groups).toEqual([{ key: 'plan:card-1' }, { key: 'plan:card-1' }])
  })
})

describe('undo steps of a turn', () => {
  it('runs every tool of a 自主 turn inside one step of that turn, tagged with its call', async () => {
    const groups: Array<{ key: string; call?: string }> = []
    let inside = false
    const tools = api({
      oneStep: (key, call, run) => {
        groups.push({ key, call })
        inside = true
        try {
          return run()
        } finally {
          inside = false
        }
      },
      // The write happens inside the step, not before or after it.
      setPrompt: vi.fn((prompt?: string) => {
        expect(inside).toBe(true)
        return { written: prompt?.length ?? 0 }
      }),
    })
    registerStudioTools(tools)
    await executeStudioTool({ id: 'call-1', name: 'studio_set_prompt', arguments: '{"prompt":"猫"}' }, { mode: 'auto', turnId: 'msg-1' })
    await executeStudioTool({ id: 'call-2', name: 'studio_add_layer', arguments: '{"label":"object","caption":"猫"}' }, { turnId: 'msg-1' })
    expect(tools.setPrompt).toHaveBeenCalledTimes(1)
    expect(groups).toEqual([
      { key: 'turn:msg-1', call: 'call-1' },
      { key: 'turn:msg-1', call: 'call-2' },
    ])
  })

  it('does not group a held 审批 write, or a call that names no turn', async () => {
    const oneStep = vi.fn((_key: string, _call: string | undefined, run: () => unknown) => run())
    registerStudioTools(api({ oneStep: oneStep as StudioToolApi['oneStep'] }))
    await executeStudioTool({ id: 'c', name: 'studio_set_prompt', arguments: '{"prompt":"x"}' }, { mode: 'advanced', turnId: 'msg-1' })
    await executeStudioTool({ id: 'c', name: 'studio_set_prompt', arguments: '{"prompt":"x"}' }, { mode: 'auto' })
    expect(oneStep).not.toHaveBeenCalled()
  })

  it('the bridge passes the turn main names along', async () => {
    const backend = createMockBackend('ready')
    const uninstall = backend.install()
    const oneStep = vi.fn((_key: string, _call: string | undefined, run: () => unknown) => run())
    registerStudioTools(api({ oneStep: oneStep as StudioToolApi['oneStep'] }))
    const off = installStudioToolBridge()
    backend.emit(Events.aiToolCall, {
      callId: 'call-3',
      name: 'studio_set_prompt',
      arguments: '{"prompt":"猫"}',
      mode: 'auto',
      turnId: 'msg-7',
    })
    await flush()
    expect(oneStep.mock.calls.map(([key, call]) => [key, call])).toEqual([['turn:msg-7', 'call-3']])
    off()
    uninstall()
  })
})

describe('lib/agentTools installStudioToolBridge', () => {
  it('runs each requested tool and returns the result to main', async () => {
    const backend = createMockBackend('ready')
    const uninstall = backend.install()
    registerStudioTools(api())
    const off = installStudioToolBridge()
    backend.emit(Events.aiToolCall, { callId: 'call-9', name: 'studio_read_context', arguments: '' })
    await flush()
    expect(backend.callsTo(Ipc.aiToolResult)).toEqual([
      { callId: 'call-9', result: { ok: true, content: JSON.stringify({ prompt: 'p' }) } },
    ])
    off()
    backend.emit(Events.aiToolCall, { callId: 'call-10', name: 'studio_read_context', arguments: '' })
    await flush()
    expect(backend.callsTo(Ipc.aiToolResult)).toHaveLength(1)
    uninstall()
  })

  it('swallows a failure to deliver the result', async () => {
    const backend = createMockBackend('ready')
    const uninstall = backend.install()
    backend.fail(Ipc.aiToolResult)
    const off = installStudioToolBridge()
    backend.emit(Events.aiToolCall, { callId: 'c', name: 'unknown', arguments: '{}' })
    await flush()
    expect(backend.callsTo(Ipc.aiToolResult)).toHaveLength(1)
    off()
    uninstall()
  })
})

describe('lib/agentTools bridge: the 助手 and external Agents', () => {
  it("runs the 助手's call through its own tool and leaves an external Agent's call to the other bridge", async () => {
    const backend = createMockBackend('ready')
    const uninstall = backend.install()
    const followExternal = vi.fn(<T>(_call: string, run: () => Promise<T>) => run())
    const setSampler = vi.fn(() => ({}))
    registerStudioTools(api({ followExternal, setSampler } as Partial<StudioToolApi>))
    const off = installStudioToolBridge()
    backend.emit(Events.aiToolCall, { callId: 'a1', name: 'studio.sampling.set', arguments: '{"steps":20}', mode: 'auto', turnId: 't' })
    backend.emit(Events.aiToolCall, { callId: 'x1', name: 'studio.sampling.set', arguments: '{"steps":20}', mode: 'auto', external: true })
    await flush()
    const results = backend.callsTo(Ipc.aiToolResult) as Array<{ callId: string; result: { content: string } }>
    expect(results.map((item) => item.callId)).toEqual(['a1'])
    expect(JSON.parse(results[0]!.result.content)).toHaveProperty('error')
    expect(setSampler).not.toHaveBeenCalled()
    expect(followExternal).not.toHaveBeenCalled()
    off()
    uninstall()
  })

  it("runs an external Agent's call as one followed step, and ignores the 助手's", async () => {
    const backend = createMockBackend('ready')
    const uninstall = backend.install()
    const followExternal = vi.fn(<T>(_call: string, run: () => Promise<T>) => run())
    const setSampler = vi.fn(() => ({}))
    registerStudioTools(api({ followExternal, setSampler } as Partial<StudioToolApi>))
    const openStudio = vi.fn()
    const off = installExternalToolBridge({ openStudio })
    backend.emit(Events.aiToolCall, { callId: 'a1', name: 'studio_set_sampler', arguments: '{"steps":20}', mode: 'auto', turnId: 't' })
    backend.emit(Events.aiToolCall, { callId: 'x1', name: 'studio.sampling.set', arguments: '{"steps":20}', mode: 'auto', external: true })
    await flush()
    expect((backend.callsTo(Ipc.aiToolResult) as Array<{ callId: string }>).map((item) => item.callId)).toEqual(['x1'])
    expect(setSampler).toHaveBeenCalledTimes(1)
    expect(followExternal).toHaveBeenCalledTimes(1)
    expect(openStudio).not.toHaveBeenCalled()
    off()
    uninstall()
  })

  it("runs an external Agent's calls one at a time, so a slow call's later edits stay in its own step", async () => {
    const backend = createMockBackend('ready')
    const uninstall = backend.install()
    const order: string[] = []
    let release = (): void => undefined
    const followExternal = vi.fn(async <T>(call: string, run: () => Promise<T>) => {
      order.push(`start ${call}`)
      if (call === 'slow') await new Promise<void>((resolve) => (release = resolve))
      const result = await run()
      order.push(`end ${call}`)
      return result
    })
    registerStudioTools(api({ followExternal } as Partial<StudioToolApi>))
    const off = installExternalToolBridge({ openStudio: () => undefined })
    backend.emit(Events.aiToolCall, { callId: 'slow', name: 'studio_read_context', arguments: '{}', external: true })
    backend.emit(Events.aiToolCall, { callId: 'fast', name: 'studio_read_context', arguments: '{}', external: true })
    await flush()
    expect(order).toEqual(['start slow'])
    release()
    await vi.waitFor(() => expect(order).toEqual(['start slow', 'end slow', 'start fast', 'end fast']))
    off()
    uninstall()
  })

  it('opens the Studio for an external call made from another page, and says so when it never opens', async () => {
    const backend = createMockBackend('ready')
    const uninstall = backend.install()
    const openStudio = vi.fn()
    const off = installExternalToolBridge({ openStudio, waitMs: 150 })
    backend.emit(Events.aiToolCall, { callId: 'x2', name: 'studio.board.read_context', arguments: '{}', external: true })
    await vi.waitFor(() => expect(backend.callsTo(Ipc.aiToolResult)).toHaveLength(1))
    expect(openStudio).toHaveBeenCalledTimes(1)
    const [sent] = backend.callsTo(Ipc.aiToolResult) as Array<{ result: { ok: boolean; content: string } }>
    expect(sent!.result.ok).toBe(false)
    expect(JSON.parse(sent!.result.content).error).toContain('创作页还没有打开')
    off()
    uninstall()
  })
})

describe('lib/agentTools snapshot helpers', () => {
  it('readStudioSnapshot reads live state at call time, or null before registration', () => {
    expect(readStudioSnapshot()).toBeNull()
    let title = 'first'
    registerStudioTools(api({ snapshot: () => snapshot({ title }) }))
    title = 'second'
    expect(readStudioSnapshot()!.title).toBe('second')
  })

  it('applyStudioDescription writes only when a canvas is selected', () => {
    expect(applyStudioDescription('x')).toBe(false)
    const tools = api({ snapshot: vi.fn(() => null) })
    registerStudioTools(tools)
    expect(applyStudioDescription('x')).toBe(false)
    expect(tools.setPrompt).not.toHaveBeenCalled()
    const ready = api()
    registerStudioTools(ready)
    expect(applyStudioDescription('new text')).toBe(true)
    expect(ready.setPrompt).toHaveBeenCalledWith('new text')
  })

  it('formatStudioContext describes the canvas, its description and regions', () => {
    expect(formatStudioContext(null)).toBeUndefined()
    expect(formatStudioContext(snapshot({ description: '  ' }))).toBe(
      ['The user is working on the Studio canvas "Poster" (1024×768).', 'Its description is empty.', 'It has no regions.'].join('\n'),
    )
    const text = formatStudioContext(
      snapshot({
        description: '  A cat poster  ',
        regions: [
          { kind: 'text', caption: 'title', text: 'MEOW', visible: true },
          { kind: 'object', caption: ' ', visible: false },
          { kind: 'text', caption: 'empty text', visible: true },
        ],
      }),
    )!
    expect(text.split('\n')).toEqual([
      'The user is working on the Studio canvas "Poster" (1024×768).',
      'Its description currently reads:',
      'A cat poster',
      'Its regions, in order:',
      '1. text: title [text: MEOW]',
      '2. object: (no caption) (hidden)',
      '3. text: empty text',
    ])
  })

  it('formatStudioContext lists the project so a set stays in view', () => {
    const text = formatStudioContext(
      snapshot({
        project: {
          name: '春季海报',
          selectedId: 'c2',
          canvases: [
            { id: 'c1', title: '封面', kind: 'layout', width: 864, height: 1152, jobState: 'succeeded' },
            { id: 'c2', title: '内页', kind: 'layout', width: 864, height: 1152, jobState: 'running' },
          ],
        },
      }),
    )!
    expect(text.split('\n').slice(0, 5)).toEqual([
      'The project "春季海报" has 2 canvases:',
      '- c1 · 封面 · layout · 864×1152 · succeeded',
      '- c2 · 内页 · layout · 864×1152 · running (selected)',
      'The user is working on "Poster" (1024×768).',
      'Its description currently reads:',
    ])
  })
})
