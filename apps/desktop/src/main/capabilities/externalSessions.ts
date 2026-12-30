import { randomBytes, randomUUID } from 'node:crypto'
import type { AgentPermissionMode, ToolDeliveryMode } from '@shared/capabilities'
import type { ExternalProjectBindingMode } from '@shared/externalAgentPolicy'
import { validateMemoryProjectId } from '../mossBot/memoryStore'

/**
 * Server-owned External Agent Session Registry.
 *
 * Issues opaque `Mcp-Session-Id` credentials for authenticated external
 * clients, enforces bounded capacity + idle TTL, tracks explicit vs. follow
 * project bindings with monotonic epochs (preventing A -> B -> A stale
 * approvals or cross-project leakage), records revoked tokens, and emits
 * monotonic UI snapshots.
 */

const MAX_SESSIONS = 64
const MAX_REVOKED_TOKENS = 256
const DEFAULT_SESSION_TTL_MS = 24 * 60 * 60 * 1000

export interface ExternalSessionActivity {
  toolId: string
  op?: string
  summary: string
  ok: boolean
  at: string
}

export interface ExternalSessionPolicyMeta {
  permissionMode: AgentPermissionMode
  delivery: ToolDeliveryMode
  visibleCount: number
  availableCount: number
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

export interface StoredExternalSession {
  token: string
  sessionRef: string
  displayName: string
  verified: boolean
  projectId?: string
  projectName?: string
  bindingEpoch: number
  policyMeta?: ExternalSessionPolicyMeta
  lastTool?: ExternalSessionActivity
  lastMemoryWrite?: ExternalSessionActivity
  lastSeenAt: string
  lastSeenMs: number
}

export interface ExternalSessionsSnapshot {
  seq: number
  activeStudioProject: { id: string; name?: string } | null
  sessions: ExternalSessionInfo[]
}

type SessionsListener = (snapshot: ExternalSessionsSnapshot) => void

export class ExternalSessionRegistry {
  private readonly byToken = new Map<string, StoredExternalSession>()
  private readonly byRef = new Map<string, StoredExternalSession>()
  private readonly revokedTokens = new Set<string>()
  private readonly listeners = new Set<SessionsListener>()
  private readonly ttlMs: number
  private readonly maxSessions: number
  private readonly now: () => number
  private seq = 0
  private projectEpoch = 1
  private activeStudioProject: { id: string; name?: string } | null = null
  private defaultPolicyMeta: ExternalSessionPolicyMeta = {
    permissionMode: 'confirm',
    delivery: 'lazy',
    visibleCount: 0,
    availableCount: 0,
  }

  constructor(options?: { ttlMs?: number; maxSessions?: number; now?: () => number }) {
    this.ttlMs = Math.max(1000, options?.ttlMs ?? DEFAULT_SESSION_TTL_MS)
    this.maxSessions = Math.max(1, options?.maxSessions ?? MAX_SESSIONS)
    this.now = options?.now ?? (() => Date.now())
  }

