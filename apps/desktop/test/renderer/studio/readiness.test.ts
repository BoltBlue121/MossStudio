import { describe, expect, it } from 'vitest'
import type { AdapterEntry, Catalog, EngineReadiness, ModelBundle, ModelEntry } from '@shared/types'
import {
  bundleInstalled,
  catalogWithRemoteInventory,
  deriveReadiness,
  inputsUnavailableReason,
  installedBundles,
  rerunEligibility,
  resolveBundle,
  updateRequiredReason,
  type ReadinessInput,
} from '@renderer/pages/studio/readiness'
import { cliEngineFeatures } from '@shared/cliEngine'
import { workerCanvasAdapter } from '@shared/remoteWorker'
import { workerAdapterEntries, workerBundleChoice } from '@renderer/pages/studio/remoteWorkerLoras'
import { engineFeaturesFixture } from '@test/mocks/backend'
import { canvas, layer } from './fixtures'

const model = (id: string, installed = true): ModelEntry => ({
  id,
  name: id,
  provider: 'hf',
  repo: id,
  revision: 'main',
  role: 'dit',
  precision: 'bf16',
  sizeBytes: 1,
  license: 'x',
  tags: [],
  installed,
  installedBytes: installed ? 1 : 0,
})
const bundle = (id: string, patch: Partial<ModelBundle> = {}): ModelBundle => ({
  id,
  name: id.toUpperCase(),
  description: '',
  components: { dit: `${id}-dit`, textEncoder: 'te', vae: 'vae' },
  support: 'cfg',
  ...patch,
})
const adapter = (id: string, installed = true): AdapterEntry => ({
  id,
  name: `LoRA ${id}`,
  provider: 'local',
  repo: '',
  revision: '',
  kind: 'lora',
  license: '',
  files: [],
  sizeBytes: 1,
  tags: [],
  installed,
  installedBytes: 1,
})

function catalog(patch: Partial<Catalog> = {}): Catalog {
  return {
    bundles: [bundle('sft'), bundle('rl', { recommended: true }), bundle('big')],
    models: [model('sft-dit'), model('rl-dit'), model('big-dit', false), model('te'), model('vae'), model('cfg')],
    adapters: [adapter('style'), adapter('gone', false)],
    updatedAt: '',
    source: 'builtin',
    ...patch,
  }
}

const ready: EngineReadiness = { state: 'ready', path: '/engine' }

function input(patch: Partial<ReadinessInput> = {}): ReadinessInput {
  const cat = catalog()
  return {
    canvas: canvas({ prompt: 'a street' }),
    catalog: cat,
    bundle: resolveBundle(cat, undefined, null),
    engine: ready,
    setupDone: true,
    remote: null,
    ...patch,
  }
}

describe('studio/readiness bundles', () => {
  it('counts a bundle as installed only when every file is there', () => {
    const cat = catalog()
    expect(bundleInstalled(cat.bundles[0]!, cat.models)).toBe(true)
    expect(bundleInstalled(cat.bundles[2]!, cat.models)).toBe(false)
    expect(installedBundles(cat).map((item) => item.id)).toEqual(['sft', 'rl'])
  })

  it('resolves the canvas model, then the last pick, then the recommended one', () => {
    const cat = catalog()
    expect(resolveBundle(cat, 'big', null)).toMatchObject({ bundle: { id: 'big' }, installed: false, unavailable: false })
    expect(resolveBundle(cat, 'deleted', null)).toMatchObject({ bundle: null, unavailable: true })
    expect(resolveBundle(cat, undefined, 'sft').bundle?.id).toBe('sft')
    expect(resolveBundle(cat, undefined, 'big').bundle?.id).toBe('rl')
    expect(resolveBundle(catalog({ models: [] }), undefined, null)).toMatchObject({ bundle: null, installed: false })
    expect(resolveBundle(null, 'sft', null)).toEqual({ bundle: null, installed: false, unavailable: false })
  })
})

