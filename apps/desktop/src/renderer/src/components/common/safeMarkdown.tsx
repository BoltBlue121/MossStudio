import { defaultUrlTransform, type MarkdownProps } from '@openai/apps-sdk-ui/components/Markdown'
import { PreviewButton, isRasterData } from './ImageLightbox'

/**
 * Safe Markdown image policy for untrusted model replies (External Agents and Moss Bot):
 * render only embedded raster data URLs, never external network URLs, SVG data URIs,
 * or agent-named filesystem paths.
 */
export const safeReplyImages: Pick<MarkdownProps, 'urlTransform' | 'components'> = {
  urlTransform: (url, key) => (key === 'src' ? (isRasterData(url) ? url : '') : defaultUrlTransform(url)),
  components: {
    img: ({ node }) => {
      const src = (node.properties as { src?: string } | undefined)?.src
      return src && isRasterData(src) ? (
        <PreviewButton path={src} title="回复图片" className="h-auto">
          <img src={src} alt="回复图片" />
        </PreviewButton>
      ) : (
        <span>外部图片未加载</span>
      )
    },
  },
}
