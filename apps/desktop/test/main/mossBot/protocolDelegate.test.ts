import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createBuiltinMainDispatcher, createBuiltinMainHandlers } from '@main/capabilities'
import { flushCapabilityAudit } from '@main/capabilities/audit'
import { paths } from '@main/lib/paths'
import { createMcpServer } from '@main/mcp/server'
import * as model from '@main/mossBot/modelBridge'
import * as rpc from '@main/mossBot/ompRpcClient'
import { handleDelegation, stopDelegations } from '@main/mossBot/protocolDelegate'
import * as service from '@main/mossBot/service'
import { configureMossBotHost, sendMossBotMessage, stopMossBot } from '@main/mossBot/service'
import {
  MAIN_THREAD_ID,
  listMossBotEventsSince,
  loadMossBotState,
  resetMossBotStateStore,
  setMossBotPermissionModeState,
  setMossBotSelfEditState,
} from '@main/mossBot/stateStore'
import { updateSettings } from '@main/services/settings'
import * as supervisor from '@main/services/supervisor'
import type { JobRecord } from '@shared/types'
import { useTempDataRoot } from '../../helpers/tempDir'

const root = useTempDataRoot()
const dispatcher = createBuiltinMainDispatcher()
const jobs: JobRecord[] = []
const secret = randomUUID()
const approve = vi.fn(async () => true)
const renderer = vi.fn(async () => ({ ok: true, content: JSON.stringify({ queued: true, canvasId: 'result', jobId: 'draw' }) }))
const prompt = vi.fn(async (_message: string, _options?: { images?: rpc.OmpPromptImage[] }) => 'turn')
const stop = vi.fn(async () => undefined)
let host: rpc.OmpRpcClientOptions

beforeEach(async () => {
  vi.stubEnv('MOSSSTUDIO_TEST_APP_VERSION', '2.1.0')
  updateSettings({ mossBotEnabled: true, externalAgentsEnabled: true })
  await resetMossBotStateStore()
  setMossBotPermissionModeState('confirm')
  dispatcher.requestApproval = approve
  configureMossBotHost({ dispatcher, runInRenderer: renderer })
  jobs.length = 0
  vi.spyOn(supervisor, 'listJobs').mockImplementation(async () => [...jobs])
  vi.spyOn(supervisor, 'cancelJob').mockResolvedValue(null)
  vi.spyOn(model, 'probeOmpBinary').mockResolvedValue({
    found: true,
    path: 'local-omp',
    version: 'test',
    source: 'managed',
    launch: { command: 'fixture', prefixArgs: [], displayPath: 'fixture', source: 'managed' },
  })
  vi.spyOn(model, 'resolveMossBotModelDetailed').mockReturnValue({
    resolved: {
      provider: {
        id: 'local',
        name: 'test',
        kind: 'openai',
        baseUrl: 'https://example.invalid',
        model: 'art',
        temperature: 0,
        hasKey: true,
      },
      apiKey: secret,
      signature: 'fixture',
      followsMainModel: true,
    },
  })
  vi.spyOn(model, 'syncIsolatedOmpConfig').mockResolvedValue({
    providerKey: 'test',
    modelId: 'art',
    workspaceDir: root(),
    agentDir: root(),
    homeDir: root(),
    tempDir: root(),
    sessionsDir: root(),
  })
  vi.spyOn(rpc, 'createOmpRpcClient').mockImplementation((options) => {
    host = options
    return {
      alive: true,
      pid: undefined,
      protocolVersion: 2,
      start: async () => undefined,
      stop,
      prompt,
      getSessionStats: async () => ({}),
      getState: async () => ({}),
      abort: vi.fn(),
      compact: vi.fn(),
      setHostTools: vi.fn(),
      openSession: vi.fn(),
      steer: vi.fn(),
      setThinkingLevel: vi.fn(),
    }
  })
})

