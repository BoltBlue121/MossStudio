import { describe, expect, it } from 'vitest'
import {
  MAX_DIMENSION,
  MAX_PIXELS,
  MIN_DIMENSION,
  MP_TIERS,
  QUALITY_PRESETS,
  SEED_MAX,
  SIZE_PRESETS,
  STEPS_MAX,
  STEPS_MIN,
  clampDimension,
  magnetSteps,
  nearestQuality,
  nextCanvasTitle,
  nextProjectName,
  parseSeed,
  profileFor,
  qualityFor,
  qualityLabel,
  randomSeed,
  samplingForBundle,
  samplingForSteps,
  seedForRun,
  sizeChoiceFor,
  sizeForMegapixels,
  sizePresetFor,
  smallerSize,
} from '@renderer/pages/studio/defaults'

describe('studio/defaults size presets', () => {
  it('matches presets exactly and calls everything else custom', () => {
    expect(sizePresetFor(1024, 1024)).toBe('1:1')
    expect(sizePresetFor(1152, 864)).toBe('4:3')
    expect(sizePresetFor(864, 1152)).toBe('3:4')
    expect(sizePresetFor(1248, 832)).toBe('3:2')
    expect(sizePresetFor(832, 1248)).toBe('2:3')
    expect(sizePresetFor(1280, 720)).toBe('16:9')
    expect(sizePresetFor(720, 1280)).toBe('9:16')
    expect(sizePresetFor(512, 512)).toBe('custom')
  })

  it('offers six ordered megapixel tiers within the 4.2 MP budget for all 7 aspect ratios', () => {
    for (const preset of SIZE_PRESETS) {
      expect(sizeForMegapixels(preset.id, 1)).toEqual({ width: preset.width, height: preset.height })
      let prevPixels = 0
      for (const mp of MP_TIERS) {
        const size = sizeForMegapixels(preset.id, mp)
        expect(size.width % 16).toBe(0)
        expect(size.height % 16).toBe(0)
        expect(size.width * size.height).toBeLessThanOrEqual(MAX_PIXELS)
        expect(size.width * size.height).toBeGreaterThan(prevPixels)
        expect(sizeChoiceFor(size.width, size.height)).toMatchObject({ id: preset.id, mp })
        prevPixels = size.width * size.height
      }
    }
  })

  it('snaps typed sizes to the 16-pixel grid inside the supported range', () => {
    expect(clampDimension(990)).toBe(992)
    expect(clampDimension(1000)).toBe(1008)
    expect(clampDimension(10)).toBe(MIN_DIMENSION)
    expect(clampDimension(99999)).toBe(MAX_DIMENSION)
    expect(clampDimension(Number.NaN, 768)).toBe(768)
    expect(clampDimension(0, 640)).toBe(640)
  })

  it('never goes under 256 a side, so a typed 32 still saves with the project and starts a job', () => {
    expect(MIN_DIMENSION).toBe(256)
    expect(clampDimension(32)).toBe(256)
    expect(clampDimension(32, 1024, 1024)).toBe(256)
  })
})

describe('studio/defaults quality presets', () => {
  it('steps a picture the GPU could not fit down to about half its pixels, on the 16-pixel grid', () => {
    expect(smallerSize(1024, 1024)).toEqual({ width: 768, height: 768 })
    expect(smallerSize(1280, 720)).toEqual({ width: 960, height: 544 })
    expect(smallerSize(864, 1152)).toEqual({ width: 656, height: 864 })
    // Never below the OOM step-down floor (256); at the bottom there is no step left.
    expect(smallerSize(300, 1024)).toEqual({ width: 256, height: 768 })
    expect(smallerSize(256, 256)).toBeNull()
    // An edge under the floor (an older project) is kept, never grown.
    expect(smallerSize(128, 1024)).toEqual({ width: 128, height: 768 })
    expect(smallerSize(128, 128)).toBeNull()
  })

  it('maps 快速/标准/精细 to 8/20/50 steps with an explicit profile', () => {
    expect(QUALITY_PRESETS.map((preset) => [preset.label, preset.steps, preset.profile])).toEqual([
      ['快速', 8, 'dmd8'],
      ['标准', 20, 'base'],
      ['精细', 50, 'base'],
    ])
    expect(qualityFor(8)).toBe('fast')
    expect(qualityFor(20)).toBe('standard')
    expect(qualityFor(50)).toBe('fine')
    expect(qualityFor(30)).toBe('custom')
  })

  it('names the quality the same way in the panel and the viewer', () => {
    expect(qualityLabel(20)).toBe('标准 · 20 步')
    expect(qualityLabel(28)).toBe('自定义 · 28 步')
  })

  it('takes the profile from the preset, and keeps the old rule for older step counts', () => {
    expect(profileFor(8)).toBe('dmd8')
    expect(profileFor(20)).toBe('base')
    expect(profileFor(4)).toBe('dmd8')
    expect(profileFor(30)).toBe('base')
  })

  it('preserves custom sampler steps and resets guidance only on profile changes', () => {
    const base = { steps: 20, cfg: 4.5 }
    for (const steps of [28, 30, 50]) expect(samplingForSteps(base, steps)).toEqual({ steps, cfg: 4.5 })
    expect(samplingForSteps(base, 8)).toEqual({ steps: 8, cfg: 1 })
    expect(samplingForSteps(base, 8, 0)).toEqual({ steps: 8, cfg: 0 })
    expect(samplingForSteps({ steps: 8, cfg: 1 }, 9)).toEqual({ steps: 9, cfg: 3 })
    expect(samplingForSteps(base, 27.8).steps).toBe(28)
    expect(samplingForSteps(base, -1).steps).toBe(STEPS_MIN)
    expect(samplingForSteps(base, 101).steps).toBe(STEPS_MAX)
  })

  it('finds the nearest preset for a given value', () => {
    expect(nearestQuality(1)).toBe('fast')
    expect(nearestQuality(14)).toBe('fast')
    expect(nearestQuality(15)).toBe('standard')
    expect(nearestQuality(36)).toBe('fine')
  })

  it('pulls the steps slider onto 8, 20 and 50 within two steps, and leaves other values alone', () => {
    expect(magnetSteps(6)).toBe(8)
    expect(magnetSteps(10)).toBe(8)
    expect(magnetSteps(18)).toBe(20)
    expect(magnetSteps(22)).toBe(20)
    expect(magnetSteps(48)).toBe(50)
    expect(magnetSteps(52)).toBe(50)
    // A step past the magnet is a custom value: the slider is not another preset list.
    expect(magnetSteps(11)).toBe(11)
    expect(magnetSteps(30)).toBe(30)
    expect(magnetSteps(53)).toBe(53)
    expect(magnetSteps(0)).toBe(STEPS_MIN)
    expect(magnetSteps(500)).toBe(STEPS_MAX)
  })
})

