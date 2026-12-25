import type { PromptDraft, PromptSpan } from '../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import { promptSentences, type PromptSentence, type TextEdit, type TextRange } from './prompt-text'

/**
 * Spans a person selects, and the sentences a free edit changed. Pure: the
 * daemon and the preview place decisions and drafts with the same rules.
 */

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

/** Cells of the comparison table at most; beyond it only the equal ends are paired. */
const MAX_CELLS = 1_100_000
/** Pairs of equal sentences, in order on both sides; a sentence of `a` may also read as its alias. */
type Alias = ReadonlyArray<string | null> | ((index: number, other: string) => boolean)
function matches(a: readonly string[], b: readonly string[], alias: Alias = []): Array<[number, number]> {
  // Numbers, so a long table compares no text.
  const ids = new Map<string, number>(), id = (text: string | null | undefined) => { if (text == null) return -1; if (!ids.has(text)) ids.set(text, ids.size); return ids.get(text)! }
  const left = Int32Array.from(a, id), other = Int32Array.from(a, (_, index) => typeof alias === 'function' ? -1 : id(alias[index])), right = Int32Array.from(b, id)
  const equal = typeof alias === 'function' ? (i: number, j: number) => alias(i, b[j]) : (i: number, j: number) => left[i] === right[j] || other[i] === right[j]
  let head = 0, tail = 0
  while (head < a.length && head < b.length && equal(head, head)) head++
  while (tail < a.length - head && tail < b.length - head && equal(a.length - 1 - tail, b.length - 1 - tail)) tail++
  const out: Array<[number, number]> = Array.from({ length: head }, (_, i) => [i, i])
  const rows = a.length - head - tail, columns = b.length - head - tail, there = new Set(right.subarray(head, head + columns))
  if (rows && columns && rows * columns <= MAX_CELLS && (typeof alias === 'function' || a.some((_, i) => i >= head && i < head + rows && (there.has(left[i]) || there.has(other[i]))))) {
    const table = Array.from({ length: rows + 1 }, () => new Uint16Array(columns + 1))
    for (let i = rows - 1; i >= 0; i--) {
      const row = table[i], below = table[i + 1]
      for (let j = columns - 1; j >= 0; j--) row[j] = equal(head + i, head + j) ? below[j + 1] + 1 : Math.max(below[j], row[j + 1])
    }
    for (let i = 0, j = 0; i < rows && j < columns;) {
      if (equal(head + i, head + j)) { out.push([head + i, head + j]); i++; j++ }
      else if (table[i + 1][j] >= table[i][j + 1]) i++
      else j++
    }
  }
  for (let k = tail; k > 0; k--) out.push([a.length - k, b.length - k])
  return out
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
  for (const [a, b] of [...matches(base, next, alias), [base.length, next.length] as [number, number]]) {
    // A removed sentence next to an unrelated new one still reads as changed: the person put one where the other was.
    for (; i < a && j < b; i++, j++) toNew[i] = { index: j, same: false }
    for (; j < b; j++) added.push(j)
    i = a
    if (a < base.length) toNew[a] = { index: b, same: true }
    i = a + 1
    j = b + 1
  }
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

/**
 * The smallest ordered edits that turn one text into the other, cut at sentences:
 * everything between two kept sentences that differs is one edit.
 */
export function diffText(base: string, next: string): TextEdit[] {
  const a = promptSentences(base), b = promptSentences(next)
  const pairs = matches(a.map(s => base.slice(s.start, s.end)), b.map(s => next.slice(s.start, s.end)))
  const edits: TextEdit[] = []
  let from = 0, to = 0
  const hunk = (end: number, newEnd: number) => {
    let start = from, newStart = to, stop = end, newStop = newEnd
    while (start < stop && newStart < newStop && base[start] === next[newStart]) { start++; newStart++ }
    while (stop > start && newStop > newStart && base[stop - 1] === next[newStop - 1]) { stop--; newStop-- }
    if (stop > start || newStop > newStart) {
      // Cut at sentences, so the edit of a sentence is that sentence.
      const first = a.find(s => s.start < start && start <= s.end && s.start >= from), last = a.find(s => s.start <= stop && stop < s.end && s.end <= end)
      if (first) { newStart -= start - first.start; start = first.start }
      if (last && last.start < stop) { newStop += last.end - stop; stop = last.end }
      edits.push({ start, end: stop, text: next.slice(newStart, newStop) })
    }
  }
  for (const [i, j] of pairs) {
    hunk(a[i].start, b[j].start)
    from = a[i].end
    to = b[j].end
  }
  hunk(base.length, next.length)
  return edits
}