afterEach(async () => {
  await stopDelegations()
  await stopMossBot()
  await flushCapabilityAudit()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

async function call(action: string, args: Record<string, unknown> = {}, signal?: AbortSignal) {
  const result = await dispatcher.execute({ name: `bot.agent.${action}`, arguments: args, signal, source: 'external-agent' })
  return JSON.parse(result.content)
}

async function start(args: Record<string, unknown> = {}) {
  const count = prompt.mock.calls.length
  const task = await call('run', { prompt: '画一张图', wait: false, ...args })
  expect(task).toMatchObject({ status: 'running', taskId: expect.any(String) })
  await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(count + 1))
  return task
}

async function tool(name: string, args: Record<string, unknown> = {}) {
  const definition = host.tools!.find((item) => item.name === name)!
  const toolCallId = randomUUID()
  host.onToolStart!(toolCallId, name)
  const result = await definition.execute(args, { signal: new AbortController().signal, toolCallId, sendUpdate: vi.fn() })
  host.onToolEnd!(toolCallId, name, typeof result !== 'string' && !!result.isError)
  const text =
    typeof result === 'string'
      ? result
      : Array.isArray(result.content)
        ? result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n')
        : result.content
  return JSON.parse(text)
}

function finish(text = '完成') {
  host.onTextDelta!(text)
  host.onPromptResult!({ id: 'turn', status: 'completed', sessionSettled: true })
}

it('serves gated tools, versioned discovery and a redacted runtime over authenticated MCP', async () => {
  const server = await createMcpServer({ discoveryPath: join(root(), 'mcp-server.json') })
  const headers = { authorization: `Bearer ${server.token}`, 'content-type': 'application/json' }
  async function request(method: string, params = {}) {
    const response = await fetch(server.url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
    return ((await response.json()) as { result: { tools: { name: string }[]; content: { text: string }[]; isError: boolean } }).result
  }
  const names = async () =>
    (await request('tools/list')).tools.map((item: { name: string }) => item.name).filter((name: string) => name.startsWith('bot__'))
  try {
    const fields = { appVersion: '2.1.0', mossBotEnabled: true }
    expect(JSON.parse(await readFile(server.discoveryPath, 'utf8'))).toMatchObject(fields)
    expect(await (await fetch(new URL('/health', server.url), { headers })).json()).toMatchObject(fields)
    for (const profile of ['compact', 'full', 'atomic'] as const) {
      server.setProfile(profile)
      expect((await names()).sort()).toEqual(['bot__agent__cancel', 'bot__agent__run', 'bot__agent__status'])
    }
    const result = await request('tools/call', { name: 'bot__agent__status' })
    expect(JSON.parse(result.content[0].text)).toMatchObject({
      enabled: true,
      ready: true,
      appVersion: '2.1.0',
      runtime: { model: 'art', ompFound: true },
      activeTasks: [],
    })
    expect(result.content[0].text).not.toContain(secret)
    expect(result.content[0].text).not.toMatch(/apiKey|ompPath|providerId/)
    const run = await request('tools/call', { name: 'bot__agent__run', arguments: { prompt: 'draw', wait: false } })
    const { taskId } = JSON.parse(run.content[0].text)
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
    host.onTextDelta!(`working ${secret.slice(0, 10)}`)
    host.onTextDelta!(secret.slice(10))
    host.onToolStart!(secret, 'test')
    expect(JSON.stringify(listMossBotEventsSince(0).events)).not.toContain(secret.slice(0, 10))
    expect(JSON.stringify((await service.getMossBotState()).messages)).not.toContain(secret)
    const poll = await request('tools/call', { name: 'bot__agent__status', arguments: { taskId } })
    expect(poll.content[0].text).not.toContain(secret)
    expect(JSON.parse(poll.content[0].text)).toMatchObject({ status: 'running', replyText: 'working [REDACTED]' })
    const cancel = await request('tools/call', { name: 'bot__agent__cancel', arguments: { taskId } })
    expect(JSON.parse(cancel.content[0].text)).toMatchObject({ status: 'aborted' })
    updateSettings({ mossBotEnabled: false })
    server.refreshDiscovery()
    expect(JSON.parse(await readFile(server.discoveryPath, 'utf8')).mossBotEnabled).toBe(false)
    expect(await names()).toEqual([])
    expect((await request('tools/call', { name: 'bot__agent__run', arguments: { prompt: 'test' } })).isError).toBe(true)
    updateSettings({ mossBotEnabled: true, externalAgentsEnabled: false })
    expect(await names()).toEqual([])
  } finally {
    await server.stop()
  }
})

it('keeps worker turns isolated, refuses recursion and both approval routes without changing desktop policy', async () => {
  setMossBotSelfEditState(true)
  const task = await start()
  const state = loadMossBotState()
  expect(state.activeThreadId).toBe(MAIN_THREAD_ID)
  expect(task.threadId).not.toBe(MAIN_THREAD_ID)
  const names = host.tools!.map((item) => item.name)
  expect(names).toEqual(expect.arrayContaining(['moss_bot_memory_recall', 'moss_bot_skill_read', 'moss_bot_sticky_upsert']))
  for (const forbidden of ['moss_bot_memory_remember', 'moss_bot_memory_record_lesson', 'moss_bot_skill_save', 'moss_bot_skill_distill']) {
    expect(names).not.toContain(forbidden)
  }
  expect(state.threads.find((thread) => thread.id === task.threadId)).toMatchObject({ role: 'worker', projectKey: 'ext:default' })
  expect(
    host
      .tools!.map((item) => item.name)
      .filter((name) => /^(bot__agent__|moss_bot_memory_forget|moss_bot_delegate_task|moss_bot_studio_settings_update)/.test(name)),
  ).toEqual([])
  expect(dispatcher.list({ source: 'moss-bot' }).actions.some((action) => action.packId === 'bot.agent')).toBe(false)
  const action = dispatcher.registry.getAction('bot.agent.run')!.descriptor
  await expect(createBuiltinMainHandlers()[action.id]({}, { callId: 'test', action, source: 'moss-bot' })).rejects.toMatchObject({
    code: 'E_BOT_RECURSION',
  })
  expect(await tool('moss_pack_invoke', { actionId: 'bot.agent.run', args: { prompt: 'again' } })).toMatchObject({ code: 'E_NOT_FOUND' })
  expect(await tool('system__jobs__cancel', { id: 'other' })).toMatchObject({ code: 'E_UNATTENDED_APPROVAL' })
  expect(await tool('moss_pack_invoke', { actionId: 'system.jobs.cancel', args: { id: 'other' } })).toMatchObject({
    code: 'E_UNATTENDED_APPROVAL',
  })
  expect(approve).not.toHaveBeenCalled()
  expect(supervisor.cancelJob).not.toHaveBeenCalled()
  expect(state.permissionMode).toBe('confirm')
  await expect(sendMossBotMessage({ threadId: task.threadId, message: 'steer', steer: true })).rejects.toMatchObject({
    code: 'E_MOSS_BOT_THREAD',
  })
  finish(`完成 ${secret} Bearer abcdefg`)
  await vi.waitFor(async () =>
    expect(await call('status', { taskId: task.taskId })).toMatchObject({
      status: 'completed',
      replyText: '完成 [REDACTED] Bearer [REDACTED]',
    }),
  )
})

it('resumes a warm worker, rejects overlapping turns and rotates the session on reset', async () => {
  const first = await start({ sessionKey: 'cover_2' })
  const getThread = () => loadMossBotState().threads.find((item) => item.id === first.threadId)!
  const original = getThread().sessionId
  expect(await call('run', { prompt: 'next', sessionKey: 'cover_2', resetSession: true })).toMatchObject({ code: 'E_MOSS_BOT_BUSY' })
  finish()
  await vi.waitFor(async () => expect((await call('status', { taskId: first.taskId })).status).toBe('completed'))
  const second = await start({ sessionKey: 'cover_2' })
  expect(second.threadId).toBe(first.threadId)
  expect(rpc.createOmpRpcClient).toHaveBeenCalledTimes(1)
  finish()
  await vi.waitFor(async () => expect((await call('status', { taskId: second.taskId })).status).toBe('completed'))
  const third = await start({ sessionKey: 'cover_2', resetSession: true })
  expect(third.threadId).toBe(first.threadId)
  expect(getThread().sessionId).not.toBe(original)
  expect(host.args).toContain(getThread().sessionId)
  expect(loadMossBotState().messages[first.threadId]).toHaveLength(2)
  expect(stop).toHaveBeenCalledOnce()
  expect(rpc.createOmpRpcClient).toHaveBeenCalledTimes(2)
})

it('stages validated reference images and gives local paths to a text-only model', async () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d494844520000040000000300', 'hex')
  const resolution = model.resolveMossBotModelDetailed({ languageProviderId: 'local', mossBotProviderId: null })
  if (!resolution.resolved) throw new Error('fixture model missing')
  vi.spyOn(model, 'resolveMossBotModelDetailed').mockReturnValue({
    ...resolution,
    resolved: { ...resolution.resolved, provider: { ...resolution.resolved.provider, noImageInput: true } },
  })
  const result = await call('run', {
    prompt: '用这张图做图生图',
    wait: false,
    sessionKey: 'text-only-reference',
    referenceImages: [{ mime: 'image/png', dataUrl: 'data:image/png;base64,' + png.toString('base64') }],
  })
  await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
  expect(prompt.mock.calls[0][1]?.images).toEqual([])
  expect(prompt.mock.calls[0][0]).toContain('studio.projects.import_image')
  expect(prompt.mock.calls[0][0]).toContain(join(paths.mossBotAssets(), 'external-input'))
  finish()
  await vi.waitFor(async () => expect((await call('status', { taskId: result.taskId })).status).toBe('completed'))
})

it('negotiates image capabilities and falls back to intent captions without canvas import', async () => {
  const status = await call('status')
  expect(status.capabilities).toMatchObject({
    botAgentProtocolVersion: 1,
    intentImages: true,
    referenceImages: true,
    intentCaptions: true,
    refModes: ['auto', 'init', 'reference'],
    limits: { maxImages: 4, maxImageBytes: 4194304, maxTotalBytes: 5242880, maxCaptionChars: 1200 },
  })
  const png = Buffer.from('89504e470d0a1a0a0000000d494844520000040000000300', 'hex')
  const resolution = model.resolveMossBotModelDetailed({ languageProviderId: 'local', mossBotProviderId: null })
  if (!resolution.resolved) throw new Error('fixture model missing')
  vi.spyOn(model, 'resolveMossBotModelDetailed').mockReturnValue({
    ...resolution,
    resolved: { ...resolution.resolved, provider: { ...resolution.resolved.provider, noImageInput: true } },
  })
  const result = await call('run', {
    prompt: '理解图意',
    wait: false,
    sessionKey: 'intent-caption',
    intentImages: [{ mime: 'image/png', dataUrl: 'data:image/png;base64,' + png.toString('base64') }],
    intentCaptions: ['一只猫坐在窗边'],
  })
  await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
  expect(prompt.mock.calls[0][1]?.images).toEqual([])
  expect(prompt.mock.calls[0][0]).toContain('一只猫坐在窗边')
  expect(prompt.mock.calls[0][0]).toContain('不要把它们导入画板作为 init/reference')
  expect(prompt.mock.calls[0][0]).not.toContain('studio.projects.import_image')
  finish()
  await vi.waitFor(async () => expect((await call('status', { taskId: result.taskId })).vision_mode).toBe('caption-fallback'))
  expect(await call('status', { taskId: result.taskId })).toMatchObject({ intent_images_used: false, intent_image_count: 1 })
})

it('sends intent images as native vision blocks and reports their use', async () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d494844520000040000000300', 'hex')
  const result = await call('run', {
    prompt: '理解图意',
    wait: false,
    sessionKey: 'intent-native',
    intentImages: [{ mime: 'image/png', dataUrl: 'data:image/png;base64,' + png.toString('base64') }],
  })
  await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
  expect(prompt.mock.calls[0][1]?.images?.[0].data).toBe(png.toString('base64'))
  expect(prompt.mock.calls[0][0]).toContain('不要把它们导入画板作为 init/reference')
  expect(prompt.mock.calls[0][0]).not.toContain('studio.wires.connect')
  finish()
  await vi.waitFor(async () => expect((await call('status', { taskId: result.taskId })).status).toBe('completed'))
  expect(await call('status', { taskId: result.taskId })).toMatchObject({
    intent_images_used: true,
    intent_image_count: 1,
    vision_mode: 'native',
  })
})