describe('studio/defaults seeds', () => {
  it('draws a new seed unless the seed is locked', () => {
    expect(seedForRun({ seed: 42, seedLocked: true }, () => 0.5)).toBe(42)
    expect(seedForRun({ seed: 42 }, () => 0.5)).toBe(Math.floor(0.5 * SEED_MAX))
    expect(seedForRun({ seed: 42, seedLocked: false }, () => 0)).toBe(0)
  })

  it('keeps random seeds inside the stored integer range', () => {
    for (const value of [0, 0.25, 0.999999]) {
      const seed = randomSeed(() => value)
      expect(Number.isInteger(seed)).toBe(true)
      expect(seed).toBeGreaterThanOrEqual(0)
      expect(seed).toBeLessThan(SEED_MAX)
    }
  })

  it('parses only digits and clamps to the maximum', () => {
    expect(parseSeed(' 123 ')).toBe(123)
    expect(parseSeed('')).toBeNull()
    expect(parseSeed('-5')).toBeNull()
    expect(parseSeed('1e3')).toBeNull()
    expect(parseSeed('99999999999')).toBe(SEED_MAX)
  })
})

describe('studio/defaults names', () => {
  it('numbers canvases after the highest existing one, old names included', () => {
    expect(nextCanvasTitle([])).toBe('画面 1')
    expect(nextCanvasTitle(['画面 1', 'Canvas 4', '画面 2 · 结果'])).toBe('画面 5')
  })

  it('finds an unused untitled project name', () => {
    expect(nextProjectName([])).toBe('未命名项目')
    expect(nextProjectName(['未命名项目', '未命名项目 2'])).toBe('未命名项目 3')
  })
})

describe('studio/defaults seeds saved before the lock existed', () => {
  it('keeps a seed the user changed, and makes the untouched default random', async () => {
    const { isSeedLocked, LEGACY_DEFAULT_SEED } = await import('@renderer/pages/studio/defaults')
    expect(isSeedLocked({ seed: 1234 })).toBe(true)
    expect(isSeedLocked({ seed: LEGACY_DEFAULT_SEED })).toBe(false)
    expect(isSeedLocked({ seed: 1234, seedLocked: false })).toBe(false)
    expect(isSeedLocked({ seed: LEGACY_DEFAULT_SEED, seedLocked: true })).toBe(true)
    expect(seedForRun({ seed: 1234 }, () => 0.5)).toBe(1234)
  })
})

describe('studio/defaults sampling when the model changes', () => {
  const turbo = { defaults: { steps: 8, cfg: 1 } }
  const sft = {}

  it('applies a few-step model’s own steps and CFG', () => {
    expect(samplingForBundle({ steps: 20, cfg: 3 }, sft, turbo)).toEqual({ steps: 8, cfg: 1 })
    expect(samplingForBundle({ steps: 20, cfg: 3 }, null, { defaults: { steps: 4 } })).toEqual({ steps: 4, cfg: 3 })
  })

  it('goes back to 标准 when leaving one, unless the steps or CFG were changed since', () => {
    expect(samplingForBundle({ steps: 8, cfg: 1 }, turbo, sft)).toEqual({ steps: 20, cfg: 3 })
    expect(samplingForBundle({ steps: 12, cfg: 1 }, turbo, sft)).toEqual({ steps: 12, cfg: 1 })
  })

  it('leaves the sampling alone between normal models', () => {
    expect(samplingForBundle({ steps: 50, cfg: 4 }, sft, sft)).toEqual({ steps: 50, cfg: 4 })
    expect(samplingForBundle({ steps: 50, cfg: 4 }, undefined, undefined)).toEqual({ steps: 50, cfg: 4 })
  })
})
