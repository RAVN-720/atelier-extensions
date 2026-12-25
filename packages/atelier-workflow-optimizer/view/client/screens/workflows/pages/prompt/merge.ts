import type { DraftBase } from './stored'
import type { PromptView } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import { pairSentences } from '../../../../../shared/prompt-spans'
import { promptSentences } from '../../../../../shared/prompt-text'
import { isRaw, parsePrompt } from '@atelier/prompt-editor'

/**
 * Two edits of one text, put together: what only one of them changed is taken,
 * what both changed differently is left for the person, place by place.
 */
export type MergeSide = 'mine' | 'theirs' | 'current'
// Whitespace and its source position travel together, including through conflicts.
interface Lead { text: string; opening: boolean }
interface Token { lead: Lead; text: string; canonical?: { text: string; lead: Lead }; conflict?: Conflict | null; leads?: Record<MergeSide, Lead> }
export interface Conflict { mine: string; theirs: string; current?: string }
interface Part extends Token { conflict: Conflict | null; /** The lead each side has it with. */ leads: Record<MergeSide, Lead> }
interface Tail { text: string; conflict?: Conflict | null; canonical?: string }
export interface Merge { parts: Part[]; tail: Tail; conflicts: Conflict[] }

function tokens(text: string): { list: Token[]; tail: Tail } {
  const list: Token[] = [], ranges = promptSentences(text)
  let at = 0, next = 0
  const push = (start: number, end: number) => { if (end > start) { list.push({ lead: { text: text.slice(at, start), opening: list.length === 0 }, text: text.slice(start, end) }); at = end } }
  const { head, blocks } = parsePrompt(text)
  push(0, head.trimEnd().length)
  for (const block of blocks) {
    while (next < ranges.length && ranges[next].start < block.start) next++
    if (isRaw(block.kind) && block.kind !== 'table') { push(block.start, block.end); continue }
    let line = block.start
    for (; next < ranges.length && ranges[next].start < block.end; next++) {
      // The lines of a table that hold no sentence stand by themselves.
      if (block.kind === 'table' && ranges[next].start > line) push(line, text.slice(line, ranges[next].start).trimEnd().length + line)
      push(ranges[next].start, ranges[next].end)
      line = ranges[next].end
    }
    if (at < block.end) push(block.kind === 'table' || at > block.start ? at : block.map[0] ?? block.start, block.end)
  }
  return { list, tail: { text: text.slice(at) } }
}
const key = ({ lead, text }: Token) => `${lead.text.trim()}\0${text}`

/** Per token of the base: the one of the other text that stands for it, and what was put after it. */
function changes(base: readonly Token[], other: readonly Token[]) {
  const pairs = pairSentences(base.map(key), other.map(key)), after = new Map<number, Token[]>()
  for (const index of pairs.added) {
    const before = pairs.toNew.reduce((last, to, at) => to && to.index < index ? at : last, -1)
    after.set(before, [...after.get(before) ?? [], other[index]])
  }
  return { at: (index: number): Token | null => { const to = pairs.toNew[index]; return to ? other[to.index] : null }, added: (index: number): Token[] => after.get(index) ?? [] }
}
export function merge3(base: string, mine: string, theirs: string): Merge {
  return combine(tokens(base), tokens(mine), tokens(theirs))
}
function combine(b: ReturnType<typeof tokens>, m: ReturnType<typeof tokens>, t: ReturnType<typeof tokens>): Merge {
  const ours = changes(b.list, m.list), yours = changes(b.list, t.list), parts: Part[] = []
  const sameLead = (a: Lead, z: Lead) => a.text === z.text && a.opening === z.opening
  const pickLead = (was: Lead, a: Lead, z: Lead) => sameLead(a, was) ? z : a
  const put = (token: Token) => parts.push({ ...token, conflict: token.conflict ?? null, leads: token.leads ?? { mine: token.lead, theirs: token.lead, current: token.lead } })
  const conflict = (a: Token | null, z: Token | null, was: Token) => {
    const current = a?.canonical ?? z?.canonical
    const isCurrent = (token: Token | null) => token && current && token.text === current.text && sameLead(token.lead, current.lead)
    parts.push({ lead: (z ?? a ?? was).lead, text: '', conflict: { mine: a?.text ?? '', theirs: z?.text ?? '', ...(current && !isCurrent(a) && !isCurrent(z) ? { current: current.text } : {}) }, leads: { mine: a?.lead ?? was.lead, theirs: z?.lead ?? was.lead, current: a?.canonical?.lead ?? z?.canonical?.lead ?? was.lead } })
  }
  const projected = (a: Token | null, z: Token | null, was?: Token) => {
    // Matching words do not resolve a pending choice, including deduplicated additions.
    const unchanged = (token: Token | null) => token && was && !token.canonical && key(token) === key(was) && sameLead(token.lead, was.lead)
    if (unchanged(z) && a) put(a)
    else if (unchanged(a) && z) put(z)
    else conflict(a, z, was ?? (a ?? z)!)
  }
  const added = (index: number) => {
    const a = ours.added(index), z = yours.added(index), remaining = new Set(a)
    const matching = new Map<string, Token[]>()
    for (const token of a) matching.set(key(token), [...matching.get(key(token)) ?? [], token])
    for (const token of z) {
      const own = matching.get(key(token))?.shift()
      if (own) remaining.delete(own)
      if (own && (own.canonical || token.canonical)) projected(own, token)
      else if (own && !sameLead(own.lead, token.lead)) conflict(own, token, token)
      else put(token)
    }
    for (const token of a) if (remaining.has(token)) put(token)
  }
  added(-1)
  b.list.forEach((was, index) => {
    const a = ours.at(index), z = yours.at(index), same = (token: Token | null) => !!token && key(token) === key(was)
    if (a?.canonical || z?.canonical) projected(a, z, was)
    else if (same(a) || same(z) || (a && z && key(a) === key(z)) || (!a && !z)) {
      const taken = same(a) ? z : a
      if (taken) {
        if (a && z && !sameLead(a.lead, was.lead) && !sameLead(z.lead, was.lead) && !sameLead(a.lead, z.lead)) {
          conflict({ ...a, text: taken.conflict?.mine ?? taken.text }, { ...z, text: taken.conflict?.theirs ?? taken.text }, was)
        } else put({ ...taken, lead: a && z ? pickLead(was.lead, a.lead, z.lead) : taken.lead })
      }
    } else conflict(a, z, was)
    added(index)
  })
  const a = m.tail, z = t.tail, current = a.canonical ?? z.canonical
  const chooseTail = (): Tail => ({
    text: '', conflict: { mine: a.text, theirs: z.text, ...(current !== undefined && current !== a.text && current !== z.text ? { current } : {}) }
  })
  let tail: Tail
  if (a.canonical !== undefined || z.canonical !== undefined) {
    if (a.canonical === undefined && a.text === b.tail.text) tail = z
    else if (z.canonical === undefined && z.text === b.tail.text) tail = a
    else tail = chooseTail()
  } else if (a.text === b.tail.text) tail = z
  else if (z.text === b.tail.text || a.text === z.text) tail = a
  else tail = chooseTail()
  return { parts, tail, conflicts: [...parts.flatMap(part => part.conflict ?? []), ...(tail.conflict ? [tail.conflict] : [])] }
}
/** The text with each conflict settled; `choose` gets its place among them. */
export function settle(merge: Merge, choose: (index: number) => MergeSide): string {
  let at = 0, out = ''
  for (const part of merge.parts) {
    const side = part.conflict ? choose(at++) : 'theirs', text = part.conflict ? part.conflict[side] : part.text
    if (!text) continue
    const lead = part.conflict ? part.leads[side] : part.lead
    // An authored opening keeps its whitespace; a newly first block loses only its old separator.
    out += out ? lead.text || (/[。！？；\n]$/.test(out) ? '' : ' ') : lead.opening ? lead.text : lead.text.replace(/^\s+/, '')
    out += text
  }
  return out + (merge.tail.conflict ? merge.tail.conflict[choose(at)] ?? '' : merge.tail.text)
}

