import { useCallback, useEffect, useRef, useState } from 'react'
import { Events, Ipc } from '@shared/channels'
import { call, onEvent } from '../../../lib/api'
import { useToast } from '../../../components/ui'
import { ApprovalDock, useInlineApprovalScopes } from './ApprovalDock'
import { normalizeApprovals, type PendingApproval } from './collabClient'

/**
 * High-risk requests from enabled capability callers (外部 Agent and/or Moss Bot),
 * answerable from any page. Each caller only reads and resolves through its own
 * feature-gated IPC channel so enabling one never exposes the other.
 */
export function GlobalApprovalOverlay({
  externalAgentsEnabled = true,
  mossBotEnabled = false,
}: {
  externalAgentsEnabled?: boolean
  mossBotEnabled?: boolean
} = {}): React.JSX.Element | null {
  const [pending, setPending] = useState<PendingApproval[]>([])
  const [resolving, setResolving] = useState<ReadonlySet<string>>(new Set())
  const inlineScopes = useInlineApprovalScopes()
  const eventVersionRef = useRef(0)
  const toast = useToast()

  const allowed = useCallback(
    (item: PendingApproval): boolean => (item.source === 'moss-bot' ? mossBotEnabled : externalAgentsEnabled),
    [externalAgentsEnabled, mossBotEnabled],
  )

  useEffect(() => {
    let active = true
    const fetchVersion = eventVersionRef.current
    const off = onEvent(Events.capabilityApproval, (payload) => {
      eventVersionRef.current += 1
      if (active) setPending(normalizeApprovals(payload).filter(allowed))
    })
    const queries: Promise<PendingApproval[]>[] = []
    if (externalAgentsEnabled) {
      queries.push(
        call<unknown>(Ipc.agentHubApprovals)
          .then((res) => normalizeApprovals(res).filter((item) => item.source !== 'moss-bot'))
          .catch(() => []),
      )
    }
    if (mossBotEnabled) {
      queries.push(
        call<unknown>(Ipc.mossBotApprovals)
          .then((res) => normalizeApprovals(res).filter((item) => item.source === 'moss-bot'))
          .catch(() => []),
      )
    }
    void Promise.all(queries).then((lists) => {
      // Never let a slow initial IPC snapshot overwrite a newer live push event.
      if (active && eventVersionRef.current === fetchVersion) setPending(lists.flat())
    })
    return () => {
      active = false
      off()
    }
  }, [allowed, externalAgentsEnabled, mossBotEnabled])

  const onResolve = useCallback(
    async (id: string, decision: 'approve' | 'reject') => {
      const target = pending.find((item) => item.id === id)
      if (!target || !allowed(target)) {
        setPending((current) => current.filter((item) => item.id !== id))
        return
      }
      const channel = target.source === 'moss-bot' ? Ipc.mossBotResolveApproval : Ipc.agentHubResolveApproval
      setResolving((current) => new Set(current).add(id))
      try {
        const applied = await call<boolean>(channel, { id, decision })
        setPending((current) => current.filter((item) => item.id !== id))
        toast.push(applied === false ? '该审批已过期或已被处理' : decision === 'approve' ? '已批准执行' : '已拒绝这次操作', 'info')
      } catch (error) {
        toast.push(error instanceof Error ? error.message : String(error), 'error')
      } finally {
        setResolving((current) => {
          const next = new Set(current)
          next.delete(id)
          return next
        })
      }
    },
    [allowed, pending, toast],
  )

  const visible = pending.filter(
    (item) => allowed(item) && (item.source === 'moss-bot' ? !inlineScopes['moss-bot'] : !inlineScopes.external),
  )
  if (!visible.length) return null
  return (
    <div
      role="region"
      aria-label="待你批准的操作"
      className="absolute bottom-4 right-4 z-40 w-[min(24rem,calc(100%-2rem))] rounded-xl bg-panel p-2.5 shadow-float"
      data-global-approval-overlay
    >
      <ApprovalDock pending={visible} resolving={resolving} onResolve={(id, decision) => void onResolve(id, decision)} />
    </div>
  )
}
