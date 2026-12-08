/**
 * Native draw.io files (`.drawio`, an `<mxfile>`) as the `drawio` page block holds them (docs/page-blocks.md).
 * Pure, so the daemon, the task helper and the review-canvas extension (which vendors this file) read,
 * check and merge a diagram the same way: a file is pages (`<diagram>`), a page is cells (the children of
 * its `<root>`, each an `<mxCell>` or an `<object>`/`<UserObject>` wrapping one), and a cell is known by its id.
 */

export const DRAWIO_LIMITS = { bytes: 192 * 1024, pages: 40, cells: 4000 } as const

interface XmlElement { name: string; attrs: [string, string][]; children: XmlNode[] }
type XmlNode = XmlElement | string

export interface DrawioCell { id: string; xml: string }
/** One `<diagram>`: its own attributes, the `<mxGraphModel>` attributes (view, grid, page size) and its cells in order. */
export interface DrawioPage { id: string; name: string; attrs: [string, string][]; model: [string, string][]; cells: DrawioCell[] }
export interface DrawioFile { attrs: [string, string][]; pages: DrawioPage[] }

/** `limit`: the file is readable but holds more than `DRAWIO_LIMITS` allows of it. */
export class DrawioError extends Error {
  constructor(message: string, readonly limit?: 'pages' | 'cells') { super(message) }
}

const NAME = /^[A-Za-z_][\w.:-]*/
const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }
const decode = (text: string): string => text.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (whole, ref: string) => {
  if (ref[0] !== '#') return ENTITIES[ref] ?? whole
  const code = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10)
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
})
const escapeText = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escapeAttr = (text: string): string => escapeText(text).replace(/"/g, '&quot;').replace(/\n/g, '&#xa;').replace(/\r/g, '&#xd;').replace(/\t/g, '&#x9;')

/**
 * Attributes in key order, as every element is read: draw.io writes a cell's attributes in its own order, so a
 * cell the agent wrote reads the same once draw.io saves it back unchanged.
 */
const inKeyOrder = (attrs: [string, string][]) => attrs.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)

/** A small XML reader for draw.io's own output: elements, attributes and text; comments and the declaration are dropped, a DOCTYPE is refused. */
function parseXml(source: string): XmlElement {
  let at = 0
  const fail = (why: string): never => { throw new DrawioError(`not a draw.io file: ${why} (at character ${at})`) }
  const stack: XmlElement[] = []
  let top: XmlElement | null = null
  const add = (node: XmlNode) => { if (stack.length) stack[stack.length - 1].children.push(node) }
  while (at < source.length) {
    const lt = source.indexOf('<', at)
    const text = source.slice(at, lt < 0 ? source.length : lt)
    if (text.trim()) { if (!stack.length) fail('text outside the root element'); add(decode(text)) }
    if (lt < 0) break
    at = lt
    if (source.startsWith('<!--', at)) { const end = source.indexOf('-->', at + 4); if (end < 0) fail('unclosed comment'); at = end + 3; continue }
    if (source.startsWith('<?', at)) { const end = source.indexOf('?>', at + 2); if (end < 0) fail('unclosed declaration'); at = end + 2; continue }
    if (source.startsWith('<![CDATA[', at)) {
      const end = source.indexOf(']]>', at + 9); if (end < 0) fail('unclosed CDATA')
      if (!stack.length) fail('CDATA outside the root element')
      add(source.slice(at + 9, end)); at = end + 3; continue
    }
    if (source.startsWith('<!', at)) fail('DOCTYPE and entity declarations are not allowed')
    if (source[at + 1] === '/') {
      const name = NAME.exec(source.slice(at + 2))?.[0] ?? fail('bad closing tag')
      const open = stack.pop()
      if (!open || open.name !== name) fail(`</${name}> does not close <${open?.name ?? 'nothing'}>`)
      at = source.indexOf('>', at); if (at < 0) fail('unclosed tag'); at++
      continue
    }
    const name = NAME.exec(source.slice(at + 1))?.[0] ?? fail('bad tag')
    if (top && !stack.length) fail('more than one root element')
    const element: XmlElement = { name, attrs: [], children: [] }
    at += 1 + name.length
    for (;;) {
      while (/\s/.test(source[at] ?? '')) at++
      if (source.startsWith('/>', at)) { at += 2; add(element); top ??= element; break }
      if (source[at] === '>') { at++; add(element); top ??= element; stack.push(element); break }
      const attr = NAME.exec(source.slice(at))?.[0] ?? fail(`bad attribute in <${name}>`)
      at += attr.length
      while (/\s/.test(source[at] ?? '')) at++
      if (source[at] !== '=') fail(`attribute ${attr} has no value`)
      at++
      while (/\s/.test(source[at] ?? '')) at++
      const quote = source[at]
      if (quote !== '"' && quote !== "'") fail(`attribute ${attr} is not quoted`)
      const end = source.indexOf(quote, at + 1); if (end < 0) fail(`attribute ${attr} is not closed`)
      if (element.attrs.some(([key]) => key === attr)) fail(`attribute ${attr} repeats in <${name}>`)
      element.attrs.push([attr, decode(source.slice(at + 1, end))])
      at = end + 1
    }
    inKeyOrder(element.attrs)
  }
  if (stack.length) fail(`<${stack[stack.length - 1].name}> is not closed`)
  return top ?? fail('empty')
}

