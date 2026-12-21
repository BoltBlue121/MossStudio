import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createCapabilityApprovalQueue } from '@main/agentHub/approvalQueue'
import { agentPicturePath } from '@main/capabilities/agentPaths'
import { capabilityFlags, createBuiltinMainHandlers } from '@main/capabilities/builtinHandlers'
import { createBuiltinMainDispatcher } from '@main/capabilities'
import { paths } from '@main/lib/paths'
import { studioPicturePath } from '@main/services/gallery'
import { DEFAULT_SETTINGS, updateSettings } from '@main/services/settings'
import { useTempDataRoot } from '../../helpers/tempDir'

describe('Moss Bot foundation contracts and isolation', () => {
  useTempDataRoot()

  it('keeps Moss Bot off by default and roots its isolated state under <dataRoot>/moss-bot/', () => {
    expect(DEFAULT_SETTINGS.mossBotEnabled).toBe(false)
    expect(DEFAULT_SETTINGS.mossBotProviderId).toBeNull()
    expect(DEFAULT_SETTINGS.mossBotOmpPath).toBeNull()

    const root = paths.mossBot()
    expect(paths.mossBotState().startsWith(root)).toBe(true)
    expect(paths.mossBotBoards().startsWith(root)).toBe(true)
    expect(paths.mossBotAssets().startsWith(root)).toBe(true)
    expect(paths.mossBotMemory().startsWith(root)).toBe(true)
    expect(paths.mossBotSkills().startsWith(root)).toBe(true)
    expect(paths.mossBotTemplates().startsWith(root)).toBe(true)
    expect(paths.mossBotBookmarks().startsWith(root)).toBe(true)
  })

  it('isolates approval queues strictly by caller source', async () => {
    const queue = createCapabilityApprovalQueue({ emit: vi.fn() })
    const extPromise = queue.requestApproval({
      actionId: 'studio.projects.delete',
      packId: 'studio.projects',
      title: '删除项目',
      summary: 'ext',
      argsPreview: '{}',
      source: 'external-agent',
    })
    const botPromise = queue.requestApproval({
      actionId: 'studio.projects.delete',
      packId: 'studio.projects',
      title: '删除项目',
      summary: 'bot',
      argsPreview: '{}',
      source: 'moss-bot',
    })

    expect(queue.listPending('moss-bot')).toHaveLength(1)
    expect(queue.listPending('external-agent')).toHaveLength(1)

    const botId = queue.listPending('moss-bot')[0]!.id
    const extId = queue.listPending('external-agent')[0]!.id

    // Cross-source or empty-scope resolution must always fail.
    expect(queue.resolve(botId, 'approve', [])).toBe(false)
    expect(queue.resolve(botId, 'approve', ['external-agent'])).toBe(false)
    expect(queue.resolve(extId, 'approve', ['moss-bot'])).toBe(false)

    // Clearing one source never cancels the other.
    queue.clear('moss-bot')
    expect(await botPromise).toBe(false)
    expect(queue.listPending('moss-bot')).toHaveLength(0)
    expect(queue.listPending('external-agent')).toHaveLength(1)

    expect(queue.resolve(extId, 'approve', ['external-agent'])).toBe(true)
    expect(await extPromise).toBe(true)
  })

  it('gates capabilityFlags and system.window.focus independently for moss-bot', async () => {
    const onlyBot = { ...DEFAULT_SETTINGS, mossBotEnabled: true, externalAgentsEnabled: false, externalImageEditEnabled: true }
    expect(capabilityFlags(onlyBot, 'moss-bot').externalImageEditEnabled).toBe(true)
    expect(capabilityFlags(onlyBot, 'external-agent').externalImageEditEnabled).toBe(false)

    const onlyExternal = { ...DEFAULT_SETTINGS, mossBotEnabled: false, externalAgentsEnabled: true, externalImageEditEnabled: true }
    expect(capabilityFlags(onlyExternal, 'moss-bot').externalImageEditEnabled).toBe(false)
    expect(capabilityFlags(onlyExternal, 'external-agent').externalImageEditEnabled).toBe(true)

    const dispatcher = createBuiltinMainDispatcher()
    const handlers = createBuiltinMainHandlers()
    const focusAction = dispatcher.registry.getAction('system.window.focus')!.descriptor
    expect(() =>
      handlers['system.window.focus']!(
        { route: '/studio' },
        { callId: 'c-focus', action: focusAction, source: 'moss-bot', signal: new AbortController().signal },
      ),
    ).toThrow(/不会自动切换窗口/)
  })

  it('confines agentPaths and gallery access for moss-bot assets to enabled state and local paths', async () => {
    const assetsDir = paths.mossBotAssets()
    mkdirSync(assetsDir, { recursive: true })
    const assetFile = join(assetsDir, 'sample.png')
    writeFileSync(assetFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))

    const outsideFile = join(paths.root(), 'outside.png')
    writeFileSync(outsideFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))

    updateSettings({ mossBotEnabled: false })
    expect(await studioPicturePath(assetFile)).toBeNull()
    await expect(agentPicturePath(assetFile, 'moss-bot')).rejects.toThrow()

    updateSettings({ mossBotEnabled: true })
    expect(await studioPicturePath(assetFile)).toBeTruthy()
    expect(await studioPicturePath('\\\\attacker\\share\\evil.png')).toBeNull()
    expect(await agentPicturePath(assetFile, 'moss-bot')).toBeTruthy()
    await expect(agentPicturePath(outsideFile, 'moss-bot')).rejects.toThrow()
    await expect(agentPicturePath('\\\\attacker\\share\\evil.png', 'moss-bot')).rejects.toThrow()
  })

  it('authorizes image.edit.run for moss-bot independently of externalAgentsEnabled', async () => {
    const dispatcher = createBuiltinMainDispatcher()
    updateSettings({ mossBotEnabled: true, externalAgentsEnabled: false, externalImageEditEnabled: true })
    expect(dispatcher.list({ profile: 'atomic', source: 'moss-bot' }).actions.some((a) => a.id === 'image.edit.run')).toBe(true)
    expect(dispatcher.list({ profile: 'atomic', source: 'external-agent' }).actions.some((a) => a.id === 'image.edit.run')).toBe(false)

    updateSettings({ mossBotEnabled: false, externalAgentsEnabled: true, externalImageEditEnabled: true })
    expect(dispatcher.list({ profile: 'atomic', source: 'moss-bot' }).actions.some((a) => a.id === 'image.edit.run')).toBe(false)
    expect(dispatcher.list({ profile: 'atomic', source: 'external-agent' }).actions.some((a) => a.id === 'image.edit.run')).toBe(true)
  })
})
