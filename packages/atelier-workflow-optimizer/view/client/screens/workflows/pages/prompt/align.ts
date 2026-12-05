import type { PromptIssue, PromptSpan, PromptView } from '../../../../../shared/contracts/workflow-prompts'
import { spanMatches } from '../../../../../shared/prompt-spans'
import { issuesOf, original, sentenceText } from './document'

/**
 * Where the sentences of a text are after someone wrote in it. A sentence is
 * followed by what stands around it, never by its words alone: of two that read
 * the same, the right one is known or it is said that it is not.
 */
export type Spot = number | 'gone' | 'unsure'

/** Beyond this many pairs only what differs is compared. */
const CELLS = 2_000_000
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
  const left = Int32Array.from(a.slice(head, a.length - tail), id), right = Int32Array.from(b.slice(head, b.length - tail), id), n = left.length, m = right.length
  const out: Spot[] = a.map((_, index) => index < head ? index : index >= a.length - tail ? index - a.length + b.length : 'unsure')
  if (n * m > CELLS) return out
  const table = () => Array.from({ length: n + 1 }, () => new Uint16Array(m + 1)), before = table(), after = table()
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) before[i + 1][j + 1] = left[i] === right[j] ? before[i][j] + 1 : Math.max(before[i][j + 1], before[i + 1][j])
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) after[i][j] = left[i] === right[j] ? after[i + 1][j + 1] + 1 : Math.max(after[i + 1][j], after[i][j + 1])
  const most = after[0][0]
  for (let i = 0; i < n; i++) {
    let at = -1, several = false, left_ = false
    for (let j = 0; j <= m; j++) {
      if (j < m && left[i] === right[j] && before[i][j] + 1 + after[i + 1][j + 1] === most) { several ||= at >= 0; at = j }
      left_ ||= before[i][j] + after[i + 1][j] === most
    }
    out[head + i] = at < 0 ? 'unsure' : several || left_ ? 'unsure' : head + at
  }
  // In no reading, and every copy there is another one for certain: it is gone.
  const taken = new Set(out.filter(spot => typeof spot === 'number'))
  return out.map((spot, index) => spot === 'unsure' && !b.some((text, at) => text === a[index] && !taken.has(at)) ? 'gone' : spot)
}

const known = new WeakMap<readonly string[], WeakMap<readonly string[], Spot[]>>()
export function align(before: readonly string[], after: readonly string[]): Spot[] {
  if (before === after) return before.map((_, index) => index)
  const own = known.get(before) ?? new WeakMap<readonly string[], Spot[]>()
  known.set(before, own)
  const cached = own.get(after)
  if (cached) return cached
  const count = (texts: readonly string[]) => { const counts = new Map<string, number>(); for (const text of texts) counts.set(text, (counts.get(text) ?? 0) + 1); return counts }
  const was = count(before), is = count(after), paired = common(before, after)
  const spots = before.map((text, index): Spot => {
    // The only one of its kind, before and after, is itself wherever it went.
    if (was.get(text) === 1 && is.get(text) === 1) return after.indexOf(text)
    return is.get(text) ? paired[index] : 'gone'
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