it('keeps intent images as paths and warns when vision and captions are unavailable', async () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d494844520000040000000300', 'hex')
  const resolution = model.resolveMossBotModelDetailed({ languageProviderId: 'local', mossBotProviderId: null })
  if (!resolution.resolved) throw new Error('fixture model missing')
  vi.spyOn(model, 'resolveMossBotModelDetailed').mockReturnValue({
    ...resolution,
    resolved: { ...resolution.resolved, provider: { ...resolution.resolved.provider, noImageInput: true } },
  })
  const result = await call('run', {
    prompt: '理解图意',
    wait: false,
    sessionKey: 'intent-none',
    intentImages: [{ mime: 'image/png', dataUrl: 'data:image/png;base64,' + png.toString('base64') }],
  })
  await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
  expect(prompt.mock.calls[0][1]?.images).toEqual([])
  expect(prompt.mock.calls[0][0]).toContain('图未被你看见，只有路径，不要假装看过')
  finish()
  await vi.waitFor(async () => expect((await call('status', { taskId: result.taskId })).status).toBe('completed'))
  expect(await call('status', { taskId: result.taskId })).toMatchObject({
    intent_images_used: false,
    intent_image_count: 1,
    vision_mode: 'none',
  })
})

it('validates and removes staged intent images after completion', async () => {
  const malformed = await call('run', {
    prompt: '理解图意',
    intentImages: [{ mime: 'image/png', dataUrl: 'data:image/png;base64,not-an-image' }],
  })
  expect(malformed).toMatchObject({ status: 'error', error: expect.stringContaining('图片') })
  expect(prompt).not.toHaveBeenCalled()
  const png = Buffer.from('89504e470d0a1a0a0000000d494844520000040000000300', 'hex')
  const result = await call('run', {
    prompt: '理解图意',
    wait: false,
    sessionKey: 'intent-cleanup',
    intentImages: [{ mime: 'image/png', dataUrl: 'data:image/png;base64,' + png.toString('base64') }],
  })
  await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
  const stagedPath = prompt.mock.calls[0][0]
    .split('\n')
    .find((line) => line.startsWith('1. ') && line.includes('external-input'))
    ?.slice(3)
  if (!stagedPath) throw new Error('staged path missing from intent context')
  expect(await readFile(stagedPath)).toEqual(png)
  finish()
  await vi.waitFor(async () => expect((await call('status', { taskId: result.taskId })).status).toBe('completed'))
  await expect(readFile(stagedPath)).rejects.toMatchObject({ code: 'ENOENT' })
})
it('keeps conditions out of vision blocks and intent paths out of wiring instructions', async () => {
  const image = {
    mime: 'image/png',
    dataUrl: 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a0000000d494844520000040000000300', 'hex').toString('base64'),
  }
  const result = call('run', { prompt: 'mixed', intentImages: [image], referenceImages: [image] })
  await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
  const [text, options] = prompt.mock.calls[0]
  expect(options?.images).toHaveLength(1)
  const [intent, conditions] = text.split('[Validated local image paths]')
  expect(conditions).toContain('studio.wires.connect')
  const names = text.match(/[a-f0-9]{32}.png/g) ?? []
  expect(new Set(names).size).toBe(2)
  expect(intent).toContain(names[0])
  expect(conditions).not.toContain(names[0])
  finish()
  expect(await result).toMatchObject({ status: 'completed', intent_image_count: 1, vision_mode: 'native' })
})

