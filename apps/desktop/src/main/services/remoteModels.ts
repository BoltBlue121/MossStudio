import { createHash } from 'node:crypto'
import { tierForWeights, type EngineTier } from '@shared/gpuProfile'
import { isSingleFile } from '@shared/modelCombos'
import type { RemoteWorkerModelItem, RemoteWorkerProfile } from '@shared/remoteWorker'
import type { AdapterEntry, Catalog, DownloadTask, ModelBundle, ModelEntry, TrainingHost } from '@shared/types'
import { posixQuote, remoteAbsolute, sshExec } from './ssh'
import { startRemoteDownload } from './remoteDownloads'
import { assertSafeSteps, planRemoteDelete, type RemoteEntryFiles } from './remoteModelDelete'
import { deleteRemoteWorkerModels, listRemoteWorkerLoras, listRemoteWorkerModels } from './remoteWorker'
import { workerProfileWith } from './workerHostManager'

export async function prepareRemoteDefaultModel(
  host: TrainingHost,
  repo = 'OpenMOSS-Team/MOSS-Image-SFT',
  revision = 'main',
): Promise<DownloadTask> {
  return startRemoteDownload(host, { id: 'default-sft', name: '默认 MOSS-Image SFT', repo, revision, files: [], sizeBytes: 0 })
}

export async function prepareRemoteModel(host: TrainingHost, model: ModelEntry | AdapterEntry): Promise<DownloadTask> {
  return startRemoteDownload(host, model, 'role' in model ? 'model' : 'adapter')
}

export interface RemoteModelInventoryEntry {
  id: string
  installed: boolean
  path?: string
}

export interface RemoteModelInventory {
  root: string
  files: number
  models: RemoteModelInventoryEntry[]
  adapters: RemoteModelInventoryEntry[]
  workerModels?: RemoteWorkerModelItem[]
  defaultModelId?: string | null
}

function modelMatches(entry: ModelEntry, files: string[]): string | undefined {
  const repoToken = `models--${entry.repo.replace('/', '--')}`
  const expected = entry.files?.filter(Boolean) ?? []
  const candidates = files.filter((file) => file.includes(repoToken))
  const snapshots = [
    ...new Set(candidates.map((file) => file.match(/^(.*?\/snapshots\/[^/]+)/)?.[1]).filter((path): path is string => Boolean(path))),
  ]
  for (const snapshot of snapshots) {
    const relative = candidates.filter((file) => file.startsWith(`${snapshot}/`)).map((file) => file.slice(snapshot.length + 1))
    // Match every component glob within one revision, rather than treating a
    // single file (or files from different snapshots) as an installed model.
    if (
      !expected.every((pattern) =>
        pattern.endsWith('/*') ? relative.some((file) => file.startsWith(pattern.slice(0, -1))) : relative.includes(pattern),
      )
    )
      continue
    if (entry.format !== 'comfyui' && ['dit', 'text_encoder', 'vae'].includes(entry.role)) {
      const prefix = entry.subfolder ? `${entry.subfolder}/` : ''
      const weights = relative.filter((file) => file.startsWith(prefix) && file.endsWith('.safetensors'))
      if (!relative.includes(`${prefix}config.json`) || !weights.length) continue
      const complete = weights.every((file) => {
        const shard = file.match(/^(.*-)(\d+)-of-(\d+)\.safetensors$/)
        if (!shard) return true
        const count = Number(shard[3])
        return (
          count > 0 &&
          count <= weights.length &&
          Array.from(
            { length: count },
            (_, index) => `${shard[1]}${String(index + 1).padStart(shard[2]!.length, '0')}-of-${shard[3]}.safetensors`,
          ).every((name) => relative.includes(name))
        )
      })
      if (!complete) continue
      if (
        entry.role === 'text_encoder' &&
        (!relative.includes('tokenizer/tokenizer_config.json') ||
          !(
            relative.includes('tokenizer/tokenizer.json') ||
            (relative.includes('tokenizer/vocab.json') && relative.includes('tokenizer/merges.txt'))
          ))
      )
        continue
    }
    if (entry.role === 'support' && !relative.includes('scheduler/scheduler_config.json')) continue
    if (entry.role === 'full' && !relative.includes('model_index.json')) continue
    return snapshot
  }
  return undefined
}

/**
 * Where an adapter's files are: an HF snapshot or a plain `<repo>/` folder
 * that holds EVERY listed file (one stray file is not an installed adapter).
 */
