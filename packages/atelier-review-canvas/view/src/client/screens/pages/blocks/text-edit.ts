import viewCatalog from '../../../../../../messages.compiled.json'
import { compiledMessages } from '../../../../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { fromMarkdown } from 'mdast-util-from-markdown'
import { toMarkdown } from 'mdast-util-to-markdown'
import { gfmFromMarkdown, gfmToMarkdown } from 'mdast-util-gfm'
import { gfm } from 'micromark-extension-gfm'
import { inlineOnly } from '../../MobileConversation'

/**
 * A text field as the person edits it in place (docs/page-blocks.md, Text edits): the field's words drawn as the page
 * draws them, in an element the browser edits natively (so input methods compose as anywhere else), and read back
 * as the field's text. Markdown is read back block by block: a paragraph, list or table the person did not touch
 * keeps its source as written, and one they changed keeps the source around the change where it can.
 * The parsers are the ones the page's Markdown renderer already bundles.
 */

/** `markdown`: paragraphs of Markdown; `inline`: one line of inline Markdown; `line`: one line shown as typed; `plain`: lines shown as typed (code). */
export type EditMode = 'markdown' | 'inline' | 'line' | 'plain'

// mdast nodes, loosely: the parsers' own types are not this view's dependencies.
interface MdNode { type: string; value?: string; children?: MdNode[]; depth?: number; ordered?: boolean | null; start?: number | null; spread?: boolean | null
  checked?: boolean | null; lang?: string | null; meta?: string | null; url?: string; title?: string | null; alt?: string | null; align?: (string | null)[] | null
  position?: { start: { offset?: number }; end: { offset?: number } } }

const parse = (text: string): MdNode => fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }) as unknown as MdNode
const write = (node: MdNode): string => toMarkdown(node as never, { extensions: [gfmToMarkdown()], bullet: '-', emphasis: '*', strong: '*', rule: '-', fences: true, listItemIndent: 'one' })

/** A top-level block of the field as first drawn: its element's markup then and the source it came from. */
interface Part { index: number; html: string; source: string }
/** What an edit started from: the field's text, the source of each block as drawn, and what lay between them. */
export interface Drawn { mode: EditMode; value: string; parts: WeakMap<Element, Part>; count: number; gaps: string[]; head: string; tail: string; first: string }

// ---- drawing ----------------------------------------------------------------------------

function el(doc: Document, tag: string, children: (Node | string)[] = []): HTMLElement {
  const node = doc.createElement(tag)
  for (const child of children) node.append(child)
  return node
}
/** What the editor cannot change: kept as written, not editable. */
function fixed(doc: Document, tag: string, text: string, source: string): HTMLElement {
  const node = el(doc, tag, [text])
  node.contentEditable = 'false'
  node.dataset.source = source
  return node
}

function phrasing(doc: Document, nodes: MdNode[], source: string): Node[] {
  return nodes.map(node => {
    const own = () => node.position?.start.offset !== undefined && node.position.end.offset !== undefined ? source.slice(node.position.start.offset, node.position.end.offset) : node.value ?? ''
    switch (node.type) {
      case 'text': return doc.createTextNode(node.value ?? '')
      case 'emphasis': return el(doc, 'em', phrasing(doc, node.children ?? [], source))
      case 'strong': return el(doc, 'strong', phrasing(doc, node.children ?? [], source))
      case 'delete': return el(doc, 'del', phrasing(doc, node.children ?? [], source))
      case 'inlineCode': return el(doc, 'code', [node.value ?? ''])
      case 'break': return el(doc, 'br')
      case 'link': {
        const link = el(doc, 'a', phrasing(doc, node.children ?? [], source))
        link.setAttribute('href', node.url ?? '')
        if (node.title) link.title = node.title
        return link
      }
      case 'image': return fixed(doc, 'span', node.alt || uiText('圖片'), own())
      default: return node.children ? el(doc, 'span', phrasing(doc, node.children, source)) : fixed(doc, 'span', own(), own())
    }
  })
}

/** Code and quotes sit in the renderer's copy block (its copy button is the reading view's only). */
const copyBlock = (doc: Document, child: Node) => { const box = el(doc, 'div', [child]); box.className = 'mobile-copy-block'; return box }