it('rejects mixed payloads over 5 MiB and removes partially staged inputs', async () => {
  const bytes = Buffer.alloc(3 * 1024 * 1024)
  bytes.write('89504e470d0a1a0a0000000d494844520000040000000300', 'hex')
  const image = { mime: 'image/png', dataUrl: 'data:image/png;base64,' + bytes.toString('base64') }
  expect(await call('run', { prompt: 'mixed', intentImages: [image], referenceImages: [image] })).toMatchObject({
    status: 'error',
    error: expect.stringContaining('5 MB'),
  })
  expect(await readdir(join(paths.mossBotAssets(), 'external-input'))).toEqual([])
  expect(await call('run', { prompt: 'mismatch', intentImages: [image], intentCaptions: [] })).toMatchObject({
    status: 'error',
    error: expect.stringContaining('一一对应'),
  })
  expect(prompt).not.toHaveBeenCalled()
})

it('enforces the combined image count for intent and condition images', async () => {
  const image = { mime: 'image/png', dataUrl: 'data:image/png;base64,not-decoded-because-over-limit' }
  const result = await call('run', {
    prompt: 'understand',
    wait: true,
    intentImages: [image, image, image],
    referenceImages: [image, image],
  })
  expect(result).toMatchObject({ status: 'error', error: expect.stringContaining('最多提交 4 张图片') })
})
it('rejects malformed and oversized reference image payloads before delegation', async () => {
  const malformed = await call('run', {
    prompt: 'draw',
    referenceImages: [{ mime: 'image/png', dataUrl: 'data:image/png;base64,not-an-image' }],
  })
  expect(malformed).toMatchObject({ status: 'error', error: expect.stringContaining('图片') })
  expect(prompt).not.toHaveBeenCalled()
})