/**
 * What draw.io rewrites on every save without the diagram changing: the file's save stamps and each page's
 * scroll position. Dropped on reading, so a save that only scrolled equals the last one and counts no change.
 */
const VOLATILE = { file: ['modified', 'etag', 'agent'], model: ['dx', 'dy'] }
const keep = (attrs: [string, string][], volatile: string[]) => attrs.filter(([key]) => !volatile.includes(key))

const writeAttrs = (attrs: [string, string][]): string => attrs.map(([key, value]) => ` ${key}="${escapeAttr(value)}"`).join('')
/** Compact, attributes in key order: two cells are the same when their written forms are equal. */
function writeXml(node: XmlNode): string {
  if (typeof node === 'string') return escapeText(node)
  return node.children.length ? `<${node.name}${writeAttrs(node.attrs)}>${node.children.map(writeXml).join('')}</${node.name}>` : `<${node.name}${writeAttrs(node.attrs)}/>`
}
const attr = (element: XmlElement, key: string): string | undefined => element.attrs.find(([name]) => name === key)?.[1]
const sameOrder = (a: string[], b: string[]) => a.length === b.length && a.every((id, index) => id === b[index])
/** The ids `items` shares with `other`, in `items`' order: what a reorder is judged by. */
const sharedOrder = (items: { id: string }[], other: Set<string>) => items.map(item => item.id).filter(id => other.has(id))
const elements = (element: XmlElement): XmlElement[] => element.children.filter((child): child is XmlElement => typeof child !== 'string')

/** A bare `<mxGraphModel>` (what some tools save) becomes a one-page file. */
function fileOf(source: string): XmlElement {
  const root = parseXml(source)
  if (root.name === 'mxGraphModel') return { name: 'mxfile', attrs: [], children: [{ name: 'diagram', attrs: [['id', 'page-1'], ['name', 'Page-1']], children: [root] }] }
  if (root.name !== 'mxfile') throw new DrawioError(`not a draw.io file: the root is <${root.name}>, not <mxfile>`)
  return root
}

/**
 * Reads a `.drawio` file. Throws `DrawioError` when it is not one, when a page is still compressed (run
 * `expandDrawio` first), or when ids are missing or repeat within a page.
 */
