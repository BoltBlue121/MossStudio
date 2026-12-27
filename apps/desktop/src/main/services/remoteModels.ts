import { createHash } from 'node:crypto'
import { tierForWeights, type EngineTier } from '@shared/gpuProfile'
import { isSingleFile } from '@shared/modelCombos'
import type { RemoteWorkerModelItem, RemoteWorkerProfile } from '@shared/remoteWorker'
import { isSharedModelId } from '@shared/sharedModels'
import type { AdapterEntry, Catalog, DownloadTask, ModelBundle, ModelEntry, TrainingHost } from '@shared/types'
import { codedError } from '../lib/codedError'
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
  /** True when multiple complete HF snapshots exist and no `refs/<revision>` identifies the active one. */
  ambiguous?: boolean
}

export interface ScanRemoteModelsOptions {
  timeoutMs?: number
  signal?: AbortSignal
}

/** Fingerprint of an SSH host's connection, backend mode, and model root, used to detect mid-queue config changes. */
export function remoteHostConfigKey(host: Pick<TrainingHost, 'id' | 'host' | 'port' | 'user' | 'modelsRoot' | 'remoteBackend'>): string {
  return JSON.stringify([
    host.id,
    host.remoteBackend ?? 'moss-ssh',
    host.host ?? '',
    host.port ?? '',
    host.user ?? '',
    host.modelsRoot?.trim() || '',
  ])
}

export interface RemoteModelInventory {
  root: string
  files: number
  models: RemoteModelInventoryEntry[]
  adapters: RemoteModelInventoryEntry[]
  workerModels?: RemoteWorkerModelItem[]
  defaultModelId?: string | null
}

function matchesRepoToken(file: string, repo: string): boolean {
  const token = `models--${repo.replace(/\//g, '--')}`
  return file.includes(`/${token}/`) || file.startsWith(`${token}/`)
}