  onChange(listener: SessionsListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  setPolicySnapshot(meta: ExternalSessionPolicyMeta, sessionRef?: string): void {
    if (sessionRef) {
      const found = this.byRef.get(sessionRef)
      if (found) {
        found.policyMeta = { ...meta }
        this.emit()
      }
      return
    }
    this.defaultPolicyMeta = { ...meta }
    for (const stored of this.byRef.values()) {
      stored.policyMeta = { ...meta }
    }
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

  /** Resolve the authoritative project & epoch for a live session under explicit vs. follow mode. */
  resolveEffectiveProject(sessionRef: string | undefined, mode: ExternalProjectBindingMode): { projectId?: string; epoch: number } | null {
    if (!sessionRef) return null
    this.pruneExpired()
    const live = this.byRef.get(sessionRef)
    if (!live) return null
    if (mode === 'follow') {
      return {
        ...(this.activeStudioProject ? { projectId: this.activeStudioProject.id } : {}),
        epoch: this.projectEpoch,
      }
    }
    return {
      ...(live.projectId ? { projectId: live.projectId } : {}),
      epoch: live.bindingEpoch,
    }
  }

  /** Issue a new server-trusted MCP session token + UI-safe sessionRef. */
  createSession(options?: {
    displayName?: string
    verified?: boolean
    projectId?: string
    projectName?: string
    policyMeta?: ExternalSessionPolicyMeta
  }): {
    sessionToken: string
    sessionRef: string
    bindingEpoch: number
  } {
    this.pruneExpired()
    while (this.byRef.size >= this.maxSessions) {
      const oldest = [...this.byRef.values()].sort((a, b) => a.lastSeenMs - b.lastSeenMs)[0]
      if (!oldest) break
      this.deleteStored(oldest, true)
    }
    const nowMs = this.now()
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
      policyMeta: options?.policyMeta ? { ...options.policyMeta } : { ...this.defaultPolicyMeta },
      lastSeenAt: new Date(nowMs).toISOString(),
      lastSeenMs: nowMs,
    }
    this.byToken.set(token, stored)
    this.byRef.set(sessionRef, stored)
    this.emit()
    return { sessionToken: token, sessionRef, bindingEpoch: stored.bindingEpoch }
  }

  isTokenRevoked(token: string | undefined | null): boolean {
    return Boolean(token && this.revokedTokens.has(token))
  }

  getByToken(token: string | undefined | null): StoredExternalSession | undefined {
    if (!token) return undefined
    this.pruneExpired()
    const found = this.byToken.get(token)
    if (!found) return undefined
    const nowMs = this.now()
    found.lastSeenMs = nowMs
    found.lastSeenAt = new Date(nowMs).toISOString()
    return found
  }

  getByRef(sessionRef: string | undefined | null): StoredExternalSession | undefined {
    if (!sessionRef) return undefined
    this.pruneExpired()
    return this.byRef.get(sessionRef)
  }

  bindProject(sessionRef: string, projectId: string | null, projectName?: string): ExternalSessionInfo | null {
    this.pruneExpired()
    const found = this.byRef.get(sessionRef)
    if (!found) return null
    if (projectId === null) {
      delete found.projectId
      delete found.projectName
    } else {
      found.projectId = validateMemoryProjectId(projectId)
      found.projectName = projectName?.trim().slice(0, 200) || found.projectId
    }
    found.bindingEpoch += 1
    const nowMs = this.now()
    found.lastSeenMs = nowMs
    found.lastSeenAt = new Date(nowMs).toISOString()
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
    const nowMs = this.now()
    found.lastSeenMs = nowMs
    found.lastSeenAt = activity.at
    this.emit()
  }

  revokeSession(sessionRef: string): boolean {
    const found = this.byRef.get(sessionRef)
    if (!found) return false
    this.deleteStored(found, true)
    this.emit()
    return true
  }

  revokeByToken(token: string | undefined | null): string | null {
    if (!token) return null
    const found = this.byToken.get(token)
    if (!found) return null
    const ref = found.sessionRef
    this.deleteStored(found, true)
    this.emit()
    return ref
  }

  clearAll(): void {
    if (this.byRef.size === 0) return
    for (const stored of this.byRef.values()) {
      this.rememberRevoked(stored.token)
    }
    this.byRef.clear()
    this.byToken.clear()
    this.projectEpoch += 1
    this.emit()
  }

  listSessions(): ExternalSessionInfo[] {
    this.pruneExpired()
    return [...this.byRef.values()].sort((a, b) => b.lastSeenMs - a.lastSeenMs).map((item) => this.toPublicInfo(item))
  }

  snapshot(): ExternalSessionsSnapshot {
    return {
      seq: this.seq,
      activeStudioProject: this.activeStudioProject ? { ...this.activeStudioProject } : null,
      sessions: this.listSessions(),
    }
  }

  private pruneExpired(): void {
    const cutoff = this.now() - this.ttlMs
    let removed = false
    for (const stored of [...this.byRef.values()]) {
      if (stored.lastSeenMs < cutoff) {
        this.deleteStored(stored, true)
        removed = true
      }
    }
    if (removed) this.emit()
  }

  private deleteStored(stored: StoredExternalSession, markRevoked: boolean): void {
    this.byRef.delete(stored.sessionRef)
    this.byToken.delete(stored.token)
    if (markRevoked) this.rememberRevoked(stored.token)
  }

  private rememberRevoked(token: string): void {
    this.revokedTokens.add(token)
    if (this.revokedTokens.size > MAX_REVOKED_TOKENS) {
      const oldest = this.revokedTokens.values().next().value
      if (oldest) this.revokedTokens.delete(oldest)
    }
  }

  private toPublicInfo(item: StoredExternalSession): ExternalSessionInfo {
    const meta = item.policyMeta ?? this.defaultPolicyMeta
    return {
      sessionRef: item.sessionRef,
      displayName: item.displayName,
      verified: item.verified,
      ...(item.projectId ? { projectId: item.projectId } : {}),
      ...(item.projectName ? { projectName: item.projectName } : {}),
      bindingEpoch: item.bindingEpoch,
      permissionMode: meta.permissionMode,
      delivery: meta.delivery,
      visibleCount: meta.visibleCount,
      availableCount: meta.availableCount,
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
