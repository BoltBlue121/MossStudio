import { openImagePreview } from '../../components/common/ImageLightbox'
import { Check, ChevronRight, Copy, Image as ImageIcon, MoreHorizontal, Palette, PenLine, SlidersHorizontal, ZoomIn } from 'lucide-react'
import { memo, useEffect, useRef, useState } from 'react'
import type { ImageResizeMode, ProjectCanvas, ProjectLayer } from '@shared/types'
import { Button, IconButton, Pill, cn, useToast } from '../../components/ui'
import { MenuGap, MenuItem, Popover } from '../../components/common/Popover'
import { cloverUrl } from '../../lib/clover'
import { dimensions } from '../../lib/format'
import { usePictureActions } from '../../lib/usePictureActions'
import { tidyEntries, type BoardMenuEntry } from './BoardMenu'
import type { LinkRole } from './links'
import { OutputImage } from './OutputImage'
import { CARD_FOOTER, CARD_HEADER, cardBodyHeight, cardWidth } from './boardLayout'
import { LivePreview, ParseOverlay, ProgressStrip, StatusOverlay, type ParseView } from './CardStatus'
import type { CardJobView } from './jobStatus'
import { MaskLayer, usePictureSize, type MaskBrush, type MaskCommand } from './MaskLayer'
import type { Size } from './mask'
import type { RerunCheck } from './readiness'
import { canvasDescription } from './prompt'
import { Filmstrip } from './Filmstrip'
import { RegionEditor, RegionLayer, useRegionDraw, type BoardTool } from './RegionLayer'
import { newRegion, smallerCanvas } from './canvases'
import type { StripItem } from './runs'
import { StartPicture } from './StartPicture'
import { Stage3DCardFace } from './Stage3DCardFace'
import { sameData } from './sameData'

export interface CardMask {
  interactive: boolean
  brush: MaskBrush
  command?: MaskCommand
  onSave: (png: Uint8Array | null) => void
}

/** A 画面's filmstrip: its pictures, the one on its face, how each run is doing, and the runs waiting their turn. */
export interface CardStrip {
  items: readonly StripItem[]
  shown: number
  views: ReadonlyMap<string, CardJobView>
  /** Ids of the runs waiting their turn. */
  queued: readonly string[]
  /** Call off one waiting run (取消这一张). */
  onCancelQueued: (runId: string) => void
  onShow: (index: number) => void
  /** Open the viewer at this picture (double-click a thumbnail). */
  onOpen: (index: number) => void
  /** A press on a thumbnail: a click shows it, a drag onto the board pins it (see Board). */
  onPointerDown: (index: number, event: React.PointerEvent<HTMLButtonElement>) => void
}

/** An entry of a card's ⋯ menu (and its right-click menu). */
export type CardMenuAction = BoardMenuEntry

/** What the ⋯ menu shows of an entry; choosing one calls `onMenuSelect` with its label. */
export type CardMenuEntry = Omit<Extract<BoardMenuEntry, { label: string }>, 'onSelect'> | { gap: true }

