import { useMemo } from 'react'
import { Ipc } from '@shared/channels'
import type { GallerySaveResult } from '@shared/types'
import { useToast } from '../components/ui'
import { ApiError, call } from './api'
import { cloverUrl } from './clover'

const message = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause))

export async function copyImageElementPixels(image: HTMLImageElement | null, grayscale = false): Promise<void> {
  const canvas = document.createElement('canvas')
  canvas.width = image?.naturalWidth ?? 0
  canvas.height = image?.naturalHeight ?? 0
  const context = canvas.getContext('2d')
  if (!image || !context || !canvas.width || !canvas.height) throw new Error('Image unavailable')
  if (grayscale) context.filter = 'grayscale(1)'
  context.drawImage(image, 0, 0)
  const png = new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG unavailable'))), 'image/png'),
  )
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
}

async function loadImageElement(src: string): Promise<HTMLImageElement> {
  return await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Image unavailable'))
    img.src = src
  })
}

export async function copyPictureToClipboard(
  path: string,
  options: { artwork?: boolean; grayscale?: boolean; image?: HTMLImageElement | null; seq?: number } = {},
): Promise<void> {
  const isData = /^data:image\/(?:png|jpeg|webp|gif|bmp|avif);base64,/i.test(path)
  const useNative = !isData && options.artwork !== false && !options.grayscale
  if (useNative) {
    try {
      await call(Ipc.galleryCopyImage, { path })
      return
    } catch (cause) {
      // Main reads fewer formats than Chromium (WebP on some systems), and the picture can be decoded in browser canvas.
      if (!(cause instanceof ApiError && cause.code === 'E_IMAGE_FORMAT')) throw cause
      const img = options.image ?? (await loadImageElement(cloverUrl(path, options.seq)))
      await copyImageElementPixels(img, false).catch(() => Promise.reject(cause))
      return
    }
  }
  const img = options.image ?? (await loadImageElement(isData ? path : cloverUrl(path, options.seq)))
  await copyImageElementPixels(img, Boolean(options.grayscale))
}

export type PictureMenuEntry = { label: string; onSelect: () => void } | { gap: true }

export interface PictureActions {
  /** Puts the picture on the clipboard; false (after a toast) when that failed. */
  copy: (
    path: string,
    options?: { artwork?: boolean; grayscale?: boolean; image?: HTMLImageElement | null; seq?: number },
  ) => Promise<boolean>
  saveAs: (path: string) => Promise<void>
  reveal: (path: string) => void
  /** Hands the pictures to the drag the pointer is making, so another app can take them. */
  dragOut: (paths: readonly string[]) => void
  /** The right-click menu of one picture. */
  menu: (path: string) => PictureMenuEntry[]
}

/** What can be done with a generated picture outside MossStudio, the same in the viewer, 作品 and the filmstrip. */
export function usePictureActions(errorMessage = message): PictureActions {
  const toast = useToast()
  return useMemo(() => {
    const fail = (cause: unknown): void => toast.push(errorMessage(cause), 'error')
    const copy = async (
      path: string,
      options?: { artwork?: boolean; grayscale?: boolean; image?: HTMLImageElement | null; seq?: number },
    ): Promise<boolean> => {
      try {
        await copyPictureToClipboard(path, options)
        return true
      } catch (cause) {
        fail(cause)
        return false
      }
    }
    const saveAs = async (path: string): Promise<void> => {
      try {
        const saved = await call<GallerySaveResult | null>(Ipc.gallerySaveAs, { path })
        if (saved) toast.push('已保存', 'success')
      } catch (cause) {
        fail(cause)
      }
    }
    const reveal = (path: string): void => void call(Ipc.galleryReveal, { path }).catch(fail)
    const dragOut = (paths: readonly string[]): void => {
      if (paths.length) void call(Ipc.galleryStartDrag, { paths }).catch(fail)
    }
    const menu = (path: string): PictureMenuEntry[] => [
      {
        label: '复制图片',
        onSelect: () =>
          void copy(path).then((done) => {
            if (done) toast.push('已复制图片', 'success')
          }),
      },
      { label: '另存为…', onSelect: () => void saveAs(path) },
      { gap: true },
      { label: '在文件夹中显示', onSelect: () => reveal(path) },
    ]
    return { copy, saveAs, reveal, dragOut, menu }
  }, [errorMessage, toast])
}
