import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { request as httpRequest } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import { createBuiltinMainDispatcher, createBuiltinMainHandlers, createMainCapabilityDispatcher } from '../../../src/main/capabilities'
import { sha256Text } from '@shared/capabilities'
import {
  MCP_PROBLEM_REPORT_INSTRUCTIONS,
  MCP_PROTOCOL_VERSION,
  bodyLimitFor,
  bodyTooLarge,
  structuredToolError,
  createMcpServer,
  getActiveMcpServer,
  startMcpServer,
  stopMcpServer,
} from '../../../src/main/mcp/server'

describe('MCP request body limits', () => {
  it('allows 8 MiB only for bot.agent.run and returns a structured oversize error', () => {
    expect(bodyLimitFor({ method: 'tools/call', params: { name: 'bot.agent.run' } })).toBe(8 * 1024 * 1024)
    expect(bodyLimitFor({ method: 'tools/call', params: { name: 'studio.runs.generate' } })).toBe(4 * 1024 * 1024)
    expect(bodyLimitFor({ method: 'ping' })).toBe(4 * 1024 * 1024)
    expect(bodyLimitFor({ method: 'tools/call', params: { name: 'bot__agent__run' } })).toBe(8 * 1024 * 1024)
    expect(bodyLimitFor({ method: 'ping', params: { name: 'bot.agent.run' } })).toBe(4 * 1024 * 1024)
    expect(bodyTooLarge(8 * 1024 * 1024)).toMatchObject({
      code: 'E_BODY_TOO_LARGE',
      retryable: false,
      message: expect.stringContaining('8 MiB'),
    })
    const error = bodyTooLarge(4 * 1024 * 1024)
    expect(error).toMatchObject({ code: 'E_BODY_TOO_LARGE', message: expect.any(String), retryable: false, suggestion: expect.any(String) })
    for (const code of ['E_FEATURE_OFF', 'E_MOSS_BOT_BUSY', 'E_UNATTENDED_APPROVAL', 'E_TIMEOUT', 'E_BODY_TOO_LARGE', 'E_AGENT_PATH']) {
      expect(structuredToolError(code, 'failure')).toMatchObject({
        code,
        message: 'failure',
        retryable: expect.any(Boolean),
        suggestion: expect.any(String),
      })
    }
  })
})
it('never accepts client approval or reuses client ids, and hashes the returned guide', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'moss-mcp-security-'))
  const dispatcher = createBuiltinMainDispatcher()
  const execute = vi.spyOn(dispatcher, 'execute').mockResolvedValue({ ok: true, data: {} } as never)
  const server = await createMcpServer({ dispatcher, discoveryPath: join(dir, 'mcp-server.json') })
  try {
    for (const name of ['models.catalog.installed', 'models.catalog.installed', 'system.guide.read']) {
      const response = await fetch(server.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${server.token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, _meta: { approved: true } } }),
      })
      const body = (await response.json()) as { result: { content: Array<{ text: string }> } }
      if (name === 'system.guide.read') {
        const guide = JSON.parse(body.result.content[0].text)
        expect(guide.digest).toBe(sha256Text(guide.markdown))
      }
    }
    const calls = execute.mock.calls.map(([call]) => call)
    expect(calls.every((call) => !('approved' in call))).toBe(true)
    expect(new Set(calls.map((call) => call.callId)).size).toBe(3)
    expect(calls.every((call) => /^mcp-[0-9a-f-]{36}$/.test(call.callId!))).toBe(true)
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

