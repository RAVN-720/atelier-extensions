import alignment from '../../../../../alignment.json'
import type { PromptIssue, PromptSpan, PromptView } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import { spanMatches } from '../../../../../shared/prompt-spans'
import { issuesOf, original, sentenceText } from './document'

/**
 * Where the sentences of a text are after someone wrote in it. A sentence is
 * followed by what stands around it, never by its words alone: of two that read
 * the same, the right one is known or it is said that it is not.
 */
export type Spot = number | 'gone' | 'unsure'

/** Beyond this many pairs only what differs is compared. */
const { cells: CELLS, four, one } = alignment
/**
 * Which sentence of the longest common reading each one is. There may be several
 * such readings: a sentence that is not the same one in all of them is unsure.
 */
function common(a: readonly string[], b: readonly string[]): Spot[] {
  const ids = new Map<string, number>(), id = (text: string) => { if (!ids.has(text)) ids.set(text, ids.size); return ids.get(text)! }
  let head = 0, tail = 0
  if (a.length * b.length > CELLS) {
    while (head < a.length && head < b.length && a[head] === b[head]) head++
    while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  }
  const n = a.length - head - tail, m = b.length - head - tail
  const out: Spot[] = a.map((_, index) => index < head ? index : index >= a.length - tail ? index - a.length + b.length : 'unsure')
  if (!n || n * m > CELLS) return out
  if (!m) return out.fill('gone', head, head + n)
  const left = new Int32Array(n), right = new Int32Array(m)
  for (let i = 0; i < n; i++) left[i] = id(a[head + i])
  for (let j = 0; j < m; j++) right[j] = id(b[head + j])

  // Each row keeps its horizontal differences (one bit per cell) and the
  // rise at the right edge. Rust resolves four cells from adjacent edges.
  const stride = Math.ceil(m / 8), rows = new Uint8Array((n + 1) * stride)
  const rises = new Uint8Array(n)
  let most = 0
  for (let i = 0; i < n; i++) {
    const row = i * stride, value = left[i]
    let carry = 0
    for (let j = 0; j < m; j += 4) {
      const byte = row + (j >> 3), shift = j & 4
      const top = (rows[byte] >> shift) & 15
      // Missing cells in the final four cannot match a numeric id.
      const matches = Number(value === right[j]) | (Number(value === right[j + 1]) << 1) |
        (Number(value === right[j + 2]) << 2) | (Number(value === right[j + 3]) << 3)
      const edges = four[top | (carry << 4) | (matches << 5)]
      rows[byte + stride] |= (edges & 15) << shift
      carry = edges >> 4
    }
    rises[i] = carry
    most += carry
  }

  // Walk backwards through the packed prefixes and a single suffix row.
  // A skip or a second optimal placement makes the sentence ambiguous.
  const below = new Uint8Array(m)
  let last = most
  for (let i = n - 1; i >= 0; i--) {
    last -= rises[i]
    let prefix = last, suffix = 0, carry = 0, at = -1, unsure = prefix === most
    for (let j = m - 1; j >= 0; j--) {
      prefix -= (rows[i * stride + (j >> 3)] >> (j & 7)) & 1
      const same = left[i] === right[j]
      if (same && prefix + 1 + suffix === most) { unsure ||= at >= 0; at = j }
      const edges = one[below[j] | (carry << 1) | (Number(same) << 2)]
      suffix += below[j]
      unsure ||= prefix + suffix === most
      below[j] = edges & 1
      carry = edges >> 1
    }
    if (!unsure && at >= 0) out[head + i] = head + at
  }
  // In no reading, and every copy there is another one for certain: it is gone.
  const taken = new Set(out.filter(spot => typeof spot === 'number'))
  const available = new Set<string>()
  for (let i = head; i < b.length - tail; i++) if (!taken.has(i)) available.add(b[i])
  for (let i = head; i < a.length - tail; i++) if (out[i] === 'unsure' && !available.has(a[i])) out[i] = 'gone'
  return out
}

const known = new WeakMap<readonly string[], WeakMap<readonly string[], Spot[]>>()
export function align(before: readonly string[], after: readonly string[]): Spot[] {
  if (before === after) return before.map((_, index) => index)
  const own = known.get(before) ?? new WeakMap<readonly string[], Spot[]>()
  known.set(before, own)
  const cached = own.get(after)
  if (cached) return cached
  const positions = (texts: readonly string[]) => {
    const result = new Map<string, number>()
    for (let i = 0; i < texts.length; i++) result.set(texts[i], result.has(texts[i]) ? -1 : i)
    return result
  }
  const was = positions(before), is = positions(after)
  let paired: Spot[] | undefined
  const spots = before.map((text, index): Spot => {
    const to = is.get(text)
    if (to === undefined) return 'gone'
    if (was.get(text)! >= 0 && to >= 0) return to
    paired ??= common(before, after)
    return paired[index]
  })
  own.set(after, spots)
  return spots
}

