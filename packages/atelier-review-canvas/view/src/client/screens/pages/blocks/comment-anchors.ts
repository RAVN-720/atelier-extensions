import type { CanvasAnchor } from '../../../../shared/contracts/canvas'
import { listTextFields, type BlocksDoc } from '../../../../shared/page-blocks'

/**
 * Where a blocks page's comments sit on the page as it is now (docs/page-blocks.md, Comments). A comment on words
 * is found by its quote in the field it was made on (prefix and suffix pick among repeats); if the words left that
 * field, in the same block's other fields, then anywhere on the page; else it is detached (原文已改). Text is
 * compared without whitespace, so a quote taken across paragraphs matches the field's text.
 */

/** A text field as the page shows it: its path, the block it is in (null for a page title or label), its visible text. */
export interface FieldText { path: string; block: string | null; text: string }
export type Placement =
  | { kind: 'text'; path: string; block: string | null; start: number; end: number }
  | { kind: 'block'; block: string }
  | { kind: 'page' }
  | { kind: 'detached' }

const SPACE = /\s/
function squeeze(text: string): { text: string; at: number[] } {
  let out = ''
  const at: number[] = []
  for (let i = 0; i < text.length; i++) if (!SPACE.test(text[i])) { out += text[i]; at.push(i) }
  return { text: out, at }
}
const sharedEnd = (a: string, b: string) => { let n = 0; while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++; return n }
const sharedStart = (a: string, b: string) => { let n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n++; return n }

/** The quote in `text` (offsets into `text`), the occurrence whose surroundings best match prefix and suffix; null when it is not there. */
export function findQuote(text: string, quote: string, prefix = '', suffix = ''): { start: number; end: number; fit: number } | null {
  const hay = squeeze(text), needle = squeeze(quote).text
  if (!needle) return null
  const before = squeeze(prefix).text, after = squeeze(suffix).text
  let best = -1, score = -1
  for (let i = hay.text.indexOf(needle); i >= 0; i = hay.text.indexOf(needle, i + 1)) {
    const fit = sharedEnd(hay.text.slice(0, i), before) + sharedStart(hay.text.slice(i + needle.length), after)
    if (fit > score) { best = i; score = fit }
  }
  return best < 0 ? null : { start: hay.at[best], end: hay.at[best + needle.length - 1] + 1, fit: score }
}

/** The block a field or block path is in: `s2.b4` of `s2.b4.items.1`, `r1.colA` of `r1.colA.text`; null for a page title or row label. */
export function blockOf(path: string): string | null {
  const parts = path.split('.')
  if (/^s\d+$/.test(parts[0]) && /^b\d+$/.test(parts[1] ?? '')) return `${parts[0]}.${parts[1]}`
  if (/^r\d+$/.test(parts[0]) && parts.length >= 2 && parts[1] !== 'label') return `${parts[0]}.${parts[1]}`
  return null
}

/** Where one comment sits among the page's fields and blocks. */
export function placeComment(anchor: CanvasAnchor, fields: readonly FieldText[], blocks: ReadonlySet<string>): Placement {
  if (anchor.blockId === null) return { kind: 'page' }
  const shape = anchor.shape
  if (shape.kind !== 'text') {
    if (blocks.has(anchor.blockId)) return { kind: 'block', block: anchor.blockId }
    const owner = fields.find(field => field.path === anchor.blockId)
    return owner ? { kind: 'block', block: owner.block ?? owner.path } : { kind: 'page' }
  }
  const block = blockOf(anchor.blockId)
  const tries = [
    fields.filter(field => field.path === anchor.blockId),
    block === null ? [] : fields.filter(field => field.block === block && field.path !== anchor.blockId),
    fields
  ]
  // The field it was made on wins ties; words that fit their surroundings better elsewhere (blocks moved) win over it.
  let best: Placement | null = null, fit = -1
  for (const candidates of tries) for (const field of candidates) {
    const found = findQuote(field.text, shape.quote, shape.prefix, shape.suffix)
    if (found && found.fit > fit) { best = { kind: 'text', path: field.path, block: field.block, start: found.start, end: found.end }; fit = found.fit }
  }
  return best ?? { kind: 'detached' }
}

/** Markdown read as its words, near enough to find a quote in a field that is not on screen (another slide). */
const words = (markdown: string) => markdown.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~#>|]/g, '')