export function parseDrawio(source: string): DrawioFile {
  const file = fileOf(source)
  const pages = elements(file).filter(child => child.name === 'diagram')
  if (!pages.length) throw new DrawioError('not a draw.io file: it has no <diagram> page')
  if (pages.length > DRAWIO_LIMITS.pages) throw new DrawioError(`a file holds at most ${DRAWIO_LIMITS.pages} pages`, 'pages')
  const pageIds = new Set<string>()
  let total = 0
  return { attrs: keep(file.attrs, VOLATILE.file), pages: pages.map((page, index) => {
    const id = attr(page, 'id') ?? `page-${index + 1}`
    if (pageIds.has(id)) throw new DrawioError(`page id "${id}" repeats`)
    pageIds.add(id)
    const name = attr(page, 'name') ?? `Page-${index + 1}`
    const model = elements(page).find(child => child.name === 'mxGraphModel')
    if (!model) throw new DrawioError(page.children.some(child => typeof child === 'string') ? `page "${name}" is compressed: expand it first` : `page "${name}" has no <mxGraphModel>`)
    const root = elements(model).find(child => child.name === 'root')
    const cellIds = new Set<string>()
    const cells = (root ? elements(root) : []).map(cell => {
      const cellId = attr(cell, 'id')
      if (!cellId) throw new DrawioError(`page "${name}": a <${cell.name}> has no id`)
      if (cellIds.has(cellId)) throw new DrawioError(`page "${name}": cell id "${cellId}" repeats`)
      cellIds.add(cellId)
      return { id: cellId, xml: writeXml(cell) }
    })
    total += cells.length
    if (total > DRAWIO_LIMITS.cells) throw new DrawioError(`a file holds at most ${DRAWIO_LIMITS.cells} cells`, 'cells')
    return { id, name, attrs: page.attrs.some(([key]) => key === 'id') ? page.attrs : inKeyOrder([['id', id], ...page.attrs]), model: keep(model.attrs, VOLATILE.model), cells }
  }) }
}

export function writeDrawio(file: DrawioFile): string {
  const pages = file.pages.map(page => `<diagram${writeAttrs(page.attrs)}><mxGraphModel${writeAttrs(page.model)}><root>${page.cells.map(cell => cell.xml).join('')}</root></mxGraphModel></diagram>`)
  return `<mxfile${writeAttrs(file.attrs)}>${pages.join('')}</mxfile>`
}

/** The compact form the block stores: the same file however it was indented. */
export const normalizeDrawio = (source: string): string => writeDrawio(parseDrawio(source))

/** Null when `value` is a draw.io file a `drawio` block may hold, else why not. */
export function drawioProblem(value: unknown): string | null {
  if (typeof value !== 'string') return 'must be the text of a .drawio file'
  if (new TextEncoder().encode(value).length > DRAWIO_LIMITS.bytes) return `is larger than ${DRAWIO_LIMITS.bytes / 1024} KB`
  try { parseDrawio(value); return null } catch (error) { return error instanceof DrawioError ? error.message : 'is not a draw.io file' }
}

/**
 * Turns compressed pages (draw.io's older default: deflated, URI-encoded, base64) into plain XML so
 * agents and the merge can read the cells. `inflate` takes the base64 text and returns the inflated
 * string (raw deflate); the caller supplies it because the daemon and the browser decompress differently.
 */
export function expandDrawio(source: string, inflate: (base64: string) => string): string {
  const file = fileOf(source)
  for (const page of elements(file)) {
    if (page.name !== 'diagram' || elements(page).some(child => child.name === 'mxGraphModel')) continue
    const data = page.children.filter((child): child is string => typeof child === 'string').join('').trim()
    if (!data) continue
    let model: XmlElement
    try { model = parseXml(decodeURIComponent(inflate(data))) } catch { throw new DrawioError(`page "${attr(page, 'name') ?? ''}" is compressed and cannot be read`) }
    if (model.name !== 'mxGraphModel') throw new DrawioError(`page "${attr(page, 'name') ?? ''}" does not hold an <mxGraphModel>`)
    page.children = [model]
  }
  return writeXml(file)
}

