import { capabilityFail, capabilityOk, type CapabilityResult, type UnifiedOperationSpec } from '@shared/capabilities'
import { Events } from '@shared/channels'
import { emit } from '../../lib/events'
import { getCatalog } from '../../services/models'
import { listRemoteDownloads, refreshRemoteDownloads } from '../../services/remoteDownloads'
import { scanRemoteModels } from '../../services/remoteModels'
import { getSettings } from '../../services/settings'
import { getTrainingHost } from '../../services/trainingHosts'
import { asString, type UnifiedExecutionContext } from './context'

/**
 * Shared read-only remote SSH inventory scan available identically to both
 * Moss Bot and External Agents when `remoteHostsEnabled` is active.
 */
export async function executeRemoteNativeOperation(
  operation: UnifiedOperationSpec,
  args: Record<string, unknown>,
  ctx: UnifiedExecutionContext,
): Promise<CapabilityResult> {
  if (operation.originalId !== 'moss_bot_remote_models_scan') {
    return capabilityFail('E_UNSUPPORTED_OPERATION', `不支持的远端操作：${operation.originalId}`)
  }
  if (ctx.signal?.aborted) {
    return capabilityFail('E_ABORTED', '操作已取消')
  }
  const hostId = asString(args.hostId)
  if (!hostId) {
    return capabilityFail('E_INVALID_ARGS', '扫描远端模型需要提供非空 hostId')
  }
  const settings = getSettings()
  if (settings.remoteHostsEnabled !== true) {
    return capabilityFail('E_FEATURE_OFF', '远程主机（SSH）功能未开启，请先在设置 › 功能中启用')
  }
  const host = getTrainingHost(settings, hostId)
  if (!host || host.kind !== 'ssh') {
    return capabilityFail('E_NOT_FOUND', `找不到 SSH 远程主机：${hostId}`)
  }
  try {
    const catalog = await getCatalog(settings, true)
    const [inventory, downloads] = await Promise.all([
      scanRemoteModels(host, catalog),
      refreshRemoteDownloads(hostId).catch(() => listRemoteDownloads().filter((task) => task.hostId === hostId)),
    ])
    const installedModelSet = new Set(inventory.models.filter((m) => m.installed).map((m) => m.id))
    const installedBundles = catalog.bundles
      .filter((b) =>
        [b.components.dit, b.components.textEncoder, b.components.vae, b.support].every((id) => !id || installedModelSet.has(id)),
      )
      .map((b) => ({ id: b.id, name: b.name }))
    if (installedBundles.length > 0) {
      emit(Events.modelsChanged, { reason: 'remote-scan', hostId })
    }
    return capabilityOk({
      hostId,
      root: inventory.root,
      files: inventory.files,
      installedModels: [...installedModelSet],
      installedAdapters: inventory.adapters.filter((a) => a.installed).map((a) => a.id),
      installedBundles,
      ...(inventory.workerModels ? { workerModels: inventory.workerModels.map((m) => ({ id: m.id, name: m.name })) } : {}),
      ...(inventory.defaultModelId ? { defaultModelId: inventory.defaultModelId } : {}),
      downloads: downloads.map((t) => ({
        id: t.id,
        targetId: t.targetId,
        label: t.label,
        state: t.state,
        filesDone: t.filesDone,
        filesTotal: t.filesTotal,
        bytes: t.bytes,
        totalBytes: t.totalBytes,
        speedBps: t.speedBps,
        ...(t.error ? { error: t.error } : {}),
        ...(t.connectionError ? { connectionError: t.connectionError } : {}),
      })),
    })
  } catch (error) {
    return capabilityFail('E_REMOTE_SCAN', error instanceof Error ? error.message : String(error))
  }
}
