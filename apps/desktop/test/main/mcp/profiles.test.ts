import { expect, it } from 'vitest'
import { createMainCapabilityDispatcher } from '../../../src/main/capabilities'
import { MCP_EXCLUDED_PACKS } from '../../../src/main/mcp/server'

it('counts distinct MCP tools by canonical prefix for each built-in preset', () => {
  const dispatcher = createMainCapabilityDispatcher({
    mainHandlers: {},
    readFlags: () => ({
      mossBotDelegateEnabled: true,
      externalImageEditEnabled: true,
      gbcEnabled: true,
      trainingEnabled: true,
      remoteHostsEnabled: true,
      workerHostsEnabled: true,
    }),
  })
  const profiles = ['compact', 'moss-standard', 'moss-layout', 'atomic', 'full', 'proposal-only', 'bot-only'] as const
  const prefixes = ['studio', 'library', 'models', 'system', 'remote', 'image', 'bot']
  const rows = profiles.map((profile) => {
    const { actions, tools } = dispatcher.list({ profile, excludePacks: MCP_EXCLUDED_PACKS, nameStyle: 'canonical' })
    const names = new Set(tools.map((tool) => tool.name))
    expect(names.size).toBe(actions.length)
    expect(actions.some((action) => action.packId === 'studio.ask')).toBe(false)
    const counts = new Map([...prefixes, 'other'].map((key) => [key, 0]))
    for (const name of names) {
      const prefix = name.split('.')[0]
      const key = prefixes.includes(prefix) ? prefix : 'other'
      counts.set(key, counts.get(key)! + 1)
    }
    expect([...counts.values()].reduce((sum, count) => sum + count, 0)).toBe(names.size)
    if (profile === 'bot-only') {
      expect(names.size).toBe(3)
      expect(counts.get('bot')).toBe(names.size)
    } else {
      expect(names.size).toBeGreaterThan(3)
      if (profile === 'compact') expect(names.size).toBeGreaterThanOrEqual(75)
      if (profile === 'moss-standard') expect(names.size).toBeGreaterThanOrEqual(65)
      if (profile === 'moss-layout') expect(names.size).toBeGreaterThanOrEqual(70)
      if (profile === 'atomic' || profile === 'full') expect(names.size).toBeGreaterThanOrEqual(100)
      if (profile === 'proposal-only') expect(names.size).toBeGreaterThanOrEqual(35)
    }
    return `| ${[profile, names.size, ...counts.values()].join(' | ')} |`
  })
  if (process.env.MCP_INVENTORY === '1') process.stdout.write(rows.join('\n') + '\n')
})