/** What a cell is to a reader: a shape, a connector (with its ends) or neither (the root, a layer), and its text. */
interface CellInfo { kind: 'shape' | 'connector' | 'other'; text: string; parent?: string; source?: string; target?: string }
const plain = (html: string) => decode(html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '')).trim()
function cellInfo(xml: string): CellInfo {
  const outer = parseXml(xml)
  const inner = outer.name === 'mxCell' ? outer : elements(outer).find(child => child.name === 'mxCell') ?? outer
  const text = plain(attr(outer, 'label') ?? attr(outer, 'value') ?? attr(inner, 'value') ?? '')
  if (attr(inner, 'edge') === '1') return { kind: 'connector', text, source: attr(inner, 'source'), target: attr(inner, 'target') }
  return { kind: attr(inner, 'vertex') === '1' ? 'shape' : 'other', text, parent: attr(inner, 'parent') }
}

/** Readable outline for agents and tests: each page's shapes (with their text) and connectors. */
export interface DrawioOutline { pages: { id: string; name: string; shapes: { id: string; text: string; parent?: string }[]; connectors: { id: string; text: string; source?: string; target?: string }[] }[] }
export function outlineDrawio(source: string): DrawioOutline {
  return { pages: parseDrawio(source).pages.map(page => {
    const shapes: DrawioOutline['pages'][number]['shapes'] = [], connectors: DrawioOutline['pages'][number]['connectors'] = []
    for (const cell of page.cells) {
      const info = cellInfo(cell.xml)
      if (info.kind === 'connector') connectors.push({ id: cell.id, text: info.text, source: info.source, target: info.target })
      else if (info.kind === 'shape') shapes.push({ id: cell.id, text: info.text, ...(info.parent ? { parent: info.parent } : {}) })
    }
    return { id: page.id, name: page.name, shapes, connectors }
  }) }
}

/**
 * What changed between two versions of a file, by page and cell id, for the hand-over message and the
 * editor's counts. A connector is named by its text, else by its ends' text (`A → B`). `changed` counts
 * cells whose text stayed but whose place, size or style moved, plus layer and page-setting changes, a
 * page whose cells were restacked and pages put in another order.
 */
export interface DrawioDiff {
  pagesAdded: string[]; pagesRemoved: string[]; pagesRenamed: Array<{ from: string; to: string }>
  added: string[]; removed: string[]; renamed: Array<{ from: string; to: string }>; changed: number
}
export function diffDrawio(beforeXml: string, afterXml: string): DrawioDiff {
  const before = parseDrawio(beforeXml), after = parseDrawio(afterXml)
  const diff: DrawioDiff = { pagesAdded: [], pagesRemoved: [], pagesRenamed: [], added: [], removed: [], renamed: [], changed: 0 }
  const named = (page: DrawioPage) => {
    const infos = new Map(page.cells.map(cell => [cell.id, cellInfo(cell.xml)]))
    const name = (id: string): string => {
      const info = infos.get(id)
      if (!info) return id
      if (info.text || info.kind !== 'connector') return info.text || id
      return `${info.source ? name(info.source) : '?'} → ${info.target ? name(info.target) : '?'}`
    }
    return { infos, name }
  }
  const old = new Map(before.pages.map(page => [page.id, page]))
  for (const page of after.pages) {
    const was = old.get(page.id)
    if (!was) { diff.pagesAdded.push(page.name); continue }
    old.delete(page.id)
    if (was.name !== page.name) diff.pagesRenamed.push({ from: was.name, to: page.name })
    if (JSON.stringify(was.model) !== JSON.stringify(page.model)) diff.changed++
    const a = named(was), b = named(page)
    const wasCells = new Map(was.cells.map(cell => [cell.id, cell.xml]))
    for (const cell of page.cells) {
      const info = b.infos.get(cell.id)!, xml = wasCells.get(cell.id)
      if (xml === undefined) { if (info.kind === 'other') diff.changed++; else diff.added.push(b.name(cell.id)); continue }
      if (xml === cell.xml) continue
      if (info.kind !== 'other' && a.infos.get(cell.id)!.text !== info.text) diff.renamed.push({ from: a.name(cell.id), to: b.name(cell.id) })
      else diff.changed++
    }
    const now = new Set(page.cells.map(cell => cell.id))
    for (const cell of was.cells) if (!now.has(cell.id)) { if (a.infos.get(cell.id)!.kind === 'other') diff.changed++; else diff.removed.push(a.name(cell.id)) }
    if (!sameOrder(sharedOrder(was.cells, now), sharedOrder(page.cells, new Set(wasCells.keys())))) diff.changed++
  }
  for (const page of old.values()) diff.pagesRemoved.push(page.name)
  if (!sameOrder(sharedOrder(before.pages, new Set(after.pages.map(page => page.id))), sharedOrder(after.pages, new Set(before.pages.map(page => page.id))))) diff.changed++
  return diff
}
export const drawioChangeCount = (diff: DrawioDiff): number =>
  diff.pagesAdded.length + diff.pagesRemoved.length + diff.pagesRenamed.length + diff.added.length + diff.removed.length + diff.renamed.length + diff.changed

