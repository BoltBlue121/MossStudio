import { ChevronDown, Plug, Unplug } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Events, Ipc } from '@shared/channels'
import type { AgentPermissionMode, ToolDeliveryMode, ToolDomainId } from '@shared/capabilities'
import {
  ALL_TOOL_DOMAIN_IDS,
  EXTERNAL_POLICY_PRESETS,
  normalizeExternalAgentPolicy,
  type ExternalAgentPolicy,
  type ExternalAgentPolicyPatch,
  type ExternalMemoryAccess,
  type ExternalMemoryScope,
  type ExternalProjectBindingMode,
} from '@shared/externalAgentPolicy'
import type { ProjectSummary, Settings } from '@shared/types'
import { call, onEvent } from '../../lib/api'
import { useApp } from '../../store'
import { AgentPermissionPicker } from '../../components/common/AgentPermissionPicker'
import { Checkbox } from '../../components/common/Checkbox'
import { ToolDomainPicker } from '../../components/common/ToolDomainPicker'
import { Button, Group, Pill, Row, Section, Segmented, Select, cn, useToast } from '../../components/ui'
import { errorText } from './fields'

interface ExternalSessionSnapshot {
  seq: number
  activeStudioProject?: { id: string; name?: string } | null
  sessions: Array<{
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
    lastMemoryWrite?: { toolId: string; summary: string; ok: boolean; at: string }
    lastSeenAt: string
  }>
}

function memoryAccessHint(access: ExternalMemoryAccess, mode: AgentPermissionMode): string {
  if (access === 'off') return '外部 Agent 不能读取或写入 Moss Bot 的分层记忆。'
  if (access === 'read') return '允许外部 Agent 读取授权范围内的 L2/L3/L4 记忆摘要与检索，禁止写入。'
  if (mode === 'readonly') return '当前为「只读规划」档位，实际仅允许读取记忆。'
  if (mode === 'plan') return '当前为「仅提方案」档位，记忆写入仅返回预览不落盘。'
  if (mode === 'confirm') return '「逐步确认」档位下，外部 Agent 每次写入或修改记忆均需确认。'
  return '「标准自主」档位下，新增主题/经验直接保存；覆盖已有主题、重写画像与删除仍需逐次确认。'
}