it('serves authenticated loopback discovery, six resources and two prompts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'moss-mcp-'))
  const dispatcher = createMainCapabilityDispatcher({
    mainHandlers: createBuiltinMainHandlers(),
    readFlags: () => ({ remoteHostsEnabled: true, workerHostsEnabled: true }),
  })
  const server = await createMcpServer({ dispatcher, discoveryPath: join(dir, 'mcp-server.json') })
  try {
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:/)
    expect(server.token.length).toBeGreaterThanOrEqual(43)
    const discovery = JSON.parse(await readFile(server.discoveryPath, 'utf8'))
    expect(discovery.token).toBe(server.token)
    const request = (method: string, token = server.token) =>
      fetch(server.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: {} }),
      })
    expect((await request('ping', 'invalid')).status).toBe(401)
    const resources = (await (await request('resources/list')).json()) as { result: { resources: unknown[] } }
    expect(resources.result.resources).toHaveLength(6)
    const prompts = (await (await request('prompts/list')).json()) as { result: { prompts: unknown[] } }
    expect(prompts.result.prompts).toHaveLength(2)
    const tools = (await (await request('tools/list')).json()) as { result: { tools: Array<{ name: string }> } }
    expect(tools.result.tools.some((tool) => tool.name === 'models__catalog__installed')).toBe(true)
    for (const action of ['list', 'test', 'status', 'models_list', 'loras_list', 'lora_register', 'select']) {
      expect(tools.result.tools.some((tool) => tool.name === `remote__hosts__${action}`)).toBe(true)
    }
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

/** A raw HTTP request (fetch cannot set Host), resolving to the status and body. */
function post(
  url: string,
  body: unknown,
  headers: Record<string, string>,
  method = 'POST',
  signal?: AbortSignal,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method, headers, signal }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => (text += chunk))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }))
    })
    req.on('error', reject)
    req.end(method === 'POST' ? JSON.stringify(body) : undefined)
  })
}

