import { BOARD_AND_REVIEW_TOOLS } from './board'
import { COMPUTE_AND_MODEL_TOOLS } from './compute'
import { DELEGATION_TOOLS } from './delegation'
import { GATEWAY_TOOLS } from './gateways'
import { MANGA_AND_TRAINING_TOOLS } from './mangaTraining'
import { MEMORY_AND_SKILL_TOOLS } from './memorySkills'
import { PROJECT_AND_ASSET_TOOLS } from './projects'
import type { UnifiedToolSpec } from './spec'
import { SYSTEM_TOOLS } from './system'
import { WORKSPACE_TOOLS } from './workspace'

/**
 * Complete canonical catalog assembled in deterministic domain order:
 * 61 business tools + 4 risk-tiered meta gateways = 65 tools.
 */
export const UNIFIED_TOOL_CATALOG: readonly UnifiedToolSpec[] = [
  ...BOARD_AND_REVIEW_TOOLS,
  ...WORKSPACE_TOOLS,
  ...PROJECT_AND_ASSET_TOOLS,
  ...MEMORY_AND_SKILL_TOOLS,
  ...COMPUTE_AND_MODEL_TOOLS,
  ...MANGA_AND_TRAINING_TOOLS,
  ...SYSTEM_TOOLS,
  ...DELEGATION_TOOLS,
  ...GATEWAY_TOOLS,
]
