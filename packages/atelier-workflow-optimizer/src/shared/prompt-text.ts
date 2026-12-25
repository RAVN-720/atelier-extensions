import type { PromptSpan } from '../../view/shared/contracts/workflow-prompts'
import { wasm } from './prompt-wasm.json'

export interface TextRange { start: number; end: number }
export type SentenceForm = 'bullet' | 'prose' | 'row' | 'quote'
export interface PromptSentence extends TextRange { form: SentenceForm; /** The line's bullet marker, with its indentation, sits before `start`. */ lineStart: number }
/** Ordered, non-overlapping replacements against one base text. */
export interface TextEdit extends TextRange { text: string }

export interface PromptLine extends TextRange { kind: 'heading' | 'header'; lineStart: number; lineEnd: number }
export interface HiddenRegion extends TextRange { kind: 'frontmatter' | 'code' | 'comment' }
// Server-side Rust editor. The sandboxed view keeps its CSP-safe reader.
export const { frontMatter, promptLines, hiddenLines, hiddenRegions, promptSentences, sentenceAt,
  removalRange, orderEdits, applyEdits, appendSentence, appendSentences, rebaseRange, withoutFinalPunctuation,
  skillSummary, promptLocale } = require('../../dist/shared/prompt-reader.js').editor as {
  frontMatter(text: string): { end: number; body: string } | null
  promptLines(text: string): PromptLine[]
  hiddenLines(text: string): string[]
  hiddenRegions(text: string): HiddenRegion[]
  promptSentences(text: string): PromptSentence[]
  sentenceAt(sentences: readonly PromptSentence[], range: TextRange): PromptSentence | null
  removalRange(text: string, row: PromptSentence): TextRange
  orderEdits<T extends TextEdit>(text: string, edits: readonly T[]): T[]
  applyEdits(text: string, edits: readonly TextEdit[]): string
  appendSentence(text: string, sentence: string): string
  appendSentences(text: string, sentences: readonly string[]): string
  rebaseRange(before: string, after: string, range: TextRange): TextRange | null
  withoutFinalPunctuation(text: string, row: TextRange): TextRange
  skillSummary(text: string): string
  promptLocale(text: string): string | null
}

/** The sentences of a text as they read. */
export const sentenceTexts = (text: string): string[] => promptSentences(text).map(({ start, end }) => text.slice(start, end))

/** The span over whole sentences of the original. */
export function sentenceSpan(text: string, first: number, last = first): PromptSpan | null {
  const sentences = sentenceTexts(text)
  if (first < 0 || last >= sentences.length || first > last) return null
  const span = { from: { sentence: first, offset: 0 }, to: { sentence: last, offset: sentences[last].length } }
  return { ...span, locale: null, quote: sentences.slice(first, last + 1).join(" ") }
}
/** Two decisions meet when their words do; across languages, when they share a sentence. */
export function spansOverlap(a: PromptSpan | null, b: PromptSpan | null): boolean {
  if (!a || !b) return !a && !b
  const policy = cached ??= instantiate(() => false)
  return !!policy.overlap(a.locale === b.locale, a.from.sentence, a.from.offset, a.to.sentence, a.to.offset,
    b.from.sentence, b.from.offset, b.to.sentence, b.to.offset)
}


type Alias = ReadonlyArray<string | null> | ((index: number, other: string) => boolean)
type Comparison = { base: string; next: string; a: PromptSentence[]; b: PromptSentence[] }
interface Kernel {
  memory: WebAssembly.Memory
  overlap(same: boolean, a: number, x: number, b: number, y: number,
    c: number, u: number, d: number, v: number): number
  exposure_input(length: number): number
  exposure(op: number): number
  reserve(words: number): number
  evaluate(mode: number): number
  start(exact: boolean): void
  feed(last: boolean): number
}
const compiled = new WebAssembly.Module(Buffer.from(wasm, 'base64'))
function instantiate(equal: (i: number, j: number) => boolean, texts?: Comparison, unit = (_row: number, _index: number) => 0) {
  // Only diff guests capture source strings. Read bounded UTF-16 windows
  // synchronously and let the private guest go as soon as the edits return.
  function copy_pair(a: number, b: number, length: number, offset: number) {
    if (!texts || a + length > texts.base.length || b + length > texts.next.length) throw new Error('Invalid comparison range')
    const data = new Uint16Array(guest.memory.buffer, offset, length * 2)
    for (let i = 0; i < length; i++) {
      data[i] = texts.base.charCodeAt(a + i)
      data[length + i] = texts.next.charCodeAt(b + i)
    }
  }
  const guest = new WebAssembly.Instance(compiled, { env: { equal, copy_pair, unit } }).exports as unknown as Kernel
  return guest
}