export interface CanvasCardProps {
  canvas: ProjectCanvas
  view: CardJobView
  /** The one selected card: its face can be edited, its footer and menu stay out. */
  selected: boolean
  /** Picked along with others (or alone): ringed like the selected card, nothing more. */
  marked?: boolean
  dragging: boolean
  tool: BoardTool
  selectedRegionId: string | null
  /** Boxes the assistant's waiting plan would add, previewed on the face. */
  planned?: readonly ProjectLayer[]
  /** The region whose words are being typed on its box. */
  editingRegionId?: string | null
  rerun: RerunCheck
  /** A 画面's description or settings differ from the run it shows: 用新设置重画 is offered. */
  changed?: boolean
  /** The linked start picture, drawn as the backdrop of a layout canvas. */
  initPicture?: { path: string; resize?: ImageResizeMode; size: Size | null } | null
  /** The mask painted over the start picture; absent when there is none to show. */
  mask?: CardMask | null
  /** The card has a picture to give: show its output port. */
  hasOutput: boolean
  /**
   * A 画面's filmstrip, once it has run. `view` is then the shown run's, and
   * the face shows the picture picked in the strip.
   */
  strip?: CardStrip | null
  /** The job of the run the card shows (a 画面's filmstrip pick); default: its own. */
  jobId?: string
  /** A 风格 card: how many 画面 use it. */
  styleUsers?: number
  /**
   * Entries of the ⋯ menu, the same as its right-click menu: 用作起始图, 复制, 删除 and so on.
   * Data only, so the memoized card compares it by value; `onMenuSelect` runs the entry with that label.
   */
  menu?: readonly CardMenuEntry[]
  onMenuSelect?: (label: string) => void
  onShownChange?: (index: number) => void
  onEditPicture?: (path: string) => void
  onCaptureStage3D?: () => void
  onOpenStage3D?: () => void
  /**
   * While a wire is out and this card can take it: the inputs it could fill,
   * one socket each on the left edge, top to bottom; `active` is the one the
   * wire is at (-1: none). `y` is board pixels from the top of the picture;
   * `scale` keeps the sockets at screen size. `ghost` previews the picture.
   */
  dropZones?: {
    items: { label: string; role: LinkRole; ok: boolean; reason?: string; y: number }[]
    active: number
    scale: number
    ghost?: string | null
  }
  /** A wire is being dragged that this card cannot take: it steps back. */
  inert?: boolean
  /** A wire is out (from any card): handles stop taking presses. */
  connecting?: boolean
  /** This card's own wire is out: its handle stays lit. */
  wireOut?: boolean
  onHoverChange?: (on: boolean) => void
  /** The model this canvas generates with, for its chip; null on cards that do not generate. */
  model?: { label: string; ready: boolean } | null
  onPortDown: (event: React.PointerEvent<HTMLElement>) => void
  /** The description typed on the card itself (double-click the empty face). */
  onChangeDescription?: (text: string) => void
  /** Things to try, on the face of a new board's only 画面; a click writes one as the description. */
  ideas?: readonly string[]
  /** A click on the card; Shift, Ctrl or ⌘ adds it to the picked cards or takes it out. */
  onSelect: (keys?: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => void
  onSelectRegion: (id: string | null) => void
  onChangeLayers: (update: (layers: ProjectLayer[]) => ProjectLayer[]) => void
  /** A box was just drawn: its field opens. */
  onRegionDrawn: (id: string) => void
  /** Open the field on a box (double-click). */
  onEditRegion: (id: string) => void
  /** The field on a box closed; `cancel` on Esc. */
  onEditDone: (cancel: boolean) => void
  onDragStart: (event: React.PointerEvent<HTMLElement>) => void
  onOpenViewer: (index: number) => void
  /** `smaller`: one size step down first (it ran out of GPU memory). */
  onRerun: (seed: 'new' | 'same', smaller?: boolean) => void
  onCancel: () => void
  onShowActivity: () => void
  /** 拆成区域 is filling this 画面. */
  parsing?: ParseView
  onStopParse?: () => void
}

/**
 * The description, written on the card's empty face; double-click to edit it
 * there. The left panel keeps the full editor.
 */
function FaceDescription({
  text,
  editing,
  invite,
  onDone,
}: {
  text: string
  editing: boolean
  /** Show that an empty face can be written on (the card is selected). */
  invite: boolean
  onDone: (text: string | null) => void
}): React.JSX.Element {
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!editing) return
    const element = field.current
    element?.focus()
    element?.setSelectionRange(element.value.length, element.value.length)
  }, [editing])
  if (editing) {
    return (
      <textarea
        ref={field}
        data-face-editor
        aria-label="描述"
        defaultValue={text}
        placeholder="想要什么样的画面？"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onBlur={(event) => onDone(event.currentTarget.value)}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === 'Escape') {
            event.preventDefault()
            onDone(null)
          } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault()
            event.currentTarget.blur()
          }
        }}
        className="absolute inset-2 z-[3] resize-none rounded-md bg-raised p-2 text-caption leading-snug text-ink outline-none placeholder:text-ink-3"
      />
    )
  }
  if (!text.trim()) {
    // Nothing to read on an empty face; a selected one shows it can be written on (double-click).
    return invite ? (
      <span data-face-description="" className="pointer-events-none absolute inset-0 z-[1] grid place-items-center text-ink-2">
        <PenLine className="size-5" aria-label="双击写描述" strokeWidth={1.6} />
      </span>
    ) : (
      <span data-face-description="" hidden />
    )
  }
  return (
    <p
      data-face-description
      // Ink, not ink-2: the empty face is well-strong, where ink-2 falls below 4.5:1 in the light theme.
      className="pointer-events-none absolute inset-x-3 top-2.5 z-[1] line-clamp-4 text-caption leading-snug text-ink"
    >
      {text}
    </p>
  )
}