const inOriginal = new WeakMap<PromptView, string[]>(), byText = new Map<string, string[]>()
/** The sentences of a view as the original has them; the same list for the same text. */
export function sentencesOf(view: PromptView): string[] {
  const seen = inOriginal.get(view)
  if (seen) return seen
  const key = `${view.sentences.length}:${view.text}`, texts = byText.get(key) ?? view.sentences.map((_, index) => original(view, index))
  byText.delete(key)
  byText.set(key, texts)
  if (byText.size > 24) byText.delete(byText.keys().next().value!)
  inOriginal.set(view, texts)
  return texts
}

/** What a card, or words half typed in one, is about. */
export type Place =
  | { kind: 'whole' }
  | { kind: 'sentence'; sentence: number; issue: { kind: PromptIssue['kind']; nth: number } | null }
  | { kind: 'span'; span: PromptSpan }
export const WHOLE: Place = { kind: 'whole' }
export const samePlace = (a: Place, b: Place): boolean => a.kind === 'span' && b.kind === 'span' ? sameSpan(a.span, b.span)
  : a.kind === 'sentence' && b.kind === 'sentence' ? a.sentence === b.sentence && a.issue?.kind === b.issue?.kind && (a.issue?.nth ?? 0) === (b.issue?.nth ?? 0) : a.kind === b.kind && a.kind === 'whole'
export const sameSpan = (a: PromptSpan, b: PromptSpan | null | undefined): boolean => !!b && a.locale === b.locale && a.from.sentence === b.from.sentence && a.from.offset === b.from.offset && a.to.sentence === b.to.sentence && a.to.offset === b.to.offset
export const placeOf = (view: PromptView, sentence: number, issue: PromptIssue | null): Place =>
  ({ kind: 'sentence', sentence, issue: issue && { kind: issue.kind, nth: issuesOf(view, sentence).filter(item => item.kind === issue.kind).indexOf(issue) } })
export const issueAt = (view: PromptView, place: Place): PromptIssue | null =>
  place.kind === 'sentence' && place.issue ? issuesOf(view, place.sentence).filter(issue => issue.kind === place.issue!.kind)[place.issue.nth] ?? null : null
/** One word for a place in one view: what the page's elements carry. */
export const placeKey = (view: PromptView, place: Place): string => place.kind === 'whole' ? 'whole' : place.kind === 'span' ? `span:${place.span.locale ?? ''}:${place.span.from.sentence}.${place.span.from.offset}-${place.span.to.sentence}.${place.span.to.offset}`
  : issueAt(view, place) ? `issue:${place.sentence}:${place.issue!.kind}:${place.issue!.nth}` : `sentence:${place.sentence}`

export type Followed = { place: Place } | 'gone' | 'unsure'
export function follow(place: Place, before: readonly string[], view: PromptView): Followed {
  if (place.kind === 'whole') return { place }
  const spots = align(before, sentencesOf(view))
  if (place.kind === 'sentence') {
    const to = spots[place.sentence] ?? 'gone'
    if (typeof to !== 'number') return to
    const moved: Place = { ...place, sentence: to }
    // Found again without the finding, it is still that sentence.
    return { place: place.issue && !issueAt(view, moved) ? { ...moved, issue: null } : moved }
  }
  const { span } = place, places: number[] = []
  for (let index = span.from.sentence; index <= span.to.sentence; index++) {
    const to = spots[index] ?? 'gone'
    if (typeof to !== 'number') return to
    places.push(to)
  }
  if (places.some((to, at) => at > 0 && to !== places[at - 1] + 1)) return 'gone'
  const moved: PromptSpan = { ...span, from: { ...span.from, sentence: places[0] }, to: { ...span.to, sentence: places.at(-1)! } }
  if (span.locale && span.locale !== view.translation?.locale) return 'gone'
  return spanMatches(view.sentences.map((_, index) => sentenceText(view, index, span.locale ? 'p' : 'o')), moved) ? { place: { kind: 'span', span: moved } } : 'gone'
}
/** The places a repeated sentence may be: what the person is asked to choose from. */
export function candidates(place: Place, before: readonly string[], view: PromptView): number[] {
  const at = place.kind === 'sentence' ? place.sentence : place.kind === 'span' ? place.span.from.sentence : -1, words = before[at]
  return sentencesOf(view).flatMap((text, index) => text === words ? [index] : [])
}
export function placeAtSentence(place: Place, sentence: number): Place {
  if (place.kind === 'sentence') return { ...place, sentence }
  return place.kind === 'span' ? { kind: 'span', span: { ...place.span, from: { ...place.span.from, sentence }, to: { ...place.span.to, sentence: sentence + place.span.to.sentence - place.span.from.sentence } } } : place
}
export function quoteOf(view: PromptView, place: Place): string {
  return place.kind === 'whole' ? '' : place.kind === 'span' ? place.span.quote : view.sentences[place.sentence] ? original(view, place.sentence) : ''
}