/** One block as the page's renderer draws it (react-markdown in the rich tone): the same elements, so the same look. */
function flow(doc: Document, node: MdNode, source: string, tight = false): Node {
  switch (node.type) {
    case 'paragraph': return tight ? el(doc, 'span', phrasing(doc, node.children ?? [], source)) : el(doc, 'p', phrasing(doc, node.children ?? [], source))
    case 'heading': return el(doc, `h${Math.min(6, Math.max(1, node.depth ?? 1))}`, phrasing(doc, node.children ?? [], source))
    case 'thematicBreak': { const rule = el(doc, 'hr'); rule.contentEditable = 'false'; return rule }
    case 'blockquote': return copyBlock(doc, el(doc, 'blockquote', (node.children ?? []).map(child => flow(doc, child, source))))
    case 'list': {
      const list = el(doc, node.ordered ? 'ol' : 'ul')
      if (node.ordered && node.start != null && node.start !== 1) list.setAttribute('start', String(node.start))
      for (const item of node.children ?? []) {
        const li = el(doc, 'li')
        if (item.checked != null) { const box = fixed(doc, 'span', item.checked ? '☑ ' : '☐ ', ''); box.className = 'bk-edit-check'; box.dataset.checked = String(item.checked); li.append(box) }
        // A tight item's paragraph is its words, as the renderer draws it.
        for (const child of item.children ?? []) li.append(flow(doc, child, source, !node.spread && child.type === 'paragraph'))
        list.append(li)
      }
      return list
    }
    case 'code': { const pre = el(doc, 'pre', [el(doc, 'code', [node.value ?? ''])]); if (node.lang) pre.dataset.lang = node.lang + (node.meta ? ` ${node.meta}` : ''); return copyBlock(doc, pre) }
    case 'table': {
      const [head, ...body] = node.children ?? []
      const row = (entry: MdNode, cell: string) => el(doc, 'tr', (entry.children ?? []).map(child => el(doc, cell, phrasing(doc, child.children ?? [], source))))
      const table = el(doc, 'table', [el(doc, 'thead', head ? [row(head, 'th')] : []), el(doc, 'tbody', body.map(entry => row(entry, 'td')))])
      if (node.align?.some(Boolean)) table.dataset.align = node.align.map(align => align ?? '').join(',')
      const wrap = el(doc, 'div', [table])
      wrap.className = 'mobile-markdown-table'
      return wrap
    }
    default: {
      const own = node.position?.start.offset !== undefined && node.position.end.offset !== undefined ? source.slice(node.position.start.offset, node.position.end.offset) : node.value ?? ''
      return fixed(doc, 'p', own, own)
    }
  }
}

/**
 * Fills `root` with the field's words for editing; returns what reading them back compares against.
 * A plain or one-line field is its text; inline Markdown is one run of words; Markdown is its blocks.
 */
export function drawForEdit(root: HTMLElement, mode: EditMode, value: string): Drawn {
  const doc = root.ownerDocument
  const drawn: Drawn = { mode, value, parts: new WeakMap(), count: 0, gaps: [], head: '', tail: '', first: '' }
  root.replaceChildren()
  if (mode === 'plain' || mode === 'line') { root.append(value); return drawn }
  if (mode === 'inline') {
    const tree = parse(inlineOnly(value)), words: Node[] = []
    for (const block of tree.children ?? []) {
      if (words.length) words.push(doc.createTextNode(' '))
      words.push(...(block.type === 'paragraph' ? phrasing(doc, block.children ?? [], inlineOnly(value)) : [flow(doc, block, inlineOnly(value))]))
    }
    root.append(...words)
    drawn.first = root.innerHTML
    return drawn
  }
  const tree = parse(value), blocks = tree.children ?? []
  let end = 0
  blocks.forEach((block, index) => {
    const from = block.position?.start.offset ?? end, to = block.position?.end.offset ?? from
    if (index === 0) drawn.head = value.slice(0, from)
    else drawn.gaps[index] = value.slice(end, from)
    const node = flow(doc, block, value) as HTMLElement
    root.append(node)
    drawn.parts.set(node, { index, html: node.outerHTML, source: value.slice(from, to) })
    end = to
  })
  drawn.tail = value.slice(end)
  drawn.count = blocks.length
  // An empty field still takes the caret.
  if (!blocks.length) root.append(el(doc, 'p', [el(doc, 'br')]))
  return drawn
}

// ---- reading back -----------------------------------------------------------------------

const BLOCK = /^(P|DIV|H[1-6]|UL|OL|LI|BLOCKQUOTE|PRE|TABLE|HR|SECTION|ARTICLE|HEADER|FOOTER|FIGURE|DL|DT|DD)$/
const isBlock = (node: Node) => node instanceof Element && BLOCK.test(node.tagName)
/** Spaces the browser writes to keep them visible, and the empty-line marks of some editors. */
const clean = (text: string) => text.replace(/\u00a0/g, ' ').replace(/[\u200b\ufeff]/g, '')

