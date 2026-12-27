import { useCallback, useEffect, useRef, useState } from 'react'
import { Events, Ipc } from '@shared/channels'
import type { RemoteWorkerModelInventory } from '@shared/remoteWorker'
import { call, onEvent } from '../../lib/api'

export interface WorkerModelsState {
  /** The Worker host's detected models and components; null while unknown or offline. */
  inventory: RemoteWorkerModelInventory | null
  loading: boolean
  error: string | null
  reload: (rescan?: boolean) => void
}

/**
 * Queries the real models currently installed on the selected Worker host
 * (via `/v1/models` on its daemon) and automatically refreshes after remote
 * downloads or host updates. A daemon that does not name `models` in its
 * capabilities answers `{ unsupported: true, models: [], components: [] }`.
 */
export function useWorkerModels(hostId: string | null): WorkerModelsState {
  const [answer, setAnswer] = useState<{ hostId: string; inventory: RemoteWorkerModelInventory | null; error: string | null } | null>(null)
  const [loadingHost, setLoadingHost] = useState<string | null>(null)
  const [trigger, setTrigger] = useState<{ round: number; rescanHostId: string | null }>({ round: 0, rescanHostId: null })
  const seq = useRef(0)

  const reload = useCallback(
    (rescan = false) => {
      setTrigger((prev) => ({ round: prev.round + 1, rescanHostId: rescan ? hostId : null }))
    },
    [hostId],
  )

  useEffect(() => {
    const request = ++seq.current
    if (!hostId) {
      setAnswer(null)
      setLoadingHost(null)
      return
    }
    const rescan = trigger.rescanHostId === hostId
    setLoadingHost(hostId)
    call<RemoteWorkerModelInventory>(Ipc.remoteWorkerModels, { hostId, rescan })
      .then((value) => {
        if (request === seq.current) {
          setAnswer(
            value && Array.isArray(value.models)
              ? { hostId, inventory: value, error: null }
              : { hostId, inventory: null, error: '远端返回了无法识别的模型列表' },
          )
        }
      })
      .catch((reason: unknown) => {
        if (request === seq.current) {
          setAnswer({ hostId, inventory: null, error: reason instanceof Error ? reason.message : String(reason) })
        }
      })
      .finally(() => {
        if (request === seq.current) setLoadingHost((current) => (current === hostId ? null : current))
      })
  }, [hostId, trigger])

  useEffect(() => {
    if (!hostId) return
    const onModels = (payload: unknown): void => {
      const target = (payload as { hostId?: string } | null)?.hostId
      if (!target || target === hostId) setTrigger((prev) => ({ round: prev.round + 1, rescanHostId: null }))
    }
    const onHosts = (payload: unknown): void => {
      const target = (payload as { id?: string } | null)?.id
      if (!target || target === hostId) setTrigger((prev) => ({ round: prev.round + 1, rescanHostId: null }))
    }
    const stopModels = onEvent(Events.modelsChanged, onModels)
    const stopHosts = onEvent(Events.hostsChanged, onHosts)
    return () => {
      stopModels()
      stopHosts()
    }
  }, [hostId])

  const matched = hostId !== null && answer?.hostId === hostId
  const loading = Boolean(hostId && (loadingHost === hostId || !matched))
  return {
    inventory: matched ? answer.inventory : null,
    loading,
    error: loading ? null : matched ? answer.error : null,
    reload,
  }
}
