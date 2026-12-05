import { parsePrompt, isRaw, softWrapped, type BlockKind, type SourceBlock } from './blocks'

/**
 * The page a person writes on, as data: blocks of words in reading order.
 * Every edit is a function of the document and a place in it, so what is saved
 * never depends on what markup a browser made of the edit.
 */

/** A stretch of words; `s` is the sentence it came from, `m` the place at fault it shows. */
export interface Run { t: string; s: number | null; m: string | null }
export interface EditBlock {
  id: number
  kind: BlockKind
  lead: string
  prefix: string
  cont: string
  runs: readonly Run[]
  /** The source as it was, while nothing in the block changed. */
  source: string | null
  /** The block that stood before it when the document was read. */
  after: number | null
  soft: boolean
}
export interface EditDoc {
  head: string
  tail: string
  eol: string
  first: string
  blocks: readonly EditBlock[]
  nextId: number
  /** What stood before each block when the document was read, also of those that are gone. */
  origin: ReadonlyMap<number, { lead: string; after: number | null }>
}
export interface Place { b: number; o: number }
export interface Edit { doc: EditDoc; caret: Place }

export const bodyOf = (block: EditBlock): string => block.runs.map(run => run.t).join('')
const length = (block: EditBlock) => block.runs.reduce((sum, run) => sum + run.t.length, 0)
const slice = (runs: readonly Run[], from: number, to = Infinity): Run[] => {
  const out: Run[] = []
  let at = 0
  for (const run of runs) {
    const start = Math.max(0, from - at), end = Math.min(run.t.length, to - at)
    if (start < end) out.push(start === 0 && end === run.t.length ? run : { ...run, t: run.t.slice(start, end) })
    at += run.t.length
  }
  return out
}
const join = (...parts: Array<readonly Run[]>): Run[] => parts.flat().reduce<Run[]>((out, run) => {
  const last = out.at(-1)
  if (!run.t) return out
  if (last && last.s === run.s && last.m === run.m) out[out.length - 1] = { ...last, t: last.t + run.t }
  else out.push(run)
  return out
}, [])
const write = (runs: readonly Run[], at: number, text: string): Run[] => {
  const left = slice(runs, 0, at), right = slice(runs, at), near = left.at(-1) ?? right[0]
  return join(left, [{ t: text, s: near?.s ?? null, m: near?.m ?? null }], right)
}

export const emptyBlock = (id: number, kind: BlockKind = 'p', prefix = '', cont = ''): EditBlock => ({ id, kind, lead: kind === 'li' ? '\n' : '\n\n', prefix, cont, runs: [], source: null, after: null, soft: false })

/** A document from the source of a prompt; `runs` says what each block's words are. */
export function openDocument(text: string, runs: (block: SourceBlock) => Run[] | null): EditDoc {
  const { head, blocks, tail, eol } = parsePrompt(text)
  const read = blocks.map((block, index): EditBlock => {
    const own = runs(block)
    return { id: index + 1, kind: block.kind, lead: block.lead, prefix: block.prefix, cont: block.cont, runs: own ?? [{ t: block.body, s: null, m: null }], source: block.source, after: index || null, soft: softWrapped(block.body) }
  })
  return { head, tail, eol, first: blocks[0]?.lead ?? '', blocks: read.length ? read : [emptyBlock(1)], nextId: read.length + 2, origin: new Map(read.map(({ id, lead, after }) => [id, { lead, after }])) }
}