/** A layout canvas's settings stay in the panel; the card only shows a model that cannot be used. */
function ModelWarning({ model }: { model?: { label: string; ready: boolean } | null }): React.JSX.Element | null {
  if (!model || model.ready) return null
  return (
    <div data-card-chips className="flex min-w-0 flex-1 items-center overflow-hidden">
      <Pill tone="warn" className="min-w-0 shrink">
        <span className="truncate">{model.label}</span>
      </Pill>
    </div>
  )
}

/** What each kind of input looks like as a socket. */
const SOCKET_ICONS: Record<LinkRole, typeof ImageIcon> = {
  init: ImageIcon,
  control: SlidersHorizontal,
  reference: Copy,
  style: Palette,
}

/**
 * One canvas on the board: title and state above the picture, the picture
 * (regions, live progress, results or an imported image), and the results
 * row below. The output port on the right edge starts a wire.
 */
function CanvasCardView(props: CanvasCardProps): React.JSX.Element {
  const { canvas, view, selected } = props
  // A 画面 acts on the job of the run it shows.
  const jobId = props.jobId ?? canvas.jobId
  const [shown, setShown] = useState(0)
  const width = cardWidth(canvas)
  const bodyHeight = cardBodyHeight(canvas)
  const isImage = canvas.kind === 'image'
  const isStyle = canvas.kind === 'style'
  const isStage3D = canvas.kind === 'stage3d'
  // A 放大 redraws its 原图: it has no regions of its own.
  const drawsRegions = canvas.kind === 'layout' && !canvas.upscale
  const outputs = isImage || isStyle || isStage3D ? [] : view.outputs
  const strip = props.strip?.items.length ? props.strip : null
  const stripItem = strip ? strip.items[strip.shown] : undefined
  const faceIndex = stripItem ? stripItem.output : shown
  const current = outputs[Math.min(faceIndex, Math.max(0, outputs.length - 1))]
  const editable = drawsRegions && selected && !view.active
  const showRegions = drawsRegions && (selected || outputs.length === 0 || Boolean(props.planned?.length))
  // What the footer's buttons leave for thumbnails (about 7 px per character of an xs button, plus padding).
  const reserved = !strip
    ? 116
    : view.state === 'failed' && !view.active
      ? view.smaller
        ? 86
        : 48
      : 72 + (props.changed ? 86 : 0) + (view.active ? 48 : 0)
  const maxThumbs = Math.max(1, Math.floor((width - reserved) / 42))
  const preview = view.active ? view.preview : undefined
  // Out of GPU memory, the same size fails again: 改小一点再试 takes the 画面 one size step down.
  const smaller = view.state === 'failed' && view.smaller ? smallerCanvas(canvas) : null
  const retryButton = smaller ? (
    <Button
      size="xs"
      aria-label={`改小一点再试 ${canvas.title}`}
      disabled={!props.rerun.ok}
      title={props.rerun.reason ?? `改成 ${dimensions(smaller.width, smaller.height)} 再生成`}
      onClick={(event) => {
        event.stopPropagation()
        props.onRerun('same', true)
      }}
    >
      改小一点再试
    </Button>
  ) : (
    <Button
      size="xs"
      aria-label={`重试 ${canvas.title}`}
      disabled={!props.rerun.ok}
      title={props.rerun.reason}
      onClick={(event) => {
        event.stopPropagation()
        props.onRerun('same')
      }}
    >
      重试
    </Button>
  )
  // While painting the mask, the start picture shows even over earlier results.
  const painting = Boolean(props.mask?.interactive && props.initPicture)
  const visibleFrame = useRef<CardJobView['preview']>(undefined)
  const image = isImage && canvas.imagePath ? { path: canvas.imagePath } : null
  const background = canvas.backgroundPath ? { path: canvas.backgroundPath } : null
  const face = preview ?? (painting ? props.initPicture : current) ?? image ?? props.initPicture ?? background
  const editPath = !preview && !painting && props.onEditPicture ? (current?.path ?? (isImage ? canvas.imagePath : undefined)) : undefined
  const pictureSize = usePictureSize(props.mask ? props.initPicture?.path : undefined, props.initPicture?.size ?? null)
  const [editing, setEditing] = useState(false)
  const [copiedFace, setCopiedFace] = useState(false)
  const toast = useToast()
  const pictures = usePictureActions()
  useEffect(() => {
    if (!copiedFace) return
    const timer = window.setTimeout(() => setCopiedFace(false), 1600)
    return () => window.clearTimeout(timer)
  }, [copiedFace])
  const body = useRef<HTMLDivElement>(null)
  const draw = useRegionDraw(canvas, (bbox) => {
    const region = newRegion('object', bbox)
    props.onChangeLayers((layers) => [...layers, region])
    props.onRegionDrawn(region.id)
  })
  const editingRegion = editable && props.editingRegionId ? canvas.layers.find((layer) => layer.id === props.editingRegionId) : undefined
  // An empty face (nothing generated, no start picture or underlay) shows the description instead.
  // A 风格 always shows its description.
  const blankFace = isStyle || (canvas.kind === 'layout' && !face && !view.active && !props.parsing)
  // The header speaks only while something is happening or went wrong. A 画面's
  // footer holds its filmstrip, so its header says how far the run is.
  const loud = view.active || view.state === 'failed' || view.state === 'lost'
  const queuedCount = strip?.queued.length ?? 0
  // One queue word in the header: while its own run waits too, 排队 N says it (the face says which place).
  const statusLabel =
    isImage || isStyle || isStage3D || !loud || (queuedCount && view.state === 'queued')
      ? ''
      : strip && view.active
        ? view.detail || view.label
        : view.label
  // Buttons and the filmstrip show on hover, focus or selection; a model that cannot be used always shows.
  const modelProblem = canvas.kind === 'layout' && !strip && !view.active && props.model && !props.model.ready
  const quietFooter = !selected && !modelProblem

  return (
    <article
      data-canvas-card={canvas.id}
      data-edit-path={editPath}
      data-canvas-kind={canvas.kind}
      data-node={canvas.upscale ? 'upscale' : undefined}
      aria-label={`${canvas.title}${selected || props.marked ? '，已选中' : ''}`}
      aria-current={selected ? 'true' : undefined}
      onClick={(event) => props.onSelect(event)}
      onPointerEnter={() => props.onHoverChange?.(true)}
      onPointerLeave={() => props.onHoverChange?.(false)}
      className={cn(
        'group/card absolute flex flex-col transition-opacity',
        props.inert && 'opacity-40',
        props.dragging ? 'z-[16]' : selected || props.marked ? 'z-[12]' : 'z-[4]',
      )}
      style={{ left: canvas.x, top: canvas.y, width }}
    >
      <header
        onPointerDown={(event) => {
          if (!(event.target as HTMLElement).closest('button')) props.onDragStart(event)
        }}
        className={cn('flex touch-none select-none items-center gap-2 text-caption', props.dragging ? 'cursor-grabbing' : 'cursor-grab')}
        style={{ height: CARD_HEADER }}
      >
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            props.onSelect(event)
          }}
          className="min-w-0 truncate text-left font-semibold text-ink"
        >
          {canvas.title}
        </button>
        <span
          data-card-progress={strip && view.active ? '' : undefined}
          className={cn('tabular min-w-0 flex-1 truncate text-right', view.state === 'failed' ? 'text-danger' : 'text-ink-2')}
        >
          {statusLabel}
        </span>
        {queuedCount ? (
          <Pill tone="accent" className="tabular">
            <span data-card-queue>排队 {queuedCount}</span>
          </Pill>
        ) : null}
        {/* A menu choice acts on its own; the click must not reach the card and select it again. */}
        <div className="contents" onClick={(event) => event.stopPropagation()}>
          {face && !painting ? (
            <>
              {face !== preview ? (
                <IconButton
                  label={`复制图片：${canvas.title}`}
                  className={cn('size-6', !selected && 'opacity-0 focus-visible:opacity-100 [article:hover_&]:opacity-100')}
                  onClick={() => {
                    const imgEl = body.current?.querySelector<HTMLImageElement>('img') ?? null
                    void pictures.copy(face.path, { artwork: face === current, image: imgEl }).then((done) => {
                      if (!done) return
                      setCopiedFace(true)
                      toast.push('已复制图片', 'success')
                    })
                  }}
                >
                  {copiedFace ? <Check className="size-4 text-ok" strokeWidth={1.8} /> : <Copy className="size-3.5" strokeWidth={1.6} />}
                </IconButton>
              ) : null}
              <IconButton
                label={`放大预览：${canvas.title}`}
                className={cn('size-6', !selected && 'opacity-0 focus-visible:opacity-100 [article:hover_&]:opacity-100')}
                onClick={() => {
                  const frame = face === preview && visibleFrame.current?.path === preview.path ? visibleFrame.current : face
                  const gallery = face === current ? outputs.map(({ path }) => ({ path, artwork: true, title: canvas.title })) : undefined
                  openImagePreview({ ...frame, title: canvas.title, gallery })
                }}
              >
                <ZoomIn className="size-4" strokeWidth={1.6} />
              </IconButton>
            </>
          ) : null}
          <Popover
            align="end"
            label={`${canvas.title} 操作`}
            trigger={(menu) => (
              <IconButton
                label={`${canvas.title} 更多操作`}
                className={cn(
                  '-mr-1.5 size-6',
                  !selected && 'opacity-0 focus-visible:opacity-100 [article:hover_&]:opacity-100',
                  menu.open && 'opacity-100',
                )}
                onClick={(event) => {
                  event.stopPropagation()
                  menu.toggle()
                }}
                aria-expanded={menu['aria-expanded']}
                aria-haspopup="menu"
              >
                <MoreHorizontal className="size-4" strokeWidth={1.6} />
              </IconButton>
            )}
          >
            {(close) => (
              <>
                {editPath && props.onEditPicture && (
                  <MenuItem
                    onSelect={() => {
                      close()
                      props.onEditPicture?.(editPath)
                    }}
                  >
                    外接重绘…
                  </MenuItem>
                )}
                {tidyEntries(props.menu ?? []).map((action, index) =>
                  'gap' in action ? (
                    <MenuGap key={`gap-${index}`} />
                  ) : (
                    <MenuItem
                      key={action.label}
                      tone={action.tone}
                      disabled={action.disabled}
                      title={action.title}
                      hint={action.hint}
                      onSelect={() => {
                        close()
                        props.onMenuSelect?.(action.label)
                      }}
                    >
                      {action.label}
                    </MenuItem>
                  ),
                )}
              </>
            )}
          </Popover>
        </div>
      </header>

      <div
        ref={body}
        data-card-body
        className={cn(
          'relative select-none overflow-hidden rounded-md bg-well-strong transition-shadow',
          (selected || props.marked) && 'ring-2 ring-accent ring-offset-2 ring-offset-board',
          view.active && !preview && 'studio-card-running',
        )}
        style={{ height: bodyHeight }}
        onPointerDown={(event) => {
          const target = event.target as HTMLElement
          const onRegion = Boolean(target.closest('[data-region-id]'))
          // A press on the picture outside every region clears the region selection.
          if (editable && !onRegion) props.onSelectRegion(null)
          if (props.tool !== 'select' || painting || editing || onRegion || target.closest('textarea, input, [data-board-ui]')) return
          // On the selected 画面 a drag draws a box; otherwise the picture moves its card, as the title row does.
          if (editable) draw.start(event, body.current)
          else props.onDragStart(event)
        }}
        onDoubleClick={(event) => {
          if (isStage3D && props.onOpenStage3D) {
            event.stopPropagation()
            if (!selected) props.onSelect()
            props.onOpenStage3D()
            return
          }
          if (!blankFace || props.tool !== 'select' || !props.onChangeDescription) return
          if ((event.target as HTMLElement).closest('[data-region-id]')) return
          event.stopPropagation()
          if (!selected) props.onSelect()
          setEditing(true)
        }}
      >
        {isStage3D ? (
          <Stage3DCardFace scene={canvas.stage3d} />
        ) : preview && face === preview ? (
          <LivePreview key={preview.path} {...preview} alt={`${canvas.title} 的实时预览`} visible={visibleFrame} />
        ) : current && face === current ? (
          <button
            type="button"
            aria-label={`查看 ${canvas.title} 的结果`}
            onDoubleClick={() => props.onOpenViewer(Math.min(faceIndex, outputs.length - 1))}
            onClick={(event) => {
              if (!selected) return
              event.stopPropagation()
              props.onOpenViewer(Math.min(faceIndex, outputs.length - 1))
            }}
            className="absolute inset-0 block cursor-zoom-in"
          >
            <OutputImage path={current.path} alt={canvas.title} />
          </button>
        ) : image && face === image ? (
          <OutputImage path={image.path} alt={canvas.title} className="absolute inset-0" />
        ) : props.initPicture && face === props.initPicture ? (
          <StartPicture path={props.initPicture.path} resize={props.initPicture.resize} canvas={canvas} />
        ) : face ? (
          <img src={cloverUrl(face.path)} alt="" draggable={false} className="absolute inset-0 size-full object-contain" />
        ) : null}

        {props.mask && pictureSize && !preview && (painting || !current) ? (
          <MaskLayer
            canvas={canvas}
            picture={pictureSize}
            mode={props.initPicture?.resize}
            interactive={props.mask.interactive}
            brush={props.mask.brush}
            command={props.mask.command}
            onSave={props.mask.onSave}
          />
        ) : null}

        {blankFace ? (
          <FaceDescription
            text={canvasDescription(canvas)}
            editing={editing}
            invite={selected}
            onDone={(text) => {
              setEditing(false)
              if (text !== null && text !== canvasDescription(canvas)) props.onChangeDescription?.(text)
            }}
          />
        ) : null}

        {blankFace && !editing && props.ideas?.length && !canvasDescription(canvas).trim() ? (
          <div data-board-ui data-face-ideas className="absolute inset-x-3 bottom-3 z-[2] flex flex-col gap-1.5">
            {props.ideas.map((idea) => (
              <button
                key={idea}
                type="button"
                onClick={(event) => {
                  event.stopPropagation()
                  props.onChangeDescription?.(idea)
                }}
                className="truncate rounded-lg bg-raised px-2.5 py-1.5 text-left text-caption text-ink shadow-float transition-colors hover:bg-surface"
              >
                {idea}
              </button>
            ))}
          </div>
        ) : null}

        {showRegions && !preview ? (
          <RegionLayer
            canvas={canvas}
            interactive={editable && props.tool === 'select'}
            selectedRegionId={props.selectedRegionId}
            drawing={draw.box}
            planned={props.planned}
            onSelectRegion={props.onSelectRegion}
            onChangeLayers={props.onChangeLayers}
            onEditRegion={props.onEditRegion}
          />
        ) : null}

        {props.parsing ? <ParseOverlay parse={props.parsing} onStop={() => props.onStopParse?.()} /> : null}
        {isImage || isStyle || isStage3D ? null : (
          <StatusOverlay view={view} hasPicture={Boolean(preview)} {...(strip && jobId ? { onDetails: props.onShowActivity } : {})} />
        )}
        {view.active && (view.phase === 'denoise' || view.phase === 'decode' || view.phase === 'save' || view.phase === 'text') ? (
          <ProgressStrip percent={view.phase === 'denoise' ? view.percent : undefined} />
        ) : null}

        {strip && strip.items.length > 1 && !selected ? (
          // How many pictures the filmstrip holds; the strip itself shows when the card is selected.
          <span
            data-strip-count
            aria-label={`共 ${strip.items.length} 张`}
            className="tabular pointer-events-none absolute bottom-1.5 right-1.5 z-[2] rounded-full bg-raised px-1.5 text-micro font-medium text-ink shadow-float"
          >
            {strip.items.length}
          </span>
        ) : null}
        {props.dropZones ? (
          // While a wire is out, the face steps back behind the sockets; the one the wire is at previews the picture.
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-[4]">
            {props.dropZones.ghost ? <OutputImage path={props.dropZones.ghost} alt="" className="opacity-60" /> : null}
            <div className="absolute inset-0 bg-board opacity-55" />
          </div>
        ) : null}
      </div>

      {editingRegion && props.tool === 'select' ? (
        <RegionEditor
          key={editingRegion.id}
          layer={editingRegion}
          // Under its box, at screen size (the board sets the variable to 1 / zoom).
          style={{
            left: (editingRegion.bbox[0] / canvas.width) * width,
            top: CARD_HEADER + (editingRegion.bbox[3] / canvas.height) * bodyHeight + 6,
            transform: 'scale(var(--board-unscale, 1))',
          }}
          onChange={(next) => props.onChangeLayers((layers) => layers.map((layer) => (layer.id === next.id ? next : layer)))}
          onDone={props.onEditDone}
        />
      ) : null}

      {props.dropZones ? (
        <div data-drop-zones className="pointer-events-none absolute left-0 z-[6]" style={{ top: CARD_HEADER, height: bodyHeight }}>
          {props.dropZones.items.map((zone, index) => {
            const on = index === props.dropZones!.active
            const Icon = SOCKET_ICONS[zone.role]
            return (
              <div
                key={`${zone.label}-${index}`}
                data-drop-zone={zone.label}
                data-active={on || undefined}
                className={cn(
                  'absolute left-0 top-0 flex origin-top-left items-center gap-2 whitespace-nowrap text-caption',
                  zone.ok ? 'text-ink' : 'text-ink-2',
                  on && zone.ok && 'font-semibold',
                )}
                style={{ transform: `translate(0, ${zone.y}px) scale(${props.dropZones!.scale}) translate(-14px, -50%)` }}
              >
                <span
                  className={cn(
                    'flex size-7 items-center justify-center rounded-full shadow-float transition-colors',
                    on && zone.ok ? 'bg-accent text-on-accent' : 'bg-raised',
                  )}
                >
                  <Icon className="size-3.5" aria-hidden="true" strokeWidth={1.8} />
                </span>
                {zone.label}
                {/* Why not, only for the socket the wire is at. */}
                {on && !zone.ok && zone.reason ? <span className="font-normal text-ink-2">· {zone.reason}</span> : null}
              </div>
            )
          })}
        </div>
      ) : null}

      {props.hasOutput ? (
        // The whole right edge pulls out a wire, not only its dot.
        <div
          aria-hidden="true"
          data-board-ui
          data-output-edge={canvas.id}
          className={cn('absolute z-[5] cursor-crosshair touch-none', props.connecting && 'pointer-events-none')}
          style={{ left: width - 8, top: CARD_HEADER, width: 16, height: bodyHeight }}
          onPointerDown={(event) => {
            event.stopPropagation()
            props.onPortDown(event)
          }}
          onClick={(event) => event.stopPropagation()}
        />
      ) : null}
      {props.hasOutput ? (
        <button
          type="button"
          data-board-ui
          data-output-port={canvas.id}
          aria-label={`从 ${canvas.title} 拉出连线`}
          onPointerDown={(event) => {
            event.stopPropagation()
            props.onPortDown(event)
          }}
          onClick={(event) => event.stopPropagation()}
          className={cn(
            'group/port absolute z-[5] flex size-7 -translate-x-1/2 -translate-y-1/2 cursor-crosshair touch-none items-center justify-center rounded-full',
            props.connecting && 'pointer-events-none',
          )}
          style={{ left: width, top: CARD_HEADER + bodyHeight / 2 }}
        >
          {/* Every picture carries its handle; it lights up under the pointer and while its wire is out. */}
          <span
            aria-hidden="true"
            className={cn(
              'flex size-5 items-center justify-center rounded-full shadow-float transition-colors',
              props.wireOut
                ? 'bg-accent text-on-accent'
                : 'bg-raised text-ink-2 group-hover/port:bg-accent group-hover/port:text-on-accent',
            )}
          >
            <ChevronRight className="size-3" strokeWidth={2.2} />
          </span>
        </button>
      ) : null}

      <footer
        className={cn(
          'flex items-center gap-1.5 transition-opacity',
          quietFooter &&
            'pointer-events-none opacity-0 focus-within:pointer-events-auto focus-within:opacity-100 group-hover/card:pointer-events-auto group-hover/card:opacity-100',
        )}
        style={{ height: CARD_FOOTER }}
      >
        {isStage3D ? (
          <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5">
            {props.onOpenStage3D ? (
              <Button
                tone="ghost"
                size="xs"
                aria-label={`进入舞台 ${canvas.title}`}
                onClick={(event) => {
                  event.stopPropagation()
                  props.onOpenStage3D?.()
                }}
              >
                进入舞台
              </Button>
            ) : null}
            <Button
              tone="primary"
              size="xs"
              aria-label={`切出画面 ${canvas.title}`}
              onClick={(event) => {
                event.stopPropagation()
                props.onCaptureStage3D?.()
              }}
            >
              切出画面
            </Button>
          </div>
        ) : isImage || isStyle ? null : strip ? (
          <>
            <Filmstrip
              items={strip.items}
              queued={strip.queued}
              shown={strip.shown}
              views={strip.views}
              max={strip.items.length + strip.queued.length > maxThumbs ? Math.max(1, maxThumbs - 1) : maxThumbs}
              onShow={strip.onShow}
              onOpen={strip.onOpen}
              onPointerDown={strip.onPointerDown}
              onCancelQueued={strip.onCancelQueued}
            />
            <span className="flex-1" />
            {view.state === 'failed' && !view.active ? (
              retryButton
            ) : (
              <>
                {props.changed ? (
                  <Button
                    tone="ghost"
                    size="xs"
                    aria-label={`用新设置重画 ${canvas.title}`}
                    disabled={!props.rerun.ok}
                    title={props.rerun.reason}
                    onClick={(event) => {
                      event.stopPropagation()
                      props.onRerun('same')
                    }}
                  >
                    用新设置重画
                  </Button>
                ) : null}
                {view.active && jobId ? (
                  <Button
                    tone="ghost"
                    size="xs"
                    onClick={(event) => {
                      event.stopPropagation()
                      props.onCancel()
                    }}
                  >
                    取消
                  </Button>
                ) : null}
                <Button
                  size="xs"
                  aria-label={`再来一张 ${canvas.title}`}
                  disabled={!props.rerun.ok}
                  title={props.rerun.reason}
                  onClick={(event) => {
                    event.stopPropagation()
                    props.onRerun('new')
                  }}
                >
                  再来一张
                </Button>
              </>
            )}
          </>
        ) : view.active ? (
          <div className="tabular flex min-w-0 flex-1 items-center gap-2 text-caption">
            <span data-card-progress className="min-w-0 flex-1 truncate text-ink">
              {view.detail}
            </span>
            <Button
              tone="ghost"
              size="xs"
              onClick={(event) => {
                event.stopPropagation()
                props.onShowActivity()
              }}
            >
              查看详情
            </Button>
            {jobId ? (
              <Button
                tone="ghost"
                size="xs"
                onClick={(event) => {
                  event.stopPropagation()
                  props.onCancel()
                }}
              >
                取消
              </Button>
            ) : null}
          </div>
        ) : outputs.length > 0 ? (
          <>
            {outputs.slice(0, maxThumbs).map((output, index) => (
              <button
                key={output.path}
                type="button"
                aria-label={`第 ${index + 1} 张`}
                onMouseEnter={() => {
                  setShown(index)
                  props.onShownChange?.(index)
                }}
                onFocus={() => {
                  setShown(index)
                  props.onShownChange?.(index)
                }}
                onClick={(event) => {
                  event.stopPropagation()
                  props.onOpenViewer(index)
                }}
                className={cn(
                  'size-8 shrink-0 overflow-hidden rounded-[4px] bg-well-strong',
                  index === shown && outputs.length > 1 && 'ring-2 ring-accent ring-offset-2 ring-offset-board',
                )}
              >
                <OutputImage path={output.path} alt="" compact />
              </button>
            ))}
            {outputs.length > maxThumbs ? (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation()
                  props.onOpenViewer(maxThumbs)
                }}
                className="tabular shrink-0 px-1 text-caption text-ink-2 hover:text-ink"
              >
                +{outputs.length - maxThumbs}
              </button>
            ) : null}
            <span className="flex-1" />
            <Button
              size="xs"
              aria-label={`再来一张 ${canvas.title}`}
              disabled={!props.rerun.ok}
              title={props.rerun.reason}
              onClick={(event) => {
                event.stopPropagation()
                props.onRerun('new')
              }}
            >
              再来一张
            </Button>
          </>
        ) : view.state === 'failed' ? (
          <>
            {retryButton}
            {jobId ? (
              <Button
                tone="ghost"
                size="xs"
                onClick={(event) => {
                  event.stopPropagation()
                  props.onShowActivity()
                }}
              >
                查看详情
              </Button>
            ) : null}
          </>
        ) : view.state === 'canceled' || view.state === 'lost' || view.state === 'succeeded' ? (
          <Button
            size="xs"
            aria-label={`重新生成 ${canvas.title}`}
            disabled={!props.rerun.ok}
            title={props.rerun.reason}
            onClick={(event) => {
              event.stopPropagation()
              props.onRerun('same')
            }}
          >
            重新生成
          </Button>
        ) : canvas.kind === 'layout' ? (
          <ModelWarning model={props.model} />
        ) : null}
      </footer>
    </article>
  )
}

/**
 * Cards re-render only when what they show changes, not on every board render
 * (pan, zoom, a hovered neighbour). The board hands them callbacks that keep
 * their identity (see useStableCallbacks), and data is compared by value.
 */
export function sameCardProps(before: CanvasCardProps, after: CanvasCardProps): boolean {
  const keys = Object.keys(before) as (keyof CanvasCardProps)[]
  if (keys.length !== Object.keys(after).length) return false
  return keys.every((key) => sameData(before[key], after[key]))
}

export const CanvasCard = memo(CanvasCardView, sameCardProps)
