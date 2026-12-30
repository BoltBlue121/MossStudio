export {
  TOOL_DOMAIN_DEFINITIONS,
  defineOperation,
  defineTool,
  type AgentPermissionMode,
  type CallerRestriction,
  type GatewayChannelId,
  type RoutingDiscriminatorKey,
  type ToolAnnotations,
  type ToolDeliveryMode,
  type ToolDomainDescriptor,
  type ToolDomainId,
  type UnifiedOperationSpec,
  type UnifiedToolSpec,
} from './catalog/spec'

export { UNIFIED_TOOL_CATALOG } from './catalog/catalog'

export {
  LEGACY_ENTRY_TO_UNIFIED,
  UNIFIED_TOOL_BY_ID,
  UNIFIED_TOOL_BY_WIRE,
  findUnifiedToolSpec,
  resolveUnifiedTarget,
  type ResolvedUnifiedTarget,
} from './catalog/lookup'

export {
  callerMayUse,
  computeToolAnnotations,
  operationPermittedByMode,
  projectUnifiedCatalog,
  type UnifiedProjectionOptions,
  type UnifiedProjectionResult,
} from './catalog/projection'

export { ALL_LEGACY_NATIVE_BOT_TOOLS, validateUnifiedCatalogIntegrity, type UnifiedCatalogIntegrityReport } from './catalog/integrity'