// Draft indexes are private to the call.
export function layoutKernel() {
  const guest = instantiate(() => false) as Kernel & {
    heading(edited: boolean, header: boolean, word: number): void
    promoted(word: number): void
    headings(): void
    line_home(index: number): number
    hidden(edited: boolean, id: number): void
    hidden_delta(): number
    position(edited: boolean, start: number, kind: number, home: number): void
    same_homes(): boolean
  }
  const ids = new Map<string, number>()
  const intern = (word: string) => {
    if (!ids.has(word)) ids.set(word, ids.size)
    return ids.get(word)!
  }
  return { guest, ids, intern }
}

function makeReading() {
  const frame = { words: [] as PromptSentence[], final: '', expected: '' }
  const guest = instantiate(i => {
    const { start, end } = frame.words[i]
    return end - start === frame.expected.length && frame.final.startsWith(frame.expected, start)
  }, undefined, (row, index) => {
    if (row === -1) return index === -1 ? frame.expected.length : frame.expected.charCodeAt(index)
    const { start, end } = frame.words[row]
    return index === -1 ? end - start : frame.final.charCodeAt(start + index)
  }) as Kernel & {
    begin_reading(count: number): void
    expected(): void
    first_match(): number
    last_match(): number
    missing(): number
  }
  return { frame, guest }
}

let idleReading: ReturnType<typeof makeReading> | undefined
export function readPositions(final: string, count: number, read: (index: number) => string[], standing?: Array<[number, number] | null>) {
  const reader = idleReading ?? makeReading(), { frame, guest } = reader
  idleReading = undefined
  try {
    frame.final = final
    frame.words = promptSentences(final)
    guest.begin_reading(frame.words.length)
    for (let i = 0; i < count; i++) {
      for (const text of read(i)) { frame.expected = text; guest.expected() }
      if (standing) {
        const first = guest.first_match()
        standing.push(first ? [first - 1, guest.last_match() - 1] : null)
      }
    }
    const missing = guest.missing()
    if (guest.memory.buffer.byteLength <= 256 * 1024) {
      guest.begin_reading(0)
      idleReading = reader
    }
    return missing
  } finally {
    frame.words = []
    frame.final = frame.expected = ''
  }
}

// Preserve host Unicode folding and Script=Han classification. Rust keeps only
// plausible matches while checking the draft against existing visible text.
export function exposesHiddenText(hidden: readonly string[], next: readonly string[],
  lines: readonly ({ edited: string } | null)[], known: ReadonlySet<string | null>, heads: ReadonlySet<string>): boolean {
  const normalize = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, ' ').trim()
  if (!next.some(value => !known.has(value)) &&
      !lines.some(line => line && !known.has(line.edited) && !heads.has(line.edited))) return false
  let guest: Kernel | undefined
  let pending = false
  function feed(op: number, text: string) {
    const kernel = guest ??= instantiate(() => false)
    const length = Buffer.byteLength(text)
    const ptr = kernel.exposure_input(length)
    Buffer.from(kernel.memory.buffer, ptr, length).write(text)
    pending = !!kernel.exposure(op)
  }
  for (const row of hidden) {
    const words = normalize(row)
    if (words) feed(/[\p{Script=Han}]/u.test(words) ? 1 : 0, words)
  }
  if (!guest) return false
  function inspect(text: string) {
    for (const row of text.split('\n')) feed(2, normalize(row))
  }
  for (const value of next) if (!known.has(value)) inspect(value)
  for (const line of lines) if (line && !heads.has(line.edited) && !known.has(line.edited)) inspect(line.edited)
  for (const visible of [known, heads]) for (const value of visible) {
    if (!pending) return false
    if (value !== null) feed(3, normalize(value))
  }
  return pending
}

