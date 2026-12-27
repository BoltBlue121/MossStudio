import type { CanvasAdapter, Catalog, Settings, TrainingHost } from '@shared/types'
import {
  ADAPTER_STRENGTH_DEFAULT,
  ADAPTER_STRENGTH_MAX,
  ADAPTER_STRENGTH_MIN,
  ADAPTERS_PER_CANVAS_MAX,
  AdapterResolutionError,
  clampAdapterStrength,
  isAdapterId,
  normalizeCanvasAdapters,
  resolveAdapterSelection,
  type ResolvedLora,
} from '@shared/adapters'
import { isSharedModelId } from '@shared/sharedModels'
import { findAdapterName, getCatalog, resolveAdapterFile } from './models'
import {
  planRemoteCatalogAdapterFile,
  remoteHostConfigKey,
  scanRemoteModels,
  verifyRemoteAdapterFiles,
  type RemoteModelInventory,
} from './remoteModels'
import { getTrainingHost } from './trainingHosts'

export { AdapterResolutionError }
export type { ResolvedLora }

export interface RemoteAdapterResolutionInfo {
  hostKey: string
  inventory: RemoteModelInventory
  adapters: CanvasAdapter[]
}

export interface ResolveAdapterOptions {
  /** Set when the job runs on a remote engine host. */
  hostId?: string
  signal?: AbortSignal
  timeoutMs?: number
  /** Receives the scanned SSH inventory and validated LoRAs for reuse and mid-queue re-check. */
  onRemoteResolved?: (info: RemoteAdapterResolutionInfo) => void
}

const quoteNames = (names: readonly string[]): string => names.map((name) => `「${name}」`).join('')

function parseRemoteSshAdapters(input: unknown): CanvasAdapter[] {
  if (input == null) return []
  if (!Array.isArray(input)) throw new AdapterResolutionError('LoRA 参数格式无效')
  const seen = new Set<string>()
  const adapters: CanvasAdapter[] = []
  for (const item of input) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new AdapterResolutionError('LoRA 参数包含无效条目')
    const raw = item as { id?: unknown; strength?: unknown }
    const id = typeof raw.id === 'string' ? raw.id.trim() : ''
    if (!isAdapterId(id)) throw new AdapterResolutionError(`LoRA 编号无效：${id || '（空）'}`)
    let strength = ADAPTER_STRENGTH_DEFAULT
    if (raw.strength !== undefined) {
      const numeric =
        typeof raw.strength === 'number'
          ? raw.strength
          : typeof raw.strength === 'string' && raw.strength.trim() !== ''
            ? Number(raw.strength)
            : Number.NaN
      if (!Number.isFinite(numeric) || numeric < ADAPTER_STRENGTH_MIN || numeric > ADAPTER_STRENGTH_MAX)
        throw new AdapterResolutionError(`LoRA 「${id}」的强度无效，需在 ${ADAPTER_STRENGTH_MIN}–${ADAPTER_STRENGTH_MAX} 之间`)
      strength = clampAdapterStrength(numeric)
    }
    if (seen.has(id)) continue
    if (adapters.length >= ADAPTERS_PER_CANVAS_MAX) throw new AdapterResolutionError(`单个画面最多叠加 ${ADAPTERS_PER_CANVAS_MAX} 个 LoRA`)
    seen.add(id)
    adapters.push({ id, strength })
  }
  return adapters.filter((adapter) => adapter.strength > 0)
}