describe('studio/readiness deriveReadiness', () => {
  it('has no blockers when everything is in place', () => {
    const result = deriveReadiness(input())
    expect(result.blockers).toEqual([])
    expect(result.prompt?.ok).toBe(true)
  })

  it('sends the user to 模型 when no model is installed', () => {
    const cat = catalog({ models: [] })
    const [first] = deriveReadiness(input({ catalog: cat, bundle: resolveBundle(cat, undefined, null) })).blockers
    expect(first).toEqual({ id: 'model-none', message: '还没有可用的模型', action: { label: '去下载', to: '/models' } })
  })

  it('names a model that is not downloaded yet', () => {
    const cat = catalog()
    const blockers = deriveReadiness(input({ bundle: resolveBundle(cat, 'big', null) })).blockers
    expect(blockers[0]).toMatchObject({ id: 'model-incomplete', message: '「BIG」还没有下载完' })
  })

  it('asks to find a moved own file again instead of saying it is not downloaded', () => {
    const own: ModelEntry = {
      ...model('big-dit', false),
      name: 'my_int8.safetensors',
      provider: 'local',
      localPath: 'E:\\Models\\my_int8.safetensors',
      missingFile: 'drive',
    }
    const cat = catalog({ models: [model('sft-dit'), model('rl-dit'), own, model('te'), model('vae'), model('cfg')] })
    const blockers = deriveReadiness(input({ catalog: cat, bundle: resolveBundle(cat, 'big', null) })).blockers
    expect(blockers).toEqual([
      {
        id: 'model-file',
        message: '找不到「my_int8」（E:\\Models\\my_int8.safetensors）。插上那块硬盘，或重新找到它。',
        action: { label: '重新找到…', to: '/models?bundle=big' },
      },
    ])
  })

  it('does not block while the catalog or engine state is still loading', () => {
    expect(deriveReadiness(input({ catalog: null, bundle: resolveBundle(null, undefined, null), engine: null })).blockers).toEqual([])
  })

  it('points an engine problem at settings, or at first-run setup before it is done', () => {
    const missing: EngineReadiness = { state: 'missing', path: null }
    expect(deriveReadiness(input({ engine: missing })).blockers).toEqual([
      { id: 'engine', message: '引擎未就绪', action: { label: '去设置', to: '/settings/devices' } },
    ])
    expect(deriveReadiness(input({ engine: missing, setupDone: false })).blockers[0]?.action?.to).toBe('/setup')
    const installing: EngineReadiness = { state: 'missing', path: null, installing: { percent: 41.6 } as EngineReadiness['installing'] }
    expect(deriveReadiness(input({ engine: installing })).blockers[0]?.message).toBe('引擎正在安装 · 42%')
  })

  it('ignores the local engine for remote runs but needs the remote model location', () => {
    const missing: EngineReadiness = { state: 'missing', path: null }
    expect(deriveReadiness(input({ engine: missing, remote: { name: 'gpu-box', modelPath: '/models' } })).blockers).toEqual([])
    expect(deriveReadiness(input({ remote: { name: 'gpu-box' } })).blockers[0]).toMatchObject({
      id: 'remote-path',
      action: { to: '/settings/devices' },
    })
  })

  it('lets a Worker daemon host run a remote-worker model with LoRA, without a model location or a local engine', () => {
    const workerModel: ModelEntry = { ...model('remote-worker:w1'), provider: 'local', precision: '', tags: ['remote-worker'] }
    const workerBundle = bundle('remote-worker:w1', {
      name: 'Worker 1',
      components: { dit: workerModel.id, textEncoder: workerModel.id, vae: workerModel.id },
      support: workerModel.id,
      custom: true,
    })
    const cat = catalog({ bundles: [...catalog().bundles, workerBundle], models: [...catalog().models, workerModel] })
    const missing: EngineReadiness = { state: 'missing', path: null }
    const withLora = canvas({ prompt: 'x', adapters: [{ id: 'style', strength: 1 }] })
    const worker = { name: 'render-box', remoteBackend: 'worker-daemon' as const }
    // On the Worker host: no 模型位置, LoRA allowed, this computer's engine does not matter.
    expect(
      deriveReadiness(
        input({ catalog: cat, bundle: resolveBundle(cat, workerBundle.id, null), canvas: withLora, engine: missing, remote: worker }),
      ).blockers,
    ).toEqual([])
    // An official model on the Worker host passes the same way.
    expect(deriveReadiness(input({ catalog: cat, canvas: withLora, engine: missing, remote: worker })).blockers).toEqual([])
    // A remote-worker model picked while 本机 is the location: not local-only, no local engine needed.
    expect(
      deriveReadiness(
        input({
          catalog: cat,
          bundle: resolveBundle(cat, workerBundle.id, null),
          canvas: withLora,
          engine: missing,
          features: cliEngineFeatures('vulkan'),
        }),
      ).blockers,
    ).toEqual([])
  })

  it('keeps every local and SSH check for a person with no Worker', () => {
    const missing: EngineReadiness = { state: 'missing', path: null }
    const withLora = canvas({ prompt: 'x', adapters: [{ id: 'style', strength: 1 }] })
    expect(deriveReadiness(input({ engine: missing })).blockers.map((item) => item.id)).toEqual(['engine'])
    expect(deriveReadiness(input({ remote: { name: 'gpu-box', remoteBackend: 'moss-ssh' } })).blockers.map((item) => item.id)).toEqual([
      'remote-path',
    ])
    // A local-only adapter is still refused on an SSH host, while an installed remote catalog LoRA is allowed.
    expect(
      deriveReadiness(input({ canvas: withLora, remote: { id: 'gpu-1', name: 'gpu-box', modelPath: '/m', remoteBackend: 'moss-ssh' } }))
        .blockers,
    ).toEqual([{ id: 'remote-adapters', message: 'LoRA 「LoRA style」仅在本机可用，暂不支持在「gpu-box」上使用，请移除' }])
    const remoteCat = catalog({
      adapters: [
        { ...adapter('destripe', true), provider: 'hf', repo: 'org/destripe', files: ['loras/destripe.safetensors'] },
        { ...adapter('absent', false), provider: 'hf', repo: 'org/absent', files: ['a.safetensors'] },
      ],
    })
    expect(
      deriveReadiness(
        input({
          catalog: remoteCat,
          bundle: resolveBundle(remoteCat, undefined, null),
          canvas: canvas({ prompt: 'x', adapters: [{ id: 'destripe', strength: 0.8 }] }),
          remote: { id: 'gpu-1', name: 'gpu-box', modelPath: '/m', remoteBackend: 'moss-ssh' },
          remoteInventoryStatus: 'ready',
        }),
      ).blockers,
    ).toEqual([])
    expect(deriveReadiness(input({ canvas: withLora, features: cliEngineFeatures('vulkan') })).blockers.map((item) => item.id)).toEqual([
      'lora-unsupported',
    ])
    // A single file of this computer still cannot go to an SSH host.
    const own: ModelEntry = { ...model('own-dit'), provider: 'local' }
    const cat = catalog({ bundles: [bundle('own')], models: [own, model('te'), model('vae'), model('cfg')] })
    expect(
      deriveReadiness(input({ catalog: cat, bundle: resolveBundle(cat, 'own', null), remote: { name: 'gpu-box', modelPath: '/m' } }))
        .blockers[0],
    ).toMatchObject({ id: 'model-engine', message: '「OWN」只能在这台电脑上运行，在其他电脑上请换成官方模型' })
  })

  it('runs on a Worker host with no model downloaded here, checking LoRA against the Worker list', () => {
    const empty = catalog({ models: [], adapters: [] })
    const host = { id: 'h1', name: 'render-box', remoteBackend: 'worker-daemon' as const }
    const missing: EngineReadiness = { state: 'missing', path: null }
    const entries = workerAdapterEntries([
      { id: 'anime.safetensors', name: 'Anime', sizeBytes: 1, registered: true, triggers: ['anime'] },
      { id: 'styles/ink.safetensors', name: 'Ink', sizeBytes: 1, registered: true },
      { id: 'old.safetensors', name: 'Old', sizeBytes: 1, registered: false },
    ])
    const ink = workerCanvasAdapter('styles/ink.safetensors', 1)
    const withLora = canvas({ prompt: 'x', adapters: [{ id: 'anime.safetensors', strength: 1 }, ink] })
    const base = {
      catalog: empty,
      bundle: workerBundleChoice(host, empty),
      canvas: withLora,
      engine: missing,
      remote: host,
      features: cliEngineFeatures('vulkan'),
    }
    // Zero local models, a LoRA this computer never had: nothing stands in the way.
    expect(deriveReadiness(input({ ...base, workerAdapters: entries })).blockers).toEqual([])
    // Even with the local bundle choice that would say 还没有可用的模型.
    expect(deriveReadiness(input({ ...base, bundle: resolveBundle(empty, undefined, null), workerAdapters: entries })).blockers).toEqual([])
    // The list not read yet, or empty: nothing is reported missing.
    expect(deriveReadiness(input({ ...base, workerAdapters: null })).blockers).toEqual([])
    expect(deriveReadiness(input({ ...base, workerAdapters: [] })).blockers).toEqual([])
    // A LoRA the Worker has not registered is named against the Worker, not the local library.
    const unregistered = deriveReadiness(
      input({ ...base, canvas: canvas({ prompt: 'x', adapters: [{ id: 'old.safetensors', strength: 1 }] }), workerAdapters: entries }),
    ).blockers
    expect(unregistered).toEqual([{ id: 'adapters', message: '「render-box」上没有登记 LoRA 「Old」，请移除或在 LoRA 列表里登记' }])
  })

  it('checks local LoRA against the library as before when no Worker host is picked', () => {
    const withLora = canvas({ prompt: 'x', adapters: [{ id: 'gone', strength: 1 }] })
    const entries = workerAdapterEntries([{ id: 'gone.safetensors', name: 'gone', sizeBytes: 1, registered: true }])
    // A Worker list lying around changes nothing for this computer or an SSH host.
    expect(deriveReadiness(input({ canvas: withLora, workerAdapters: entries })).blockers[0]).toMatchObject({
      id: 'adapters',
      action: { to: '/models' },
    })
    const cat = catalog({ models: [] })
    expect(
      deriveReadiness(input({ catalog: cat, bundle: resolveBundle(cat, undefined, null), workerAdapters: entries })).blockers[0]?.id,
    ).toBe('model-none')
  })

  it('names missing LoRAs locally and checks SSH remote catalog LoRAs, loading, and errors', () => {
    const withLora = canvas({
      prompt: 'x',
      adapters: [
        { id: 'style', strength: 1 },
        { id: 'gone', strength: 1 },
      ],
    })
    const local = deriveReadiness(input({ canvas: withLora })).blockers
    expect(local.map((item) => item.id)).toEqual(['adapters'])
    expect(local[0]!.message).toContain('「LoRA gone」')

    const sshCat = catalog({
      adapters: [
        { ...adapter('destripe', false), provider: 'hf', repo: 'org/destripe', files: ['loras/destripe.safetensors'] },
        { ...adapter('dmd-8', true), provider: 'hf', kind: 'dmd', repo: 'org/dmd', files: ['lora.safetensors'] },
        adapter('local-only', true),
      ],
    })
    const ssh = { id: 'h-ssh', name: 'r', modelPath: '/m', remoteBackend: 'moss-ssh' as const }
    // Even an installed DMD adapter from an old project is refused as a manual LoRA on SSH.
    expect(
      deriveReadiness(
        input({
          catalog: sshCat,
          bundle: resolveBundle(sshCat, undefined, null),
          canvas: canvas({ prompt: 'x', adapters: [{ id: 'dmd-8', strength: 1 }] }),
          remote: ssh,
          remoteInventoryStatus: 'ready',
        }),
      ).blockers,
    ).toEqual([{ id: 'remote-adapters', message: '「LoRA dmd-8」是加速组件，不能作为 LoRA 手动加载，请移除' }])
    // Missing catalog LoRA on SSH directs to that host's LoRA tab.
    expect(
      deriveReadiness(
        input({
          catalog: sshCat,
          bundle: resolveBundle(sshCat, undefined, null),
          canvas: canvas({ prompt: 'x', adapters: [{ id: 'destripe', strength: 1 }] }),
          remote: ssh,
          remoteInventoryStatus: 'ready',
        }),
      ).blockers,
    ).toEqual([
      {
        id: 'adapters',
        message: '「r」上还没有下载 LoRA 「LoRA destripe」，请先下载或移除',
        action: { label: '去下载', to: '/models?tab=lora&hostId=h-ssh' },
      },
    ])
    // While SSH remote inventory is loading or failed, never fall back to local adapter flags.
    expect(
      deriveReadiness(
        input({
          catalog: sshCat,
          bundle: resolveBundle(sshCat, undefined, null),
          canvas: canvas({ prompt: 'x', adapters: [{ id: 'destripe', strength: 1 }] }),
          remote: ssh,
          remoteInventoryStatus: 'loading',
        }),
      ).blockers,
    ).toEqual([{ id: 'remote-adapters', message: '正在读取「r」上的 LoRA 列表…' }])
    expect(
      deriveReadiness(
        input({
          catalog: sshCat,
          bundle: resolveBundle(sshCat, undefined, null),
          canvas: canvas({ prompt: 'x', adapters: [{ id: 'destripe', strength: 1 }] }),
          remote: ssh,
          remoteInventoryStatus: 'error',
          remoteInventoryError: 'ssh timeout',
        }),
      ).blockers,
    ).toEqual([{ id: 'remote-adapters', message: '没能读取「r」上的 LoRA 列表：ssh timeout' }])
    // catalogWithRemoteInventory never leaks local adapter flags even when manual modelPath is set.
    const overlaid = catalogWithRemoteInventory(
      catalog({
        adapters: [
          { ...adapter('remote-ok', false), provider: 'hf', repo: 'org/ok', files: ['ok.safetensors'] },
          { ...adapter('local-hf', true), provider: 'hf', repo: 'org/local-hf', files: ['l.safetensors'] },
          adapter('local-only', true),
        ],
      }),
      { root: '/m', files: 1, models: [], adapters: [{ id: 'remote-ok', installed: true, path: '/m/ok' }] },
      true,
    )!
    expect(overlaid.adapters.map((item) => [item.id, item.installed])).toEqual([
      ['remote-ok', true],
      ['local-hf', false],
      ['local-only', false],
    ])
  })

  it('never requires a LoRA at strength 0, here or on another computer', () => {
    const off = canvas({ prompt: 'x', adapters: [{ id: 'gone', strength: 0 }] })
    expect(deriveReadiness(input({ canvas: off })).blockers).toEqual([])
    expect(deriveReadiness(input({ canvas: off, remote: { name: 'r', modelPath: '/m' } })).blockers).toEqual([])
  })

  it('reports an incomplete description last', () => {
    const blockers = deriveReadiness(input({ canvas: canvas() })).blockers
    expect(blockers).toEqual([{ id: 'prompt', message: '先写一句描述' }])
  })
})

