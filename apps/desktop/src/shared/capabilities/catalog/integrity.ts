import type { CapabilityRegistry } from '../registry'
import { UNIFIED_TOOL_CATALOG } from './catalog'
import { LEGACY_ENTRY_TO_UNIFIED } from './lookup'

/**
 * All 33 legacy native tool names previously hardcoded in `capabilityBridge.ts`.
 * Verified exhaustively in unit tests against the unified catalog.
 */
export const ALL_LEGACY_NATIVE_BOT_TOOLS: readonly string[] = [
  'moss_pack_describe',
  'moss_pack_invoke',
  'moss_bot_board_inspect',
  'moss_bot_sticky_upsert',
  'moss_bot_sticky_delete',
  'moss_bot_sticky_link',
  'moss_bot_template_list',
  'moss_bot_template_save',
  'moss_bot_template_delete',
  'moss_bot_skill_list',
  'moss_bot_skill_read',
  'moss_bot_skill_save',
  'moss_bot_skill_distill',
  'moss_bot_skill_manage',
  'moss_bot_memory_list',
  'moss_bot_memory_recall',
  'moss_bot_memory_zoom',
  'moss_bot_memory_remember',
  'moss_bot_memory_record_lesson',
  'moss_bot_memory_update_profile',
  'moss_bot_memory_update_lesson',
  'moss_bot_memory_forget',
  'moss_bot_studio_settings_read',
  'moss_bot_studio_settings_update',
  'moss_bot_remote_host_save',
  'moss_bot_remote_engine_install',
  'moss_bot_remote_models_scan',
  'moss_bot_remote_model_prepare',
  'moss_bot_bookmark_list',
  'moss_bot_bookmark_pin',
  'moss_bot_bookmark_unpin',
  'moss_bot_delegate_task',
  'moss_bot_delegate_status',
]

export interface UnifiedCatalogIntegrityReport {
  totalTools: number
  businessTools: number
  gatewayTools: number
  registryActionCount: number
  missingRegistryIds: string[]
  missingNativeTools: string[]
  /** Non-native, non-gateway catalog leaves that do not exist in the capability registry. */
  orphanedCatalogIds: string[]
}

/**
 * Bidirectionally verify catalog integrity:
 * 1. Every action (and legacy alias) in the CapabilityRegistry is mapped.
 * 2. Every legacy native Moss Bot tool is mapped.
 * 3. Every non-native, non-gateway catalog operation actually exists in the CapabilityRegistry.
 */
export function validateUnifiedCatalogIntegrity(
  registry: CapabilityRegistry,
  allEnabledFlags: Readonly<Record<string, boolean>>,
): UnifiedCatalogIntegrityReport {
  const registryActions = registry.listActions({ enabledFlags: allEnabledFlags })
  const registryIds = new Set<string>(registryActions.map((action) => action.id))
  const missingRegistryIds: string[] = []
  for (const action of registryActions) {
    if (!LEGACY_ENTRY_TO_UNIFIED.has(action.id)) {
      missingRegistryIds.push(action.id)
    }
    if (action.legacyAlias && !LEGACY_ENTRY_TO_UNIFIED.has(action.legacyAlias)) {
      missingRegistryIds.push(`alias:${action.legacyAlias}`)
    }
  }
  const missingNativeTools = ALL_LEGACY_NATIVE_BOT_TOOLS.filter((name) => !LEGACY_ENTRY_TO_UNIFIED.has(name))

  const orphanedCatalogIds: string[] = []
  for (const spec of UNIFIED_TOOL_CATALOG) {
    if (spec.isGateway) continue
    for (const operation of spec.operations) {
      if (operation.native) continue
      if (!registryIds.has(operation.originalId)) {
        orphanedCatalogIds.push(`${spec.id}.${operation.op}:${operation.originalId}`)
      }
    }
  }

  const gatewayTools = UNIFIED_TOOL_CATALOG.filter((spec) => spec.isGateway).length
  return {
    totalTools: UNIFIED_TOOL_CATALOG.length,
    businessTools: UNIFIED_TOOL_CATALOG.length - gatewayTools,
    gatewayTools,
    registryActionCount: registryActions.length,
    missingRegistryIds,
    missingNativeTools,
    orphanedCatalogIds,
  }
}
