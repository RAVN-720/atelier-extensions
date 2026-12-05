import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canvasPlace } from './shared/canvas-doc'
import type { CanvasDoc, CanvasImage, CanvasShape, CanvasThread } from './shared/contracts/canvas'
import type { CanvasReplyHost, CanvasRow } from './host'

interface ImageReference {
  attachment: number
  canvasId: string
  pageId: string
  blockId: string | null
  revision: number
  kind: 'page-image' | 'comment-image' | 'comment-crop'
  threadId?: string
  messageIds?: string[]
  shape?: CanvasShape
}

export function createCanvasImageStager(host: CanvasReplyHost) {
  const { canvasDoc, canvasImage, canvasHostKey, readCanvasImage } = host

  /** Snapshot only this canvas's verified bytes; identical pictures share one attachment. */
  async function prepareCanvasImages(canvas: CanvasRow, doc: CanvasDoc | null, threads: CanvasThread[]) {
    const directory = mkdtempSync(join(tmpdir(), 'atelier-canvas-images-'))
    const images: string[] = [], references: ImageReference[] = [], attached = new Map<string, number>()
    const dispose = () => rmSync(directory, { recursive: true, force: true })
    const add = async (image: CanvasImage, reference: Omit<ImageReference, 'attachment' | 'canvasId'>) => {
      // The task asset folder can hold multiple canvases: it is not an authorization boundary.
      const authorized = canvasImage(canvas.id, image.sha256)
      if (!authorized) throw new Error('Image does not belong to this canvas')
      let attachment = attached.get(image.sha256)
      if (attachment === undefined) {
        const content = await readCanvasImage(canvasHostKey(canvas), authorized, 'full')
        attachment = images.length + 1
        const file = join(directory, `${attachment}.${authorized.mime.split('/')[1]}`)
        writeFileSync(file, Buffer.from(content.dataBase64, 'base64'), { flag: 'wx', mode: 0o600 })
        images.push(file); attached.set(image.sha256, attachment)
      }
      references.push({ ...reference, canvasId: canvas.id, attachment })
    }
    try {
      for (const page of doc?.pages ?? []) for (const block of page.blocks) {
        if (block.image) await add(block.image, { kind: 'page-image', pageId: page.id, blockId: block.id, revision: canvas.current_rev })
      }
      for (const thread of threads) {
        const reference = { pageId: thread.anchor.pageId, blockId: thread.anchor.blockId, revision: thread.anchorRev,
          threadId: thread.id, messageIds: thread.messages.map(message => message.id), shape: thread.anchor.shape }
        if (thread.crop) await add(thread.crop, { ...reference, kind: 'comment-crop' })
        // Coordinates belong to the original revision, even after a page is replaced or regrouped.
        const original = canvasDoc(canvas.id, thread.anchorRev)
        const place = original && canvasPlace(original, thread.anchor)
        const blocks = place?.block ? [place.block] : (place?.section ?? place?.page)?.blocks ?? []
        for (const block of blocks) if (block.image) await add(block.image, { ...reference, blockId: block.id, kind: 'comment-image' })
      }
      return { images, references, outputDirectory: directory, dispose }
    } catch (error) { dispose(); throw error }
  }

  return { prepareCanvasImages }
}