describe('studio/readiness rerunEligibility', () => {
  it('lets a region-only canvas run again even though its prompt field is empty', () => {
    const regionOnly = canvas({ prompt: '', summary: { caption: 'poster', meta: [], canvas: 'single' }, layers: [layer()] })
    expect(regionOnly.prompt).toBe('')
    expect(rerunEligibility(regionOnly, { blocked: false })).toEqual({ ok: true })
  })

  it('blocks while its source is generating, when the queue is full, and when the layout is incomplete', () => {
    const ok = canvas({ prompt: 'x' })
    expect(rerunEligibility(ok, { blocked: true })).toEqual({ ok: false, reason: '这个画面或它的来源正在生成' })
    expect(rerunEligibility(ok, { blocked: false, full: true })).toEqual({ ok: false, reason: '排队已满' })
    // A wired 起始图 still being drawn: the card says so before the click.
    expect(rerunEligibility(ok, { blocked: false, inputDrawing: '「画面 2」还在生成，完成后再试' })).toEqual({
      ok: false,
      reason: '「画面 2」还在生成，完成后再试',
    })
    expect(rerunEligibility(canvas(), { blocked: false })).toMatchObject({ ok: false, reason: '先写一句描述' })
  })
})

describe('studio/readiness inputsUnavailableReason', () => {
  it('takes the reason from readiness so 输入 and the footer agree', () => {
    const installing = { id: 'engine', message: '引擎正在安装 · 40%', action: { label: '查看', to: '/setup' } } as const
    expect(inputsUnavailableReason(null, [installing])).toBe('引擎正在安装 · 40%，就绪后才能添加图片')
    expect(inputsUnavailableReason(null, [{ id: 'remote-path', message: '「A100」还没有设置模型位置' }])).toBe(
      '「A100」还没有设置模型位置，就绪后才能添加图片',
    )
    expect(inputsUnavailableReason(null, [{ id: 'prompt', message: '先写一句描述' }])).toBe('没有可用的引擎，暂时不能添加图片')
  })

  it('waits while features load and allows adding once they are known', () => {
    expect(inputsUnavailableReason(undefined, [])).toBe('正在读取引擎支持的功能…')
    expect(inputsUnavailableReason(engineFeaturesFixture(), [])).toBeNull()
  })
})

