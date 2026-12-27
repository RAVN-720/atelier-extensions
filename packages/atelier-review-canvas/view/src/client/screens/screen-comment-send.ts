import viewCatalog from '../../../../messages.compiled.json'
import { compiledMessages } from '../../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { pinOf, type NoteGroup } from './screen-comments'

/** Longest edge of an attached picture; larger screenshots are scaled down. */
const MAX_EDGE = 2400

function cssColor(name: string, fallback: string, context: CanvasRenderingContext2D): string {
  const value = typeof getComputedStyle === 'function' ? getComputedStyle(document.documentElement).getPropertyValue(name).trim() : ''
  if (!value) return fallback
  // A canvas that cannot parse the token (an old engine and oklch) keeps the fallback.
  context.fillStyle = fallback
  context.fillStyle = value
  return context.fillStyle === fallback.toLowerCase() && value.toLowerCase() !== fallback.toLowerCase() ? fallback : value
}

function decode(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error(uiText('無法讀取截圖')))
    image.src = src
  })
}

/** The screenshot with its regions and numbered pins burned in, as a PNG. */
export async function renderAnnotatedShot(src: string, group: NoteGroup): Promise<Blob> {
  const image = await decode(src)
  const scale = Math.min(1, MAX_EDGE / Math.max(image.naturalWidth, image.naturalHeight, 1))
  const width = Math.max(1, Math.round(image.naturalWidth * scale)), height = Math.max(1, Math.round(image.naturalHeight * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width; canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error(uiText('無法產生附圖'))
  context.drawImage(image, 0, 0, width, height)
  const butter = cssColor('--clay-butter', '#e3c27d', context)
  const ink = cssColor('--clay-butter-ink', '#4a3a1c', context)
  const line = Math.max(3, Math.round(Math.min(width, 1600) * 0.003))
  const radius = Math.max(13, Math.round(Math.min(width, 1600) * 0.012))
  context.lineJoin = 'round'; context.lineCap = 'round'
  for (const comment of group.comments) {
    if (comment.shape.kind !== 'region') continue
    context.beginPath()
    comment.shape.points.forEach((point, index) => {
      const x = point.x * width, y = point.y * height
      if (index) context.lineTo(x, y)
      else context.moveTo(x, y)
    })
    context.closePath()
    context.globalAlpha = 0.14; context.fillStyle = butter; context.fill()
    context.globalAlpha = 1; context.strokeStyle = butter; context.lineWidth = line; context.stroke()
  }
  for (const comment of group.comments) {
    const pin = pinOf(comment.shape)
    if (!pin) continue
    const x = Math.min(width - radius, Math.max(radius, pin.x * width)), y = Math.min(height - radius, Math.max(radius, pin.y * height))
    context.beginPath(); context.arc(x, y, radius + 2, 0, Math.PI * 2); context.fillStyle = '#ffffff'; context.fill()
    context.beginPath(); context.arc(x, y, radius, 0, Math.PI * 2); context.fillStyle = butter; context.fill()
    context.fillStyle = ink
    context.font = `700 ${Math.round(radius * 1.05)}px system-ui, -apple-system, sans-serif`
    context.textAlign = 'center'; context.textBaseline = 'middle'
    context.fillText(String(comment.number), x, y + 1)
  }
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error(uiText('無法產生附圖'))), 'image/png'))
}

/**
 * The part of a picture a canvas comment is about, as a PNG: a region with a margin around it, or a
 * spot with the area around it, the region outlined or the spot marked. Coordinates are 0..1 of the picture.
 */
export async function renderCrop(src: string, shape: { kind: 'region'; rect: { x: number; y: number; w: number; h: number } } | { kind: 'point'; x: number; y: number }): Promise<Blob> {
  const image = await decode(src)
  const W = image.naturalWidth || 1, H = image.naturalHeight || 1
  const box = shape.kind === 'region' ? { x: shape.rect.x * W, y: shape.rect.y * H, w: shape.rect.w * W, h: shape.rect.h * H } : { x: shape.x * W, y: shape.y * H, w: 0, h: 0 }
  // At least a readable patch around a spot; a region gets a fifth of its size on each side.
  const width = Math.min(W, Math.max(box.w * 1.4, Math.min(W, 560))), height = Math.min(H, Math.max(box.h * 1.4, Math.min(H, 360)))
  const left = Math.min(Math.max(0, box.x + box.w / 2 - width / 2), W - width), top = Math.min(Math.max(0, box.y + box.h / 2 - height / 2), H - height)
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error(uiText('無法產生附圖'))
  context.drawImage(image, left, top, width, height, 0, 0, canvas.width, canvas.height)
  const butter = cssColor('--clay-butter', '#e3c27d', context)
  context.strokeStyle = butter; context.fillStyle = butter
  const line = Math.max(2, Math.round(Math.min(canvas.width, 1600) * 0.004))
  context.lineWidth = line
  if (shape.kind === 'region') context.strokeRect((box.x - left) * scale, (box.y - top) * scale, box.w * scale, box.h * scale)
  else { context.beginPath(); context.arc((box.x - left) * scale, (box.y - top) * scale, line * 3, 0, Math.PI * 2); context.fill() }
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error(uiText('無法產生附圖'))), 'image/png'))
}
