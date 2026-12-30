import { capabilityFail, capabilityOk, type CapabilityResult, type UnifiedOperationSpec } from '@shared/capabilities'
import { schemas } from '@shared/schemas'
import type { Settings } from '@shared/types'
import { getSettings, updateSettings } from '../../services/settings'
import { enforcePermissionAndApproval } from './approval'
import { isRecord, type UnifiedExecutionContext } from './context'

const SAFE_READ_SETTING_KEYS: readonly (keyof Settings)[] = [
  'theme',
  'language',
  'uiScale',
  'uiAnimation',
  'networkMode',
  'remoteHostsEnabled',
  'workerHostsEnabled',
  'trainingEnabled',
  'gbcEnabled',
  'toolHubEnabled',
  'externalAgentsEnabled',
  'unifiedAgentToolsEnabled',
  'mossBotEnabled',
  'externalImageEditEnabled',
  'engineAutoUpdate',
  'desktopNotifications',
]

const SAFE_EDIT_SETTING_KEYS = new Set<keyof Settings>([
  'theme',
  'uiScale',
  'uiAnimation',
  'desktopNotifications',
  'engineAutoUpdate',
  'toolHubEnabled',
  'gbcEnabled',
  'trainingEnabled',
  'remoteHostsEnabled',
  'workerHostsEnabled',
])

/**
 * Execute validated, allowlisted settings reads/writes.
 * Mutations are strictly validated through `schemas.settingsUpdate` and routed
 * through `ctx.applySettingsPatch` when injected so theme, broadcast, and
 * lifecycle side effects execute identically to desktop IPC.
 */
export async function executeSettingsOperation(
  operation: UnifiedOperationSpec,
  args: Record<string, unknown>,
  ctx: UnifiedExecutionContext,
): Promise<CapabilityResult> {
  if (operation.originalId === 'moss_bot_studio_settings_read') {
    const current = getSettings()
    const safe: Record<string, unknown> = {}
    for (const key of SAFE_READ_SETTING_KEYS) {
      safe[key] = current[key]
    }
    return capabilityOk({ settings: safe })
  }

  if (operation.originalId !== 'moss_bot_studio_settings_update') {
    return capabilityFail('E_UNSUPPORTED_OPERATION', `不支持的配置操作：${operation.originalId}`)
  }

  const patchInput = isRecord(args.patch) ? args.patch : args
  const rawFiltered: Record<string, unknown> = {}
  const rejectedKeys: string[] = []
  for (const [k, v] of Object.entries(patchInput)) {
    if (k === 'op') continue
    if (SAFE_EDIT_SETTING_KEYS.has(k as keyof Settings)) {
      rawFiltered[k] = v
    } else {
      rejectedKeys.push(k)
    }
  }
  if (rejectedKeys.length > 0) {
    return capabilityFail('E_POLICY_DENIED', `以下配置项不允许通过 Agent 修改：${rejectedKeys.join(', ')}`)
  }
  if (Object.keys(rawFiltered).length === 0) {
    return capabilityFail('E_INVALID_ARGS', '请提供至少一项允许修改的非敏感配置项')
  }

  const parsed = schemas.settingsUpdate.safeParse(rawFiltered)
  if (!parsed.success) {
    return capabilityFail('E_INVALID_ARGS', `配置项校验失败：${parsed.error.issues.map((i) => i.message).join('; ')}`)
  }

  const validatedPatch = parsed.data as Partial<Settings>
  const gate = await enforcePermissionAndApproval(ctx, {
    actionId: 'settings.edit',
    packId: operation.packId,
    title: '修改应用设置',
    summary: `修改应用设置：${Object.keys(validatedPatch).join(', ')}`,
    isSideEffect: true,
    policyFloor: 'approval',
    alwaysApprove: true,
    argsPreview: JSON.stringify(validatedPatch),
  })
  if (gate.blocked) return gate.blocked

  const applier = ctx.applySettingsPatch ?? ((patch: Partial<Settings>) => updateSettings(patch))
  const updated = await applier(validatedPatch)
  const safeUpdated: Record<string, unknown> = {}
  for (const key of Object.keys(validatedPatch) as Array<keyof Settings>) {
    safeUpdated[key] = updated[key]
  }
  return capabilityOk({ updated: safeUpdated })
}