function modelMatches(entry: ModelEntry, files: string[]): string | undefined {
  const expected = entry.files?.filter(Boolean) ?? []
  const candidates = files.filter((file) => matchesRepoToken(file, entry.repo))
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

const MAX_REMOTE_SCAN_FILES = 20_000
const SCAN_TRUNCATED_MARKER = '__MOSS_TRUNCATED__'
const HEX_SHA_RE = /^[a-f0-9]{40,64}$/i

/**
 * Match an adapter's complete HF snapshot or plain `<repo>/` folder. Pinned SHAs
 * require an exact snapshot; branch revisions follow `refs/<revision>` (refusing
 * corrupt/empty or dangling refs) and mark unresolved multi-snapshot folders as ambiguous.
 */
function adapterMatches(
  entry: AdapterEntry,
  files: string[],
  refs?: ReadonlyMap<string, string | null>,
): { path?: string; ambiguous?: boolean } {
  const expected = entry.files.filter(Boolean)
  if (!expected.length) return {}
  const marker = `/${entry.repo}/`
  const token = `models--${entry.repo.replace(/\//g, '--')}`
  const present = new Set(files)
  const snapshotBases = new Set<string>()
  const plainBases = new Set<string>()
  for (const file of files) {
    const snapshot = matchesRepoToken(file, entry.repo) ? file.match(/^(.*?\/snapshots\/[^/]+)\//)?.[1] : undefined
    if (snapshot) snapshotBases.add(snapshot)
    const index = file.indexOf(marker)
    if (index >= 0) plainBases.add(file.slice(0, index + marker.length - 1))
  }
  const hasAll = (base: string): boolean => expected.every((name) => present.has(`${base}/${name}`))
  const completeSnapshots = [...snapshotBases].filter(hasAll).sort()
  const completePlain = [...plainBases].filter(hasAll).sort()
  const revision = entry.revision?.trim() || ''
  const exactMatches = revision ? completeSnapshots.filter((base) => base.endsWith(`/snapshots/${revision}`)) : []
  // A pinned commit SHA requires an exact HF snapshot and never falls back to an unverified plain folder.
  if (revision && HEX_SHA_RE.test(revision)) {
    return exactMatches.length === 1 ? { path: exactMatches[0] } : exactMatches.length > 1 ? { ambiguous: true } : {}
  }
  // Branch revisions follow `refs/<revision>` before any branch-named snapshot folder so a stale `snapshots/main` cannot bypass a ref.
  if (refs?.size) {
    const targetRef = revision || 'main'
    const refKeys = new Set([targetRef, targetRef.replace(/[^A-Za-z0-9_.-]/g, '_')])
    const needle = `/${token}/refs/`
    const matched: string[] = []
    let sawRef = false
    let sawInvalidRef = false
    for (const [refPath, sha] of refs) {
      const idx = refPath.indexOf(needle)
      if (idx < 0 || !refKeys.has(refPath.slice(idx + needle.length))) continue
      sawRef = true
      if (!sha) {
        sawInvalidRef = true
        continue
      }
      const snap = `${refPath.slice(0, idx + 1 + token.length)}/snapshots/${sha}`
      if (completeSnapshots.includes(snap)) matched.push(snap)
    }
    if (sawInvalidRef) return {}
    if (matched.length === 1) return { path: matched[0] }
    if (matched.length > 1) return { ambiguous: true }
    if (sawRef) return {}
  }
  if (exactMatches.length === 1) return { path: exactMatches[0] }
  if (exactMatches.length > 1) return { ambiguous: true }
  const allComplete = [...completeSnapshots, ...completePlain]
  return allComplete.length === 1 ? { path: allComplete[0] } : allComplete.length > 1 ? { ambiguous: true } : {}
}

/**
 * Build the remote Bash + `find` (`-maxdepth`, avoiding GNU-only `-xtype`/`-printf`)
 * scan script: skips broken/empty symlinks without failing `find`, captures
 * `PIPESTATUS` in one shot, propagates errors and truncation, and emits HF `refs/*`.
 */
export function buildRemoteModelScanCommand(root: string, maxFiles = MAX_REMOTE_SCAN_FILES): string {
  return [
    `r=${posixQuote(root)}`,
    'if [ ! -e "$r" ] && [ ! -L "$r" ]; then exit 0; fi',
    'if [ ! -d "$r" ] || [ ! -r "$r" ]; then printf "远端模型目录不可读：%s\\n" "$r" >&2; exit 2; fi',
    `find -H "$r" -maxdepth 8 \\( -name '*.safetensors' -o -name '*.json' -o -name '*.py' -o -name '*.txt' -o -name '*.jinja' \\) \\( \\( -type f -size +0c -print \\) -o \\( -type l -exec sh -c 'for p; do if [ -f "$p" ] && [ -s "$p" ]; then printf "%s\\n" "$p"; fi; done' _ {} + \\) \\) | awk -v max=${maxFiles} 'NR<=max{print; next} {print "${SCAN_TRUNCATED_MARKER}"; exit 99}'`,
    'rc=("${PIPESTATUS[@]}")',
    'f_rc=${rc[0]}; a_rc=${rc[1]}',
    'if [ "$a_rc" -eq 99 ]; then exit 0; fi',
    'if [ "$f_rc" -ne 0 ]; then exit "$f_rc"; fi',
    'if [ "$a_rc" -ne 0 ]; then exit "$a_rc"; fi',
    `find -H "$r" -maxdepth 7 -path '*/models--*/refs/*' \\( -type f -o -type l \\) -exec sh -c 'for p; do if [ -f "$p" ]; then if [ ! -r "$p" ]; then printf "远端引用文件不可读：%s\\n" "$p" >&2; exit 1; fi; v=; if IFS= read -r v < "$p"; then :; fi; printf "REF\\t%s\\t%s\\n" "$p" "$v"; elif [ -L "$p" ]; then printf "REF\\t%s\\t\\n" "$p"; fi; done' _ {} +`,
  ].join('\n')
}

async function listRemoteModelFiles(
  host: TrainingHost,
  modelsRoot?: string,
  options?: ScanRemoteModelsOptions,
): Promise<{ root: string; files: string[]; refs: Map<string, string | null> }> {
  const root = await remoteAbsolute(host, modelsRoot || host.modelsRoot || '~/.mossstudio/models', options?.signal)
  const result = await sshExec(host, buildRemoteModelScanCommand(root), options?.timeoutMs ?? 120_000, undefined, options?.signal)
  if (result.aborted || options?.signal?.aborted) throw codedError('E_CANCELED', '请求已取消')
  if (result.timedOut) throw new Error(`扫描远端主机「${host.name}」模型目录超时`)
  if (result.code !== 0)
    throw new Error(
      (result.stderr || result.stdout).trim().slice(-1200) || `扫描远端主机「${host.name}」模型目录失败（退出码 ${result.code}）`,
    )
  if (result.stdoutTruncated) {
    throw new Error(`远端主机「${host.name}」模型目录输出过长已截断，请检查远端模型保存目录`)
  }
  const files: string[] = []
  const refs = new Map<string, string | null>()
  for (const rawLine of result.stdout.split(/\r?\n/)) {
    const line = rawLine.replace(/\r$/, '')
    if (!line.trim()) continue
    if (line.trim() === SCAN_TRUNCATED_MARKER) {
      throw new Error(`远端模型目录文件过多（超过 ${MAX_REMOTE_SCAN_FILES} 个），请检查远端模型保存目录`)
    }
    if (line.startsWith('REF\t')) {
      const firstTab = line.indexOf('\t')
      const secondTab = line.indexOf('\t', firstTab + 1)
      if (secondTab < 0) continue
      const refPath = line.slice(firstTab + 1, secondTab).trim()
      const sha = line.slice(secondTab + 1).trim()
      if (refPath) refs.set(refPath, HEX_SHA_RE.test(sha) ? sha : null)
    } else if (files.length >= MAX_REMOTE_SCAN_FILES) {
      throw new Error(`远端模型目录文件过多（超过 ${MAX_REMOTE_SCAN_FILES} 个），请检查远端模型保存目录`)
    } else {
      files.push(line.trim())
    }
  }
  return { root, files, refs }
}

function inventoryFrom(
  catalog: Catalog,
  files: string[],
  refs?: ReadonlyMap<string, string | null>,
): Pick<RemoteModelInventory, 'models' | 'adapters'> {
  const models = catalog.models.map((entry) => {
    const path = modelMatches(entry, files)
    return { id: entry.id, installed: Boolean(path), path }
  })
  const adapters = catalog.adapters.map((entry) => {
    const match = adapterMatches(entry, files, refs)
    return { id: entry.id, installed: Boolean(match.path), path: match.path, ...(match.ambiguous ? { ambiguous: true } : {}) }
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

export async function scanRemoteModels(
  host: TrainingHost,
  catalog: Catalog,
  modelsRoot?: string,
  options?: ScanRemoteModelsOptions,
): Promise<RemoteModelInventory> {
  // A Worker daemon that lists its own models answers for them; an older one, or one not reachable now, is read over SSH.
  const profile = await workerProfileWith(host, 'models').catch(() => null)
  if (profile) return scanWorkerDaemonModels(profile, catalog)
  const { root, files, refs } = await listRemoteModelFiles(host, modelsRoot, options)
  return { root, files: files.length, ...inventoryFrom(catalog, files, refs) }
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
 * Pure helper mapping an installed catalog LoRA in a scanned SSH inventory to
 * its single `.safetensors` file path on the remote host. Returns `null` when
 * not installed remotely; throws on non-LoRA, local-only, ambiguous or unsafe entries.
 */
export function planRemoteCatalogAdapterFile(entry: AdapterEntry, inventory: Pick<RemoteModelInventory, 'adapters'>): string | null {
  if (entry.kind === 'dmd') throw new Error(`「${entry.name}」是加速组件，不能作为 LoRA 手动加载`)
  if (entry.provider === 'local' || isSharedModelId(entry.id)) {
    throw new Error(`LoRA 「${entry.name}」仅在本机可用，暂不支持在远端 SSH 主机上使用`)
  }
  const found = inventory.adapters.find((item) => item.id === entry.id)
  if (found?.ambiguous) {
    throw new Error(`远端主机上存在多个「${entry.name}」快照版本且无法确定对应版本，请重新下载或清理多余快照`)
  }
  const base = found?.installed ? found.path : undefined
  if (!base) return null
  const weights = entry.files.filter((file) => Boolean(file) && !file.includes('*') && file.endsWith('.safetensors'))
  if (weights.length !== 1) throw new Error(`远端 LoRA 「${entry.name}」权重文件不明确，无法自动加载`)
  const rel = weights[0]!
  if (!isSafeRelativeRemotePath(rel)) throw new Error(`远端 LoRA 路径非法：${entry.id}`)
  return `${base.replace(/\/+$/, '')}/${rel}`
}

/**
 * Verify in one SSH round-trip that each planned remote LoRA path points to a
 * readable, non-empty regular file (following valid HF cache symlinks).
 * Returns the 0-based indices of any files that fail verification.
 */
export async function verifyRemoteAdapterFiles(host: TrainingHost, files: readonly string[], signal?: AbortSignal): Promise<number[]> {
  if (!files.length) return []
  for (const file of files) {
    if (!file.startsWith('/') || file.includes('\0')) throw new Error('远端 LoRA 路径非法')
  }
  const checks = files
    .map((file, index) => `test -f ${posixQuote(file)} -a -r ${posixQuote(file)} -a -s ${posixQuote(file)} || printf '%d\\n' ${index}`)
    .join('; ')
  const result = await sshExec(host, `${checks}; true`, 20_000, undefined, signal)
  if (result.aborted || signal?.aborted) throw codedError('E_CANCELED', '请求已取消')
  if (result.timedOut) throw new Error('校验远端 LoRA 文件超时')
  if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim().slice(-1200) || '校验远端 LoRA 文件失败')
  const missing: number[] = []
  for (const line of result.stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!/^\d+$/.test(trimmed)) continue
    const index = Number(trimmed)
    if (index >= 0 && index < files.length) missing.push(index)
  }
  return missing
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
  signal?: AbortSignal,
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
        undefined,
        signal,
      )
      if (found.aborted || signal?.aborted) throw codedError('E_CANCELED', '请求已取消')
      if (found.timedOut) throw new Error('查找远端模型权重超时')
      if (found.code !== 0) throw new Error((found.stderr || found.stdout).trim().slice(-1200) || '查找远端模型权重失败')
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
  const materialized = await sshExec(host, cmds.join('; '), 30_000, undefined, signal)
  if (materialized.aborted || signal?.aborted) throw codedError('E_CANCELED', '请求已取消')
  if (materialized.timedOut) throw new Error('准备远端模型目录超时')
  if (materialized.code !== 0) {
    throw new Error((materialized.stderr || materialized.stdout).trim().slice(-1200) || '准备远端模型目录失败')
  }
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
  const { root, files, refs } = await listRemoteModelFiles(host)
  const inventory = inventoryFrom(catalog, files, refs)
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
