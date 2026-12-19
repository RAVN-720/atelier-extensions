import type { CanvasImage, CanvasShape } from '../../shared/contracts/canvas'
import { uploadAttachmentChunks } from '../../shared/chat-attachment-transfer'
import { renderAnnotatedShot, renderCrop } from '../screens/screen-comment-send'
import { rectanglePoints, type NoteShape } from '../screens/screen-comments'
import type { WorkspaceClient } from '../transport'
import { loadCanvasImage } from './canvas-images'
import type { WordOp } from './canvas-model'

/** A slow picture does not hold the words back. */
const CROP_TIMEOUT_MS = 45_000

function noteShape(shape: CanvasShape): NoteShape {
  // Words on a blocks page are never on a picture: the whole picture stands for them.
  if (shape.kind === 'page' || shape.kind === 'text') return { kind: 'screen' }
  if (shape.kind === 'point') return { kind: 'point', point: { x: shape.x, y: shape.y } }
  const { x, y, w, h } = shape.rect
  return { kind: 'region', points: rectanglePoints({ x, y }, { x: x + w, y: y + h }) }
}

/** The picture the comment was drawn on, with its region and number drawn in, uploaded; null when it could not be made. */
export async function uploadCrop(client: WorkspaceClient, canvasId: string, op: Pick<Extract<WordOp, { kind: 'comment' }>, 'image' | 'anchor' | 'threadId' | 'body' | 'at' | 'number'>, render = renderAnnotatedShot): Promise<string | null> {
  const { image, anchor } = op
  if (!image) return null
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const work = async () => {
    const src = await loadCanvasImage(client, canvasId, image as CanvasImage, 'full')
    const side = /(^|\/)before$/.test(anchor.blockId ?? '') ? 'before' as const : 'after' as const
    // A spot or a region is cut out with some of what is around it; a comment on the whole picture sends it whole.
    const blob = anchor.shape.kind === 'page' || anchor.shape.kind === 'text' ? await render(src, { caseId: anchor.pageId, title: '', side,
      comments: [{ id: op.threadId, caseId: anchor.pageId, side, shape: noteShape(anchor.shape), text: op.body, createdAt: op.at, number: op.number }] })
      : await renderCrop(src, anchor.shape)
    return uploadAttachmentChunks(blob, `canvas-comment-${op.number}.png`, { id: crypto.randomUUID(), offset: 0 },
      input => client.call<{ path: string }>('chat.saveAttachment', input, crypto.randomUUID(), controller.signal), { signal: controller.signal })
  }
  try {
    return await Promise.race([work(), new Promise<null>(resolve => { timer = setTimeout(() => { controller.abort(); resolve(null) }, CROP_TIMEOUT_MS) })])
  } catch { return null } finally { clearTimeout(timer) }
}
