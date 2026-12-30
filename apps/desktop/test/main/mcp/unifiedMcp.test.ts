import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_EXTERNAL_AGENT_POLICY, type ExternalAgentPolicy } from '@shared/externalAgentPolicy'
import { createBuiltinMainDispatcher, ExternalSessionRegistry } from '@main/capabilities'
import { createMcpServer } from '@main/mcp/server'
import { saveMemoryProfile } from '@main/mossBot/memoryStore'
import { useTempDataRoot } from '../../helpers/tempDir'

useTempDataRoot()

async function mcpPost(
  url: string,
  token: string,
  method: string,
  params: Record<string, unknown> = {},
  sessionId?: string,
): Promise<{ status: number; sessionId: string | null; json: { result?: Record<string, unknown>; error?: Record<string, unknown> } }> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    authorization: `Bearer ${token}`,
  }
  if (sessionId) headers['Mcp-Session-Id'] = sessionId
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  return {
    status: res.status,
    sessionId: res.headers.get('mcp-session-id'),
    json: (await res.json()) as { result?: Record<string, unknown>; error?: Record<string, unknown> },
  }
}

describe('Unified MCP Server (lazy delivery, 4-tier permissions, Mcp-Session-Id, DELETE revocation & L2/L3/L4 memory)', () => {
  it('issues Mcp-Session-Id, serves <= 9 lazy tools, enforces scoped memory, resources, prompts, DELETE revocation and /health parity', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'moss-mcp-unified-'))
    const dispatcher = createBuiltinMainDispatcher()
    const sessions = new ExternalSessionRegistry()
    const revokedRefs: string[] = []
    let policy: ExternalAgentPolicy = {
      ...DEFAULT_EXTERNAL_AGENT_POLICY,
      permissionMode: 'auto',
      memoryAccess: 'write',
      memoryScopes: ['project'],
      projectBinding: 'explicit',
      delivery: 'lazy',
      domainIds: ['board', 'workspace', 'project', 'assets', 'memory', 'skills', 'models', 'system', 'gateway'],
    }
    await saveMemoryProfile('GLOBAL SECRET PROFILE')

    const server = await createMcpServer({
      dispatcher,
      discoveryPath: join(dir, 'mcp-server.json'),
      useUnifiedCatalog: true,
      getPolicy: () => policy,
      sessions,
      onSessionRevoked: (ref) => revokedRefs.push(ref),
    })

    try {
      // 1. initialize issues server-trusted Mcp-Session-Id
      const init = await mcpPost(server.url, server.token, 'initialize', {
        protocolVersion: '2025-03-26',
        clientInfo: { name: 'Antigravity' },
      })
      expect(init.status).toBe(200)
      expect(init.sessionId).toBeTruthy()
      const sessionId = init.sessionId!
      expect(String(init.json.result?.instructions ?? '')).toContain('memory__read')

      // 2. lazy tools/list stays <= 9 tools and matches /health toolCount (P1-19)
      const listed = await mcpPost(server.url, server.token, 'tools/list', {}, sessionId)
      const tools = (listed.json.result?.tools ?? []) as Array<{ name: string }>
      expect(tools.length).toBeLessThanOrEqual(9)
      expect(tools.map((t) => t.name)).toContain('memory__read')
      expect(tools.map((t) => t.name)).toContain('tools__describe')
      expect(tools.map((t) => t.name)).toContain('tools__apply')

      const healthRes = await fetch(new URL('/health', server.url), { headers: { authorization: `Bearer ${server.token}` } })
      const health = (await healthRes.json()) as { toolCount: number }
      expect(health.toolCount).toBe(tools.length)

      // 3. Unbound project write is refused with E_PROJECT_UNBOUND (even if client supplies projectId, P0-02)
      const unbound = await mcpPost(
        server.url,
        server.token,
        'tools/call',
        {
          name: 'tools__apply',
          arguments: {
            tool: 'memory.add',
            op: 'remember',
            args: { scope: 'project', projectId: 'proj_victim', slug: 'costume', title: '圣女服', content: '象牙白' },
          },
        },
        sessionId,
      )
      expect(unbound.json.result?.isError).toBe(true)
      expect(String((unbound.json.result?.content as Array<{ text: string }>)[0]?.text)).toContain('E_PROJECT_UNBOUND')

      // 4. Bind session to proj_kallen -> project memory write + resource + prompt work without leaking global
      const sessionInfo = sessions.listSessions()[0]!
      sessions.bindProject(sessionInfo.sessionRef, 'proj_kallen', '卡莲人设')

      const writeRes = await mcpPost(
        server.url,
        server.token,
        'tools/call',
        {
          name: 'tools__apply',
          arguments: {
            tool: 'memory.add',
            op: 'remember',
            args: { scope: 'project', slug: 'costume', title: '圣女服', content: '象牙白金滚边' },
          },
        },
        sessionId,
      )
      expect(writeRes.json.result?.isError).toBe(false)

      // resources/list includes bound project digest, excludes global (since memoryScopes = ['project'])
      const resources = await mcpPost(server.url, server.token, 'resources/list', {}, sessionId)
      const uris = ((resources.json.result?.resources ?? []) as Array<{ uri: string }>).map((r) => r.uri)
      expect(uris).toContain('mossstudio://memory/projects/proj_kallen/digest')
      expect(uris).not.toContain('mossstudio://memory/global/digest')

      // resources/read returns L2 digest without global secret
      const readDigest = await mcpPost(
        server.url,
        server.token,
        'resources/read',
        { uri: 'mossstudio://memory/projects/proj_kallen/digest' },
        sessionId,
      )
      const digestText = ((readDigest.json.result?.contents ?? []) as Array<{ text: string }>)[0]?.text ?? ''
      expect(digestText).toContain('圣女服')
      expect(digestText).not.toContain('GLOBAL SECRET PROFILE')

      // Cross-project resource read is denied
      const crossRes = await mcpPost(
        server.url,
        server.token,
        'resources/read',
        { uri: 'mossstudio://memory/projects/proj_other/digest' },
        sessionId,
      )
      expect(crossRes.json.error).toBeDefined()

      // prompts/get mossstudio-resume-project injects project memory
      const resume = await mcpPost(server.url, server.token, 'prompts/get', { name: 'mossstudio-resume-project' }, sessionId)
      const msgText = ((resume.json.result?.messages ?? []) as Array<{ content: { text: string } }>)[0]?.content.text ?? ''
      expect(msgText).toContain('圣女服')
      expect(msgText).not.toContain('GLOBAL SECRET PROFILE')

      // 5. Isomorphic workspace access via tools__apply works identically to Moss Bot
      const sticky = await mcpPost(
        server.url,
        server.token,
        'tools/call',
        {
          name: 'tools__apply',
          arguments: { tool: 'workspace.edit', op: 'sticky_upsert', args: { kind: 'note', title: 'MCP 便利贴' } },
        },
        sessionId,
      )
      expect(sticky.json.result?.isError).toBe(false)

      // 6. Switching permissionMode to readonly takes effect immediately without restart
      policy = { ...policy, permissionMode: 'readonly', revision: policy.revision + 1 }
      const roList = await mcpPost(server.url, server.token, 'tools/list', {}, sessionId)
      const roNames = ((roList.json.result?.tools ?? []) as Array<{ name: string }>).map((t) => t.name)
      expect(roNames).toContain('tools__read')
      expect(roNames).not.toContain('tools__apply')
      expect(roNames).not.toContain('tools__maintain')

      // 7. P0-02: DELETE /mcp genuinely revokes session, invokes callback, and rejects subsequent requests with HTTP 404
      const delRes = await fetch(server.url, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${server.token}`, 'Mcp-Session-Id': sessionId },
      })
      expect(delRes.status).toBe(204)
      expect(revokedRefs).toEqual([sessionInfo.sessionRef])
      expect(sessions.listSessions()).toHaveLength(0)

      const afterRevoke = await mcpPost(server.url, server.token, 'tools/list', {}, sessionId)
      expect(afterRevoke.status).toBe(404)
    } finally {
      await server.stop()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
