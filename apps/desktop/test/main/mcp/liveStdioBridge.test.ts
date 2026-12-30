import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, describe, expect, it } from 'vitest'
import { createBuiltinMainDispatcher, ExternalSessionRegistry } from '@main/capabilities'
import { createMcpServer, type McpServerInstance } from '@main/mcp/server'
import { DEFAULT_EXTERNAL_AGENT_POLICY, type ExternalAgentPolicy } from '@shared/externalAgentPolicy'
import { useTempDataRoot } from '../../helpers/tempDir'

useTempDataRoot()

const BRIDGE_SCRIPT = resolve(import.meta.dirname, '../../../../../tools/mcp/mossstudio-mcp-stdio.mjs')

interface JsonRpcResponse {
  jsonrpc: '2.0'
  id?: number
  result?: unknown
  error?: { code: number; message: string }
}

class LiveStdioAgentClient {
  private readonly proc: ChildProcessWithoutNullStreams
  private readonly pending = new Map<number, (msg: JsonRpcResponse) => void>()
  private nextId = 1

  constructor(env: Record<string, string>) {
    this.proc = spawn(process.execPath, [BRIDGE_SCRIPT], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const rl = createInterface({ input: this.proc.stdout })
    rl.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      try {
        const msg = JSON.parse(trimmed) as JsonRpcResponse
        if (typeof msg.id === 'number') {
          const resolver = this.pending.get(msg.id)
          if (resolver) {
            this.pending.delete(msg.id)
            resolver(msg)
          }
        }
      } catch {
        // ignore non-JSON diagnostic lines
      }
    })
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<JsonRpcResponse> {
    const id = this.nextId++
    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Timeout waiting for stdio MCP response to ${method}`))
      }, 10_000)
      this.pending.set(id, (msg) => {
        clearTimeout(timer)
        resolvePromise(msg)
      })
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  close(): void {
    this.proc.kill()
  }
}

describe('live external agent E2E: real mossstudio-mcp-stdio.mjs <-> real loopback HTTP MCP <-> unified runtime', () => {
  let server: McpServerInstance | null = null
  let client: LiveStdioAgentClient | null = null
  let tempRoot: string | null = null

  afterEach(async () => {
    client?.close()
    client = null
    if (server) {
      await server.stop()
      server = null
    }
    if (tempRoot) {
      rmSync(tempRoot, { recursive: true, force: true })
      tempRoot = null
    }
  })

  it('discovers mcp-server.json, runs initialize/tools/list/board__inspect, enforces memory off->write persistence, and auto-recovers after session revoke', async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'moss-live-stdio-'))
    const discoveryPath = join(tempRoot, 'mcp-server.json')

    let policy: ExternalAgentPolicy = {
      ...DEFAULT_EXTERNAL_AGENT_POLICY,
      permissionMode: 'auto',
      memoryAccess: 'off',
      memoryScopes: ['project'],
      projectBinding: 'follow',
      delivery: 'lazy',
      domainIds: ['board', 'workspace', 'project', 'memory', 'skills', 'gateway'],
    }
    const sessions = new ExternalSessionRegistry()
    sessions.setActiveStudioProject({ id: 'proj-live-1', name: 'Live Test Project' })

    const dispatcher = createBuiltinMainDispatcher()
    server = await createMcpServer({
      dispatcher,
      discoveryPath,
      useUnifiedCatalog: true,
      getPolicy: () => policy,
      sessions,
      runInRenderer: async (call) => {
        if (call.name === 'studio.board.read_context') {
          return {
            ok: true,
            content: JSON.stringify({
              projectId: 'proj-live-1',
              selectedCanvasId: 'c1',
              title: '卡莲加冕立绘',
              layers: [{ id: 'l1', kind: 'character', caption: 'silver-haired queen' }],
              receivedArgs: call.arguments,
            }),
          }
        }
        return { ok: true, content: JSON.stringify({ actionId: call.name, args: call.arguments }) }
      },
    })

    client = new LiveStdioAgentClient({ MOSSSTUDIO_MCP_DISCOVERY: discoveryPath })

    // 1. Real JSON-RPC initialize through stdio bridge using discovery file
    const initRes = await client.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'live-external-agent', version: '1.0.0' },
    })
    expect(initRes.error).toBeUndefined()

    // 2. While memoryAccess === 'off', memory__read is hidden; board__inspect is visible
    const listOff = await client.request('tools/list')
    const namesOff = ((listOff.result as { tools: Array<{ name: string }> }).tools ?? []).map((t) => t.name)
    expect(namesOff).toContain('board__inspect')
    expect(namesOff).not.toContain('memory__read')

    // 3. Call renderer-backed board__inspect over real stdio -> HTTP -> unifiedRuntime -> renderer bridge
    const boardRes = await client.request('tools/call', {
      name: 'board__inspect',
      arguments: { op: 'current' },
    })
    expect(boardRes.error).toBeUndefined()
    const boardText = ((boardRes.result as { content: Array<{ text?: string }> }).content ?? []).map((b) => b.text).join('\n')
    expect(boardText).toContain('卡莲加冕立绘')

    // 4. Enable memoryAccess = 'write', write a real project memory via tools__apply, and read it back via memory__read
    policy = { ...policy, revision: policy.revision + 1, memoryAccess: 'write', memoryScopes: ['project'] }
    server.refreshDiscovery()

    const listWrite = await client.request('tools/list')
    const namesWrite = ((listWrite.result as { tools: Array<{ name: string }> }).tools ?? []).map((t) => t.name)
    expect(namesWrite).toContain('memory__read')

    const writeMem = await client.request('tools/call', {
      name: 'tools__apply',
      arguments: {
        tool: 'memory.add',
        op: 'remember',
        args: {
          scope: 'project',
          slug: 'kallen-palette',
          title: '卡莲配色约束',
          content: '象牙白与香槟金为主色，红宝石仅限圣冠与颈环两处。',
        },
      },
    })
    expect(writeMem.error).toBeUndefined()
    expect((writeMem.result as { isError?: boolean }).isError).not.toBe(true)

    const readMem = await client.request('tools/call', {
      name: 'memory__read',
      arguments: { op: 'recall', query: '香槟金', scope: 'project' },
    })
    expect(readMem.error).toBeUndefined()
    const memText = ((readMem.result as { content: Array<{ text?: string }> }).content ?? []).map((b) => b.text).join('\n')
    expect(memText).toContain('香槟金')

    // 5. Revoke active session on host; next stdio request must auto-reinitialize after HTTP 404
    const beforeSessions = sessions.snapshot().sessions
    expect(beforeSessions.length).toBeGreaterThan(0)
    const oldRef = beforeSessions[0]!.sessionRef
    expect(sessions.revokeSession(oldRef)).toBe(true)

    const recovered = await client.request('tools/list')
    expect(recovered.error).toBeUndefined()
    const recoveredNames = ((recovered.result as { tools: Array<{ name: string }> }).tools ?? []).map((t) => t.name)
    expect(recoveredNames).toContain('board__inspect')
    expect(sessions.snapshot().sessions.some((s) => s.sessionRef !== oldRef)).toBe(true)

    // 6. P1-5: Simulate hot-restart (stop old server, start new server on a different port writing same discoveryPath)
    // Stdio bridge must auto-reinitialize on endpoint change so subsequent project memory reads do not fail with E_PROJECT_UNBOUND.
    await server.stop()
    const nextSessions = new ExternalSessionRegistry()
    nextSessions.setActiveStudioProject({ id: 'proj-live-1', name: 'Live Test Project' })
    server = await createMcpServer({
      dispatcher,
      useUnifiedCatalog: true,
      sessions: nextSessions,
      getPolicy: () => policy,
      discoveryPath,
    })

    const afterRestart = await client.request('tools/call', {
      name: 'memory__read',
      arguments: { op: 'recall', query: '香槟金', scope: 'project' },
    })
    expect(afterRestart.error).toBeUndefined()
    expect((afterRestart.result as { isError?: boolean }).isError).not.toBe(true)
    const afterText = ((afterRestart.result as { content: Array<{ text?: string }> }).content ?? []).map((b) => b.text).join('\n')
    expect(afterText).toContain('香槟金')
    expect(nextSessions.snapshot().sessions.length).toBeGreaterThan(0)
  })
})