describe('studio/readiness input blockers', () => {
  it('lists the canvas input problems before an incomplete description', () => {
    const inputBlockers = [{ id: 'input-source' as const, message: '起始图「画面 2」还没生成' }]
    const { blockers } = deriveReadiness(input({ canvas: canvas({ prompt: '' }), inputBlockers }))
    expect(blockers.map((blocker) => blocker.id)).toEqual(['input-source', 'prompt'])
    expect(blockers[0]!.message).toBe('起始图「画面 2」还没生成')
  })

  it('ignores input blockers when no layout canvas is selected', () => {
    expect(deriveReadiness(input({ canvas: null, inputBlockers: [{ id: 'input-invalid', message: 'x' }] })).blockers).toEqual([])
  })
})

describe('update-required blocker', () => {
  it('blocks 生成 first when this version may no longer generate, opening the update popover', () => {
    const readiness = deriveReadiness(input({ update: { supported: true, required: true, minimumVersion: '1.2.0' } }))
    expect(readiness.blockers[0]).toEqual({
      id: 'update-required',
      message: '必须更新到 1.2.0 才能继续生成',
      action: { label: '更新', to: '/settings/updates', opens: 'update' },
    })
  })

  it('sends a copy that cannot update itself to 设置 instead, and words a missing minimum plainly', () => {
    const readiness = deriveReadiness(input({ update: { supported: false, required: true, minimumVersion: null } }))
    expect(readiness.blockers[0]).toEqual({
      id: 'update-required',
      message: '必须更新后才能继续生成',
      action: { label: '查看', to: '/settings/updates' },
    })
  })

  it('adds nothing when the update is not required or the state is unknown', () => {
    expect(deriveReadiness(input({ update: { supported: true, required: false, minimumVersion: '1.0.0' } })).blockers).toEqual([])
    expect(deriveReadiness(input({ update: null })).blockers).toEqual([])
    expect(deriveReadiness(input()).blockers).toEqual([])
  })
})

