import { useCallback, useEffect, useRef, useState } from 'react'
import { Events, Ipc } from '@shared/channels'
import { call, onEvent } from '../../lib/api'
import { parseWorkerLoras, type WorkerLoraItem } from './remoteWorkerLoras'

export interface WorkerLoras {
  /** The Worker's registered LoRA; null while unknown (no host, still reading, or the read failed). */
  items: WorkerLoraItem[] | null
  loading: boolean
  error: string | null
  reload: () => void
}

/** The LoRA the Worker host picked as 运行位置 has registered. Nothing is read without one. */
export function useWorkerLoras(hostId: string | null): WorkerLoras {
  const [answer, setAnswer] = useState<{ hostId: string; items: WorkerLoraItem[] | null; error: string | null } | null>(null)
  const [loadingHost, setLoadingHost] = useState<string | null>(null)
  const [round, setRound] = useState(0)
  const seq = useRef(0)

  useEffect(() => {
    const request = ++seq.current
    if (!hostId) {
      setAnswer(null)
      setLoadingHost(null)
      return
    }
    setLoadingHost(hostId)
    call<unknown>(Ipc.remoteWorkerLoras, { hostId })
      .then((value) => {
        if (request === seq.current) setAnswer({ hostId, items: parseWorkerLoras(value), error: null })
      })
      .catch((reason: unknown) => {
        if (request === seq.current) {
          setAnswer({ hostId, items: null, error: reason instanceof Error ? reason.message : String(reason) })
        }
      })
      .finally(() => {
        if (request === seq.current) setLoadingHost((current) => (current === hostId ? null : current))
      })
  }, [hostId, round])

  useEffect(() => {
    if (!hostId) return
    const onModels = (payload: unknown): void => {
      const target = (payload as { hostId?: string } | null)?.hostId
      if (!target || target === hostId) setRound((value) => value + 1)
    }
    const onHosts = (payload: unknown): void => {
      const target = (payload as { id?: string } | null)?.id
      if (!target || target === hostId) setRound((value) => value + 1)
    }
    const stopModels = onEvent(Events.modelsChanged, onModels)
    const stopHosts = onEvent(Events.hostsChanged, onHosts)
    return () => {
      stopModels()
      stopHosts()
    }
  }, [hostId])

  const reload = useCallback(() => setRound((value) => value + 1), [])
  const matched = hostId !== null && answer?.hostId === hostId
  const loading = Boolean(hostId && (loadingHost === hostId || !matched))
  return {
    items: matched ? answer.items : null,
    loading,
    error: loading ? null : matched ? answer.error : null,
    reload,
  }
}