/** The page's fields and blocks: as drawn where they are on screen, from the page's data where they are not. */
export function pageText(doc: BlocksDoc, shown: readonly FieldText[]): { fields: FieldText[]; blocks: Set<string> } {
  const drawn = new Map(shown.map(field => [field.path, field]))
  const fields = listTextFields(doc).map(field => drawn.get(field.path) ?? { path: field.path, block: blockOf(field.path), text: field.kind === 'plain' ? field.value : words(field.value) })
  const blocks = new Set<string>()
  if (doc.layout === 'columns') doc.rows.forEach((row, r) => { for (const column of doc.columns) if (row.cells[column.id]) blocks.add(`r${r}.${column.id}`) })
  else doc.sections.forEach((section, s) => section.blocks.forEach((_block, b) => blocks.add(`s${s}.b${b}`)))
  return { fields, blocks }
}

// ---- the page's text in the DOM ------------------------------------------------------

/** Not part of a field's words: controls, screen-reader-only words, the editor's own chrome. */
const SKIP = 'button, small[role="status"], .rich-code-lang, .bk-sr, .bk-field-line, [contenteditable="false"]'
/** The text nodes that make a field's visible words, in order; the line breaks between rendered blocks are not words. */
export function textNodes(root: Element): Text[] {
  const nodes: Text[] = []
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text
    if (!text.data || (/^\s*$/.test(text.data) && text.data.includes('\n'))) continue
    if (text.parentElement?.closest(SKIP) && root.contains(text.parentElement.closest(SKIP))) continue
    nodes.push(text)
  }
  return nodes
}
export const fieldText = (root: Element) => textNodes(root).map(node => node.data).join('')

/** The offset in `fieldText(root)` of a DOM point inside it; null when the point is not in its words. */
export function offsetOf(root: Element, node: Node, offset: number): number | null {
  if (!root.contains(node)) return null
  const point = root.ownerDocument.createRange()
  point.setStart(node, offset)
  let total = 0
  for (const text of textNodes(root)) {
    if (text === node) return total + Math.min(offset, text.data.length)
    // A text node that ends before the point counts whole; the first one after it ends the count.
    if (point.comparePoint(text, text.data.length) > 0) return total
    total += text.data.length
  }
  return total
}

/** The DOM range of [start, end) in `fieldText(root)`. */
export function rangeOf(root: Element, start: number, end: number): Range | null {
  const range = root.ownerDocument.createRange()
  let total = 0, began = false
  for (const text of textNodes(root)) {
    const next = total + text.data.length
    if (!began && start < next) { range.setStart(text, start - total); began = true }
    if (began && end <= next) { range.setEnd(text, end - total); return range }
    total = next
  }
  return null
}

/** The offset under a pointer in a field's words (where a click would put the caret); null where there is none. */
export function offsetAtPoint(root: Element, x: number, y: number): number | null {
  const doc = root.ownerDocument as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null; caretRangeFromPoint?: (x: number, y: number) => Range | null }
  const position = doc.caretPositionFromPoint?.(x, y)
  if (position) return offsetOf(root, position.offsetNode, position.offset)
  const range = doc.caretRangeFromPoint?.(x, y)
  return range ? offsetOf(root, range.startContainer, range.startOffset) : null
}

/** Up to 40 characters, without cutting a character in two (the host keeps prefix and suffix to 40). */
export function around(text: string, side: 'before' | 'after'): string {
  const chars = [...text]
  let out = side === 'before' ? chars.slice(-40) : chars.slice(0, 40)
  while (out.join('').length > 40) out = side === 'before' ? out.slice(1) : out.slice(0, -1)
  return out.join('')
}

/** A sentence ends after a CJK or Latin full stop followed by a space, a question or exclamation mark, a semicolon, a line break. */
const endsAt = (text: string, i: number) => /[。！？；!?;\n]/.test(text[i]) || (text[i] === '.' && (i + 1 >= text.length || /\s/.test(text[i + 1])))
/** The sentence around `offset` in `text` (its closing mark included, the spaces around it not); null where there are no words. */
export function sentenceAt(text: string, offset: number): { start: number; end: number } | null {
  // A caret after the last mark (a click on its right half) is in the last sentence.
  let start = Math.max(0, Math.min(text.length, offset >= text.length ? text.length - 1 : offset)), end = start
  while (start > 0 && !endsAt(text, start - 1)) start--
  while (end < text.length && !endsAt(text, end)) end++
  if (end < text.length && text[end] !== '\n') end++
  while (start < end && /\s/.test(text[start])) start++
  while (end > start && /\s/.test(text[end - 1])) end--
  return end > start ? { start, end } : null
}