describe('studio/readiness rerunEligibility with a required update', () => {
  const card = canvas({ prompt: 'a street' })

  it('disables the rerun with the same reason as 生成, before anything else', () => {
    const update = { supported: true, required: true, minimumVersion: '1.2.0' }
    expect(rerunEligibility(card, { blocked: false, update })).toEqual({
      ok: false,
      reason: '必须更新到 1.2.0 才能继续生成',
    })
    // Even while blocked or full, the update is the reason that matters.
    expect(rerunEligibility(card, { blocked: true, full: true, update }).reason).toBe('必须更新到 1.2.0 才能继续生成')
    expect(rerunEligibility(card, { blocked: false, update: { ...update, minimumVersion: null } }).reason).toBe('必须更新后才能继续生成')
  })

  it('reruns as before when no update is required or the state is unknown', () => {
    expect(rerunEligibility(card, { blocked: false, update: { supported: true, required: false, minimumVersion: '1.0.0' } })).toEqual({
      ok: true,
    })
    expect(rerunEligibility(card, { blocked: false, update: null })).toEqual({ ok: true })
    expect(rerunEligibility(card, { blocked: false })).toEqual({ ok: true })
  })

  it('updateRequiredReason is the one wording for both', () => {
    expect(updateRequiredReason({ supported: false, required: true, minimumVersion: '2.0.0' })).toBe('必须更新到 2.0.0 才能继续生成')
    expect(updateRequiredReason({ supported: true, required: false, minimumVersion: '2.0.0' })).toBeNull()
    expect(updateRequiredReason(undefined)).toBeNull()
  })
})

