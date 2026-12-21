import { describe, expect, it } from 'vitest'
import { FEATURES, featureEnabled, featureVisibility } from '@renderer/lib/features'
import { settingsFixture } from '../../mocks/backend'

const ALL_OFF = {
  remoteHosts: false,
  workerHosts: false,
  training: false,
  gbc: false,
  lan: false,
  externalAgents: false,
  mossBot: false,
  toolHub: false,
}
/** Default settings differ from all-off only by Moss Bot, which is on out of the box. */
const DEFAULTS = { ...ALL_OFF, mossBot: true }

describe('lib/features', () => {
  it('lists each optional feature once with copy', () => {
    expect(FEATURES.map((feature) => feature.key)).toEqual([
      'remoteHostsEnabled',
      'workerHostsEnabled',
      'trainingEnabled',
      'gbcEnabled',
      'lanWebEnabled',
      'externalAgentsEnabled',
      'mossBotEnabled',
      'externalImageEditEnabled',
      'toolHubEnabled',
    ])
    expect(FEATURES.every((feature) => feature.label && feature.description)).toBe(true)
  })

  it('every optional feature except Moss Bot is off in default settings', () => {
    expect(featureVisibility(settingsFixture())).toEqual(DEFAULTS)
  })

  it('reads each toggle independently', () => {
    expect(featureVisibility(settingsFixture({ toolHubEnabled: true }))).toEqual({ ...DEFAULTS, toolHub: true })
    expect(featureVisibility(settingsFixture({ trainingEnabled: true }))).toEqual({ ...DEFAULTS, training: true })
    expect(featureVisibility(settingsFixture({ remoteHostsEnabled: true, lanWebEnabled: true }))).toEqual({
      ...DEFAULTS,
      remoteHosts: true,
      lan: true,
    })
  })

  it('reads 看图拆区域 on its own', () => {
    expect(featureVisibility(settingsFixture({ gbcEnabled: true }))).toEqual({ ...DEFAULTS, gbc: true })
  })

  it('treats missing settings as everything off', () => {
    expect(featureEnabled(null, 'trainingEnabled')).toBe(false)
    expect(featureEnabled(undefined, 'lanWebEnabled')).toBe(false)
    expect(featureVisibility(null)).toEqual(ALL_OFF)
  })
})