it.each([true, false])('wait=%s tracks delayed jobs, excludes unrelated files and reads actual PNG metadata', async (wait) => {
  const png = Buffer.from('89504e470d0a1a0a0000000d494844520000040000000300', 'hex')
  const path = join(paths.outputs(), 'image.png')
  const outside = join(root(), 'private', 'outside.png')
  await mkdir(paths.outputs(), { recursive: true })
  await mkdir(join(root(), 'private'))
  await symlink(join(root(), 'private'), join(paths.outputs(), 'link'), 'junction')
  await Promise.all([writeFile(path, png), writeFile(outside, png)])
  jobs.push({ id: 'previous', canvasId: 'result', state: 'running' } as JobRecord)
  const result = call('run', { prompt: 'draw', wait, attachments: [path] })
  await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
  expect(prompt.mock.calls[0][1]?.images?.[0].data).toBe(png.toString('base64'))
  const { taskId } = (await call('status')).activeTasks[0]
  if (!wait) {
    expect(await result).toMatchObject({ taskId, status: 'running' })
    renderer.mockResolvedValueOnce({ ok: true, content: JSON.stringify({ queued: true, canvasId: 'result' }) })
  }
  expect(await tool('studio__runs__generate')).toMatchObject({ queued: true })
  expect(renderer).toHaveBeenCalledOnce()
  finish()
  const job = {
    id: 'draw',
    canvasId: 'result',
    state: 'running',
    stage: 'denoise',
    outputs: [{ path }, { path: outside }, { path: join(paths.outputs(), 'link', 'outside.png') }],
  } as JobRecord
  jobs.push(job, { id: 'someone-else', state: 'running' } as JobRecord)
  await vi.waitFor(async () => expect((await call('status', { taskId })).replyText).toBe('完成'))
  expect((await call('status', { taskId })).status).toBe('running')
  job.state = 'succeeded'
  await vi.waitFor(async () => expect((await call('status', { taskId })).status).toBe('completed'))
  const completed = wait ? await result : await call('status', { taskId })
  expect(completed.toolsUsed).toMatchObject([{ name: 'studio__runs__generate', status: 'ok' }])
  expect(completed.outputs).toEqual([
    {
      path,
      jobId: 'draw',
      canvasId: 'result',
      file: 'image.png',
      width: 1024,
      height: 768,
      bytes: png.length,
      sha256: createHash('sha256').update(png).digest('hex'),
    },
  ])
})