let cached: Kernel | undefined

// IDs preserve exact JS equality. Only edit construction needs UTF-16 code
// units and sentence offsets. Custom comparisons may call the planner again,
// so give them a private instance that cannot retain their closure.
function compare(left: readonly string[], right: readonly string[], alias: Alias, diff?: Comparison, moves = false) {
  const custom = typeof alias === 'function'
  const kernel = custom ? instantiate((i, j) => alias(i, right[j]))
    : diff ? instantiate(() => false, diff) : (cached ??= instantiate(() => false))
  const buffer = (n: number) => {
    if (n > 0x1fffffff) throw new RangeError('Comparison exceeds Wasm address space')
    const ptr = kernel.reserve(n)
    return new Uint32Array(kernel.memory.buffer, ptr, n)
  }
  try {
    const extra = diff ? 2 * (left.length + right.length) + 1 : 0
    const words = buffer(3 + 2 * left.length + right.length + extra)
    words.set([left.length, right.length, diff?.base.length ?? 0])
    let pos = 3
    if (!custom) {
      const ids = new Map<string, number>()
      const intern = (value?: string | null) => {
        if (value == null) return 0
        if (!ids.has(value)) ids.set(value, ids.size + 1)
        return ids.get(value)!
      }
      for (let i = 0; i < left.length; i++) {
        words[pos++] = intern(left[i])
        words[pos++] = intern(alias[i])
      }
      for (const value of right) words[pos++] = intern(value)
    }
    if (diff) {
      for (const rows of [diff.a, diff.b]) for (const row of rows) {
        words[pos++] = row.start
        words[pos++] = row.end
      }
      words[pos] = diff.next.length
    }
    const n = kernel.evaluate(moves ? 5 : diff ? 2 : custom ? 1 : 0)
    if (!n) throw new Error('Invalid comparison input')
    return buffer(n).subarray(1)
  } catch (error) {
    if (cached === kernel) cached = undefined
    throw error
  } finally {
    if (cached === kernel && kernel.memory.buffer.byteLength > 4 * 1024 * 1024) cached = undefined
  }
}

export function draftCells(base: readonly string[], next: readonly string[], shown: ReadonlyArray<string | null> | null) {
  const codes = compare(base, next, shown ?? [], undefined, true)
  return next.map((edited, i) => {
    const code = codes[i]
    return { base: code ? (code & 0x7fffffff) - 1 : null, state: code >>> 31 ? 'same' as const : shown === null ? 'draft' as const : 'pending' as const, edited }
  })
}

export interface SentencePairing {
  /** For each sentence of the base: the sentence of the new text that stands for it, or null when it is gone. */
  toNew: Array<{ index: number; same: boolean } | null>
  /** Sentences of the new text that stand for none of the base. */
  added: number[]
}
/** Which sentence became which: equal ones by order, the rest in the gaps between them, one to one. */
export function pairSentences(base: readonly string[], next: readonly string[], alias: Alias = []): SentencePairing {
  const out = compare(base, next, alias)
  const toNew: SentencePairing['toNew'] = []
  for (let i = 0; i < base.length; i++) {
    const code = out[i]
    toNew.push(code ? { index: (code & 0x7fffffff) - 1, same: !!(code >>> 31) } : null)
  }
  return { toNew, added: Array.from(out.subarray(base.length)) }
}

/**
 * The sentences of an edited text, cut where the prompt cuts them: a translation that itself reads as
 * several sentences stays one while the person left it as it was.
 */
