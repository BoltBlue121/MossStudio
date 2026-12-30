import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ALL_CAPABILITY_PACKS } from '@shared/capabilities'
import {
  ALL_TOOL_PACK_IDS,
  CAPABILITY_ACTION_TO_TOOL_PACK_OVERRIDE,
  CAPABILITY_PACK_TO_TOOL_PACK,
  EXCLUDED_CAPABILITY_PACKS,
  NATIVE_TOOL_TO_PACK,
  TOOL_PACK_PRESETS,
  buildStaticToolPackDirectory,
  inferToolPackPreset,
  normalizeToolPacks,
  resolveActionToolPack,
  resolveEffectiveToolPacks,
} from '@shared/mossBotToolPacks'
import { createBuiltinMainDispatcher } from '@main/capabilities/builtinHandlers'
import {
  SELF_EDIT_TOOL_NAMES,
  buildDynamicPolicyDigest,
  buildMossBotTools,
  capabilityWireName,
  computeOmpHeadHash,
} from '@main/mossBot/capabilityBridge'
import { getMemoryRevisionKey, saveProjectMemorySummary } from '@main/mossBot/memoryStore'
import { buildProjectSyncBlock, resolveSessionBoardId } from '@main/mossBot/service'
import { saveMossBotSkill } from '@main/mossBot/skillStore'
import { conciergePrompt, maintenancePrompt } from '@main/mossBot/stateStore'
import { getSettings, updateSettings } from '@main/services/settings'
import { useTempDataRoot } from '../../helpers/tempDir'

useTempDataRoot()

beforeEach(() => {
  updateSettings({
    mossBotEnabled: true,
    externalAgentsEnabled: false,
    remoteHostsEnabled: false,
    workerHostsEnabled: false,
    gbcEnabled: false,
    trainingEnabled: false,
    externalImageEditEnabled: false,
  })
})

