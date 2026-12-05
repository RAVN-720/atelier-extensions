import { frontMatter } from '../../../../../shared/prompt-text'

/**
 * A prompt as the lines a person reads and edits: paragraphs, list items,
 * headings, quotes, code, tables. Every character of the source belongs to a
 * block or to the gap before one, so an untouched block is written back as it
 * was. The rules for a line are those of `promptSentences`.
 */
export type BlockKind = 'p' | 'li' | 'quote' | 'heading' | 'code' | 'table' | 'line'
/** Edited as written, marks and all. */
export const isRaw = (kind: BlockKind): boolean => kind === 'code' || kind === 'table' || kind === 'line'

export interface SourceBlock {
  kind: BlockKind
  /** What stands before the block since the one before it: line breaks and blank lines. */
  lead: string
  /** The bullet, number, hashes or quote mark of its first line, with its indentation. */
  prefix: string
  /** What its further lines start with. */
  cont: string
  /** The words, without prefixes; lines are separated by one `\n`. */
  body: string
  /** Where each character of `body` is in the source. */
  map: number[]
  source: string
  start: number
  end: number
}
export interface SourcePrompt { head: string; blocks: SourceBlock[]; tail: string; eol: string }

const BULLET = /^\s*(?:[-*+]|\d+[.)])\s+/
const FENCE = /^\s*(```|~~~)/
const QUOTE = /^\s*(?:>\s*)+/

export function parsePrompt(text: string): SourcePrompt {
  const headEnd = frontMatter(text)?.end ?? 0, blocks: SourceBlock[] = [], eol = /\r\n/.test(text) ? '\r\n' : '\n'
  let at = headEnd, last = headEnd, open: SourceBlock | null = null, fence = false
  const begin = (kind: BlockKind, prefix: string, cont: string, start: number): SourceBlock => {
    const block: SourceBlock = { kind, lead: text.slice(last, start), prefix, cont, body: '', map: [], source: '', start, end: start }
    blocks.push(block)
    return block
  }
  const add = (block: SourceBlock, from: number, to: number) => {
    if (block.end > block.start) { block.body += '\n'; block.map.push(block.end) }
    for (let index = from; index < to; index++) block.map.push(index)
    block.body += text.slice(from, to)
    block.end = to
    last = to
  }
  while (at <= text.length) {
    const newline = text.indexOf('\n', at), lineEnd = newline < 0 ? text.length : newline, raw = text.slice(at, lineEnd), start = at
    at = lineEnd + 1
    const line = raw.trimEnd(), end = start + line.length
    if (fence) { add(open!, start, end); if (FENCE.test(line)) { fence = false; open = null } continue }
    if (FENCE.test(line)) { open = begin('code', '', '', start); add(open, start, end); fence = true; continue }
    if (!line.trim()) { open = null; continue }
    const heading = /^\s*#{1,6}\s+(?=\S)/.exec(line)
    if (heading) { add(begin('heading', heading[0], '', start), start + heading[0].length, end); open = null; continue }
    if (/^\s*(?:#|@\S|<!--)/.test(line)) { add(begin('line', '', '', start), start, end); open = null; continue }
    if (/^\s*\|/.test(line)) { if (open?.kind !== 'table') open = begin('table', '', '', start); add(open, start, end); continue }
    const marker = BULLET.exec(line)
    if (marker) { open = begin('li', marker[0], '', start); add(open, start + marker[0].length, end); continue }
    const indent = /^\s*/.exec(line)![0]
    if (open?.kind === 'li' && indent.length >= 2) { open.cont ||= indent; add(open, start + indent.length, end); continue }
    const quoted = QUOTE.exec(line)
    if (quoted) { if (open?.kind !== 'quote') open = begin('quote', quoted[0], quoted[0], start); add(open, start + quoted[0].length, end); continue }
    if (open?.kind !== 'p') open = begin('p', indent, '', start)
    add(open, start + indent.length, end)
  }
  for (const block of blocks) block.source = text.slice(block.start, block.end)
  return { head: text.slice(0, headEnd), blocks, tail: text.slice(blocks.length ? last : headEnd), eol }
}

/** Where a source offset is in a block's words; the nearest later character when it lies in a prefix. */
export function toBody(block: SourceBlock, offset: number): number {
  let low = 0, high = block.map.length
  while (low < high) { const middle = low + high >> 1; if (block.map[middle] < offset) low = middle + 1; else high = middle }
  return low
}

/** Lines broken only to fit a column read as one; any other break is meant. */
export function softWrapped(body: string): boolean {
  const lines = body.split('\n')
  return lines.length > 1 && lines.slice(0, -1).every(line => line.trim().length >= 60)
}

/** How deep a list item is, and what stands before it. */
export function listMark(prefix: string): { depth: number; number: string | null } {
  const [, indent, sign] = /^(\s*)(\S+)/.exec(prefix) ?? ['', '', '-', '']
  return { depth: Math.min(4, Math.round(indent.replace(/\t/g, '  ').length / 2)), number: /\d/.test(sign) ? sign : null }
}
