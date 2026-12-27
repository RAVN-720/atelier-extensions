import type { PromptDraft, PromptSpan } from '../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import { promptSentences, type PromptSentence } from './prompt-text'

/**
 * Spans a person selects, and the sentences a free edit changed. Pure: the
 * daemon and the preview place decisions and drafts with the same rules.
 */

const squash = (text: string) => text.replace(/\s+/g, '')
/** The sentences of a text as they read. */
const sentenceTexts = (text: string): string[] => promptSentences(text).map(({ start, end }) => text.slice(start, end))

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

const before = (a: PromptSpan['from'], b: PromptSpan['from']) => a.sentence < b.sentence || (a.sentence === b.sentence && a.offset < b.offset)
/** Two decisions meet when their words do; across languages, when they share a sentence. */
export function spansOverlap(a: PromptSpan | null, b: PromptSpan | null): boolean {
  if (!a || !b) return !a && !b
  if (a.locale !== b.locale) return a.from.sentence <= b.to.sentence && b.from.sentence <= a.to.sentence
  return before(a.from, b.to) && before(b.from, a.to)
}

/** Cells of the comparison table at most; beyond it only the equal ends are paired. */
const MAX_CELLS = 1_100_000
/** Pairs of equal sentences, in order on both sides; a sentence of `a` may also read as its alias. */
type Alias = ReadonlyArray<string | null> | ((index: number, other: string) => boolean)
function matches(a: readonly string[], b: readonly string[], alias: Alias, emit: (a: number, b: number) => void) {
  const custom = typeof alias === 'function'
  let equal = custom ? (i: number, j: number) => alias(i, b[j]) : (i: number, j: number) => a[i] === b[j] || alias[i] === b[j]
  let head = 0, tail = 0
  while (head < a.length && head < b.length && equal(head, head)) { emit(head, head); head++ }
  while (tail < a.length - head && tail < b.length - head && equal(a.length - 1 - tail, b.length - 1 - tail)) tail++
  const rows = a.length - head - tail, columns = b.length - head - tail
  if (rows && columns && rows * columns <= MAX_CELLS) {
    // Intern the shorter middle only. Avoid rescanning long common prefixes
    // inside the comparison loop and skip disjoint edits altogether.
    let overlap = custom
    if (!custom) {
      const ids = new Map<string, number>()
      const intern = (value: string | null | undefined, insert: boolean) => {
        if (value == null) return 0
        const id = ids.get(value)
        if (id !== undefined) { if (!insert) overlap = true; return id }
        if (!insert) return -1
        ids.set(value, ids.size + 1)
        return ids.size
      }
      // At most two IDs per row of the shorter side, bounded by 2 * sqrt(MAX_CELLS).
      const left = new Int16Array(rows), other = new Int16Array(rows), right = new Int16Array(columns)
      const leftFirst = rows <= columns
      const indexRight = () => { for (let j = 0; j < columns; j++) right[j] = intern(b[head + j], !leftFirst) }
      if (!leftFirst) indexRight()
      for (let i = 0; i < rows; i++) {
        left[i] = intern(a[head + i], leftFirst)
        other[i] = intern(alias[head + i], leftFirst)
      }
      if (leftFirst) indexRight()
      equal = (i, j) => left[i - head] === right[j - head] || other[i - head] === right[j - head]
    }
    if (overlap) trace(rows, columns, head, custom, equal, emit)
  }
  for (let k = tail; k > 0; k--) emit(a.length - k, b.length - k)
}

function trace(rows: number, columns: number, head: number, custom: boolean, equal: (i: number, j: number) => boolean, emit: (a: number, b: number) => void) {
  // Match rust/prompt.rs using one score row and a direction bit per cell.
  // Preserve callback order, including reconstruction on tied scores.
  const down = new Uint8Array(Math.ceil(rows * columns / 8))
  const transpose = !custom && columns > rows
  const height = transpose ? columns : rows, width = transpose ? rows : columns
  const scores = new Uint16Array(width + 1)
  for (let y = height - 1; y >= 0; y--) {
    let diagonal = 0
    for (let x = width - 1; x >= 0; x--) {
      const i = transpose ? x : y, j = transpose ? y : x, prior = scores[x]
      if (equal(head + i, head + j)) scores[x] = diagonal + 1
      else {
        const left = transpose ? scores[x + 1] : prior, right = transpose ? prior : scores[x + 1]
        const bit = i * columns + j
        if (left >= right) down[bit >>> 3] |= 1 << (bit & 7)
        scores[x] = Math.max(left, right)
      }
      diagonal = prior
    }
  }
  for (let i = 0, j = 0; i < rows && j < columns;) {
    const bit = i * columns + j
    if (equal(head + i, head + j)) { emit(head + i, head + j); i++; j++ }
    else if (down[bit >>> 3] & (1 << (bit & 7))) i++
    else j++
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
  const toNew: SentencePairing['toNew'] = base.map(() => null), added: number[] = []
  let i = 0, j = 0
  const visit = (a: number, b: number) => {
    // A removed sentence next to an unrelated new one still reads as changed: the person put one where the other was.
    for (; i < a && j < b; i++, j++) toNew[i] = { index: j, same: false }
    for (; j < b; j++) added.push(j)
    if (a < base.length) toNew[a] = { index: b, same: true }
    i = a + 1
    j = b + 1
  }
  matches(base, next, alias, visit)
  visit(base.length, next.length)
  return { toNew, added }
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
