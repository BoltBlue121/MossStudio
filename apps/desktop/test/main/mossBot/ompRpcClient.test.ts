import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createOmpRpcClient, createRpcFrameDecoder, MAX_RPC_FRAME_BYTES } from '@main/mossBot/ompRpcClient'
import { useTempDir } from '../../helpers/tempDir'

describe('omp RPC v2 frame decoder', () => {
  it('reassembles valid protocol 2 rpc_chunk sequences into one JSON object', () => {
    const decoder = createRpcFrameDecoder()
    const payload = JSON.stringify({ type: 'message_update', pad: 'x'.repeat(MAX_RPC_FRAME_BYTES) })
    const raw = Buffer.from(payload, 'utf8')
    const part1 = raw.subarray(0, 500_000)
    const part2 = raw.subarray(500_000, 1_000_000)
    const part3 = raw.subarray(1_000_000)
    expect(
      decoder.push(
        { type: 'rpc_chunk', chunkId: 'c1', index: 0, count: 3, byteLength: raw.byteLength, data: part1.toString('base64') },
        true,
      ),
    ).toBeNull()
    expect(
      decoder.push(
        { type: 'rpc_chunk', chunkId: 'c1', index: 1, count: 3, byteLength: raw.byteLength, data: part2.toString('base64') },
        true,
      ),
    ).toBeNull()
    const merged = decoder.push(
      { type: 'rpc_chunk', chunkId: 'c1', index: 2, count: 3, byteLength: raw.byteLength, data: part3.toString('base64') },
      true,
    )
    expect(merged?.type).toBe('message_update')
    expect((merged?.pad as string).length).toBe(MAX_RPC_FRAME_BYTES)
  })

  it('rejects chunks before protocol 2 negotiation and rejects out-of-order chunks', () => {
    const decoder = createRpcFrameDecoder()
    expect(() =>
      decoder.push({ type: 'rpc_chunk', chunkId: 'c1', index: 0, count: 2, byteLength: MAX_RPC_FRAME_BYTES, data: 'e30=' }, false),
    ).toThrow(/非法分片/)
    expect(() =>
      decoder.push({ type: 'rpc_chunk', chunkId: 'c1', index: 1, count: 2, byteLength: MAX_RPC_FRAME_BYTES, data: 'e30=' }, true),
    ).toThrow(/未从 0 开始/)
  })
})

describe('omp RPC v2 stdio client', () => {
  const dir = useTempDir('moss-bot-rpc-')

  it('negotiates protocol 2, executes host tools, cancels UI frames without timedOut, and aborts cancelled host tools', async () => {
    const script = join(dir(), 'fake-omp.mjs')
    writeFileSync(
      script,
      `
import readline from 'node:readline'
const rl = readline.createInterface({ input: process.stdin })
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n')
send({ type: 'ready', supportedProtocolVersions: [1, 2] })
let promptId = null
let sawCancelUi = false
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.type === 'negotiate_protocol') {
    send({ type: 'response', id: msg.id, command: 'negotiate_protocol', success: true, data: { protocolVersion: 2 } })
  } else if (msg.type === 'set_host_tools') {
    send({ type: 'response', id: msg.id, command: 'set_host_tools', success: true, data: { toolNames: msg.tools.map((t) => t.name) } })
  } else if (msg.type === 'prompt') {
    promptId = msg.id
    send({ type: 'response', id: msg.id, command: 'prompt', success: true, data: { agentInvoked: true } })
    send({ type: 'extension_ui_request', id: 'ui-1', method: 'form', html: '<form><input name="x" value="default"></form>' })
    send({ type: 'host_tool_call', id: 'ht-1', toolName: 'ping_tool', toolCallId: 'tc-1', arguments: { text: 'hello' } })
    send({ type: 'host_tool_call', id: 'ht-2', toolName: 'slow_tool', toolCallId: 'tc-2', arguments: {} })
    setTimeout(() => send({ type: 'host_tool_cancel', targetId: 'ht-2' }), 30)
  } else if (msg.type === 'extension_ui_response') {
    sawCancelUi = msg.cancelled === true && msg.timedOut === undefined
  } else if (msg.type === 'host_tool_result' && msg.id === 'ht-1') {
    const reply = msg.result?.content?.[0]?.text ?? ''
    send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'echo:' + reply + ':ui=' + sawCancelUi } })
    setTimeout(() => {
      send({ type: 'prompt_result', id: promptId, status: 'completed', sessionSettled: true })
      send({ type: 'session_settled' })
    }, 60)
  }
})
`,
      'utf8',
    )

    let deltas = ''
    let slowAborted = false
    let settled = false
    let resolveDone!: () => void
    const done = new Promise<void>((r) => (resolveDone = r))

    const client = createOmpRpcClient({
      command: process.execPath,
      args: [script],
      cwd: dir(),
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      tools: [
        {
          name: 'ping_tool',
          description: 'Echoes text',
          parameters: { type: 'object', properties: { text: { type: 'string' } } },
          execute: (args) => `pong:${String(args.text ?? '')}`,
        },
        {
          name: 'slow_tool',
          description: 'Waits for cancellation',
          parameters: { type: 'object', properties: {} },
          execute: (_args, ctx) =>
            new Promise<string>((resolve) => {
              ctx.signal.addEventListener('abort', () => {
                slowAborted = true
                resolve('aborted')
              })
            }),
        },
      ],
      onTextDelta: (d) => {
        deltas += d
      },
      onPromptResult: () => resolveDone(),
      onSessionSettled: () => {
        settled = true
      },
    })

    await client.start()
    expect(client.protocolVersion).toBe(2)
    await client.prompt('hi')
    await done
    await new Promise((r) => setTimeout(r, 40))
    expect(deltas).toBe('echo:pong:hello:ui=true')
    expect(slowAborted).toBe(true)
    expect(settled).toBe(true)
    await client.stop()
    expect(client.alive).toBe(false)
  })

  it('rejects protocol v1-only runtimes and redacts canary secrets from stderr on exit', async () => {
    const v1Script = join(dir(), 'fake-omp-v1.mjs')
    writeFileSync(v1Script, `process.stdout.write(JSON.stringify({ type: 'ready', supportedProtocolVersions: [1] }) + '\\n')`, 'utf8')
    const v1Client = createOmpRpcClient({
      command: process.execPath,
      args: [v1Script],
      cwd: dir(),
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    })
    await expect(v1Client.start()).rejects.toThrow(/协议 v2/)

    const canary = 'canary-secret-424242'
    const crashScript = join(dir(), 'fake-omp-crash.mjs')
    writeFileSync(
      crashScript,
      `process.stderr.write('Auth failed with Bearer ' + ${JSON.stringify(canary)} + '\\n'); process.exit(2)`,
      'utf8',
    )
    const crashClient = createOmpRpcClient({
      command: process.execPath,
      args: [crashScript],
      cwd: dir(),
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      redactSecret: canary,
    })
    try {
      await crashClient.start()
      throw new Error('expected crashClient.start() to reject')
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      expect(msg).not.toContain(canary)
      expect(msg).toContain('[REDACTED]')
    }
  })
})
