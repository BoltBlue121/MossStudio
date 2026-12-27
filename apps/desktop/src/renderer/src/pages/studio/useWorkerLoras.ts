import { useCallback, useEffect, useRef, useState } from 'react'
import { Ipc } from '@shared/channels'
import { call } from '../../lib/api'
import { parseWorkerLoras, type WorkerLoraItem } from './remoteWorkerLoras'

export interface WorkerLoras {
  /** The Worker's registered LoRA; null while unknown (no host, still reading, or the read failed). */
  items: WorkerLoraItem[] | null
  loading: boolean
  error: string | null
  refresh: () => Promise<WorkerLoraItem[] | null>
  reload: () => void
}

/** The LoRA the Worker host picked as 运行位置 has registered. Nothing is read without one. */
export function useWorkerLoras(hostId: string | null): WorkerLoras {
  const [items, setItems] = useState<WorkerLoraItem[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const latest = useRef<symbol | null>(null)

  const refresh = useCallback(async (): Promise<WorkerLoraItem[] | null> => {
    const request = Symbol()
    latest.current = request
    setError(null)
    if (!hostId) {
      setLoading(false)
      return null
    }
    setLoading(true)
    try {
      const fresh = parseWorkerLoras(await call<unknown>(Ipc.remoteWorkerLoras, { hostId }))
      if (request !== latest.current) return null
      setItems(fresh)
      return fresh
    } catch (reason) {
      if (request === latest.current) {
        setItems(null)
        setError(reason instanceof Error ? reason.message : String(reason))
      }
      return null
    } finally {
      if (request === latest.current) setLoading(false)
    }
  }, [hostId])

  const reload = useCallback(() => void refresh(), [refresh])
  useEffect(() => {
    setItems(null)
    reload()
    return () => {
      latest.current = null
    }
  }, [reload])
  return { items, loading, error, refresh, reload }
}
