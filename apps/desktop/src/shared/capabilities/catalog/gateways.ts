import { defineOperation, defineTool, type UnifiedToolSpec } from './spec'

export const GATEWAY_TOOLS: readonly UnifiedToolSpec[] = [
  defineTool({
    id: 'tools.describe',
    domain: 'gateway',
    group: '元网关',
    title: '发现可用工具与参数规范',
    description:
      'Browse authorized tool domains/operations or inspect the trimmed JSON Schema, gateway channel and examples for a specific tool id.',
    lazyCore: true,
    isGateway: true,
    operations: [
      defineOperation({
        op: 'describe',
        originalId: 'moss_pack_describe',
        legacyAliases: ['moss_bot_pack_describe', 'meta.pack.describe'],
        title: '查询已生效工具集能力',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'session',
        packId: 'meta.pack_gateway',
        gatewayChannel: 'tools.read',
      }),
    ],
  }),
  defineTool({
    id: 'tools.read',
    domain: 'gateway',
    group: '元网关',
    title: '按需执行只读工具',
    description:
      'Invoke any authorized pure read-only operation by canonical id (`{ id, args }`). Rejects mutating or destructive targets with E_GATEWAY_CHANNEL.',
    lazyCore: true,
    isGateway: true,
    operations: [
      defineOperation({
        op: 'invoke_read',
        originalId: 'moss_pack_invoke',
        legacyAliases: ['moss_bot_pack_invoke', 'meta.pack.invoke'],
        title: '调用只读工具',
        effects: ['read'],
        policyFloor: 'auto',
        idempotent: true,
        target: 'main',
        scope: 'session',
        packId: 'meta.pack_gateway',
        gatewayChannel: 'tools.read',
      }),
    ],
  }),
  defineTool({
    id: 'tools.apply',
    domain: 'gateway',
    group: '元网关',
    title: '按需执行常规写入与运行工具',
    description:
      'Invoke any authorized standard write, navigation or run operation by canonical id (`{ id, args }`). Rejects destructive or approval-floor targets with E_GATEWAY_CHANNEL.',
    lazyCore: true,
    isGateway: true,
    operations: [
      defineOperation({
        op: 'invoke_apply',
        originalId: 'tools.apply.invoke',
        native: true,
        title: '调用常规写入或运行工具',
        effects: ['write', 'run'],
        policyFloor: 'auto',
        target: 'main',
        scope: 'session',
        packId: 'meta.pack_gateway',
        gatewayChannel: 'tools.apply',
      }),
    ],
  }),
  defineTool({
    id: 'tools.maintain',
    domain: 'gateway',
    group: '元网关',
    title: '按需执行高风险审批或删除工具',
    description:
      'Invoke an authorized approval-gated, destructive, delete, or maintenance operation by canonical id (`{ id, args }`). Always enforces policyFloor and approval gates.',
    lazyCore: true,
    isGateway: true,
    operations: [
      defineOperation({
        op: 'invoke_maintain',
        originalId: 'tools.maintain.invoke',
        native: true,
        title: '调用高风险或维护工具',
        effects: ['write', 'delete'],
        policyFloor: 'approval',
        destructive: true,
        maintenance: true,
        target: 'main',
        scope: 'session',
        packId: 'meta.pack_gateway',
        gatewayChannel: 'tools.maintain',
      }),
    ],
  }),
]
