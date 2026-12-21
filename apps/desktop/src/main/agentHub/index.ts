import { BrowserWindow } from 'electron'
import { Events } from '@shared/channels'
import type { AgentHubEvent } from '@shared/agentHub'
import type { MainCapabilityDispatcher } from '../capabilities/dispatcher'
import { emit } from '../lib/events'
import { getMcpServerState } from '../mcp'
import { listCapabilityAudit } from '../capabilities'
import { createCapabilityApprovalQueue } from './approvalQueue'
import { createAcpDriver } from './acpDriver'
import { createAgentHub } from './hub'
import { createDshDriver } from './dshDriver'

export const capabilityApprovalQueue = createCapabilityApprovalQueue({ emit })
const agentEvent = (event: AgentHubEvent) => emit(Events.agentHubEvent, event)
export const agentHub = createAgentHub(
  [
    createAcpDriver({ id: 'codex-acp', label: 'Codex ACP', command: 'codex-acp', emit: agentEvent }),
    // Another DeepSeek Harness on this computer; the default only when Codex ACP is not installed.
    createDshDriver(agentEvent),
    createAcpDriver({ id: 'custom-acp', label: '自定义 ACP', emit: agentEvent }),
  ],
  async () => ({
    activeMcpTools: getMcpServerState().toolCount,
    recentToolCalls: (await listCapabilityAudit({ limit: 50, source: 'external-agent' })).length,
  }),
)
export function attachCapabilityApproval(dispatcher: MainCapabilityDispatcher): void {
  dispatcher.requestApproval = (request, signal) => {
    const open = BrowserWindow.getAllWindows().some((window) => !window.isDestroyed() && !window.webContents.isDestroyed())
    return open ? capabilityApprovalQueue.requestApproval(request, signal) : Promise.resolve(false)
  }
}
export async function stopAgentHub(): Promise<void> {
  // Only drop external-agent requests so disabling 外部 Agent never cancels Moss Bot approvals.
  capabilityApprovalQueue.clear('external-agent')
  await agentHub.shutdown()
}
