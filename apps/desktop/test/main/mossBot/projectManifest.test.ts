import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ALL_TOOL_PACK_IDS, TOOL_PACK_PRESETS } from '@shared/mossBotToolPacks'
import { paths } from '@main/lib/paths'
import {
  addProjectBoard,
  buildProjectToolPackDelta,
  foldProjectToolPacks,
  getProjectManifest,
  initProjectManifest,
  markOrphanedProjects,
  projectPrimaryBoardIdFor,
  projectThreadIdFor,
  resolveProjectIdForBoard,
  selectProjectBoard,
  setProjectToolPacks,
} from '@main/mossBot/projectManifestStore'
import { buildProjectSyncBlock } from '@main/mossBot/service'
import { useTempDataRoot } from '../../helpers/tempDir'

useTempDataRoot()

describe('Moss Bot sidecar project manifest store', () => {
  it('lazy-migrates legacy projects as full preset without writing files on disk', () => {
    const manifest = getProjectManifest('proj_legacy', '旧项目')
    expect(manifest.projectId).toBe('proj_legacy')
    expect(manifest.toolPacks.preset).toBe('full')
    expect(manifest.toolPacks.locked).toEqual([...ALL_TOOL_PACK_IDS])
    expect(manifest.primaryBoardId).toBe(projectPrimaryBoardIdFor('proj_legacy'))
    expect(manifest.session.threadId).toBe(projectThreadIdFor('proj_legacy'))
    expect(existsSync(join(paths.mossBotProjects(), 'proj_legacy', 'manifest.json'))).toBe(false)
  })

  it('persists preset locks, computes pending hot-mount/disable deltas, cascades studio->manga, and folds cleanly', async () => {
    const init = await initProjectManifest('proj_paint', { title: '概念图', preset: 'paint' })
    expect(init.toolPacks.preset).toBe('paint')
    expect(init.toolPacks.locked).toEqual([...TOOL_PACK_PRESETS.paint.packs])

    // Add `compute` + `manga` mid-project without changing `locked`.
    const added = await setProjectToolPacks('proj_paint', { packs: ['core', 'studio', 'compute', 'manga'] })
    expect(added.manifest.toolPacks.locked).toEqual(['core', 'studio'])
    expect(added.manifest.toolPacks.pending.add).toEqual(['manga', 'compute'])
    expect(added.manifest.toolPacks.pending.remove).toEqual([])
    const delta = buildProjectToolPackDelta(added.manifest)
    expect(delta?.text).toContain('moss_pack_describe')
    expect(delta?.text).toContain('compute')

    // Removing `studio` cascades to `manga` cleanly.
    const removed = await setProjectToolPacks('proj_paint', { packs: ['core', 'compute'] })
    expect(removed.manifest.toolPacks.pending.remove).toEqual(['studio'])
    expect(removed.manifest.toolPacks.pending.add).toEqual(['compute'])

    // Folding promotes effective packs into `locked`, clears `pending`, and updates `boundRevision`.
    const folded = await foldProjectToolPacks('proj_paint', { headHash: 'abc123' })
    expect(folded.toolPacks.locked).toEqual(['core', 'compute'])
    expect(folded.toolPacks.pending).toEqual({ add: [], remove: [] })
    expect(folded.toolPacks.boundRevision).toBe(folded.toolPacks.revision)
    expect(folded.session.headHash).toBe('abc123')
    expect(buildProjectToolPackDelta(folded)).toBeNull()
  })

  it('manages multi-sheet project boards, reverse project lookup, orphan marking, and corrupt quarantine', async () => {
    await initProjectManifest('proj_multi', { title: '主画板', preset: 'manga' })
    const { manifest: withSheet, board } = await addProjectBoard('proj_multi', '分镜草稿', '主画板')
    expect(withSheet.boards).toHaveLength(2)
    expect(withSheet.activeBoardId).toBe(board.id)
    expect(resolveProjectIdForBoard(board.id)).toBe('proj_multi')
    expect(resolveProjectIdForBoard('proj-legacy_unpersisted')).toBe('legacy_unpersisted')

    const switched = await selectProjectBoard('proj_multi', withSheet.primaryBoardId)
    expect(switched.activeBoardId).toBe(withSheet.primaryBoardId)
    await expect(selectProjectBoard('proj_multi', 'pb-foreign')).rejects.toMatchObject({ code: 'E_PROJECT_BOARD_NOT_FOUND' })

    expect(await markOrphanedProjects(new Set())).toBe(1)
    expect(getProjectManifest('proj_multi').status).toBe('orphaned')
    expect(await markOrphanedProjects(new Set(['proj_multi']))).toBe(1)
    expect(getProjectManifest('proj_multi').status).toBe('active')

    // Corrupt manifest fails closed instead of silently expanding to full preset or overwriting bytes.
    const file = join(paths.mossBotProjects(), 'proj_multi', 'manifest.json')
    writeFileSync(file, '{broken-json', 'utf8')
    expect(() => getProjectManifest('proj_multi', '主画板')).toThrow(/已损坏/)

    // Over-long projectId (> 75 chars) is rejected so `proj-<id>` never exceeds 80-char board ID limit.
    expect(() => getProjectManifest('a'.repeat(76))).toThrow(/75/)

    // Ambiguous pack update (`custom` without explicit `packs`) is rejected cleanly.
    await expect(setProjectToolPacks('proj_clean_err', { preset: 'custom' })).rejects.toMatchObject({ code: 'E_INVALID_TOOL_PACKS' })

    // Foreign primary board (`proj-other`) injected as a sheet entry is rejected as corrupt.
    const foreign = JSON.stringify({
      schemaVersion: 1,
      projectId: 'proj_multi',
      status: 'active',
      createdAt: '2026-12-21T00:00:00.000Z',
      updatedAt: '2026-12-21T00:00:00.000Z',
      toolPacks: { preset: 'full', locked: ['core'], pending: { add: [], remove: [] }, revision: 1, boundRevision: 1, history: [] },
      boards: [{ id: 'proj-other', title: 'Hijack', kind: 'sheet', createdAt: '2026-12-21T00:00:00.000Z' }],
      primaryBoardId: 'proj-proj_multi',
      activeBoardId: 'proj-other',
      session: { threadId: projectThreadIdFor('proj_multi'), ompSessionId: '00000000-0000-4000-a000-000000000001' },
      memory: { l2: 'memory/projects/proj_multi' },
    })
    writeFileSync(file, foreign, 'utf8')
    expect(() => getProjectManifest('proj_multi')).toThrow(/结构无效/)
  })

  it('emits authoritative <board_sync> clear on cold resume when no board is active', () => {
    const coldNoBoard = buildProjectSyncBlock({
      prev: { seq: 0 },
      policyText: 'mode: auto',
      policySig: 'p1',
    })
    expect(coldNoBoard.block).toContain('<board_sync>')
    expect(coldNoBoard.block).toContain('无活动画板')
  })
})
