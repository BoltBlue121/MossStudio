import { randomUUID } from 'node:crypto'
import { Events } from '@shared/channels'
import { APPROVAL_WAIT_MS, type CapabilityApprovalRequest, type PendingCapabilityApproval } from '@shared/agentHub'

/** Requests one caller may have waiting at once; more are rejected at once instead of piling up. */
export const MAX_PENDING_PER_SOURCE = 5

export function createCapabilityApprovalQueue(options: {
  emit: (channel: string, payload: { pending: PendingCapabilityApproval[] }) => void
  timeoutMs?: number
}) {
  const pending = new Map<
    string,
    {
      info: PendingCapabilityApproval
      expiresAt: number
      settle: (approved: boolean) => void
      timer: ReturnType<typeof setTimeout>
      release: () => void
    }
  >()
  const listPending = (source?: PendingCapabilityApproval['source']): PendingCapabilityApproval[] =>
    [...pending.values()].filter(({ info }) => !source || info.source === source).map(({ info }) => ({ ...info }))
  const broadcast = (rethrow = false): void => {
    try {
      options.emit(Events.capabilityApproval, { pending: listPending() })
    } catch (error) {
      if (rethrow) throw error
      console.warn('[approval-queue] failed to broadcast update', error)
    }
  }
  const resolve = (id: string, decision: 'approve' | 'reject', allowedSources: readonly PendingCapabilityApproval['source'][]): boolean => {
    const item = pending.get(id)
    if (!item || !allowedSources.includes(item.info.source)) return false
    const expired = performance.now() >= item.expiresAt
    pending.delete(id)
    clearTimeout(item.timer)
    item.release()
    if (expired) {
      item.settle(false)
      broadcast()
      return false
    }
    item.settle(decision === 'approve')
    broadcast()
    return true
  }
  return {
    listPending,
    resolve,
    /** Asks the person; false on reject, timeout, a full queue, or when `signal` aborts (the Agent went away). */
    requestApproval(info: CapabilityApprovalRequest, signal?: AbortSignal): Promise<boolean> {
      if (signal?.aborted) return Promise.resolve(false)
      const source = info.source
      const waiting = [...pending.values()].filter((item) => item.info.source === source).length
      if (waiting >= MAX_PENDING_PER_SOURCE) return Promise.resolve(false)
      const id = randomUUID()
      const timeoutMs = options.timeoutMs ?? APPROVAL_WAIT_MS
      return new Promise<boolean>((settle) => {
        const timer = setTimeout(() => resolve(id, 'reject', [source]), timeoutMs)
        timer.unref?.()
        const abort = (): void => void resolve(id, 'reject', [source])
        signal?.addEventListener('abort', abort, { once: true })
        const release = (): void => signal?.removeEventListener('abort', abort)
        pending.set(id, {
          info: { ...info, source, id, createdAt: new Date().toISOString() },
          expiresAt: performance.now() + timeoutMs,
          settle,
          timer,
          release,
        })
        try {
          broadcast(true)
        } catch {
          pending.delete(id)
          clearTimeout(timer)
          release()
          settle(false)
        }
      })
    },
    clear(source?: PendingCapabilityApproval['source']): void {
      let changed = false
      for (const [id, item] of [...pending.entries()]) {
        if (source && item.info.source !== source) continue
        pending.delete(id)
        clearTimeout(item.timer)
        item.release()
        item.settle(false)
        changed = true
      }
      if (changed || !source) broadcast()
    },
    clearMatching(predicate: (info: PendingCapabilityApproval) => boolean): void {
      let changed = false
      for (const [id, item] of [...pending.entries()]) {
        if (!predicate(item.info)) continue
        pending.delete(id)
        clearTimeout(item.timer)
        item.release()
        item.settle(false)
        changed = true
      }
      if (changed) broadcast()
    },
  }
}