function adapterMatches(entry: AdapterEntry, files: string[]): string | undefined {
  const expected = entry.files.filter(Boolean)
  if (!expected.length) return undefined
  const repoToken = `models--${entry.repo.replace('/', '--')}`
  const marker = `/${entry.repo}/`
  const bases = new Set<string>()
  for (const file of files) {
    const snapshot = file.includes(repoToken) ? file.match(/^(.*?\/snapshots\/[^/]+)\//)?.[1] : undefined
    if (snapshot) bases.add(snapshot)
    const index = file.indexOf(marker)
    if (index >= 0) bases.add(file.slice(0, index + marker.length - 1))
  }
  const present = new Set(files)
  return [...bases].find((base) => expected.every((name) => present.has(`${base}/${name}`)))
}

async function listRemoteModelFiles(host: TrainingHost, modelsRoot?: string): Promise<{ root: string; files: string[] }> {
  const root = await remoteAbsolute(host, modelsRoot || host.modelsRoot || '~/.mossstudio/models')
  const command = `test -d ${posixQuote(root)} && find ${posixQuote(root)} -maxdepth 8 -type f -size +0c \\( -name '*.safetensors' -o -name '*.json' -o -name '*.py' -o -name '*.txt' -o -name '*.jinja' \\) -printf '%p\\n' 2>/dev/null | head -n 20000 || true`
  const result = await sshExec(host, command, 120_000)
  return {
    root,
    files: result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
  }
}

function inventoryFrom(catalog: Catalog, files: string[]): Pick<RemoteModelInventory, 'models' | 'adapters'> {
  const models = catalog.models.map((entry) => {
    const path = modelMatches(entry, files)
    return { id: entry.id, installed: Boolean(path), path }
  })
  const adapters = catalog.adapters.map((entry) => {
    const path = adapterMatches(entry, files)
    return { id: entry.id, installed: Boolean(path), path }
  })
  return { models, adapters }
}

async function scanWorkerDaemonModels(profile: RemoteWorkerProfile, catalog: Catalog): Promise<RemoteModelInventory> {
  const [workerInventory, lorasResult] = await Promise.all([
    listRemoteWorkerModels(profile, false),
    listRemoteWorkerLoras(profile, true).catch(() => ({ items: [] })),
  ])
  const installedComponents = new Map<string, string | undefined>()
  for (const component of workerInventory.components) {
    if (component.installed) installedComponents.set(component.id, component.path)
  }
  const installedBundleIds = new Set(workerInventory.models.map((item) => item.catalogBundleId).filter((id): id is string => Boolean(id)))
  const satisfiedByBundle = new Set<string>()
  for (const bundle of catalog.bundles) {
    if (!installedBundleIds.has(bundle.id)) continue
    for (const part of [bundle.components.dit, bundle.components.textEncoder, bundle.components.vae, bundle.support]) {
      if (part) satisfiedByBundle.add(part)
    }
  }
  const models: RemoteModelInventoryEntry[] = catalog.models.map((entry) => {
    if (installedComponents.has(entry.id)) {
      return { id: entry.id, installed: true, path: installedComponents.get(entry.id) }
    }
    if (satisfiedByBundle.has(entry.id)) {
      return { id: entry.id, installed: true, path: workerInventory.root }
    }
    return { id: entry.id, installed: false }
  })
  const loraNames = new Set(lorasResult.items.map((item) => item.name.toLowerCase()))
  const adapters: RemoteModelInventoryEntry[] = catalog.adapters.map((entry) => {
    const matched = entry.files.length > 0 && entry.files.every((file) => loraNames.has(file.split('/').at(-1)!.toLowerCase()))
    return { id: entry.id, installed: matched, path: matched ? entry.files[0] : undefined }
  })
  return {
    root: workerInventory.root ?? '',
    files: workerInventory.models.length + workerInventory.components.length,
    models,
    adapters,
    workerModels: workerInventory.models,
    defaultModelId: workerInventory.defaultModelId ?? null,
  }
}

export async function scanRemoteModels(host: TrainingHost, catalog: Catalog, modelsRoot?: string): Promise<RemoteModelInventory> {
  // A Worker daemon that lists its own models answers for them; an older one, or one not reachable now, is read over SSH.
  const profile = await workerProfileWith(host, 'models').catch(() => null)
  if (profile) return scanWorkerDaemonModels(profile, catalog)
  const { root, files } = await listRemoteModelFiles(host, modelsRoot)
  return { root, files: files.length, ...inventoryFrom(catalog, files) }
}

export interface RemoteBundleSource {
  model: string
  ditFile?: string
  textEncoderFile?: string
  vaeFile?: string
}

/** Resolve the engine tier required by a remote catalog bundle from its metadata and component precisions. */
export function resolveRemoteBundleTier(
  requested: EngineTier,
  bundle: Pick<ModelBundle, 'tier' | 'components'> | null | undefined,
  catalogModels: readonly ModelEntry[],
): EngineTier {
  if (bundle?.tier) return bundle.tier
  if (!bundle) return requested
  const ditPrecision = catalogModels.find((m) => m.id === bundle.components.dit)?.precision
  const tePrecision = catalogModels.find((m) => m.id === bundle.components.textEncoder)?.precision
  const dit =
    ditPrecision === 'int4' || ditPrecision === 'nvfp4'
      ? 'w4a4'
      : ditPrecision === 'int8'
        ? 'int8'
        : ditPrecision === 'bf16'
          ? 'bf16'
          : null
  const textEncoder = tePrecision === 'int8' ? 'int8' : tePrecision === 'bf16' ? 'bf16' : null
  return tierForWeights(requested, { dit, textEncoder }, { computeCapability: undefined }).tier
}

/**
 * Pure helper mapping a catalog bundle's installed remote HF snapshots to
 * `moss-server` `load` parameters (`model` folder + optional single-file paths).
 * Returns `null` when any required component snapshot is missing remotely.
 */
export function planRemoteBundleSource(
  bundle: ModelBundle,
  catalogModels: readonly ModelEntry[],
  inventory: Pick<RemoteModelInventory, 'root' | 'models'>,
): {
  modelDir: string
  folders: Array<{ entry: ModelEntry; snapshot: string }>
  singleFiles: Array<{ slot: 'ditFile' | 'textEncoderFile' | 'vaeFile'; entry: ModelEntry; snapshot: string }>
} | null {
  const supportEntry = catalogModels.find((m) => m.id === bundle.support)
  const supportSnap = inventory.models.find((m) => m.id === bundle.support && m.installed && m.path)?.path
  if (!supportEntry || !supportSnap) return null
  const slots: Array<{ slot: 'ditFile' | 'textEncoderFile' | 'vaeFile'; id: string }> = [
    { slot: 'ditFile', id: bundle.components.dit },
    { slot: 'textEncoderFile', id: bundle.components.textEncoder },
    { slot: 'vaeFile', id: bundle.components.vae },
  ]
  const resolved: Array<{ slot: 'ditFile' | 'textEncoderFile' | 'vaeFile'; entry: ModelEntry; snapshot: string }> = []
  for (const { slot, id } of slots) {
    const entry = catalogModels.find((m) => m.id === id)
    const snapshot = inventory.models.find((m) => m.id === id && m.installed && m.path)?.path
    if (!entry || !snapshot) return null
    resolved.push({ slot, entry, snapshot })
  }
  const key = createHash('sha256')
    .update(JSON.stringify([bundle.id, supportSnap, ...resolved.map((r) => [r.slot, r.entry.id, r.snapshot])]))
    .digest('hex')
    .slice(0, 24)
  const modelDir = `${inventory.root.replace(/\/$/, '')}/bundles/${key}`
  const folders = [
    ...resolved.filter((r) => !isSingleFile(r.entry)).map((r) => ({ entry: r.entry, snapshot: r.snapshot })),
    { entry: supportEntry, snapshot: supportSnap },
  ]
  const singleFiles = resolved.filter((r) => isSingleFile(r.entry))
  return { modelDir, folders, singleFiles }
}

/** Reject empty, absolute, backslash, NUL, or dot-traversal relative remote paths. */
export function isSafeRelativeRemotePath(rel: string): boolean {
  if (!rel || rel.startsWith('/') || rel.includes('\\') || rel.includes('\0')) return false
  return rel.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..')
}

/**
 * Materialize lightweight symlinks on a remote SSH host so `moss-server` can
 * load an installed catalog bundle directly without any local copy or manual `host.modelPath`.
 */
export async function resolveRemoteBundleSource(
  host: TrainingHost,
  bundle: ModelBundle,
  catalogModels: readonly ModelEntry[],
  inventory: Pick<RemoteModelInventory, 'root' | 'models'>,
): Promise<RemoteBundleSource | null> {
  const plan = planRemoteBundleSource(bundle, catalogModels, inventory)
  if (!plan) return null

  const source: RemoteBundleSource = { model: plan.modelDir }
  for (const { slot, entry, snapshot } of plan.singleFiles) {
    const concrete = entry.files?.filter((file) => !file.includes('*') && file.endsWith('.safetensors')) ?? []
    let remoteFile: string | undefined
    if (concrete.length === 1) {
      if (!isSafeRelativeRemotePath(concrete[0]!)) {
        throw new Error(`远端模型组件路径非法：${entry.id}`)
      }
      remoteFile = `${snapshot.replace(/\/$/, '')}/${concrete[0]}`
    } else {
      // Hugging Face Hub snapshot entries are symlinks into `../../blobs/<sha256>`.
      const found = await sshExec(
        host,
        `find ${posixQuote(snapshot)} -maxdepth 3 \\( -type f -o -type l \\) -name '*.safetensors' | head -n 2`,
        20_000,
      )
      const lines = found.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
      if (lines.length !== 1) return null
      remoteFile = lines[0]
    }
    source[slot] = remoteFile
  }

  const bundlesRoot = `${inventory.root.replace(/\/$/, '')}/bundles`
  const cmds: string[] = [
    'set -e',
    `test ! -L ${posixQuote(bundlesRoot)}`,
    `test ! -L ${posixQuote(plan.modelDir)}`,
    `mkdir -p ${posixQuote(bundlesRoot)} ${posixQuote(plan.modelDir)}`,
  ]
  for (const { entry, snapshot } of plan.folders) {
    const snap = snapshot.replace(/\/$/, '')
    if (entry.role === 'support') {
      cmds.push(
        `for p in ${posixQuote(snap)}/*; do [ -e "$p" ] || continue; ln -sfn "$p" ${posixQuote(plan.modelDir)}/"$(basename "$p")"; done`,
      )
    } else {
      if (entry.subfolder && !isSafeRelativeRemotePath(entry.subfolder)) {
        throw new Error(`远端模型子目录非法：${entry.id}`)
      }
      const targetSub = entry.role === 'dit' ? 'transformer' : entry.role === 'vae' ? 'vae' : 'text_encoder'
      const targetDir = `${plan.modelDir}/${targetSub}`
      const srcSub = entry.subfolder ? `${snap}/${entry.subfolder}` : snap
      cmds.push(`test ! -L ${posixQuote(targetDir)}`)
      cmds.push(`mkdir -p ${posixQuote(targetDir)}`)
      cmds.push(
        `for p in ${posixQuote(srcSub)}/*; do [ -e "$p" ] || continue; base="$(basename "$p")"; [ "$base" = "tokenizer" ] && continue; ln -sfn "$p" ${posixQuote(targetDir)}/"$base"; done`,
      )
      if (entry.role === 'text_encoder') {
        cmds.push(
          `if [ -d ${posixQuote(`${snap}/tokenizer`)} ]; then ln -sfn ${posixQuote(`${snap}/tokenizer`)} ${posixQuote(`${plan.modelDir}/tokenizer`)}; fi`,
        )
      }
    }
  }
  await sshExec(host, cmds.join('; '), 30_000)
  return source
}

/**
 * Deletes catalog entries (models or LoRAs) from an SSH host, removing only
 * the files each one owns and keeping anything an entry that stays installed
 * needs (see `planRemoteDelete`). Returns what was removed and what was kept.
 */
export async function deleteRemoteModels(
  host: TrainingHost,
  catalog: Catalog,
  ids: readonly string[],
): Promise<{ removed: string[]; kept: string[] }> {
  const profile = await workerProfileWith(host, 'models').catch(() => null)
  if (profile) return deleteRemoteWorkerModels(profile, ids)
  const { root, files } = await listRemoteModelFiles(host)
  const inventory = inventoryFrom(catalog, files)
  const located: Array<RemoteEntryFiles & { installed: boolean }> = [
    ...catalog.models
      .map((entry, index) => ({ entry, found: inventory.models[index]! }))
      .map(({ entry, found }) => ({
        id: entry.id,
        base: found.path ?? '',
        patterns: entry.files?.filter(Boolean) ?? [],
        installed: found.installed,
      })),
    ...catalog.adapters
      .map((entry, index) => ({ entry, found: inventory.adapters[index]! }))
      .map(({ entry, found }) => ({
        id: entry.id,
        base: found.path ?? '',
        patterns: entry.files.filter(Boolean),
        installed: found.installed,
      })),
  ].filter((entry) => entry.base)
  const wanted = new Set(ids)
  const remove = located.filter((entry) => wanted.has(entry.id))
  if (!remove.length) throw new Error('在这台主机上找不到要删除的文件')
  const keep = located.filter((entry) => !wanted.has(entry.id) && entry.installed)
  const plan = planRemoteDelete(remove, keep, files)
  assertSafeSteps(
    plan.steps,
    root,
    remove.map((entry) => entry.base),
  )
  if (plan.steps.length) {
    const folders = plan.steps.filter((step) => step.recursive).map((step) => posixQuote(step.path))
    const single = plan.steps.filter((step) => !step.recursive).map((step) => posixQuote(step.path))
    const bases = [...new Set(remove.map((entry) => entry.base))].map(posixQuote)
    const script = [
      folders.length ? `rm -rf -- ${folders.join(' ')}` : '',
      single.length ? `rm -f -- ${single.join(' ')}` : '',
      // Tidy folders the deletion emptied, never the folders themselves when something is left.
      `for d in ${bases.join(' ')}; do test -d "$d" && find "$d" -depth -type d -empty -delete; done; true`,
    ]
      .filter(Boolean)
      .join(' && ')
    const result = await sshExec(host, script, 120_000)
    if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim().slice(-1200) || '删除失败')
  }
  return { removed: plan.steps.map((step) => step.path), kept: plan.kept }
}