describe('Moss Bot tool packs & cache-stable prefix head', () => {
  it('maps every non-excluded capability action to exactly one tool pack and isolates maintenance tools', () => {
    const excluded = new Set<string>(EXCLUDED_CAPABILITY_PACKS)
    for (const pack of ALL_CAPABILITY_PACKS) {
      if (excluded.has(pack.id)) {
        for (const action of pack.actions) {
          expect(resolveActionToolPack(pack.id, action.id)).toBeNull()
        }
        continue
      }
      expect(CAPABILITY_PACK_TO_TOOL_PACK[pack.id], `pack ${pack.id} must be mapped`).toBeDefined()
      for (const action of pack.actions) {
        const mapped = resolveActionToolPack(pack.id, action.id)
        expect(mapped, `action ${action.id} (${pack.id}) must map to a tool pack`).not.toBeNull()
        expect(ALL_TOOL_PACK_IDS).toContain(mapped!)
      }
    }
    // Every override action must belong to an actual registered action in ALL_CAPABILITY_PACKS.
    const allActionIds = new Set<string>(ALL_CAPABILITY_PACKS.flatMap((p) => p.actions.map((a) => a.id)))
    for (const actionId of Object.keys(CAPABILITY_ACTION_TO_TOOL_PACK_OVERRIDE)) {
      expect(allActionIds.has(actionId)).toBe(true)
    }
    // No SELF_EDIT tool may appear in any project pack.
    for (const toolName of SELF_EDIT_TOOL_NAMES) {
      expect(NATIVE_TOOL_TO_PACK[toolName]).toBe('maintenance')
    }
    expect(NATIVE_TOOL_TO_PACK.moss_pack_describe).toBe('core')
    expect(NATIVE_TOOL_TO_PACK.moss_pack_invoke).toBe('core')
    // Normalization & preset round-trips.
    // Explicit empty list stays `['core']`; only `undefined` defaults to all packs.
    expect(normalizeToolPacks([])).toEqual(['core'])
    expect(normalizeToolPacks(undefined)).toEqual([...ALL_TOOL_PACK_IDS])
    expect(normalizeToolPacks(['manga'])).toEqual(['core', 'studio', 'manga'])
    // Removing `studio` cascades to `manga` even when `manga` is also in `pendingAdd`.
    expect(resolveEffectiveToolPacks({ locked: ['core', 'studio', 'manga'], pendingRemove: ['studio'] })).toEqual(['core'])
    expect(resolveEffectiveToolPacks({ locked: ['core'], pendingAdd: ['manga'], pendingRemove: ['studio'] })).toEqual(['core'])
    expect(inferToolPackPreset(TOOL_PACK_PRESETS.paint.packs)).toBe('paint')
    expect(inferToolPackPreset(TOOL_PACK_PRESETS.manga.packs)).toBe('manga')
    expect(inferToolPackPreset(TOOL_PACK_PRESETS.lab.packs)).toBe('lab')
    expect(inferToolPackPreset(TOOL_PACK_PRESETS.full.packs)).toBe('full')
    expect(inferToolPackPreset(['core', 'review'])).toBe('custom')
    expect(resolveEffectiveToolPacks({ locked: ['core', 'studio'], pendingAdd: ['review'], pendingRemove: ['core'] })).toEqual([
      'core',
      'studio',
      'review',
    ])
  })

  it('keeps sorted tools, policySignature, and headHash byte-identical across permission, skill, flag, and board changes', async () => {
    const dispatcher = createBuiltinMainDispatcher()
    const buildHead = (opts: { perm: 'readonly' | 'plan' | 'confirm' | 'auto'; boardId: string }) => {
      const built = buildMossBotTools({
        dispatcher,
        threadId: 'th_main',
        role: 'concierge',
        boardId: opts.boardId,
        packs: TOOL_PACK_PRESETS.paint.packs,
        getPermissionMode: () => opts.perm,
        getSelfEditEnabled: () => false,
        runInRenderer: vi.fn(async () => ({ ok: true, content: '{}' })),
        onBoardChanged: vi.fn(),
        onMemoryChanged: vi.fn(),
      })
      const names = built.tools.map((t) => t.name)
      expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)))
      expect(SELF_EDIT_TOOL_NAMES.size).toBeGreaterThan(0)
      for (const forbidden of SELF_EDIT_TOOL_NAMES) {
        expect(names).not.toContain(forbidden)
      }
      // Every registered native tool must be owned in NATIVE_TOOL_TO_PACK.
      for (const name of names) {
        if (name.startsWith('moss_bot_')) {
          expect(NATIVE_TOOL_TO_PACK[name], `native tool ${name} missing from NATIVE_TOOL_TO_PACK`).toBeDefined()
        }
      }
      const sys = conciergePrompt({
        staticHead: true,
        toolPackDirectory: buildStaticToolPackDirectory(built.packs),
        permissionMode: opts.perm,
        projectId: opts.boardId,
      })
      return { policySignature: built.policySignature, headHash: computeOmpHeadHash(sys, built.tools) }
    }

    const baseline = buildHead({ perm: 'auto', boardId: 'proj-a' })
    updateSettings({ remoteHostsEnabled: true, workerHostsEnabled: true, gbcEnabled: true, trainingEnabled: true })
    await saveMossBotSkill({ name: '临时测试技能', description: '不应影响头部哈希', content: '# body', enabled: true }, dispatcher)
    const afterChanges = buildHead({ perm: 'readonly', boardId: 'proj-b' })

    expect(afterChanges.policySignature).toBe(baseline.policySignature)
    expect(afterChanges.headHash).toBe(baseline.headHash)

    // Dynamic policy digest reflects live changes and content-only skill edits cleanly for `<policy_sync>`.
    const policy = buildDynamicPolicyDigest(dispatcher, getSettings(), 'readonly', false)
    expect(policy.text).toContain('只读规划')
    expect(policy.text).toContain('临时测试技能')
    expect(policy.text).toContain('已开启')
    await saveMossBotSkill(
      { slug: '临时测试技能', name: '临时测试技能', description: '不应影响头部哈希', content: '# updated body', enabled: true },
      dispatcher,
    )
    const policyAfterEdit = buildDynamicPolicyDigest(dispatcher, getSettings(), 'readonly', false)
    expect(policyAfterEdit.signature).not.toBe(policy.signature)
  })

  it('registers flagged-pack tools statically and enforces live E_FEATURE_OFF and E_PACK_DISABLED gates outside read dedup', async () => {
    const dispatcher = createBuiltinMainDispatcher()
    const disabledPacks = new Set<'compute' | 'studio'>()
    let turnId = 'turn-gate'
    const built = buildMossBotTools({
      dispatcher,
      threadId: 'th_main',
      role: 'concierge',
      getTurnId: () => turnId,
      getDisabledPacks: () => disabledPacks,
      runInRenderer: vi.fn(async () => ({ ok: true, content: '{}' })),
      onBoardChanged: vi.fn(),
      onMemoryChanged: vi.fn(),
    })
    const ctx = () => ({ toolCallId: 'gate-1', signal: new AbortController().signal, sendUpdate: () => undefined })
    const remoteList = built.tools.find((t) => t.name === capabilityWireName('remote.hosts.list'))
    expect(remoteList).toBeDefined()
    const offRes = (await remoteList!.execute({}, ctx())) as { content: string; isError?: boolean }
    expect(offRes.isError).toBe(true)
    expect(JSON.parse(offRes.content)).toMatchObject({ ok: false, code: 'E_FEATURE_OFF' })

    // Prime same-turn read-dedup cache while `compute` is enabled, then disable `compute` and verify gate beats dedup!
    const catalogInstalled = built.tools.find((t) => t.name === capabilityWireName('models.catalog.installed'))!
    await catalogInstalled.execute({}, ctx())
    disabledPacks.add('compute')
    const packOffRes = (await catalogInstalled.execute({}, ctx())) as { content: string; isError?: boolean }
    expect(packOffRes.isError).toBe(true)
    expect(JSON.parse(packOffRes.content)).toMatchObject({ ok: false, code: 'E_PACK_DISABLED', packId: 'compute' })

    // Disabling `studio` cascades to `manga` at runtime.
    disabledPacks.clear()
    disabledPacks.add('studio')
    const mangaList = built.tools.find((t) => t.name === capabilityWireName('manga.series.list'))!
    const cascadeRes = (await mangaList.execute({}, ctx())) as { content: string; isError?: boolean }
    expect(cascadeRes.isError).toBe(true)
    expect(JSON.parse(cascadeRes.content)).toMatchObject({ ok: false, code: 'E_PACK_DISABLED', packId: 'manga' })
    turnId = 'turn-done'
    expect(turnId).toBe('turn-done')
  })

  it('isolates per-project memory revisions and emits only changed <project_sync> sections', async () => {
    const revA0 = getMemoryRevisionKey('proj_a')
    const revB0 = getMemoryRevisionKey('proj_b')
    await saveProjectMemorySummary('proj_a', '项目 A 摘要')
    expect(getMemoryRevisionKey('proj_a')).not.toBe(revA0)
    expect(getMemoryRevisionKey('proj_b')).toBe(revB0)

    const first = buildProjectSyncBlock({
      prev: { seq: 0 },
      projectId: 'proj_a',
      boardId: 'proj-proj_a',
      boardTitle: '主画板',
      policyText: 'mode: auto',
      policySig: 'p1',
    })
    expect(first.changed).toBe(true)
    expect(first.block).toContain('<project_sync rev="1">')
    expect(first.block).toContain('<memory_sync>')
    expect(first.block).toContain('<policy_sync>')
    expect(first.block).toContain('<board_sync>')

    // Identical state emits nothing.
    const unchanged = buildProjectSyncBlock({
      prev: first.nextMarkers,
      projectId: 'proj_a',
      boardId: 'proj-proj_a',
      boardTitle: '主画板',
      policyText: 'mode: auto',
      policySig: 'p1',
    })
    expect(unchanged.changed).toBe(false)
    expect(unchanged.block).toBe('')

    // Changing only policy emits ONLY <policy_sync> (no redundant memory or board block).
    const policyOnly = buildProjectSyncBlock({
      prev: first.nextMarkers,
      projectId: 'proj_a',
      boardId: 'proj-proj_a',
      boardTitle: '主画板',
      policyText: 'mode: confirm',
      policySig: 'p2',
    })
    expect(policyOnly.changed).toBe(true)
    expect(policyOnly.block).toContain('<project_sync rev="2">')
    expect(policyOnly.block).toContain('<policy_sync>')
    expect(policyOnly.block).not.toContain('<memory_sync>')
    expect(policyOnly.block).not.toContain('<board_sync>')
    expect(policyOnly.nextMarkers.hadMemory).toBe(true)

    // Worker reused across boards A -> B routes stickies to B (not stale initial board A).
    expect(
      resolveSessionBoardId({
        turnBoardId: 'proj-board_b',
        lastTurnBoardId: 'proj-board_a',
        initialBoardId: 'proj-board_a',
        activeBoardId: 'board-main',
      }),
    ).toBe('proj-board_b')
    expect(
      resolveSessionBoardId({
        lastTurnBoardId: 'proj-board_b',
        initialBoardId: 'proj-board_a',
        activeBoardId: 'board-main',
      }),
    ).toBe('proj-board_b')

    // Maintenance static head does not claim creative packs are locked in.
    const maintHead = maintenancePrompt({
      staticHead: true,
      toolPackDirectory: '## 维护进程工具边界（静态前缀）\n- 不包含画布创作、生图或漫画连载工具。',
    })
    expect(maintHead).toContain('不包含画布创作')
    expect(maintHead).not.toContain('已固化')

    // Board rename emits updated <board_sync>; clearing board emits explicit removal.
    const renamed = buildProjectSyncBlock({
      prev: policyOnly.nextMarkers,
      projectId: 'proj_a',
      boardId: 'proj-proj_a',
      boardTitle: '重命名画板',
      policyText: 'mode: confirm',
      policySig: 'p2',
    })
    expect(renamed.block).toContain('<board_sync>')
    expect(renamed.block).toContain('重命名画板')

    const cleared = buildProjectSyncBlock({
      prev: renamed.nextMarkers,
      projectId: 'proj_a',
      policyText: 'mode: confirm',
      policySig: 'p2',
    })
    expect(cleared.block).toContain('无活动画板')

    // `toolPackSig` does NOT advance when `toolPackDelta` is omitted.
    const emptyDelta = buildProjectSyncBlock({
      prev: cleared.nextMarkers,
      projectId: 'proj_a',
      policyText: 'mode: confirm',
      policySig: 'p2',
      toolPackSig: 'tp-2',
    })
    expect(emptyDelta.nextMarkers.toolPackSig).toBeUndefined()

    // Cold resume (missing memoryKey) emits authoritative empty replacement when memory is empty.
    const coldEmpty = buildProjectSyncBlock({
      prev: { seq: 0 },
      projectId: 'proj_clean',
      policyText: 'mode: auto',
      policySig: 'p1',
    })
    expect(coldEmpty.block).toContain('<memory_sync>')
    expect(coldEmpty.block).toContain('当前记忆已清空')
  })

  it('supports hot-mounted packs via moss_pack_describe and moss_pack_invoke while isolating maintenance', async () => {
    const dispatcher = createBuiltinMainDispatcher()
    const effective = new Set<'core' | 'studio' | 'compute'>(['core', 'studio'])
    const built = buildMossBotTools({
      dispatcher,
      threadId: 'thp-demo',
      role: 'concierge',
      packs: ['core', 'studio'],
      getEffectivePacks: () => effective,
      getPermissionMode: () => 'auto',
      runInRenderer: vi.fn(async () => ({ ok: true, content: '{}' })),
      onBoardChanged: vi.fn(),
      onMemoryChanged: vi.fn(),
    })
    const ctx = () => ({ toolCallId: 'gw-1', signal: new AbortController().signal, sendUpdate: () => undefined })
    const describeTool = built.tools.find((t) => t.name === 'moss_pack_describe')!
    const invokeTool = built.tools.find((t) => t.name === 'moss_pack_invoke')!
    expect(describeTool).toBeDefined()
    expect(invokeTool).toBeDefined()

    // While `compute` is NOT yet active, describe & invoke refuse with E_PACK_DISABLED.
    const blockedDesc = (await describeTool.execute({ packId: 'compute' }, ctx())) as { content: string; isError?: boolean }
    expect(blockedDesc.isError).toBe(true)
    expect(JSON.parse(blockedDesc.content)).toMatchObject({ ok: false, code: 'E_PACK_DISABLED', packId: 'compute' })
    const blockedInv = (await invokeTool.execute({ actionId: 'models.catalog.installed' }, ctx())) as { content: string; isError?: boolean }
    expect(blockedInv.isError).toBe(true)
    expect(JSON.parse(blockedInv.content)).toMatchObject({ ok: false, code: 'E_PACK_DISABLED', packId: 'compute' })

    // Hot-mount `compute` without rebuilding tools[]: gateway immediately discovers & executes it.
    effective.add('compute')
    const descOk = JSON.parse(String(await describeTool.execute({ packId: 'compute' }, ctx()))) as {
      ok: boolean
      actions: Array<{ actionId: string }>
    }
    expect(descOk.ok).toBe(true)
    expect(descOk.actions.some((a) => a.actionId === 'models.catalog.installed')).toBe(true)
    const invOk = (await invokeTool.execute({ actionId: 'models.catalog.installed' }, ctx())) as {
      content: string
      isError?: boolean
    }
    expect(invOk.isError).toBe(false)
    expect((JSON.parse(invOk.content) as { error?: string }).error).toBeUndefined()

    // Flagged action (`remote.hosts.list`) still returns E_FEATURE_OFF while flag is off.
    const flagBlocked = (await invokeTool.execute({ actionId: 'remote.hosts.list' }, ctx())) as { content: string; isError?: boolean }
    expect(flagBlocked.isError).toBe(true)
    expect(JSON.parse(flagBlocked.content)).toMatchObject({ ok: false, code: 'E_FEATURE_OFF' })

    // Maintenance process never receives gateway tools.
    const maint = buildMossBotTools({
      dispatcher,
      threadId: 'th_maintenance',
      role: 'maintenance',
      runInRenderer: vi.fn(async () => ({ ok: true, content: '{}' })),
      onBoardChanged: vi.fn(),
      onMemoryChanged: vi.fn(),
    })
    expect(maint.tools.some((t) => t.name === 'moss_pack_describe')).toBe(false)
    expect(maint.tools.some((t) => t.name === 'moss_pack_invoke')).toBe(false)

    // Positive allowlist guard: stale live worker slot still rejects removed `compute` after concierge folds pending.remove.
    const workerEffective = new Set<'core' | 'studio' | 'compute'>(['core', 'studio', 'compute'])
    const staleWorker = buildMossBotTools({
      dispatcher,
      threadId: 'th_worker_stale',
      role: 'worker',
      packs: ['core', 'studio', 'compute'],
      getEffectivePacks: () => workerEffective,
      getDisabledPacks: () => new Set(), // simulates post-fold empty pending.remove
      getPermissionMode: () => 'auto',
      runInRenderer: vi.fn(async () => ({ ok: true, content: '{}' })),
      onBoardChanged: vi.fn(),
      onMemoryChanged: vi.fn(),
    })
    workerEffective.delete('compute')
    const staleCatalog = staleWorker.tools.find((t) => t.name === capabilityWireName('models.catalog.get'))!
    const staleRes = (await staleCatalog.execute({ id: 'x' }, ctx())) as { content: string; isError?: boolean }
    expect(staleRes.isError).toBe(true)
    expect(JSON.parse(staleRes.content)).toMatchObject({ ok: false, code: 'E_PACK_DISABLED', packId: 'compute' })

    // Compact `moss_pack_describe()` with no args returns only hot-mounted index, not all locked schemas.
    const compactIdx = JSON.parse(String(await describeTool.execute({}, ctx()))) as {
      ok: boolean
      hotMounted: Array<{ packId: string; actionIds: string[] }>
    }
    expect(compactIdx.ok).toBe(true)
    expect(compactIdx.hotMounted.map((h) => h.packId)).toEqual(['compute'])
  })
})