it.each([true, false])('stops only the delegated turn and its own jobs (cancelJobs=%s)', async (cancelJobs) => {
  const { taskId } = await start()
  await tool('studio__runs__generate')
  jobs.push({ id: 'draw', state: 'queued' } as JobRecord, { id: 'other', state: 'running' } as JobRecord)
  expect(await call('cancel', { taskId, ...(cancelJobs ? {} : { cancelJobs }) })).toMatchObject({ status: 'aborted' })
  expect(stop).toHaveBeenCalledOnce()
  expect(supervisor.cancelJob).toHaveBeenCalledTimes(cancelJobs ? 1 : 0)
  if (cancelJobs) expect(supervisor.cancelJob).toHaveBeenCalledWith('draw')
  expect((await call('status')).activeTasks).toEqual([])
})

it('cancels a submission acknowledged only after the worker has been stopped', async () => {
  const { taskId } = await start()
  let acknowledge!: () => void
  renderer.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        acknowledge = () => resolve({ ok: true, content: JSON.stringify({ queued: true, jobId: 'late' }) })
      }),
  )
  const submission = tool('studio__runs__generate')
  await vi.waitFor(() => expect(renderer).toHaveBeenCalledOnce())
  expect(await call('cancel', { taskId })).toMatchObject({ status: 'aborted' })
  jobs.push({ id: 'late', state: 'queued' } as JobRecord)
  acknowledge()
  await submission
  await vi.waitFor(() => expect(supervisor.cancelJob).toHaveBeenCalledWith('late'))
})

