import { randomBytes, randomUUID } from 'node:crypto'
import type { AgentPermissionMode, ToolDeliveryMode } from '@shared/capabilities'
import { validateMemoryProjectId } from '../mossBot/memoryStore'

/**
 * Server-owned External Agent Session Registry.
 *
 * Issues opaque `Mcp-Session-Id` credentials for authenticated external
 * clients, tracks explicit or follow-mode project bindings with monotonic
 * `bindingEpoch` guards (preventing A -> B -> A stale approvals or cross-project
 * memory leakage), and emits sanitized UI snapshots for `CollabStatusBar`.
 */

export interface ExternalSessionActivity {
  toolId: string
  op?: string
  summary: string
  ok: boolean
  at: string
}

export interface ExternalSessionInfo {
  sessionRef: string
  displayName: string
  verified: boolean
  projectId?: string
  projectName?: string
  bindingEpoch: number
  permissionMode: AgentPermissionMode
  delivery: ToolDeliveryMode
  visibleCount: number
  availableCount: number
  lastTool?: ExternalSessionActivity
  lastMemoryWrite?: ExternalSessionActivity
  lastSeenAt: string
}

interface StoredExternalSession {
  token: string
  sessionRef: string
  displayName: string
  verified: boolean
  projectId?: string
  projectName?: string
  bindingEpoch: number
  lastTool?: ExternalSessionActivity
  lastMemoryWrite?: ExternalSessionActivity
  lastSeenAt: string
}

export interface ExternalSessionsSnapshot {
  seq: number
  sessions: ExternalSessionInfo[]
}

type SessionsListener = (snapshot: ExternalSessionsSnapshot) => void

export class ExternalSessionRegistry {
  private readonly byToken = new Map<string, StoredExternalSession>()
  private readonly byRef = new Map<string, StoredExternalSession>()
  private readonly listeners = new Set<SessionsListener>()
  private seq = 0
  private projectEpoch = 1
  private activeStudioProject: { id: string; name?: string } | null = null
  private policyMeta: {
    permissionMode: AgentPermissionMode
    delivery: ToolDeliveryMode
    visibleCount: number
    availableCount: number
  } = {
    permissionMode: 'confirm',
    delivery: 'lazy',
    visibleCount: 0,
    availableCount: 0,
  }