/** The text the document stands for. A block without words is no block. */
export function documentText(doc: EditDoc): string {
  let out = '', last: EditBlock | null = null
  for (const block of doc.blocks) {
    const body = bodyOf(block)
    if (!body.trim()) continue
    if (!last) out += doc.first
    else {
      const lead = leadOf(doc, last, block)
      out += lead.replace(/\r?\n/g, doc.eol)
    }
    out += block.source ?? block.prefix + body.split('\n').join(doc.eol + (block.cont || (block.kind === 'li' ? ' '.repeat(Math.max(2, block.prefix.length)) : '')))
    last = block
  }
  return last ? doc.head + out + doc.tail : doc.head
}
function leadOf(doc: EditDoc, before: EditBlock, block: EditBlock): string {
  const leads = [block.lead]
  let after = block.after
  for (; after !== null && after !== before.id; after = doc.origin.get(after)!.after) leads.push(doc.origin.get(after)!.lead)
  if (after === null) return leadBetween(before, block)
  // What stood between them is gone: what is left keeps the distance that still separates them.
  const breaks = (lead: string) => lead.split('\n').length
  return leads.reduce((best, lead) => (before.kind === 'li' && block.kind === 'li' ? breaks(lead) < breaks(best) : breaks(lead) > breaks(best)) ? lead : best)
}
/** Two blocks that did not stand together before: as close as their kinds allow. */
function leadBetween(before: EditBlock, block: EditBlock): string {
  if (before.kind === 'li' && block.kind === 'li') return '\n'
  const breaks = /\n[^\S\n]*\n/.test(block.lead.replace(/\r/g, ''))
  if (breaks) return block.lead
  if (block.kind === 'li' || block.kind === 'heading' || block.kind === 'code') return before.kind === 'p' && block.kind !== 'li' ? '\n\n' : block.lead.includes('\n') ? block.lead : '\n'
  return '\n\n'
}

const touched = (block: EditBlock, runs: Run[]): EditBlock => ({ ...block, runs, source: null })
const replace = (doc: EditDoc, from: number, to: number, blocks: EditBlock[]): EditDoc => ({ ...doc, blocks: [...doc.blocks.slice(0, from), ...blocks, ...doc.blocks.slice(to)] })
const plain = (block: EditBlock): EditBlock => ({ ...block, kind: 'p', prefix: '', cont: '', source: null, soft: false, lead: '\n\n', after: null })
const compare = (a: Place, b: Place) => a.b - b.b || a.o - b.o
export const ordered = (a: Place, b: Place): [Place, Place] => compare(a, b) <= 0 ? [a, b] : [b, a]
export const endOf = (doc: EditDoc): Place => ({ b: doc.blocks.length - 1, o: length(doc.blocks.at(-1)!) })
export const clampPlace = (doc: EditDoc, place: Place): Place => {
  const b = Math.max(0, Math.min(doc.blocks.length - 1, place.b))
  return { b, o: Math.max(0, Math.min(length(doc.blocks[b]), place.o)) }
}

/** A selection that reaches the start of a block has none of its words: it ends with the block before. Only a lone break is the break. */
function wordsOnly(doc: EditDoc, from: Place, to: Place): [Place, Place] {
  if (to.o || from.b === to.b) return [from, to]
  const end = { b: to.b - 1, o: length(doc.blocks[to.b - 1]) }
  return compare(from, end) < 0 ? [from, end] : [from, to]
}
export function deleteRange(doc: EditDoc, a: Place, z: Place): Edit {
  const [from, to] = wordsOnly(doc, ...ordered(a, z)), first = doc.blocks[from.b], last = doc.blocks[to.b]
  if (!compare(from, to)) return { doc, caret: from }
  const left = slice(first.runs, 0, from.o), right = slice(last.runs, to.o), runs = join(left, right)
  let kept = touched(first, runs)
  const whole = from.o === 0 && to.o === length(last)
  // Code without a word is no code; and what is written over several whole blocks is plain text.
  if ((!runs.length && isRaw(first.kind)) || (whole && from.b !== to.b && !(first.kind === 'li' && last.kind === 'li'))) kept = { ...plain(kept), id: kept.id }
  // Nothing of the first block stays: what is left is the last one, and keeps its kind.
  else if (from.b !== to.b && !left.length && right.length) kept = { ...last, id: first.id, lead: first.lead, after: first.after, runs, source: null }
  return { doc: replace(doc, from.b, to.b + 1, [kept]), caret: from }
}

export function insertText(doc: EditDoc, place: Place, text: string): Edit {
  if (!text) return { doc, caret: place }
  const block = doc.blocks[place.b]
  return { doc: replace(doc, place.b, place.b + 1, [touched(block, write(block.runs, place.o, text))]), caret: { b: place.b, o: place.o + text.length } }
}

