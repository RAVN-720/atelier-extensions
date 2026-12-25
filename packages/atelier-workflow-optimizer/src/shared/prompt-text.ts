import type { PromptDraft, PromptSpan } from './contracts/workflow-prompts'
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

const squash = (text: string) => text.replace(/\s+/g, '')
/** The sentences of a text as they read. */
export const sentenceTexts = (text: string): string[] => promptSentences(text).map(({ start, end }) => text.slice(start, end))

/** What a span selects of the given sentences, as its quote is written; null when it does not fit them. */
export function spanQuote(sentences: ReadonlyArray<string | null>, span: Pick<PromptSpan, 'from' | 'to'>): string | null {
  const { from, to } = span
  if (![from.sentence, from.offset, to.sentence, to.offset].every(Number.isInteger)) return null
  if (from.sentence < 0 || to.sentence >= sentences.length || from.sentence > to.sentence || (from.sentence === to.sentence && from.offset >= to.offset)) return null
  const parts: string[] = []
  for (let index = from.sentence; index <= to.sentence; index++) {
    const sentence = sentences[index]
    if (sentence === null) return null
    const start = index === from.sentence ? from.offset : 0, end = index === to.sentence ? to.offset : sentence.length
    if (start < 0 || end > sentence.length || start > end) return null
    parts.push(sentence.slice(start, end))
  }
  return parts.join(' ')
}
export const spanMatches = (sentences: ReadonlyArray<string | null>, span: PromptSpan): boolean => {
  const quote = spanQuote(sentences, span)
  return quote !== null && squash(quote) !== '' && squash(quote) === squash(span.quote)
}

/** The span over whole sentences of the original. */
export function sentenceSpan(text: string, first: number, last = first): PromptSpan | null {
  const sentences = sentenceTexts(text)
  if (first < 0 || last >= sentences.length || first > last) return null
  const span = { from: { sentence: first, offset: 0 }, to: { sentence: last, offset: sentences[last].length } }
  return { ...span, locale: null, quote: spanQuote(sentences, span)! }
}
/** Whether a span covers each of its sentences whole. */
export const wholeSentences = (sentences: ReadonlyArray<string | null>, span: PromptSpan): boolean =>
  span.from.offset === 0 && span.to.offset === (sentences[span.to.sentence]?.length ?? -1)

/** Where an original-language span lies in the text. */
export function spanRange(text: string, span: Pick<PromptSpan, 'from' | 'to'>): TextRange | null {
  const sentences = promptSentences(text), first = sentences[span.from.sentence], last = sentences[span.to.sentence]
  return first && last ? { start: first.start + span.from.offset, end: last.start + span.to.offset } : null
}

const before = (a: PromptSpan['from'], b: PromptSpan['from']) => a.sentence < b.sentence || (a.sentence === b.sentence && a.offset < b.offset)
/** Two decisions meet when their words do; across languages, when they share a sentence. */
export function spansOverlap(a: PromptSpan | null, b: PromptSpan | null): boolean {
  if (!a || !b) return !a && !b
  if (a.locale !== b.locale) return a.from.sentence <= b.to.sentence && b.from.sentence <= a.to.sentence
  return before(a.from, b.to) && before(b.from, a.to)
}


type Alias = ReadonlyArray<string | null> | ((index: number, other: string) => boolean)
type Comparison = { base: string; next: string; a: PromptSentence[]; b: PromptSentence[] }
interface Kernel {
  memory: WebAssembly.Memory
  reserve(words: number): number
  evaluate(mode: number): number
}
const compiled = new WebAssembly.Module(Buffer.from(wasm, 'base64'))
const instantiate = (equal: (i: number, j: number) => boolean) =>
  new WebAssembly.Instance(compiled, { env: { equal } }).exports as unknown as Kernel
let cached: Kernel | undefined

// IDs preserve exact JS equality. Only edit construction needs UTF-16 code
// units and sentence offsets. Custom comparisons may call the planner again,
// so give them a private instance that cannot retain their closure.
function compare(left: readonly string[], right: readonly string[], alias: Alias, diff?: Comparison) {
  const custom = typeof alias === 'function'
  const kernel = custom ? instantiate((i, j) => alias(i, right[j])) : (cached ??= instantiate(() => false))
  const buffer = (n: number) => {
    if (n > 0x1fffffff) throw new RangeError('Comparison exceeds Wasm address space')
    const ptr = kernel.reserve(n)
    return new Uint32Array(kernel.memory.buffer, ptr, n)
  }
  try {
    const extra = diff ? 2 * (left.length + right.length) + diff.base.length + diff.next.length : 0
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
      for (const text of [diff.base, diff.next]) {
        for (let i = 0; i < text.length; i++) words[pos++] = text.charCodeAt(i)
      }
    }
    const n = kernel.evaluate(diff ? 2 : custom ? 1 : 0)
    if (!n) throw new Error('Invalid comparison input')
    return buffer(n).subarray(1)
  } catch (error) {
    if (!custom) cached = undefined
    throw error
  } finally {
    if (!custom && kernel.memory.buffer.byteLength > 4 * 1024 * 1024) cached = undefined
  }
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
  const known = new Set(shown.flatMap(row => row ?? [])), ranges = promptSentences(text), out: PromptSentence[] = []
  for (let at = 0; at < ranges.length; at++) {
    let last = at
    for (let end = at + 1; end < Math.min(ranges.length, at + 8); end++) if (known.has(text.slice(ranges[at].start, ranges[end].end))) last = end
    out.push({ ...ranges[at], end: ranges[last].end })
    at = last
  }
  return out
}

/** What a draft did to each sentence of its base. */
export function draftChanges(pairing: SentencePairing): Pick<PromptDraft, 'changed' | 'added'> {
  return {
    changed: pairing.toNew.flatMap((to, sentence) => to?.same ? [] : [{ sentence, kind: to ? 'changed' as const : 'removed' as const }]),
    added: pairing.added.length
  }
}

/** The whole text in a translation: every sentence in place, untranslated ones in the original. */
export function renderTranslation(text: string, sentences: ReadonlyArray<string | null>): string {
  let out = '', at = 0
  promptSentences(text).forEach((range, index) => {
    out += text.slice(at, range.start) + (sentences[index] ?? text.slice(range.start, range.end))
    at = range.end
  })
  return out + text.slice(at)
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