  onChange(listener: SessionsListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  setPolicySnapshot(meta: {
    permissionMode: AgentPermissionMode
    delivery: ToolDeliveryMode
    visibleCount: number
    availableCount: number
  }): void {
    this.policyMeta = { ...meta }
    this.emit()
  }

  /** Record the currently open Studio project (bumps projectEpoch on any change). */
  setActiveStudioProject(project: { id: string; name?: string } | null): number {
    const prevId = this.activeStudioProject?.id ?? null
    const nextId = project?.id ?? null
    this.activeStudioProject = project ? { id: validateMemoryProjectId(project.id), name: project.name } : null
    if (prevId !== nextId) {
      this.projectEpoch += 1
      this.emit()
    }
    return this.projectEpoch
  }

  getActiveStudioProject(): { id: string; name?: string; epoch: number } | null {
    if (!this.activeStudioProject) return null
    return { ...this.activeStudioProject, epoch: this.projectEpoch }
  }

  getProjectEpoch(): number {
    return this.projectEpoch
  }

  /** Issue a new server-trusted MCP session token + UI-safe sessionRef. */
  createSession(options?: { displayName?: string; verified?: boolean; projectId?: string; projectName?: string }): {
    sessionToken: string
    sessionRef: string
    bindingEpoch: number
  } {
    const token = randomBytes(24).toString('hex')
    const sessionRef = `ext-${randomUUID().slice(0, 8)}`
    const safeProject = options?.projectId ? validateMemoryProjectId(options.projectId) : undefined
    const stored: StoredExternalSession = {
      token,
      sessionRef,
      displayName: (options?.displayName ?? '').trim().slice(0, 80) || '外部 Agent',
      verified: options?.verified !== false,
      ...(safeProject ? { projectId: safeProject, projectName: options?.projectName } : {}),
      bindingEpoch: this.projectEpoch,
      lastSeenAt: new Date().toISOString(),
    }
    this.byToken.set(token, stored)
    this.byRef.set(sessionRef, stored)
    this.emit()
    return { sessionToken: token, sessionRef, bindingEpoch: stored.bindingEpoch }
  }

  getByToken(token: string | undefined | null): StoredExternalSession | undefined {
    if (!token) return undefined
    const found = this.byToken.get(token)
    if (found) found.lastSeenAt = new Date().toISOString()
    return found
  }

  getByRef(sessionRef: string | undefined | null): StoredExternalSession | undefined {
    if (!sessionRef) return undefined
    return this.byRef.get(sessionRef)
  }

  bindProject(sessionRef: string, projectId: string | null, projectName?: string): ExternalSessionInfo | null {
    const found = this.byRef.get(sessionRef)
    if (!found) return null
    this.projectEpoch += 1
    if (projectId === null) {
      delete found.projectId
      delete found.projectName
    } else {
      found.projectId = validateMemoryProjectId(projectId)
      found.projectName = projectName?.trim().slice(0, 120) || found.projectId
    }
    found.bindingEpoch = this.projectEpoch
    found.lastSeenAt = new Date().toISOString()
    this.emit()
    return this.toPublicInfo(found)
  }

  recordActivity(sessionRef: string | undefined, activity: ExternalSessionActivity & { isMemoryWrite?: boolean }): void {
    if (!sessionRef) return
    const found = this.byRef.get(sessionRef)
    if (!found) return
    const entry: ExternalSessionActivity = {
      toolId: activity.toolId,
      ...(activity.op ? { op: activity.op } : {}),
      summary: activity.summary.slice(0, 160),
      ok: activity.ok,
      at: activity.at,
    }
    found.lastTool = entry
    if (activity.isMemoryWrite && activity.ok) {
      found.lastMemoryWrite = entry
    }
    found.lastSeenAt = activity.at
    this.emit()
  }

  revokeSession(sessionRef: string): boolean {
    const found = this.byRef.get(sessionRef)
    if (!found) return false
    this.byRef.delete(sessionRef)
    this.byToken.delete(found.token)
    this.emit()
    return true
  }

  clearAll(): void {
    if (this.byRef.size === 0) return
    this.byRef.clear()
    this.byToken.clear()
    this.emit()
  }

  listSessions(): ExternalSessionInfo[] {
    return [...this.byRef.values()].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt)).map((item) => this.toPublicInfo(item))
  }

  snapshot(): ExternalSessionsSnapshot {
    return { seq: this.seq, sessions: this.listSessions() }
  }

  private toPublicInfo(item: StoredExternalSession): ExternalSessionInfo {
    return {
      sessionRef: item.sessionRef,
      displayName: item.displayName,
      verified: item.verified,
      ...(item.projectId ? { projectId: item.projectId } : {}),
      ...(item.projectName ? { projectName: item.projectName } : {}),
      bindingEpoch: item.bindingEpoch,
      permissionMode: this.policyMeta.permissionMode,
      delivery: this.policyMeta.delivery,
      visibleCount: this.policyMeta.visibleCount,
      availableCount: this.policyMeta.availableCount,
      ...(item.lastTool ? { lastTool: item.lastTool } : {}),
      ...(item.lastMemoryWrite ? { lastMemoryWrite: item.lastMemoryWrite } : {}),
      lastSeenAt: item.lastSeenAt,
    }
  }

  private emit(): void {
    this.seq += 1
    const snap = this.snapshot()
    for (const listener of this.listeners) {
      try {
        listener(snap)
      } catch {
        // Isolate UI/subscriber failures.
      }
    }
  }
}

export const externalSessionRegistry = new ExternalSessionRegistry()
