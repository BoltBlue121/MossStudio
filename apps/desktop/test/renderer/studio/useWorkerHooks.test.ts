import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Events, Ipc } from '@shared/channels'
import type { RemoteWorkerModelInventory } from '@shared/remoteWorker'
import { flush, loadStore } from '../../helpers/renderer'

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
})

describe('studio/useWorkerModels and useWorkerLoras host isolation', () => {
  it('clears stale inventory immediately on host switch and reloads only for matching host events', async () => {
    const { backend } = await loadStore('ready')
    const { useWorkerModels } = await import('@renderer/pages/studio/useWorkerModels')
    const { useWorkerLoras } = await import('@renderer/pages/studio/useWorkerLoras')

    const byHostModels: Record<string, RemoteWorkerModelInventory> = {
      'host-a': { defaultModelId: 'model-a', models: [{ id: 'model-a', name: 'Model A' }], components: [] },
      'host-b': { defaultModelId: 'model-b', models: [{ id: 'model-b', name: 'Model B' }], components: [] },
    }
    const byHostLoras: Record<string, Array<{ id: string; name: string; sizeBytes: number; registered: boolean }>> = {
      'host-a': [{ id: 'lora-a.safetensors', name: 'LoRA A', sizeBytes: 10, registered: true }],
      'host-b': [{ id: 'lora-b.safetensors', name: 'LoRA B', sizeBytes: 10, registered: true }],
    }
    backend.handle(Ipc.remoteWorkerModels, (payload) => byHostModels[(payload as { hostId: string }).hostId]!)
    backend.handle(Ipc.remoteWorkerLoras, (payload) => byHostLoras[(payload as { hostId: string }).hostId]!)

    let observedModels: ReturnType<typeof useWorkerModels> | null = null
    let observedLoras: ReturnType<typeof useWorkerLoras> | null = null
    const snapshots: Array<{ hostId: string | null; modelId: string | null; loraId: string | null; loadingModels: boolean }> = []
    function Probe({ hostId }: { hostId: string | null }): null {
      observedModels = useWorkerModels(hostId)
      observedLoras = useWorkerLoras(hostId)
      snapshots.push({
        hostId,
        modelId: observedModels.inventory?.models[0]?.id ?? null,
        loraId: observedLoras.items?.[0]?.id ?? null,
        loadingModels: observedModels.loading,
      })
      return null
    }

    root = createRoot(document.createElement('div'))
    await act(async () => {
      root!.render(createElement(Probe, { hostId: 'host-a' }))
      await flush()
    })
    expect(observedModels!.inventory?.models[0]?.id).toBe('model-a')
    expect(observedLoras!.items?.[0]?.id).toBe('lora-a.safetensors')

    // Hold host-b responses so we inspect the exact first render after switching host-a -> host-b.
    const heldModels = backend.hold(Ipc.remoteWorkerModels)
    const heldLoras = backend.hold(Ipc.remoteWorkerLoras)
    snapshots.length = 0
    await act(async () => {
      root!.render(createElement(Probe, { hostId: 'host-b' }))
    })
    // Even before effects settle, host-a's data is NEVER exposed under host-b.
    expect(snapshots[0]).toEqual({ hostId: 'host-b', modelId: null, loraId: null, loadingModels: true })
    expect(observedModels!.inventory).toBeNull()
    expect(observedLoras!.items).toBeNull()

    await heldModels.called
    await heldLoras.called
    await act(async () => {
      await heldModels.release()
      await heldLoras.release()
      await flush()
    })
    expect(observedModels!.inventory?.models[0]?.id).toBe('model-b')
    expect(observedLoras!.items?.[0]?.id).toBe('lora-b.safetensors')

    // Events for another host do not trigger refetches; events for host-b refresh both hooks.
    const modelCallsBefore = backend.callsTo(Ipc.remoteWorkerModels).length
    const loraCallsBefore = backend.callsTo(Ipc.remoteWorkerLoras).length
    await act(async () => {
      backend.emit(Events.modelsChanged, { hostId: 'host-a' })
      await flush()
    })
    expect(backend.callsTo(Ipc.remoteWorkerModels)).toHaveLength(modelCallsBefore)
    expect(backend.callsTo(Ipc.remoteWorkerLoras)).toHaveLength(loraCallsBefore)

    byHostLoras['host-b'] = [...byHostLoras['host-b']!, { id: 'lora-b2.safetensors', name: 'LoRA B2', sizeBytes: 20, registered: true }]
    await act(async () => {
      backend.emit(Events.modelsChanged, { hostId: 'host-b' })
      await flush()
    })
    expect(backend.callsTo(Ipc.remoteWorkerModels).length).toBeGreaterThan(modelCallsBefore)
    expect(observedLoras!.items?.map((item) => item.id)).toEqual(['lora-b.safetensors', 'lora-b2.safetensors'])

    // hostsChanged for host-b refreshes both hooks; unrelated host id does not.
    const modelCallsBeforeHosts = backend.callsTo(Ipc.remoteWorkerModels).length
    const loraCallsBeforeHosts = backend.callsTo(Ipc.remoteWorkerLoras).length
    await act(async () => {
      backend.emit(Events.hostsChanged, { id: 'host-a' })
      await flush()
    })
    expect(backend.callsTo(Ipc.remoteWorkerModels)).toHaveLength(modelCallsBeforeHosts)
    expect(backend.callsTo(Ipc.remoteWorkerLoras)).toHaveLength(loraCallsBeforeHosts)
    await act(async () => {
      backend.emit(Events.hostsChanged, { id: 'host-b' })
      await flush()
    })
    expect(backend.callsTo(Ipc.remoteWorkerModels).length).toBeGreaterThan(modelCallsBeforeHosts)
    expect(backend.callsTo(Ipc.remoteWorkerLoras).length).toBeGreaterThan(loraCallsBeforeHosts)
  })

  it('never leaks rescan=true across host switches, ignores late prior-host responses, and clears error while retrying', async () => {
    const { backend } = await loadStore('ready')
    const { useWorkerModels } = await import('@renderer/pages/studio/useWorkerModels')
    const { useWorkerLoras } = await import('@renderer/pages/studio/useWorkerLoras')

    const invA: RemoteWorkerModelInventory = { defaultModelId: 'a', models: [{ id: 'a', name: 'A' }], components: [] }
    const invB: RemoteWorkerModelInventory = { defaultModelId: 'b', models: [{ id: 'b', name: 'B' }], components: [] }
    backend.handle(Ipc.remoteWorkerModels, (payload) => ((payload as { hostId: string }).hostId === 'host-a' ? invA : invB))
    backend.handle(Ipc.remoteWorkerLoras, (payload) =>
      (payload as { hostId: string }).hostId === 'host-a'
        ? [{ id: 'la.safetensors', name: 'LA', sizeBytes: 1, registered: true }]
        : [{ id: 'lb.safetensors', name: 'LB', sizeBytes: 1, registered: true }],
    )

    let modelsState: ReturnType<typeof useWorkerModels> | null = null
    let lorasState: ReturnType<typeof useWorkerLoras> | null = null
    function Probe({ hostId }: { hostId: string | null }): null {
      modelsState = useWorkerModels(hostId)
      lorasState = useWorkerLoras(hostId)
      return null
    }

    root = createRoot(document.createElement('div'))
    await act(async () => {
      root!.render(createElement(Probe, { hostId: 'host-a' }))
      await flush()
    })

    // Trigger rescan=true on host-a while holding host-a's response, then switch to host-b before host-a finishes.
    const heldA = backend.hold(Ipc.remoteWorkerModels)
    await act(async () => {
      modelsState!.reload(true)
    })
    await heldA.called
    await act(async () => {
      root!.render(createElement(Probe, { hostId: 'host-b' }))
      await flush()
    })
    // Host B must NOT receive rescan=true, and late Host A completion must NOT overwrite Host B's inventory.
    expect(backend.callsTo(Ipc.remoteWorkerModels).filter((p) => (p as { hostId: string }).hostId === 'host-b')).toEqual([
      { hostId: 'host-b', rescan: false },
    ])
    await act(async () => {
      await heldA.release()
      await flush()
    })
    expect(modelsState!.inventory?.models[0]?.id).toBe('b')

    // Error -> retry: error is suppressed during loading and cleared on successful recovery.
    backend.fail(Ipc.remoteWorkerModels, { code: 'E_NET', message: 'offline' }, { times: 1 })
    backend.fail(Ipc.remoteWorkerLoras, { code: 'E_NET', message: 'offline' }, { times: 1 })
    await act(async () => {
      modelsState!.reload(false)
      lorasState!.reload()
      await flush()
    })
    expect(modelsState!.error).toContain('offline')
    expect(lorasState!.error).toContain('offline')

    const retryHold = backend.hold(Ipc.remoteWorkerModels)
    await act(async () => {
      modelsState!.reload(false)
    })
    await retryHold.called
    expect(modelsState!.loading).toBe(true)
    expect(modelsState!.error).toBeNull()
    await act(async () => {
      await retryHold.release()
      lorasState!.reload()
      await flush()
    })
    expect(modelsState!.error).toBeNull()
    expect(modelsState!.inventory?.models[0]?.id).toBe('b')
    expect(lorasState!.error).toBeNull()
    expect(lorasState!.items?.[0]?.id).toBe('lb.safetensors')
  })
})
