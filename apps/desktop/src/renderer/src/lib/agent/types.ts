import type { ProjectCanvas, ProjectLayerKind } from '@shared/types'

/** What the assistant sees of the canvas the user is working on. */
export interface StudioSnapshot {
  title: string
  description: string
  width: number
  height: number
  regions: Array<{ kind: ProjectLayerKind; caption: string; text?: string; visible: boolean }>
  /**
   * The whole project, so a set of pictures stays in view even when the
   * conversation moves away from the canvas that is selected.
   */
  project?: {
    name: string
    selectedId: string
    canvases: Array<{ id: string; title: string; kind: ProjectCanvas['kind']; width: number; height: number; jobState: string }>
  }
}

/** A region box in 0-1 canvas coordinates, as the tools take it. */
export interface LayerBox {
  x: number
  y: number
  w: number
  h: number
}

/** The fields a tool may change on an existing region; everything is optional. */
export interface LayerPatch {
  caption?: string
  text?: string
  bbox?: LayerBox
  visible?: boolean
  opacity?: number
}

export interface AddedLayer {
  added: string
  bbox: [number, number, number, number]
  index: number
}

/** One picture of a set the Agent builds in one call. */
export interface SceneDraft {
  title: string
  prompt: string
  width?: number
  height?: number
  regions?: Array<{ label: 'object' | 'character'; caption: string; bbox?: LayerBox }>
  texts?: Array<{ caption: string; text: string; bbox?: LayerBox }>
}

/**
 * The renderer owns the Studio state, so tool calls are executed here and the
 * result is handed back to the main process, which relays it to the model.
 * Every method must read the Studio's live state at call time, never a value
 * captured when the API was registered.
 */
export interface StudioToolApi {
  /** Whether anything is selected, and whether it can be edited at all. */
  state(): { hasSelection: boolean; editable: boolean }
  readContext(): unknown
  /** Plain snapshot of the selected canvas, or null when none is selected. */
  snapshot(): StudioSnapshot | null
  /** Omitted fields stay unchanged; an empty negative string or [] meta clears it. */
  setPrompt(prompt?: string, negative?: string, meta?: string[]): { written: number }
  setSampler(patch: { width?: number; height?: number; steps?: number; cfg?: number; seed?: number }): unknown
  addLayer(input: { label: 'object' | 'character'; caption: string; bbox?: LayerBox }): AddedLayer
  /** A text region always carries both strings: caption is the style, text is the words. */
  addTextLayer(input: { caption: string; text: string; bbox?: LayerBox }): AddedLayer
  updateLayer(input: { index: number; patch: LayerPatch }): { updated: string; index: number }
  removeLayer(index: number): { removed: string; index: number }
  /** Build a set of layout canvases in one go; returns their ids so the Agent can refine them. */
  createScenes(scenes: SceneDraft[]): { created: Array<{ id: string; title: string }> }
  /** Make another canvas the selected one (the tools edit whatever is selected). */
  selectCanvas(id: string): { selected: string; title: string }
  /** Read one canvas by id without selecting it; throws when there is no such canvas. */
  readCanvas(id: string): unknown
  generate(prompt?: string): Promise<unknown> | unknown
  /** What still blocks generation on the selected canvas; empty when it can run. */
  problems(): string[]
  /**
   * Run `run` so that the board changes it makes join every other change of
   * `key` as one undo step, tagged with the tool call. Absent where nothing keeps an undo history.
   */
  oneStep?<T>(key: string, call: string | undefined, run: () => T): T
  /** Whether the Studio's initial project load has finished (`mounted -> projectLoaded -> capabilityReady`). */
  isLoaded?(): boolean
  /**
   * Run a call an external Agent or Moss Bot made: its changes are one undo
   * step. With `silent`, the board records undo without revealing or toasting.
   */
  followExternal?<T>(call: string, run: () => Promise<T>, options?: { silent?: boolean }): Promise<T>
}
