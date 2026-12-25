import viewCatalog from '../../../../../../messages.compiled.json'
import { compiledMessages } from '../../../../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import type { Img } from '../../../../shared/page-blocks'

/** The host's full-screen gallery (the extension bridge's `openMedia`); set by the view's entry, absent in tests and the preview. */
export interface MediaRequest {
  title: string
  items: { id: string; page: string; width: number; height: number; label?: string; caption?: string }[]
  openId: string
  image: { procedure: string; input: { canvasId: string }; key: string; progressive: boolean }
}
let opener: ((request: MediaRequest) => Promise<void>) | null = null
export const setMediaOpener = (open: typeof opener) => { opener = open }

const clip = (text: string | undefined, max: number) => text ? text.slice(0, max) : undefined

/** Opens the pictures of one block full size, at `at`; the gallery reads them through `canvas.asset`. */
export function openPictures(canvasId: string, title: string, images: readonly Img[], at: number) {
  // The gallery reads each picture by its content address, so a picture shown twice is listed once.
  const seen = new Set<string>()
  const shown = images.flatMap((img, index) => img.image && !seen.has(img.image.sha256) && seen.add(img.image.sha256) ? [{ img, index, image: img.image }] : []).slice(0, 64)
  const opened = images[at]?.image?.sha256
  const first = shown.find(entry => entry.image.sha256 === opened) ?? shown[0]
  if (!opener || !first) return
  void opener({
    title: title.slice(0, 100) || uiText('圖片'),
    items: shown.map(({ img, index, image }) => ({ id: image.sha256, page: String(index), width: image.width, height: image.height, label: clip(img.label, 40), caption: clip(img.caption, 2000) })),
    openId: first.image.sha256,
    image: { procedure: 'canvas.asset', input: { canvasId }, key: 'sha256', progressive: true }
  }).catch(() => {})
}