export function draftSentences(text: string, shown: ReadonlyArray<string | null>): PromptSentence[] {
  const ranges = promptSentences(text)
  if (ranges.length < 2 || !shown.length) return ranges
  const size = shown.reduce<number>((n, row) => n + (row ? row.length + 1 : 0), 2 + ranges.length * 2 + text.length)
  if (size > 0x1fffffff) throw new RangeError('Draft exceeds Wasm address space')
  const engine = instantiate(() => false)
  const start = engine.reserve(size)
  const data = new Uint32Array(engine.memory.buffer, start, size)
  let i = 0
  data[i++] = ranges.length
  data[i++] = text.length
  for (const range of ranges) { data[i++] = range.start; data[i++] = range.end }
  for (let j = 0; j < text.length; j++) data[i++] = text.charCodeAt(j)
  for (const row of shown) if (row) {
    data[i++] = row.length
    for (let j = 0; j < row.length; j++) data[i++] = row.charCodeAt(j)
  }
  const length = engine.evaluate(4)
  if (!length) throw new Error('Invalid draft')
  const ptr = engine.reserve(length)
  let first = 0
  return Array.from(new Uint32Array(engine.memory.buffer, ptr, length), last => {
    const row = { ...ranges[first], end: ranges[last].end }
    first = last + 1
    return row
  })
}

/** Preserve host Unicode casing. The Rust scanner carries partial matches across chunks. */
export function matches(text: string, words: string, mode: 'exact' | 'fold' | 'plain') {
  if (mode === 'fold') {
    // Final sigma depends on context. FEFF is ignored by Unicode casing
    // but converts to a word boundary under ECMAScript whitespace folding.
    const lower = (s: string) => (s.includes('Σ') ? s.replace(/\s+/g, ' ').trim() : s).toLowerCase()
    words = lower(words)
    if (!/[\p{L}\p{N}]/u.test(words)) return 1
    text = lower(text)
  }
  const engine = cached ?? instantiate(() => false)
  cached = undefined
  const write = (value: string, from: number, size: number) => {
    const ptr = engine.reserve(size)
    const data = new Uint32Array(engine.memory.buffer, ptr, size)
    for (let i = 0; i < size; i++) data[i] = value.charCodeAt(from + i)
  }
  write(words, 0, words.length)
  engine.start(mode === 'exact')
  let at = 0, result = 0
  do {
    const size = Math.min(text.length - at, 8192)
    write(text, at, size)
    at += size
    result = engine.feed(at === text.length)
  } while (at < text.length)
  if (engine.memory.buffer.byteLength <= 4 * 1024 * 1024) cached = engine
  return result
}

/**
 * The smallest ordered edits that turn one text into the other, cut at sentences:
 * everything between two kept sentences that differs is one edit.
 */
export function diffText(base: string, next: string): TextEdit[] {
  const a = promptSentences(base), b = promptSentences(next)
  const out = compare(a.map(s => base.slice(s.start, s.end)), b.map(s => next.slice(s.start, s.end)), [], { base, next, a, b })
  const edits: TextEdit[] = []
  for (let i = 0; i < out.length; i += 4) {
    edits.push({ start: out[i], end: out[i + 1], text: next.slice(out[i + 2], out[i + 3]) })
  }
  return edits
}

/** Keep decision text on the host. Rust returns the ordered membership of
 * each group as indices into the original list, never a copy of the prose. */
export function instructionGroups<T>(rows: readonly { decision: T; sentences: number[] }[]) {
  const groups: Array<{ asked: T[]; sentences: Set<number> }> = []
  if (!rows.length) return groups
  const n = rows.reduce((total, row) => total + 1 + row.sentences.length, 0)
  if (n > 0x1fffffff) throw new RangeError('Instruction list exceeds Wasm address space')
  const engine = instantiate(() => false)
  const start = engine.reserve(n)
  const input = new Uint32Array(engine.memory.buffer, start, n)
  let offset = 0
  for (const row of rows) {
    input[offset++] = row.sentences.length
    input.set(row.sentences, offset)
    offset += row.sentences.length
  }
  const size = engine.evaluate(3)
  if (!size) throw new Error('Invalid instruction groups')
  const result = engine.reserve(size)
  const output = new Uint32Array(engine.memory.buffer, result, size)
  let i = 0
  while (i < output.length) {
    const count = output[i++], asked: T[] = [], sentences = new Set<number>()
    for (let j = 0; j < count; j++) {
      const row = rows[output[i++]]
      asked.push(row.decision)
      for (const sentence of row.sentences) sentences.add(sentence)
    }
    groups.push({ asked, sentences })
  }
  return groups
}