function readPhrasing(nodes: Iterable<Node>): MdNode[] {
  const out: MdNode[] = []
  for (const node of nodes) {
    if (node.nodeType === 3) { const value = clean((node as Text).data); if (value) out.push({ type: 'text', value }); continue }
    if (!(node instanceof Element)) continue
    const tag = node.tagName, inner = () => readPhrasing(node.childNodes)
    if (node instanceof HTMLElement && node.dataset.source !== undefined) { if (node.dataset.source) out.push({ type: 'html', value: node.dataset.source }); continue }
    if (node.classList.contains('bk-edit-check')) continue
    if (tag === 'BR') out.push({ type: 'break' })
    else if (tag === 'STRONG' || tag === 'B') out.push({ type: 'strong', children: inner() })
    else if (tag === 'EM' || tag === 'I') out.push({ type: 'emphasis', children: inner() })
    else if (tag === 'DEL' || tag === 'S' || tag === 'STRIKE') out.push({ type: 'delete', children: inner() })
    else if (tag === 'CODE') { const value = clean(node.textContent ?? ''); if (value) out.push({ type: 'inlineCode', value }) }
    else if (tag === 'A') out.push({ type: 'link', url: node.getAttribute('href') ?? '', title: node.getAttribute('title'), children: inner() })
    else out.push(...inner())
  }
  // A break that ends the words is the browser's, not the person's.
  while (out.at(-1)?.type === 'break') out.pop()
  return out
}
/** Words without the spaces around them (Markdown would keep them as character references). */
function trimmed(nodes: MdNode[]): MdNode[] {
  const first = nodes[0], last = nodes.at(-1)
  if (first?.type === 'text') first.value = first.value!.replace(/^\s+/, '')
  if (last?.type === 'text') last.value = last.value!.replace(/\s+$/, '')
  return nodes.filter(node => node.type !== 'text' || node.value)
}
const hasWords = (nodes: MdNode[]) => nodes.some(node => node.type !== 'break' && (node.type !== 'text' || node.value!.trim()))

function readFlow(nodes: Iterable<Node>): MdNode[] {
  const out: MdNode[] = []
  let words: Node[] = []
  const close = () => { const children = trimmed(readPhrasing(words)); words = []; if (hasWords(children)) out.push({ type: 'paragraph', children }) }
  for (const node of nodes) {
    if (!isBlock(node)) { words.push(node); continue }
    close()
    const element = node as HTMLElement, tag = element.tagName
    if (element.dataset.source !== undefined) { out.push({ type: 'html', value: element.dataset.source }); continue }
    if (/^H[1-6]$/.test(tag)) { const children = trimmed(readPhrasing(element.childNodes)); if (hasWords(children)) out.push({ type: 'heading', depth: Number(tag[1]), children }) }
    else if (tag === 'HR') out.push({ type: 'thematicBreak' })
    else if (tag === 'BLOCKQUOTE') { const children = readFlow(element.childNodes); if (children.length) out.push({ type: 'blockquote', children }) }
    else if (tag === 'UL' || tag === 'OL') {
      const items: MdNode[] = []
      for (const child of element.children) {
        if (child.tagName !== 'LI') continue
        const box = child.querySelector(':scope > .bk-edit-check') as HTMLElement | null
        const children = readFlow(child.childNodes)
        if (!children.length) continue
        items.push({ type: 'listItem', spread: false, checked: box ? box.dataset.checked === 'true' : null, children })
      }
      if (items.length) out.push({ type: 'list', ordered: tag === 'OL', start: tag === 'OL' ? Number(element.getAttribute('start') ?? 1) || 1 : null, spread: false, children: items })
    } else if (tag === 'PRE') {
      const lang = element.dataset.lang ?? ''
      out.push({ type: 'code', lang: lang.split(' ')[0] || null, meta: lang.includes(' ') ? lang.slice(lang.indexOf(' ') + 1) : null, value: clean(plainText(element)).replace(/\n$/, '') })
    } else if (tag === 'TABLE' || (tag === 'DIV' && element.querySelector(':scope > table'))) {
      const table = tag === 'TABLE' ? element : element.querySelector(':scope > table')!
      const rows = [...table.querySelectorAll('tr')].map(row => ({ type: 'tableRow', children: [...row.children].map(cell => ({ type: 'tableCell', children: trimmed(readPhrasing(cell.childNodes)) })) }))
      const align = (table as HTMLElement).dataset.align?.split(',').map(entry => entry || null) ?? null
      if (rows.length) out.push({ type: 'table', align, children: rows })
    } else if (tag === 'LI') out.push(...readFlow(element.childNodes))
    else if ([...element.childNodes].some(isBlock)) out.push(...readFlow(element.childNodes))
    else { const children = trimmed(readPhrasing(element.childNodes)); if (hasWords(children)) out.push({ type: 'paragraph', children }) }
  }
  close()
  return out
}