/**
 * Three-way merge of whole files, by page and by cell id, so neither side's work is lost: a cell only one
 * side changed takes that change; when both changed the same cell, `local` (the person's open editor)
 * wins and the other version stays in the page history; a cell deleted on one side and changed on the
 * other is kept. Untouched cells keep their XML, so their ids and layout survive. New cells keep their place.
 */
export function mergeDrawio(baseXml: string, localXml: string, freshXml: string): string {
  const base = parseDrawio(baseXml), local = parseDrawio(localXml), fresh = parseDrawio(freshXml)
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
  const pick = <T>(b: T | undefined, l: T | undefined, f: T | undefined): T | undefined => same(l, b) ? f : same(f, b) ? l : l === undefined ? f : l
  const pages = mergeOrdered(base.pages, local.pages, fresh.pages, page => page.id, (b, l, f) => {
    if (!l || !f) return pick(b, l, f)
    const cells = mergeOrdered(b?.cells ?? [], l.cells, f.cells, cell => cell.id, (bc, lc, fc) => pick(bc?.xml, lc?.xml, fc?.xml))
    const side = (key: 'attrs' | 'model') => pick(b?.[key], l[key], f[key]) ?? l[key]
    const attrs = side('attrs')
    return { id: l.id, name: attrs.find(([key]) => key === 'name')?.[1] ?? l.name, attrs, model: side('model'), cells: cells.map(([id, xml]) => ({ id, xml })) }
  })
  return writeDrawio({ attrs: pick(base.attrs, local.attrs, fresh.attrs) ?? local.attrs, pages: pages.map(([, page]) => page) })
}

/**
 * Merges two ordered lists keyed by id (a page's cells are its z-order, a file's pages its tabs). The order
 * follows local when it rearranged what it shares with base, else fresh; what only the other side
 * added goes after its predecessor there, and an item one side deleted but the other kept takes its place there.
 */
function mergeOrdered<T, R>(base: T[], local: T[], fresh: T[], key: (item: T) => string, merge: (b: T | undefined, l: T | undefined, f: T | undefined) => R | undefined): [string, R][] {
  const byKey = (items: T[]) => new Map(items.map(item => [key(item), item]))
  const b = byKey(base), l = byKey(local), f = byKey(fresh)
  const reordered = (side: T[], has: Map<string, T>) => !sameOrder(base.map(key).filter(id => has.has(id)), side.map(key).filter(id => b.has(id)))
  const [lead, follow, followHas] = reordered(local, l) ? [local, fresh, f] : [fresh, local, l]
  const order = lead.map(key)
  let after = -1
  for (const item of follow) {
    const id = key(item)
    const index = order.indexOf(id)
    if (index >= 0) { after = index; continue }
    if (b.has(id)) continue
    order.splice(after + 1, 0, id)
    after++
  }
  for (const item of base) {
    const id = key(item)
    if (order.includes(id) || !followHas.has(id)) continue
    order.splice(Math.min(follow.findIndex(entry => key(entry) === id), order.length), 0, id)
  }
  const merged: [string, R][] = []
  for (const id of order) { const value = merge(b.get(id), l.get(id), f.get(id)); if (value !== undefined) merged.push([id, value]) }
  return merged
}