export function ExternalAgentSection(): React.JSX.Element | null {
  const settings = useApp((state) => state.settings)
  const toast = useToast()
  const policy: ExternalAgentPolicy = normalizeExternalAgentPolicy(settings?.externalAgentPolicy)

  const [busy, setBusy] = useState(false)
  const [domainsOpen, setDomainsOpen] = useState(false)
  const [sessions, setSessions] = useState<ExternalSessionSnapshot['sessions']>([])
  const [activeStudioProject, setActiveStudioProject] = useState<{ id: string; name?: string } | null>(null)
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  const lastSeqRef = useRef(-1)

  useEffect(() => {
    let alive = true
    const applySnapshot = (snap: ExternalSessionSnapshot | null | undefined): void => {
      if (!alive || !snap || !Array.isArray(snap.sessions)) return
      if (typeof snap.seq === 'number' && snap.seq < lastSeqRef.current) return
      lastSeqRef.current = typeof snap.seq === 'number' ? snap.seq : lastSeqRef.current
      setSessions(snap.sessions)
      if ('activeStudioProject' in snap) {
        setActiveStudioProject(snap.activeStudioProject ?? null)
      }
    }
    void call<ExternalSessionSnapshot>(Ipc.externalSessionsList)
      .then(applySnapshot)
      .catch(() => undefined)
    void call<ProjectSummary[]>(Ipc.projectsList)
      .then((list) => {
        if (alive && Array.isArray(list)) setProjects(list)
      })
      .catch(() => undefined)
    const unsub = onEvent<ExternalSessionSnapshot>(Events.externalSessionsChanged, applySnapshot)
    return () => {
      alive = false
      unsub()
    }
  }, [])

  if (!settings) return null

  async function applyPolicy(patch: ExternalAgentPolicyPatch): Promise<void> {
    setBusy(true)
    try {
      const res = await call<{ policy: ExternalAgentPolicy; settings: Settings }>(Ipc.externalAgentPolicySet, {
        expectedRevision: policy.revision,
        patch,
      })
      if (res?.settings) useApp.setState({ settings: res.settings })
    } catch (error) {
      toast.push(errorText(error), 'error')
    } finally {
      setBusy(false)
    }
  }

  function toggleMemoryScope(scope: ExternalMemoryScope): void {
    const next = policy.memoryScopes.includes(scope) ? policy.memoryScopes.filter((s) => s !== scope) : [...policy.memoryScopes, scope]
    if (next.length === 0) {
      toast.push('开启分层记忆时至少保留一个作用域', 'info')
      return
    }
    void applyPolicy({ memoryScopes: next })
  }

  function toggleDomain(domainId: ToolDomainId): void {
    const set = new Set<ToolDomainId>(policy.domainIds)
    if (set.has(domainId)) {
      set.delete(domainId)
      if (domainId === 'board') set.delete('manga')
    } else {
      set.add(domainId)
      if (domainId === 'manga') set.add('board')
    }
    set.add('gateway')
    const domainIds = ALL_TOOL_DOMAIN_IDS.filter((id) => set.has(id))
    const memoryPatch: Partial<ExternalAgentPolicyPatch> =
      domainId === 'memory'
        ? set.has('memory')
          ? { memoryAccess: policy.memoryAccess === 'off' ? 'read' : policy.memoryAccess }
          : { memoryAccess: 'off' }
        : {}
    void applyPolicy({ preset: 'custom', domainIds, ...memoryPatch })
  }

  function selectPreset(presetId: keyof typeof EXTERNAL_POLICY_PRESETS): void {
    const preset = EXTERNAL_POLICY_PRESETS[presetId]
    // Preserve an explicit memory denial when switching presets (never silently re-enable memory writes).
    const keepMemoryOff = policy.memoryAccess === 'off'
    const domainIds = keepMemoryOff ? preset.domainIds.filter((id) => id !== 'memory') : [...preset.domainIds]
    void applyPolicy({
      preset: presetId,
      domainIds,
      ...(presetId === 'bot-only' ? { memoryAccess: 'off' } : {}),
    })
  }

  async function bindSessionProject(sessionRef: string, projectId: string): Promise<void> {
    const targetId = projectId.trim() || null
    const targetName = targetId ? (projects.find((p) => p.id === targetId)?.name ?? targetId) : undefined
    try {
      await call(Ipc.externalSessionBind, {
        sessionRef,
        projectId: targetId,
        ...(targetName ? { projectName: targetName } : {}),
      })
    } catch (error) {
      toast.push(errorText(error), 'error')
    }
  }

  async function revokeSession(sessionRef: string): Promise<void> {
    try {
      await call(Ipc.externalSessionRevoke, { id: sessionRef })
    } catch (error) {
      toast.push(errorText(error), 'error')
    }
  }

  const enabledFlags = {
    gbcEnabled: settings.gbcEnabled === true,
    trainingEnabled: settings.trainingEnabled === true,
    remoteHostsEnabled: settings.remoteHostsEnabled === true,
    externalImageEditEnabled: settings.externalImageEditEnabled === true,
    agentProblemReportEnabled: settings.agentProblemReportEnabled === true,
  }

  const businessDomainCount = policy.domainIds.filter((id) => id !== 'gateway').length

  return (
    <Section
      title="外部 Agent 权限与共享记忆"
      description={
        settings?.unifiedAgentToolsEnabled === true
          ? '与 Moss Bot 共用同一套精简工具目录与分层记忆库；此处权限独立保存并立即生效于所有外部 MCP 连接。'
          : '当前未开启「统一工具层与共享记忆引擎」，MCP 走传统兼容目录；下方的四档「操作许可」仍会实时约束所有外部调用。'
      }
    >
      <Group>
        <Row title="操作许可" description="与 Moss Bot 相同的四档权限控制，切换后立即作用于当前与后续外部调用。">
          <AgentPermissionPicker
            value={policy.permissionMode}
            disabled={busy}
            dataTestId="external-agent-settings"
            onChange={(permissionMode) => void applyPolicy({ permissionMode })}
          />
        </Row>

        <Row title="分层记忆（L2 / L3 / L4）" description={memoryAccessHint(policy.memoryAccess, policy.permissionMode)}>
          <Segmented<ExternalMemoryAccess>
            label="外部分层记忆权限"
            value={policy.memoryAccess}
            onChange={(memoryAccess) => void applyPolicy({ memoryAccess })}
            options={[
              { value: 'off', label: '关闭' },
              { value: 'read', label: '仅读取' },
              { value: 'write', label: '读写' },
            ]}
          />
        </Row>

        {policy.memoryAccess !== 'off' ? (
          <>
            <Row title="允许访问的记忆层" description="仅勾选「项目记忆」时，外部 Agent 无法看到全局画像或其他项目的记忆。">
              <div className="flex flex-wrap items-center gap-1.5">
                <Checkbox
                  checked={policy.memoryScopes.includes('project')}
                  disabled={busy}
                  onCheckedChange={() => toggleMemoryScope('project')}
                  label="项目记忆 (L2)"
                  className="w-auto gap-2 rounded-lg px-2 py-1"
                />
                <Checkbox
                  checked={policy.memoryScopes.includes('global')}
                  disabled={busy}
                  onCheckedChange={() => toggleMemoryScope('global')}
                  label="全局共享 (L3/L4)"
                  className="w-auto gap-2 rounded-lg px-2 py-1"
                />
              </div>
            </Row>

            <Row title="项目绑定策略" description="决定外部会话如何定位 L2 项目记忆：默认仅允许用户显式绑定的项目，防止跨项目串味。">
              <Segmented<ExternalProjectBindingMode>
                label="项目绑定策略"
                value={policy.projectBinding}
                onChange={(projectBinding) => void applyPolicy({ projectBinding })}
                options={[
                  { value: 'explicit', label: '仅显式绑定' },
                  { value: 'follow', label: '跟随当前项目' },
                ]}
              />
            </Row>
          </>
        ) : null}

        <Row
          title="工具投送方式"
          description="懒加载首屏仅暴露 ≤9 个高频入口与四通道风险网关（tools__describe/read/apply/maintain），省上下文且全量可达。"
        >
          <Segmented<ToolDeliveryMode>
            label="外部工具投送方式"
            value={policy.delivery}
            onChange={(delivery) => void applyPolicy({ delivery })}
            options={[
              { value: 'lazy', label: '懒加载精简' },
              { value: 'direct', label: '全量直铺' },
            ]}
          />
        </Row>

        <div className="flex flex-col gap-2.5 px-3.5 py-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-col gap-0.5">
              <span className="text-body font-medium text-ink">开放的工具域（已选 {businessDomainCount} 域）</span>
              <span className="text-caption text-ink-2">与 Moss Bot 完全同构：便利贴工作台、技能库、算力运维均可按需勾选开放。</span>
            </div>
            <Button size="sm" tone="secondary" onClick={() => setDomainsOpen((v) => !v)}>
              <span>{domainsOpen ? '收起域卡' : '管理工具域'}</span>
              <ChevronDown className={cn('size-3.5 transition-transform', domainsOpen && 'rotate-180')} strokeWidth={1.6} />
            </Button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(Object.keys(EXTERNAL_POLICY_PRESETS) as Array<keyof typeof EXTERNAL_POLICY_PRESETS>).map((key) => {
              const p = EXTERNAL_POLICY_PRESETS[key]
              const active = policy.preset === key
              return (
                <button
                  key={key}
                  type="button"
                  disabled={busy}
                  onClick={() => selectPreset(key)}
                  title={p.description}
                  className={cn(
                    'rounded-lg px-2.5 py-1 text-caption transition-colors disabled:opacity-50',
                    active ? 'bg-accent-soft font-medium text-ink' : 'bg-well text-ink-2 hover:bg-raised hover:text-ink',
                  )}
                >
                  {p.label}
                </button>
              )
            })}
          </div>

          {domainsOpen ? (
            <div className="pt-1">
              <ToolDomainPicker
                selectedDomains={policy.domainIds}
                onToggleDomain={toggleDomain}
                enabledFlags={enabledFlags}
                disabled={busy}
                columns={2}
              />
            </div>
          ) : null}
        </div>

        <div className="flex flex-col gap-2 px-3.5 py-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-caption font-medium text-ink">活跃 MCP 会话（{sessions.length}）</span>
          </div>
          {sessions.length === 0 ? (
            <p className="text-micro text-ink-2">当前暂无已配对的外部 MCP 会话。</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {sessions.map((s) => (
                <div
                  key={s.sessionRef}
                  data-external-session={s.sessionRef}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-well px-3 py-2"
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Plug className="size-3.5 text-ink-2" strokeWidth={1.6} />
                      <span className="text-caption font-medium text-ink">{s.displayName}</span>
                      {policy.projectBinding === 'follow' ? (
                        <Pill tone={activeStudioProject ? 'ok' : 'neutral'} data-session-effective-project={s.sessionRef}>
                          {activeStudioProject
                            ? `当前生效（跟随）：${activeStudioProject.name || activeStudioProject.id}`
                            : '当前生效（跟随）：未打开项目'}
                        </Pill>
                      ) : (
                        <Pill tone={s.projectId ? 'ok' : 'neutral'} data-session-effective-project={s.sessionRef}>
                          {s.projectName || s.projectId || '未绑定项目'}
                        </Pill>
                      )}
                      <Pill tone="neutral">
                        {s.visibleCount}/{s.availableCount} 工具
                      </Pill>
                    </div>
                    {policy.projectBinding === 'follow' && s.projectId ? (
                      <span className="text-micro text-ink-2">
                        已保存显式绑定：{s.projectName || s.projectId}（切回「仅显式绑定」后生效）
                      </span>
                    ) : null}
                    {s.lastMemoryWrite ? <span className="text-micro text-ink-2">最近写入记忆：{s.lastMemoryWrite.summary}</span> : null}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Select
                      aria-label={`绑定会话 ${s.displayName} 的项目`}
                      data-session-bind-select={s.sessionRef}
                      value={s.projectId ?? ''}
                      onValueChange={(nextId) => void bindSessionProject(s.sessionRef, nextId)}
                      className="h-7 min-w-[7.5rem] text-micro"
                    >
                      <option value="">未绑定项目</option>
                      {s.projectId && !projects.some((p) => p.id === s.projectId) ? (
                        <option value={s.projectId}>{s.projectName || s.projectId}</option>
                      ) : null}
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </Select>
                    <Button
                      size="xs"
                      tone="ghost-danger"
                      data-session-revoke={s.sessionRef}
                      onClick={() => void revokeSession(s.sessionRef)}
                    >
                      <Unplug className="size-3" strokeWidth={1.6} />
                      撤销
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Group>
    </Section>
  )
}