it('reports failed generation instead of accepting a successful text reply, and scrubs diagnostics', async () => {
  const { taskId } = await start()
  await tool('studio__runs__generate')
  jobs.push({ id: 'draw', state: 'failed', error: { code: 'E_TEST', message: 'failed Bearer abcdefg' } } as JobRecord)
  finish()
  await vi.waitFor(async () =>
    expect(await call('status', { taskId })).toMatchObject({
      status: 'error',
      error: 'E_JOB_FAILED: failed Bearer [REDACTED]',
      replyText: '完成',
      outputs: [],
    }),
  )
  expect(supervisor.cancelJob).not.toHaveBeenCalled()
})

it('retains at most 100 tasks without evicting an older live turn', async () => {
  const running = await start({ sessionKey: 'retained' })
  vi.spyOn(service, 'runProtocolTurn').mockResolvedValue({
    status: 'completed',
    message: {
      id: 'reply',
      threadId: 'fixture',
      role: 'assistant',
      text: 'ok',
      createdAt: new Date().toISOString(),
    },
  })
  const ids: string[] = []
  for (let index = 0; index < 100; index++) {
    const task = await handleDelegation('bot.agent.run', { prompt: 'test' })
    if (!('taskId' in task)) throw new Error('No taskId')
    ids.push(task.taskId)
  }
  expect(await call('status', { taskId: ids[0] })).toMatchObject({ code: 'E_TASK_NOT_FOUND' })
  expect(await call('status', { taskId: ids[1] })).toMatchObject({ status: 'completed' })
  expect(await call('status', { taskId: running.taskId })).toMatchObject({ status: 'running' })
})

it('rejects invalid contracts, missing tasks and non-gallery attachments', async () => {
  for (const sessionKey of ['', 'a/b', 'main!', '../', ' hello', 'x'.repeat(49)]) {
    expect(await call('run', { prompt: 'test', sessionKey })).toHaveProperty('error')
  }
  for (const invalid of [
    { prompt: '' },
    { prompt: 'x'.repeat(6001) },
    { timeoutMs: 4999 },
    { timeoutMs: 480001 },
    { attachments: Array(5).fill('x') },
    { selfEditEnabled: true },
  ]) {
    expect(await call('run', { prompt: 'test', ...invalid })).toHaveProperty('error')
  }
  expect(await call('status', { taskId: 'missing' })).toMatchObject({ code: 'E_TASK_NOT_FOUND' })
  const outside = join(root(), 'private.png')
  await writeFile(outside, 'private')
  expect(await call('run', { prompt: 'test', attachments: [outside] })).toMatchObject({
    status: 'error',
    error: expect.stringContaining('E_AGENT_PATH'),
  })
  expect(rpc.createOmpRpcClient).not.toHaveBeenCalled()
})

it('honors disconnection and a single deadline across the turn and generation', async () => {
  const caller = new AbortController()
  const pending = call('run', { prompt: 'test' }, caller.signal)
  await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
  caller.abort()
  expect(await pending).toMatchObject({ status: 'aborted' })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const timed = call('run', { prompt: 'slow', timeoutMs: 5000 })
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(2))
    await tool('studio__runs__generate')
    jobs.push({ id: 'draw', state: 'starting' } as JobRecord)
    finish()
    await vi.advanceTimersByTimeAsync(5000)
    expect(await timed).toMatchObject({ status: 'error', error: expect.stringContaining('E_TIMEOUT') })
    expect(supervisor.cancelJob).toHaveBeenCalledWith('draw')
  } finally {
    vi.useRealTimers()
  }
})