describe('studio/readiness on a CLI engine (兼容模式 / AMD 原生)', () => {
  const lora = canvas({ prompt: 'a street', adapters: [{ id: 'style', strength: 1 }] })

  it('blocks LoRAs with the engine named, and only when the engine cannot load them', () => {
    expect(deriveReadiness(input({ canvas: lora, features: cliEngineFeatures('vulkan') })).blockers).toEqual([
      { id: 'lora-unsupported', message: '兼容模式引擎不支持 LoRA，请移除 LoRA 后再生成' },
    ])
    expect(deriveReadiness(input({ canvas: lora, features: cliEngineFeatures('hip') })).blockers[0]!.message).toBe(
      'AMD 原生引擎不支持 LoRA，请移除 LoRA 后再生成',
    )
    expect(deriveReadiness(input({ canvas: lora, features: engineFeaturesFixture() })).blockers).toEqual([])
    // Unknown (still reading) or no engine: nothing is known to be unsupported.
    expect(deriveReadiness(input({ canvas: lora, features: undefined })).blockers).toEqual([])
    expect(deriveReadiness(input({ canvas: lora, features: null })).blockers).toEqual([])
  })

  it('blocks an SSH run when the remote engine reports lora unsupported', () => {
    const sshCat = catalog({
      adapters: [{ ...adapter('style', true), provider: 'hf', repo: 'org/style', files: ['style.safetensors'] }],
    })
    const { blockers } = deriveReadiness(
      input({
        catalog: sshCat,
        bundle: resolveBundle(sshCat, undefined, null),
        canvas: lora,
        features: { ...engineFeaturesFixture(), lora: false },
        remote: { name: 'Lab', modelPath: '/m' },
        remoteInventoryStatus: 'ready',
      }),
    )
    expect(blockers).toEqual([{ id: 'lora-unsupported', message: '远端引擎不支持 LoRA，请移除 LoRA 后再生成' }])
  })

  it('blocks a bundle that is not a bf16 diffusers folder, with where to fix it', () => {
    // An INT8 diffusers folder: moss-server runs it, a CLI engine does not.
    const cat = catalog({
      bundles: [bundle('int8'), bundle('comfy'), bundle('sft')],
      models: [model('int8-dit'), model('comfy-dit'), model('sft-dit'), model('te'), model('vae'), model('cfg')].map((entry) =>
        entry.id === 'int8-dit'
          ? { ...entry, precision: 'int8' }
          : entry.id === 'comfy-dit'
            ? { ...entry, format: 'comfyui' as const }
            : entry,
      ),
    })
    const pick = (id: string) => input({ catalog: cat, bundle: resolveBundle(cat, id, null), features: cliEngineFeatures('vulkan') })
    expect(deriveReadiness(pick('int8')).blockers).toEqual([
      {
        id: 'model-engine',
        message: '「INT8」不是 bf16 模型，兼容模式引擎只能用 bf16 的 MOSS-Image，请换一个模型',
        action: { label: '去下载', to: '/models' },
      },
    ])
    expect(deriveReadiness(pick('comfy')).blockers[0]).toMatchObject({
      id: 'model-engine',
      message: expect.stringContaining('由单个模型文件组成'),
    })
    expect(deriveReadiness(pick('sft')).blockers).toEqual([])
    // The server engine runs all of them.
    expect(deriveReadiness({ ...pick('int8'), features: engineFeaturesFixture() }).blockers).toEqual([])
  })

  it('blocks an fp16 main model on every engine with one reason', () => {
    // A combination saved while 自己组合 still offered the FP16-fixed DiTs.
    const cat = catalog({
      bundles: [bundle('fp16', { custom: true })],
      models: [{ ...model('fp16-dit'), precision: 'fp16', tags: ['fixed'] }, model('te'), model('vae'), model('cfg')],
    })
    const expected = [
      { id: 'model-engine', message: '「FP16」主模型是 FP16 版本，引擎读不了，请换一个模型', action: { label: '去下载', to: '/models' } },
    ]
    const pick = (patch: Partial<ReadinessInput>) => input({ catalog: cat, bundle: resolveBundle(cat, 'fp16', null), ...patch })
    expect(deriveReadiness(pick({ features: engineFeaturesFixture() })).blockers).toEqual(expected)
    expect(deriveReadiness(pick({ features: cliEngineFeatures('vulkan') })).blockers).toEqual(expected)
    expect(deriveReadiness(pick({ remote: { name: 'Lab', modelPath: '/models' } })).blockers).toContainEqual(expected[0])
  })
})