const NUMBER = /^(\s*)(\d+)([.)]\s+)$/
/** The items after a new one count on, while they counted before. */
function renumber(doc: EditDoc, from: number): EditDoc {
  const [, indent, number] = NUMBER.exec(doc.blocks[from].prefix) ?? []
  if (!number) return doc
  const blocks = [...doc.blocks]
  for (let index = from + 1, expected = Number(number); index < blocks.length && blocks[index].kind === 'li'; index++) {
    const match = NUMBER.exec(blocks[index].prefix), own = /^\s*/.exec(blocks[index].prefix)![0].length
    if (own > indent.length) continue
    if (!match || own < indent.length || Number(match[2]) !== expected) break
    expected++
    blocks[index] = { ...blocks[index], prefix: `${match[1]}${expected}${match[3]}`, source: null }
  }
  return { ...doc, blocks }
}
const nextPrefix = (prefix: string) => prefix.replace(NUMBER, (_, indent: string, number: string, rest: string) => `${indent}${Number(number) + 1}${rest}`)

export function insertParagraph(doc: EditDoc, place: Place): Edit {
  const block = doc.blocks[place.b], size = length(block), next = { b: place.b + 1, o: 0 }
  const fresh = (kind: BlockKind, runs: Run[], prefix = '', cont = ''): EditBlock => ({ ...emptyBlock(doc.nextId, kind, prefix, cont), runs, soft: kind === block.kind && block.soft })
  const grown = { ...doc, nextId: doc.nextId + 1 }
  if (block.kind === 'code' || block.kind === 'table') {
    const closed = block.kind === 'table' || /\n\s*(```|~~~)\s*$/.test(bodyOf(block))
    if (place.o === size && closed) return { doc: replace(grown, place.b + 1, place.b + 1, [fresh('p', [])]), caret: next }
    return insertText(doc, place, '\n')
  }
  if (!size && (block.kind === 'li' || block.kind === 'quote')) return { doc: replace(doc, place.b, place.b + 1, [plain(block)]), caret: place }
  if (block.kind === 'quote') {
    const body = bodyOf(block), line = body.slice(body.lastIndexOf('\n', place.o - 1) + 1, place.o)
    if (!line && place.o === size) return { doc: replace(grown, place.b, place.b + 1, [touched(block, slice(block.runs, 0, size - 1)), fresh('p', [])]), caret: next }
    return insertText(doc, place, '\n')
  }
  if (!place.o && size) return { doc: renumber(replace(grown, place.b, place.b, [{ ...fresh(block.kind === 'li' ? 'li' : 'p', [], block.kind === 'li' ? block.prefix : ''), lead: block.lead }]), place.b), caret: next }
  const left = touched(block, slice(block.runs, 0, place.o)), right = slice(block.runs, place.o)
  const kept = right.length ? left : block
  const after = block.kind === 'li' ? fresh('li', right, nextPrefix(block.prefix), block.cont) : fresh('p', right)
  return { doc: renumber(replace(grown, place.b, place.b + 1, [kept, after]), place.b + 1), caret: next }
}

/** A break inside the block. A heading and a line of their own have none. */
export const insertLineBreak = (doc: EditDoc, place: Place): Edit =>
  doc.blocks[place.b].kind === 'heading' || doc.blocks[place.b].kind === 'line' ? insertParagraph(doc, place) : insertText(doc, place, '\n')

/** What Backspace does at the start of a block, and Delete at the end of one. */
export function mergeBackward(doc: EditDoc, b: number): Edit {
  const block = doc.blocks[b], before = doc.blocks[b - 1]
  if (!before) return block.kind === 'p' || (block.kind === 'code' && length(block)) ? { doc, caret: { b, o: 0 } } : { doc: replace(doc, b, b + 1, [{ ...plain(block), lead: block.lead }]), caret: { b, o: 0 } }
  const at = { b: b - 1, o: length(before) }
  if (!length(block)) return { doc: replace(doc, b, b + 1, []), caret: at }
  if (!length(before)) return { doc: replace(doc, b - 1, b, []), caret: { b: b - 1, o: 0 } }
  // Code and tables keep their own lines.
  if (isRaw(before.kind) || isRaw(block.kind)) return { doc, caret: at }
  return { doc: replace(doc, b - 1, b + 1, [touched(before, join(before.runs, block.runs))]), caret: at }
}

const previous = (text: string) => { const parts = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)]; return parts.at(-1)?.segment.length ?? 0 }
const following = (text: string) => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text.slice(0, 64))][0]?.segment.length ?? 0
export function deleteBackward(doc: EditDoc, place: Place): Edit {
  if (!place.o) return mergeBackward(doc, place.b)
  return deleteRange(doc, { b: place.b, o: place.o - previous(bodyOf(doc.blocks[place.b]).slice(Math.max(0, place.o - 64), place.o)) }, place)
}
export function deleteForward(doc: EditDoc, place: Place): Edit {
  const body = bodyOf(doc.blocks[place.b])
  if (place.o < body.length) return deleteRange(doc, place, { b: place.b, o: place.o + following(body.slice(place.o)) })
  return place.b + 1 < doc.blocks.length ? { ...mergeBackward(doc, place.b + 1), caret: mergeBackward(doc, place.b + 1).caret } : { doc, caret: place }
}

/** Text from elsewhere, with its lines: paragraphs and list items as they read. */
export function insertLines(doc: EditDoc, place: Place, input: string): Edit {
  const text = input.replace(/\r\n?/g, '\n'), block = doc.blocks[place.b]
  if (!text.includes('\n') || block.kind === 'code' || block.kind === 'table') return insertText(doc, place, text)
  const parsed = parsePrompt(`\n${text}`).blocks.map(item => ({ ...item, prefix: item.prefix }))
  if (!parsed.length) return /\n\s*\n/.test(text) || text.trim() === '' ? insertParagraph(doc, place) : insertText(doc, place, text)
  const left = slice(block.runs, 0, place.o), right = slice(block.runs, place.o)
  const inserted = parsed.map((item, index): EditBlock => ({ ...emptyBlock(doc.nextId + index, item.kind, item.prefix, item.cont), runs: [{ t: item.body, s: null, m: null }], lead: item.kind === 'li' && item.lead.split('\n').length - (index ? 1 : 2) < 2 ? '\n' : '\n\n' }))
  const joins = !/^\s*\n/.test(text) && (parsed[0].kind === 'p' || !left.length && block.kind === parsed[0].kind)
  const blocks: EditBlock[] = []
  if (joins) blocks.push(touched(block, join(left, inserted.shift()!.runs)))
  else if (left.length) blocks.push(right.length || block.source === null ? touched(block, left) : block)
  blocks.push(...inserted)
  const tail = blocks.at(-1)!, end = length(tail)
  let caret = { b: place.b + blocks.length - 1, o: end }
  const open = /\n\s*$/.test(text) || isRaw(tail.kind)
  if (right.length && !open) blocks[blocks.length - 1] = touched(tail, join(tail.runs, right))
  else if (right.length || (open && tail.kind === 'li')) {
    const kind = tail.kind === 'li' ? 'li' : block.kind === 'heading' || isRaw(block.kind) ? 'p' : block.kind
    blocks.push({ ...emptyBlock(doc.nextId + inserted.length + 1, right.length && block.kind !== 'li' && kind === 'li' ? 'p' : kind, kind === 'li' && !(right.length && block.kind !== 'li') ? nextPrefix(tail.kind === 'li' ? tail.prefix : block.prefix) : ''), runs: right })
    caret = { b: caret.b + 1, o: 0 }
  }
  return { doc: { ...replace(doc, place.b, place.b + 1, blocks), nextId: doc.nextId + inserted.length + 3 }, caret }
}

/** What a selection reads as, with its marks: what Copy takes. */
export function rangeText(doc: EditDoc, a: Place, z: Place): string {
  const [from, to] = ordered(a, z)
  if (from.b === to.b) return bodyOf(doc.blocks[from.b]).slice(from.o, to.o)
  return doc.blocks.slice(from.b, to.b + 1).map((block, index, all) => {
    const body = bodyOf(block), start = index ? 0 : from.o, end = index === all.length - 1 ? to.o : body.length
    const lead = index ? leadOf(doc, all[index - 1], block) : ''
    return lead.replace(/\r/g, '') + (start ? '' : block.prefix) + body.slice(start, end).split('\n').join(`\n${block.cont}`)
  }).join('')
}

/** The document as plain lines, for what compares texts. */
export const plainLines = (doc: EditDoc): string => doc.blocks.map(bodyOf).join('\n')