export interface Edited { text: string; locale: string | null; base: DraftBase }
/** The newest text as the person reads it, where their edit is written in their language. */
function newest(view: PromptView, { locale, base }: Edited): string {
  if (!locale) return view.text
  // Frozen sentence provenance preserves translations that contain several sentences.
  // A legacy rendered string cannot prove that mapping; use current canonical/translated words instead.
  const was = promptSentences(base.text).map(({ start, end }) => base.text.slice(start, end)), shown = base.sentences ?? []
  const now = view.sentences.map(({ start, end }) => view.text.slice(start, end)), from = new Map<number, number>()
  if (shown.length === was.length) pairSentences(was, now).toNew.forEach((to, index) => { if (to?.same && shown[index] !== null) from.set(to.index, index) })
  let out = '', at = 0
  view.sentences.forEach(({ start, end }, index) => {
    const own = from.get(index)
    out += view.text.slice(at, start) + (own !== undefined ? shown[own] : view.translation?.sentences[index] ?? view.text.slice(start, end))
    at = end
  })
  return out + view.text.slice(at)
}
/** Only what the person changed, on top of the newest text. */
export const mergeNewest = (view: PromptView, edited: Edited): Merge => merge3(edited.base.translated ?? edited.base.text, edited.text, newest(view, edited))
/** Two edits made on different texts: each on the newest one first, then both. */
export function mergeOn(view: PromptView, mine: Edited, theirs: Edited): Merge {
  const on = (edited: Edited, side: 'mine' | 'theirs') => {
    const projected = mergeNewest(view, edited)
    // Keep unresolved choices attached to their occurrence, including a chosen deletion.
    const list = projected.parts.map((part): Token => {
      if (!part.conflict) return part
      return { ...part, text: part.conflict.mine, lead: part.leads.mine, canonical: { text: part.conflict.theirs, lead: part.leads.theirs },
        conflict: side === 'mine' ? part.conflict : { mine: part.conflict.theirs, theirs: part.conflict.mine },
        leads: side === 'mine' ? part.leads : { ...part.leads, mine: part.leads.theirs, theirs: part.leads.mine } }
    })
    const tail = projected.tail.conflict ? {
      text: projected.tail.conflict.mine, canonical: projected.tail.conflict.theirs,
      conflict: side === 'mine' ? projected.tail.conflict : { mine: projected.tail.conflict.theirs, theirs: projected.tail.conflict.mine }
    } : projected.tail
    return { list, tail }
  }
  return combine(tokens(newest(view, mine)), on(mine, 'mine'), on(theirs, 'theirs'))
}
/** Two edits of the same text that met: theirs, kept by the host, and the one that came too late. */
export const mergeEdits = (edited: Edited, theirs: string): Merge => merge3(edited.base.translated ?? edited.base.text, edited.text, theirs)