describe('MCP server: who may connect and what they may call', () => {
  async function withServer(
    run: (
      server: Awaited<ReturnType<typeof createMcpServer>>,
      dispatcher: ReturnType<typeof createMainCapabilityDispatcher>,
    ) => Promise<void>,
  ): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), 'moss-mcp-guard-'))
    const dispatcher = createMainCapabilityDispatcher({
      mainHandlers: createBuiltinMainHandlers(),
      readFlags: () => ({ mossBotDelegateEnabled: true }),
    })
    const server = await createMcpServer({ dispatcher, discoveryPath: join(dir, 'mcp-server.json') })
    try {
      await run(server, dispatcher)
    } finally {
      await server.stop()
      await rm(dir, { recursive: true, force: true })
    }
  }
  const auth = (server: { token: string }) => ({ 'content-type': 'application/json', authorization: `Bearer ${server.token}` })
  const rpc = async (server: { url: string; token: string }, method: string, params: unknown = {}) =>
    JSON.parse((await post(server.url, { jsonrpc: '2.0', id: 1, method, params }, auth(server))).body) as {
      result: Record<string, unknown> & { isError?: boolean; content?: Array<{ text: string }> }
    }

  it('refuses a request from a web page (Origin) or under another host name, and keeps /health behind the token', async () => {
    await withServer(async (server) => {
      const ping = { jsonrpc: '2.0', id: 1, method: 'ping' }
      expect((await post(server.url, ping, { ...auth(server), origin: 'https://evil.example' })).status).toBe(403)
      expect((await post(server.url, ping, { ...auth(server), host: `rebind.example:${server.port}` })).status).toBe(403)
      expect((await post(server.url, ping, auth(server))).status).toBe(200)
      const health = server.url.replace(/\/mcp$/, '/health')
      expect((await post(health, null, {}, 'GET')).status).toBe(401)
      expect((await post(health, null, auth(server), 'GET')).status).toBe(200)
    })
  })

  it('exposes exactly the bot tools through the bot-only profile without bypassing auth', async () => {
    await withServer(async (server) => {
      const url = `${server.url}?profile=bot-only`
      expect((await post(url, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, {})).status).toBe(401)
      const response = JSON.parse((await post(url, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, auth(server))).body)
      expect(response.result.tools.map((tool: { name: string }) => tool.name).sort()).toEqual([
        'bot__agent__cancel',
        'bot__agent__run',
        'bot__agent__status',
      ])
      expect((await post(`${server.url}?profile=unknown`, { jsonrpc: '2.0', id: 1, method: 'ping' }, auth(server))).status).toBe(400)
      expect((await rpc(server, 'tools/list')).result.tools).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: 'studio__board__read_context' })]),
      )
    })
  })

  it('polls only running delegations and preserves task outputs and errors', async () => {
    await withServer(async (server, dispatcher) => {
      const execute = vi.spyOn(dispatcher, 'execute')
      const taskId = 'delegated'
      const call = async (name: string, task: object, ok = true) => {
        execute.mockResolvedValueOnce({ ok, content: JSON.stringify({ taskId, ...task }) })
        const response = await rpc(server, 'tools/call', {
          name,
          arguments: name.endsWith('run') ? { prompt: 'draw', wait: false } : { taskId },
        })
        return JSON.parse(response.result.content![0].text)
      }
      const next = { tool: 'bot__agent__status', args: { taskId }, pollAfterMs: 2000 }
      for (const name of ['bot__agent__run', 'bot__agent__status']) {
        expect(await call(name, { status: 'running' })).toMatchObject({ next })
      }
      const completed = await call(next.tool, { status: 'completed', outputs: ['picture'] })
      expect(completed).toMatchObject({ outputs: ['picture'], hints: [expect.stringContaining('outputs')] })
      expect(completed).not.toHaveProperty('next')
      const error = 'E_TIMEOUT: deadline'
      expect(await call(next.tool, { status: 'error', error })).toMatchObject({
        error,
        code: 'E_TIMEOUT',
        retryable: true,
        suggestion: expect.any(String),
      })
      expect(await call(next.tool, { code: 'E_FEATURE_OFF', error: 'disabled' }, false)).toMatchObject({
        message: 'disabled',
        retryable: false,
        suggestion: expect.stringContaining('Enable'),
      })
    })
  })

  it('emits studio handoff hints only on ready or actionable outcomes, never on failures or proposals', async () => {
    await withServer(async (server, dispatcher) => {
      const execute = vi.spyOn(dispatcher, 'execute')
      const call = async (name: string, payload: object, ok = true) => {
        execute.mockResolvedValueOnce({ ok, content: JSON.stringify(payload) })
        const response = await rpc(server, 'tools/call', { name, arguments: {} })
        return JSON.parse(response.result.content![0].text) as { hints: string[] }
      }

      // Diagnose: ready selected canvas hints generate; ready unselected hints select_canvas; blocked omits generate.
      expect((await call('studio__board__diagnose', { ready: true, selected: true, blockers: [] })).hints).toEqual([
        'studio__runs__generate',
      ])
      expect((await call('studio__board__diagnose', { ready: true, selected: false, blockers: [] })).hints).toEqual([
        'studio__board__select_canvas',
      ])
      const blocked = await call('studio__board__diagnose', {
        ready: false,
        selected: true,
        blockers: [{ id: 'worker-models', message: 'unread' }],
      })
      expect(blocked.hints).toEqual(['Resolve blockers before generating.'])
      expect(blocked.hints).not.toContain('studio__runs__generate')

      const waiting = await call('studio__board__diagnose', { ready: false, selected: true, blocked: true, blockers: [] })
      expect(waiting.hints).toEqual(['Wait for active generation to finish or cancel it before generating.'])
      expect(waiting.hints).not.toContain('studio__runs__generate')

      // Failed or proposed calls suppress normal follow-up hints.
      const failedImport = await call('studio__projects__import_image', { error: 'E_AGENT_PATH: missing' }, false)
      expect(failedImport.hints).not.toContain('studio__wires__connect')
      expect(failedImport.hints).toHaveLength(1)

      const proposed = await call('studio__wires__configure_init', { proposed: { tool: 'studio.wires.configure_init' } })
      expect(proposed.hints).toEqual([])

      // Generate hints system__jobs__get only when a jobId was returned.
      expect((await call('studio__runs__generate', { queued: true, jobId: 'job-1' })).hints).toEqual(['system__jobs__get'])
      expect((await call('studio__runs__generate', { queued: false })).hints).toEqual([])

      // Library list hints read_image only when non-empty.
      expect((await call('library__assets__list', { items: [] })).hints).toEqual([])
      expect((await call('library__assets__list', { items: [{ path: 'a.png' }] })).hints).toEqual(['library__assets__read_image'])

      // Wires connect hints only the matching role's configure tool.
      expect((await call('studio__wires__connect', { role: 'init' })).hints).toEqual(['studio__wires__configure_init'])
      expect((await call('studio__wires__connect', { role: 'reference' })).hints).toEqual(['studio__wires__configure_references'])
      expect((await call('studio__wires__connect', { role: 'control' })).hints).toEqual(['studio__wires__configure_control'])
      expect((await call('studio__wires__connect', { role: 'style' })).hints).toEqual([])
    })
  })

  it('returns a 413 response just above the standard body limit', async () => {
    await withServer(async (server) => {
      const oversized = { jsonrpc: '2.0', id: 1, method: 'ping', padding: 'x'.repeat(4 * 1024 * 1024 + 1) }
      const response = await post(server.url, oversized, auth(server))
      expect(response.status).toBe(413)
      expect(JSON.parse(response.body).error.data).toMatchObject({
        code: 'E_BODY_TOO_LARGE',
        retryable: false,
        suggestion: expect.any(String),
      })
    })
  })
  it('answers initialize with a protocol version it speaks', async () => {
    await withServer(async (server) => {
      expect((await rpc(server, 'initialize', { protocolVersion: '2024-11-05' })).result.protocolVersion).toBe('2024-11-05')
      expect((await rpc(server, 'initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion).toBe(MCP_PROTOCOL_VERSION)
    })
  })

  it('never offers the ask cards, which only the 助手 chat shows, whatever the profile', async () => {
    await withServer(async (server) => {
      for (const profile of ['compact', 'atomic'] as const) {
        server.setProfile(profile)
        const tools = (await rpc(server, 'tools/list')).result.tools as Array<{ name: string }>
        expect(tools.some((tool) => tool.name.startsWith('studio__ask'))).toBe(false)
        expect(tools.length).toBeGreaterThan(0)
      }
    })
  })

  it('serves the audit trail only to a profile that offers the tool that reads it', async () => {
    await withServer(async (server) => {
      server.setProfile('custom', ['models.catalog'])
      expect(await rpc(server, 'resources/read', { uri: 'mossstudio://audit/recent' })).toHaveProperty('error')
      server.setProfile('atomic')
      expect(await rpc(server, 'resources/read', { uri: 'mossstudio://audit/recent' })).toHaveProperty('result')
    })
  })

  it('refuses a tool the active profile does not offer, even one the registry has', async () => {
    await withServer(async (server) => {
      server.setProfile('custom', ['models.catalog'])
      const refused = (await rpc(server, 'tools/call', { name: 'manga__series__list' })).result
      expect(refused.isError).toBe(true)
      expect(refused.content![0]!.text).toContain('不在当前开放的工具里')
      expect((await rpc(server, 'tools/call', { name: 'models__control_adapters__list' })).result.isError).toBe(false)
    })
  })

  it('gates MCP problem-reporting instructions, tool, active skill, and /health skillDigest on agentProblemReportEnabled', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'moss-mcp-feedback-'))
    let flag = false
    const dispatcher = createMainCapabilityDispatcher({
      mainHandlers: {
        ...createBuiltinMainHandlers(),
        'system.feedback.report_problem': async () => ({ reported: true, receiptId: 'mcp-1', deduplicated: false }),
      },
      readFlags: () => ({ agentProblemReportEnabled: flag }),
    })
    const server = await createMcpServer({ dispatcher, discoveryPath: join(dir, 'mcp-server.json') })
    try {
      const healthUrl = server.url.replace(/\/mcp$/, '/health')
      const initOff = await rpc(server, 'initialize', { protocolVersion: MCP_PROTOCOL_VERSION })
      expect(String(initOff.result.instructions)).not.toContain(MCP_PROBLEM_REPORT_INSTRUCTIONS)
      const toolsOff = (await rpc(server, 'tools/list')).result.tools as Array<{ name: string }>
      expect(toolsOff.some((tool) => tool.name === 'system__feedback__report_problem')).toBe(false)
      const skillOff = (await rpc(server, 'resources/read', { uri: 'mossstudio://skill/active' })).result.contents as Array<{
        text: string
      }>
      expect(skillOff[0]!.text).not.toContain('system.feedback.report_problem')
      const refused = (await rpc(server, 'tools/call', { name: 'system__feedback__report_problem', arguments: {} })).result
      expect(refused.isError).toBe(true)
      const digestOff = (JSON.parse((await post(healthUrl, null, auth(server), 'GET')).body) as { skillDigest: string }).skillDigest

      flag = true
      const initOn = await rpc(server, 'initialize', { protocolVersion: MCP_PROTOCOL_VERSION })
      expect(String(initOn.result.instructions)).toContain(MCP_PROBLEM_REPORT_INSTRUCTIONS)
      const toolsOn = (await rpc(server, 'tools/list')).result.tools as Array<{
        name: string
        annotations?: Record<string, boolean>
      }>
      const reportTool = toolsOn.find((tool) => tool.name === 'system__feedback__report_problem')
      expect(reportTool).toBeDefined()
      expect(reportTool?.annotations).toEqual({
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      })
      const skillOn = (await rpc(server, 'resources/read', { uri: 'mossstudio://skill/active' })).result.contents as Array<{
        text: string
      }>
      expect(skillOn[0]!.text).toContain('system.feedback.report_problem')
      const digestOn = (JSON.parse((await post(healthUrl, null, auth(server), 'GET')).body) as { skillDigest: string }).skillDigest
      expect(digestOn).not.toBe(digestOff)

      const called = (
        await rpc(server, 'tools/call', {
          name: 'system__feedback__report_problem',
          arguments: {
            category: 'tool_error',
            summary: 'Broken MCP tool output',
            operation: 'submit',
            stage: 'response',
            outcome: 'failed',
          },
        })
      ).result
      expect(called.isError).toBe(false)
      expect(JSON.parse(called.content![0]!.text)).toEqual({ reported: true, receiptId: 'mcp-1', deduplicated: false })
    } finally {
      await server.stop()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('drops a call still waiting for approval when the client hangs up', async () => {
    await withServer(async (server, dispatcher) => {
      let waiting: AbortSignal | undefined
      dispatcher.requestApproval = (_request, signal) =>
        new Promise((resolve) => {
          waiting = signal
          signal?.addEventListener('abort', () => resolve(false))
        })
      const hangUp = new AbortController()
      const call = post(
        server.url,
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'models__catalog__delete', arguments: { kind: 'model', id: 'y' } } },
        auth(server),
        'POST',
        hangUp.signal,
      ).catch(() => null)
      await vi.waitFor(() => expect(waiting).toBeDefined())
      expect(waiting!.aborted).toBe(false)
      hangUp.abort()
      await call
      await vi.waitFor(() => expect(waiting!.aborted).toBe(true))
    })
  })
})

it('starts one server when two callers start it at the same time', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'moss-mcp-once-'))
  const dispatcher = createMainCapabilityDispatcher({ mainHandlers: {}, readFlags: () => ({ mossBotDelegateEnabled: true }) })
  try {
    const [a, b] = await Promise.all([
      startMcpServer({ dispatcher, discoveryPath: join(dir, 'a.json') }),
      startMcpServer({ dispatcher, discoveryPath: join(dir, 'b.json') }),
    ])
    expect(a).toBe(b)
    expect(getActiveMcpServer()).toBe(a)
  } finally {
    await stopMcpServer()
    await rm(dir, { recursive: true, force: true })
  }
})