describe('studio/readiness single-file and GPU-bound models', () => {
  const files = bundle('int8', { tier: 'high' })
  const nvfp4 = bundle('nvfp4', { tier: 'turbo', requires: { computeCapability: { major: 12, minor: 0 }, label: 'RTX 50 系列显卡' } })
  const cat = catalog({
    bundles: [bundle('sft'), files, nvfp4],
    models: [
      model('sft-dit'),
      { ...model('int8-dit'), format: 'comfyui' },
      { ...model('nvfp4-dit'), format: 'comfyui' },
      model('te'),
      model('vae'),
      model('cfg'),
    ],
  })
  const pick = (id: string, patch: Partial<ReadinessInput> = {}) => input({ catalog: cat, bundle: resolveBundle(cat, id, null), ...patch })
  const rtx4090 = { uuid: 'GPU-4090', index: 0, name: 'RTX 4090', computeCapability: { major: 8, minor: 9 } }
  const rtx5090 = { uuid: 'GPU-5090', index: 0, name: 'RTX 5090', computeCapability: { major: 12, minor: 0 } }

  it('blocks a model this computer’s GPUs cannot run, and says why', () => {
    expect(deriveReadiness(pick('nvfp4', { gpus: [rtx4090] })).blockers).toEqual([
      { id: 'model-engine', message: '「NVFP4」只能在 RTX 50 系列显卡上运行，请换一个模型' },
    ])
    expect(deriveReadiness(pick('nvfp4', { gpus: [rtx5090] })).blockers).toEqual([])
    // Nothing is ruled out before the GPUs are known.
    expect(deriveReadiness(pick('nvfp4')).blockers).toEqual([])
  })

  it('blocks a single-file model when the only GPU runs 兼容模式', () => {
    expect(deriveReadiness(pick('int8', { gpus: [rtx4090], cliGpus: new Set([rtx4090.uuid]) })).blockers).toEqual([
      { id: 'model-engine', message: '「INT8」RTX 4090 上的引擎只能运行官方模型，请换一个模型' },
    ])
    expect(deriveReadiness(pick('int8', { gpus: [rtx4090, rtx5090], cliGpus: new Set([rtx4090.uuid]) })).blockers).toEqual([])
  })

  it('keeps single-file models on this computer', () => {
    const remote = { name: 'Lab', modelPath: '/models' }
    expect(deriveReadiness(pick('int8', { remote })).blockers).toEqual([
      { id: 'model-engine', message: '「INT8」只能在这台电脑上运行，在其他电脑上请换成官方模型' },
    ])
    expect(deriveReadiness(pick('sft', { remote })).blockers).toEqual([])
  })
})
