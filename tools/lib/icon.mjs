// Port of the daemon's package icon check (core src/shared/extension-icon.ts, API 1.32). Keep in step with core.
export const ICON_MAX_BYTES = 64 * 1024
export const ICON_MIN_PIXELS = 16
export const ICON_MAX_PIXELS = 1024
/** First Atelier API that reads a package's `icon`. */
export const ICON_API = '1.32.0'

const MIME = { svg: 'image/svg+xml', png: 'image/png', webp: 'image/webp' }

/** The image type a manifest `icon` path names, or null for any other extension. */
export function iconMime(path) {
  return MIME[/\.([a-z]+)$/.exec(path)?.[1] ?? ''] ?? null
}

const refuse = reason => { throw new Error(`invalid extension icon: ${reason}`) }
const ascii = (bytes, start, end) => String.fromCharCode(...bytes.subarray(start, end))
function square(width, height) {
  if (width !== height) refuse('not square')
  if (width < ICON_MIN_PIXELS || width > ICON_MAX_PIXELS) refuse(`size must be ${ICON_MIN_PIXELS}-${ICON_MAX_PIXELS} pixels`)
}

function pngSize(bytes) {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (bytes.length < 24 || signature.some((byte, index) => bytes[index] !== byte) || ascii(bytes, 12, 16) !== 'IHDR') refuse('not a PNG image')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  square(view.getUint32(16), view.getUint32(20))
}

function webpSize(bytes) {
  if (bytes.length < 30 || ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 12) !== 'WEBP') refuse('not a WebP image')
  const chunk = ascii(bytes, 12, 16), u24 = at => bytes[at] | bytes[at + 1] << 8 | bytes[at + 2] << 16
  if (chunk === 'VP8X') return square(u24(24) + 1, u24(27) + 1)
  if (chunk === 'VP8 ') {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) refuse('not a WebP image')
    return square((bytes[26] | bytes[27] << 8) & 0x3fff, (bytes[28] | bytes[29] << 8) & 0x3fff)
  }
  if (chunk === 'VP8L') {
    if (bytes[20] !== 0x2f) refuse('not a WebP image')
    const bits = bytes[21] | bytes[22] << 8 | bytes[23] << 16 | bytes[24] << 24
    return square((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1)
  }
  refuse('not a WebP image')
}

// Plain drawing elements only; anything that can script, embed a document or style with rules is refused.
const SVG_ELEMENTS = new Set(['svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon', 'defs', 'lineargradient',
  'radialgradient', 'stop', 'clippath', 'mask', 'use', 'symbol', 'title', 'desc', 'image', 'text', 'tspan'])
const DATA_IMAGE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=\s]*$/

function svgSize(bytes) {
  let source
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return refuse('SVG is not UTF-8 text') }
  const text = source.replace(/^\uFEFF/, '').replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*<\?xml\s[^?]*\?>/, '')
  if (/<[!?]/.test(text)) refuse('SVG declares a document type, entity, CDATA or processing instruction')
  if (/javascript:|vbscript:|@import|url\(\s*['"]?(?!#)/i.test(text)) refuse('SVG references something outside the file')
  const tags = [...text.matchAll(/<\s*(\/?)\s*([A-Za-z][\w.:-]*)([^>]*)>/g)]
  if (!tags.length || tags[0][2] !== 'svg' || tags[0][1]) refuse('not an SVG image')
  for (const [, closing, name, rest] of tags) {
    const local = name.toLowerCase()
    if (!SVG_ELEMENTS.has(local)) refuse(`SVG element <${name}> is not allowed`)
    if (closing) continue
    for (const match of rest.matchAll(/([A-Za-z_:][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const key = match[1].toLowerCase(), value = match[2] ?? match[3] ?? ''
      if (key.startsWith('on')) refuse('SVG has an event handler')
      if (key === 'style' && /url\(|expression\(|behavior:/i.test(value)) refuse('SVG style references something outside the file')
      if (key === 'href' || key.endsWith(':href')) {
        const href = value.trim()
        if (!(local !== 'image' && href.startsWith('#')) && !(local === 'image' && DATA_IMAGE.test(href))) refuse('SVG links outside the file')
      }
    }
  }
  if (/\son[a-z]+\s*=/i.test(text)) refuse('SVG has an event handler')
  const root = tags[0][3]
  const attr = key => new RegExp(`\\s${key}\\s*=\\s*["']([^"']*)["']`).exec(root)?.[1]
  const viewBox = attr('viewBox')?.trim().split(/[\s,]+/).map(Number)
  if (viewBox) {
    if (viewBox.length !== 4 || viewBox.some(n => !Number.isFinite(n)) || viewBox[2] <= 0 || viewBox[3] <= 0) refuse('SVG viewBox is invalid')
    if (viewBox[2] !== viewBox[3]) refuse('not square')
    return
  }
  const width = Number(attr('width')), height = Number(attr('height'))
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0) refuse('SVG needs a viewBox or numeric width and height')
  if (width !== height) refuse('not square')
}

/** Throws unless the bytes are an allowed, square icon of the type the path names. */
export function checkIcon(path, bytes) {
  const mime = iconMime(path)
  if (!mime) return refuse('use a .svg, .png or .webp file')
  if (!bytes?.length || bytes.length > ICON_MAX_BYTES) refuse(`file must be 1-${ICON_MAX_BYTES} bytes`)
  if (mime === 'image/png') pngSize(bytes)
  else if (mime === 'image/webp') webpSize(bytes)
  else svgSize(bytes)
  return mime
}