/** The text of a plain field as shown: line breaks the browser made with elements count as lines. */
export function plainText(root: Node): string {
  let out = ''
  const walk = (node: Node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) out += (child as Text).data
      else if (child instanceof Element) {
        if (child.tagName === 'BR') { out += '\n'; continue }
        const block = isBlock(child) && out && !out.endsWith('\n')
        if (block) out += '\n'
        walk(child)
      }
    }
  }
  walk(root)
  return out
}

/**
 * `before` was written as `source`, which the editor would read back as `drawn`; it now reads `now`. Where the change
 * lies outside the stretch where `source` and `drawn` differ (escapes, list marks the writer spells another way),
 * it is made in `source`, so the rest stays as written; otherwise the block is written anew.
 */
export function keepSource(source: string, drawn: string, now: string): string {
  if (source === drawn) return now
  let p = 0, q = 0
  while (p < drawn.length && p < now.length && drawn[p] === now[p]) p++
  while (q < drawn.length - p && q < now.length - p && drawn[drawn.length - 1 - q] === now[now.length - 1 - q]) q++
  let same = 0, sameEnd = 0
  while (same < source.length && same < drawn.length && source[same] === drawn[same]) same++
  while (sameEnd < source.length - same && sameEnd < drawn.length - same && source[source.length - 1 - sameEnd] === drawn[drawn.length - 1 - sameEnd]) sameEnd++
  const middle = now.slice(p, now.length - q)
  if (drawn.length - q <= same) return source.slice(0, p) + middle + source.slice(p + (drawn.length - q - p))
  if (p >= drawn.length - sameEnd) return source.slice(0, source.length - (drawn.length - p)) + middle + source.slice(source.length - q)
  return now
}

const block = (node: MdNode) => write({ type: 'root', children: [node] }).replace(/\n+$/, '')
const inline = (children: MdNode[]) => write({ type: 'root', children: [{ type: 'paragraph', children: trimmed(children) }] }).replace(/\n+$/, '').replace(/\\?\n/g, ' ')

/** The field's text as the editor now shows it. Unchanged blocks come back exactly as they were written. */
export function readEdited(root: HTMLElement, drawn: Drawn): string {
  if (drawn.mode === 'plain') return clean(plainText(root))
  if (drawn.mode === 'line') return clean(plainText(root)).replace(/\n+/g, ' ')
  if (drawn.mode === 'inline') {
    if (root.innerHTML === drawn.first) return drawn.value
    const now = inline(readPhrasing(root.childNodes))
    const scratch = root.ownerDocument.createElement('span')
    scratch.innerHTML = drawn.first
    return keepSource(drawn.value, inline(readPhrasing(scratch.childNodes)), now)
  }
  const out: { text: string; index: number | null }[] = []
  let loose: Node[] = []
  const flush = () => {
    if (!loose.length) return
    for (const node of readFlow(loose)) out.push({ text: block(node), index: null })
    loose = []
  }
  for (const node of root.childNodes) {
    const part = node instanceof Element ? drawn.parts.get(node) : undefined
    if (!part) { loose.push(node); continue }
    flush()
    const element = node as Element
    if (element.outerHTML === part.html) { out.push({ text: part.source, index: part.index }); continue }
    const scratch = root.ownerDocument.createElement('div')
    scratch.innerHTML = part.html
    const now = readFlow([element]).map(block), was = readFlow(scratch.childNodes).map(block)
    // One block changed in place stays one block; split or emptied, it is written anew.
    if (now.length === 1 && was.length === 1) out.push({ text: keepSource(part.source, was[0], now[0]), index: null })
    else for (const text of now) out.push({ text, index: null })
  }
  flush()
  const kept = out.filter(entry => entry.text.trim())
  if (!kept.length) return ''
  if (kept.length === drawn.count && kept.every((entry, index) => entry.index === index)) return drawn.value
  let text = drawn.head
  kept.forEach((entry, index) => {
    const before = kept[index - 1]
    if (index) text += before.index !== null && entry.index === before.index + 1 ? drawn.gaps[entry.index] : '\n\n'
    text += entry.text
  })
  return text + drawn.tail
}