/** Plan and verify already-validated SSH catalog LoRAs against a scanned remote inventory. */
export async function resolveRemoteSshAdaptersFromInventory(
  host: TrainingHost,
  catalog: Catalog,
  adapters: readonly CanvasAdapter[],
  inventory: Pick<RemoteModelInventory, 'adapters'>,
  signal?: AbortSignal,
): Promise<ResolvedLora[]> {
  if (!adapters.length) return []
  const byId = new Map(catalog.adapters.map((entry) => [entry.id, entry]))
  const planned: Array<{ adapter: CanvasAdapter; name: string; path: string }> = []
  const missing: string[] = []
  for (const adapter of adapters) {
    const entry = byId.get(adapter.id)
    if (!entry) throw new AdapterResolutionError(`「${host.name}」上找不到模型库中的 LoRA 「${adapter.id}」`)
    let path: string | null
    try {
      path = planRemoteCatalogAdapterFile(entry, inventory)
    } catch (error) {
      throw new AdapterResolutionError(error instanceof Error ? error.message : String(error))
    }
    if (!path) missing.push(entry.name || adapter.id)
    else planned.push({ adapter, name: entry.name || adapter.id, path })
  }
  if (planned.length) {
    const unreadable = new Set(
      await verifyRemoteAdapterFiles(
        host,
        planned.map((item) => item.path),
        signal,
      ),
    )
    for (const [index, item] of planned.entries()) if (unreadable.has(index)) missing.push(item.name)
  }
  if (missing.length) {
    throw new AdapterResolutionError(
      `「${host.name}」上未安装 LoRA ${quoteNames(missing)} 或权重文件缺失；请先到模型页为该主机下载，或从画面中移除后再生成`,
    )
  }
  return planned.map((item) => ({ path: item.path, strength: item.adapter.strength }))
}

async function resolveRemoteSshAdapters(
  settings: Settings,
  hostId: string,
  input: unknown,
  options: ResolveAdapterOptions,
): Promise<ResolvedLora[]> {
  const adapters = parseRemoteSshAdapters(input)
  if (!adapters.length) return []
  const host = getTrainingHost(settings, hostId)
  if (!host || host.kind !== 'ssh') throw new AdapterResolutionError('远端引擎主机不存在')
  const catalog = await getCatalog(settings)
  const byId = new Map(catalog.adapters.map((entry) => [entry.id, entry]))
  const localOnly: string[] = []
  const unknown: string[] = []
  for (const adapter of adapters) {
    const entry = byId.get(adapter.id)
    if (entry?.kind === 'dmd') throw new AdapterResolutionError(`「${entry.name}」是加速组件，不能作为 LoRA 手动加载`)
    if (isSharedModelId(adapter.id) || entry?.provider === 'local') localOnly.push(entry?.name || adapter.id)
    else if (!entry) unknown.push(adapter.id)
  }
  if (localOnly.length) {
    throw new AdapterResolutionError(
      `LoRA ${quoteNames(localOnly)} 仅在本机可用，暂不支持在「${host.name}」上使用；请在模型页为该主机下载模型库中的 LoRA，或从画面中移除`,
    )
  }
  if (unknown.length) {
    throw new AdapterResolutionError(
      `「${host.name}」上找不到模型库中的 LoRA ${quoteNames(unknown)}；请到模型页为该主机下载，或从画面中移除`,
    )
  }
  const inventory = await scanRemoteModels(host, catalog, undefined, { timeoutMs: options.timeoutMs ?? 30_000, signal: options.signal })
  const resolved = await resolveRemoteSshAdaptersFromInventory(host, catalog, adapters, inventory, options.signal)
  options.onRemoteResolved?.({ hostKey: remoteHostConfigKey(host), inventory, adapters })
  return resolved
}

/**
 * Turn the Canvas' model-library ids into weight files the engine can open.
 *
 * Resolution happens right before the job starts, never at save time: a project
 * keeps ids so moving or reinstalling the library cannot leave it pointing at a
 * stale path. Both the IPC path and the HTTP backend go through here — missing
 * or unsupported adapters fail loudly with a message the Studio shows verbatim.
 */
export async function resolveCanvasAdapters(
  settings: Settings,
  input: unknown,
  options: ResolveAdapterOptions = {},
): Promise<ResolvedLora[]> {
  if (options.hostId) return resolveRemoteSshAdapters(settings, options.hostId, input, options)
  // Strength 0 turns a LoRA off, as in the Studio: it is neither required nor sent.
  const adapters = normalizeCanvasAdapters(input).filter((adapter) => adapter.strength > 0)
  if (!adapters.length) return []
  return resolveAdapterSelection(adapters, {
    resolveFile: (id) => resolveAdapterFile(settings, id),
    nameOf: (id) => findAdapterName(settings, id),
  })
}
