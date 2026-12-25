import type { DraftBase } from './stored'
import type { PromptDecision, PromptDestination, PromptIssue, PromptMoveTarget, PromptSpan, PromptView } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import { draftChanges, draftSentences as cutDraft, pairSentences, renderTranslation, sentenceSpan, spanQuote, spansOverlap, wholeSentences } from '../../../../../shared/prompt-spans'
import { promptSentences } from '../../../../../shared/prompt-text'
import { listMark, parsePrompt, softWrapped } from '@atelier/prompt-editor'

/** What the prompt page shows and writes, derived from one view. Pure: no DOM, no reads. */

/** `o`: the original; `p`: the reader's language. */
export type PromptLanguage = 'o' | 'p'
export type Choice = PromptDecision['choice']

export const hasTranslation = (view: PromptView): boolean => !!view.translation?.sentences.some(Boolean)
export const languageOf = (view: PromptView, wanted: PromptLanguage): PromptLanguage => hasTranslation(view) ? wanted : 'o'
export const isCjk = (text: string): boolean => /[㐀-鿿぀-ヿ]/.test(text)

export const original = (view: PromptView, index: number): string => view.text.slice(view.sentences[index].start, view.sentences[index].end)
export function sentenceText(view: PromptView, index: number, language: PromptLanguage): string {
  return (language === 'p' ? view.translation?.sentences[index] : null) ?? original(view, index)
}

/** Derived once for a view: the page asks on every render. */
const once = <T extends object, R>(derive: (view: T) => R): (view: T) => R => {
  const results = new WeakMap<T, { of: R }>()
  return view => { const known = results.get(view); if (known) return known.of; const of = derive(view); results.set(view, { of }); return of }
}
const inOriginal = once((view: PromptView) => view.sentences.map((_, index) => sentenceText(view, index, 'o')))
const inReaders = once((view: PromptView) => view.sentences.map((_, index) => sentenceText(view, index, 'p')))
const texts = (view: PromptView, language: PromptLanguage) => language === 'p' ? inReaders(view) : inOriginal(view)

// ─── The article ────────────────────────────────────────────────────────────

/** A sentence in its list: how deep, and its number where it has one. */
export interface ListMark { depth: number; number: string | null }
export type Block =
  /** `breaks`: the sentence starts a line of its own. `hard`: line breaks inside the words are meant. */
  | { type: 'p' | 'quote'; start: number; items: number[]; breaks: boolean[]; hard: boolean }
  | { type: 'ul'; start: number; items: number[]; marks: ListMark[]; hard: boolean[] }
  /** A heading, code or a line that holds no sentence: shown and edited as it is written. */
  | { type: 'heading' | 'code' | 'line'; text: string; start: number; end: number }
  | { type: 'table'; start: number; rows: Array<{ text: string; start: number; index: number | null }> }

/** Paragraphs, lists and what stands between them, in reading order. */
export const promptBlocks = once((view: Pick<PromptView, 'text' | 'sentences'>): Block[] => {
  const { text, sentences } = view, blocks: Block[] = []
  let next = 0
  for (const block of parsePrompt(text).blocks) {
    const items: number[] = []
    while (next < sentences.length && sentences[next].start < block.start) next++
    for (; next < sentences.length && sentences[next].start < block.end; next++) items.push(next)
    const { start, end } = block, hard = block.body.includes('\n') && !softWrapped(block.body)
    if (block.kind === 'table') {
      const rows: Extract<Block, { type: 'table' }>['rows'] = []
      for (let at = start; at <= end;) {
        const newline = text.indexOf('\n', at), stop = newline < 0 || newline > end ? end : newline
        const index = items.find(item => sentences[item].start >= at && sentences[item].start <= stop) ?? null, words = text.slice(at, stop).trim()
        if (index !== null || /[^\s|:-]/.test(words)) rows.push({ text: words, start: at, index })
        at = stop + 1
      }
      blocks.push({ type: 'table', start, rows })
    } else if (block.kind === 'heading') blocks.push({ type: 'heading', text: block.body, start: block.map[0], end })
    else if (!items.length) {
      if (/\S/.test(block.body.replace(/[\s|:-]/g, ''))) blocks.push({ type: block.kind === 'code' ? 'code' : 'line', text: block.kind === 'code' ? block.source : block.source.trim(), start, end })
    } else if (block.kind === 'li') {
      const last = blocks.at(-1), mark = listMark(block.prefix)
      const list = last?.type === 'ul' ? last : { type: 'ul' as const, start, items: [], marks: [], hard: [] }
      if (list !== last) blocks.push(list)
      for (const item of items) { list.items.push(item); list.marks.push(mark); list.hard.push(hard) }
    } else blocks.push({ type: block.kind === 'quote' ? 'quote' : 'p', start, items, hard, breaks: items.map((item, at) => at > 0 && hard && text.slice(sentences[item - 1].end, sentences[item].start).includes('\n')) })
  }
  for (const list of blocks) if (list.type === 'ul') {
    const top = Math.min(...list.marks.map(mark => mark.depth))
    list.marks = list.marks.map(mark => ({ ...mark, depth: mark.depth - top }))
  }
  return blocks
})
/** What a page holds beside its sentences, in reading order. */
interface Unit { type: 'heading' | 'code' | 'line'; text: string; start: number }
const unitsOf = (blocks: readonly Block[]): Unit[] => blocks.flatMap((block): Unit[] => block.type === 'table' ? block.rows.filter(row => row.index === null).map(row => ({ type: 'line', text: row.text, start: row.start })) : 'items' in block ? [] : [block])

export interface Segment { text: string; issue: PromptIssue | null; /** Opens a card. */ mark: boolean }
export const issuesOf = (view: PromptView, index: number): PromptIssue[] => view.issues.filter(issue => issue.sentenceStart === view.sentences[index]?.start)
export const sentenceOfIssue = (view: PromptView, issue: PromptIssue): number => view.sentences.findIndex(sentence => sentence.start === issue.sentenceStart)

/** One sentence cut at the words at fault; a sentence without any is one mark. */
export function segments(view: PromptView, index: number, language: PromptLanguage): Segment[] {
  const text = sentenceText(view, index, language), translated = language === 'p' && !!view.translation?.sentences[index]
  const ranges = issuesOf(view, index).map(issue => {
    const range = translated ? view.translation!.issueRanges[issue.id] ?? { start: 0, end: text.length } : { start: issue.start - issue.sentenceStart, end: issue.end - issue.sentenceStart }
    return { issue, start: Math.max(0, range.start), end: Math.min(text.length, range.end) }
  }).filter(range => range.end > range.start).sort((a, b) => a.start - b.start)
  const out: Segment[] = []
  let at = 0
  for (const { issue, start, end } of ranges) {
    if (start < at) continue
    if (start > at) out.push({ text: text.slice(at, start), issue: null, mark: false })
    out.push({ text: text.slice(start, end), issue, mark: true })
    at = end
  }
  if (!out.length) return [{ text, issue: null, mark: true }]
  if (at < text.length) out.push({ text: text.slice(at), issue: null, mark: false })
  return out
}

// ─── Decisions ──────────────────────────────────────────────────────────────

export const wholeInstructions = (view: PromptView): PromptDecision[] => view.decisions.filter(decision => !decision.issueId && !decision.span)
/** The decision about one sentence as a whole, or about the place at fault in it. */
export function decisionOf(view: PromptView, index: number, issue: PromptIssue | null): PromptDecision | undefined {
  if (issue) {
    const own = view.decisions.find(decision => decision.issueId === issue.id)
    if (own) return own
  }
  return view.decisions.find(decision => !decision.issueId && isSentenceDecision(view, decision) && decision.span!.from.sentence === index)
}
function isSentenceDecision(view: PromptView, { span }: PromptDecision): boolean {
  return !!span && span.from.sentence === span.to.sentence && wholeSentences(texts(view, span.locale ? 'p' : 'o'), span)
}
/** Decisions about selected words, or about several sentences. */
export const selectionDecisions = (view: PromptView): PromptDecision[] =>
  view.decisions.filter(decision => decision.span && !decision.issueId && !isSentenceDecision(view, decision))

/** What a sentence shows for the choice about it; the newest one speaks when it holds several places. */
export function sentenceDecision(view: PromptView, index: number): PromptDecision | undefined {
  const found = [...issuesOf(view, index).map(issue => decisionOf(view, index, issue)), decisionOf(view, index, null)].filter(Boolean) as PromptDecision[]
  return found.sort((a, b) => b.decidedAt - a.decidedAt)[0]
}

/** Places nobody touched. */
export function openIssues(view: PromptView): PromptIssue[] {
  const edited = new Set(view.draft?.changed.map(change => change.sentence))
  return view.issues.filter(issue => {
    const index = sentenceOfIssue(view, issue)
    if (edited.has(index) || view.decisions.some(decision => decision.issueId === issue.id)) return false
    const at: PromptSpan | null = index < 0 ? null : { locale: null, quote: '', from: { sentence: index, offset: issue.start - issue.sentenceStart }, to: { sentence: index, offset: issue.end - issue.sentenceStart } }
    return !view.decisions.some(decision => decision.span && at && spansOverlap(decision.span, at))
  })
}
/** 優化 handles it on its own; what reaches further (another step, an available skill, a handover) waits for the person. */
const handledAlone = (issue: PromptIssue) => issue.auto !== false
export interface Plan { mine: number; automatic: number; waiting: number }
export const planCount = once((view: PromptView): Plan => {
  const open = openIssues(view), automatic = open.filter(handledAlone).length
  const raw = view.draft ? draftSentences(view).rawCount : 0
  // Lines that were only moved or split are one change too.
  const edited = view.draft ? Math.max(1, view.draft.changed.length + (view.draft.added ? 1 : 0) + raw) : 0
  // What 優化 already wrote is not asked again.
  return { mine: view.decisions.filter(decision => !decision.answered).length + edited, automatic, waiting: open.length - automatic }
})

/** The view as it reads once a decision is recorded, before the host confirms it. */
export function withDecision(view: PromptView, { issueId, span, choice, decisionId = null, id }: { issueId: string | null; span: PromptSpan | null; choice: Choice | null; decisionId?: string | null; id?: string }): PromptView {
  const issue = issueId ? view.issues.find(item => item.id === issueId) : undefined
  const about = span ?? (issue ? sentenceSpan(view.text, sentenceOfIssue(view, issue)) : null)
  // A named decision gives way to the one that names it; about the whole prompt there may be several.
  const rest = view.decisions.filter(decision => decisionId ? decision.id !== decisionId : !about && !issueId ? !!choice || !!decision.span : issueId ? decision.issueId !== issueId && !spansOverlap(decision.span, about) : !spansOverlap(decision.span, about))
  return { ...view, proposal: view.proposal?.state === 'running' ? view.proposal : null, decisions: choice ? [...rest, { id: id ?? `pending:${issueId ?? JSON.stringify(about)}`, issueId, span: about, choice, decidedAt: Date.now() }] : rest }
}
export const withoutDecision = (view: PromptView, id: string): PromptView => ({ ...view, proposal: view.proposal?.state === 'running' ? view.proposal : null, decisions: view.decisions.filter(decision => decision.id !== id) })

/** A selection in one language as a span; null when it holds too little. */
export function spanFrom(view: PromptView, language: PromptLanguage, from: PromptSpan['from'], to: PromptSpan['to']): PromptSpan | null {
  const all = texts(view, language)
  let [start, end] = [{ ...from }, { ...to }]
  while (start.sentence < end.sentence && !all[start.sentence].slice(start.offset).trim()) start = { sentence: start.sentence + 1, offset: 0 }
  while (end.sentence > start.sentence && !all[end.sentence].slice(0, end.offset).trim()) end = { sentence: end.sentence - 1, offset: all[end.sentence - 1].length }
  start.offset += /^\s*/.exec(all[start.sentence].slice(start.offset))![0].length
  end.offset -= /\s*$/.exec(all[end.sentence].slice(0, end.offset))![0].length
  const quote = spanQuote(all, { from: start, to: end })
  if (!quote || quote.trim().length < 2) return null
  const untranslated = language === 'p' ? all.map((_, index) => index).slice(start.sentence, end.sentence + 1).filter(index => !view.translation?.sentences[index]) : []
  if (language === 'o' || untranslated.length === end.sentence - start.sentence + 1) return { from: start, to: end, locale: null, quote }
  // Words of two languages have no common offsets; whole sentences do.
  if (untranslated.length) return sentenceSpan(view.text, start.sentence, end.sentence)
  return { from: start, to: end, locale: view.translation!.locale, quote }
}

export const sameDestination = (a: Pick<PromptDestination, 'layer' | 'id'> | null | undefined, b: Pick<PromptDestination, 'layer' | 'id'> | null | undefined): boolean =>
  !!a && !!b && a.layer === b.layer && (a.id ?? null) === (b.id ?? null)

// ─── The change 優化 wrote ───────────────────────────────────────────────────

export interface SentenceChange { kind: 'cut' | 'swap'; text: string }
export interface ProposalChanges { sentences: Map<number, SentenceChange>; /** New sentences, by the sentence they follow (-1 = first). */ added: Array<{ after: number; text: string }>; /** Headings, code and the like, by where they start. */ raw: Map<number, SentenceChange> }
export function proposalChanges(view: PromptView, language: PromptLanguage): ProposalChanges {
  const sentences = new Map<number, SentenceChange>(), added: ProposalChanges['added'] = [], raw: ProposalChanges['raw'] = new Map(), units = unitsOf(promptBlocks(view))
  for (const edit of view.proposal?.edits ?? []) {
    const text = (language === 'p' ? edit.translated : null) ?? edit.text
    const hit = view.sentences.map((range, index) => ({ range, index })).filter(({ range }) => edit.start < range.end && edit.end > range.start)
    if (!hit.length) {
      const unit = units.find(({ start, text: body }) => edit.start < start + body.length && edit.end > start)
      if (unit) {
        const end = unit.start + unit.text.length, words = view.text.slice(unit.start, Math.max(unit.start, edit.start)) + text + view.text.slice(Math.min(end, edit.end), end)
        raw.set(unit.start, words.trim() ? { kind: 'swap', text: words.trim().replace(/^#{1,6}\s+/, '') } : { kind: 'cut', text: '' })
        continue
      }
      const words = text.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, '')
      if (words) added.push({ after: view.sentences.filter(range => range.end <= edit.start).length - 1, text: words })
      continue
    }
    hit.forEach(({ range, index }, order) => {
      if (order && edit.start <= range.start && edit.end >= range.end) return void sentences.set(index, { kind: 'cut', text: '' })
      const whole = edit.start <= range.start && edit.end >= range.end
      const words = whole ? text.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, '') : view.text.slice(range.start, Math.max(range.start, edit.start)) + edit.text + view.text.slice(Math.min(range.end, edit.end), range.end)
      sentences.set(index, words.trim() ? { kind: 'swap', text: words } : { kind: 'cut', text: '' })
    })
  }
  return { sentences, added, raw }
}

/** Why the waiting change leaves a place, or what was decided about it, as it is. */
export function skippedReason(view: PromptView, issue: PromptIssue | null, decision: PromptDecision | null | undefined): string | null {
  if (view.proposal?.state !== 'ready') return null
  return view.proposal.skipped.find(row => row.decisionId ? row.decisionId === decision?.id : !!issue && row.issueId === issue.id)?.reason ?? null
}

/** Where applying the waiting change takes a sentence. */
export function outcomeOf(view: PromptView, index: number): { kind: 'move'; target: PromptMoveTarget } | { kind: 'handover' } | null {
  const range = view.sentences[index], { proposal } = view
  if (proposal?.state !== 'ready' || !range) return null
  const moved = proposal.edits.find(edit => edit.movedTo && edit.start < range.end && edit.end > range.start)
  if (moved) return { kind: 'move', target: moved.movedTo! }
  const words = original(view, index)
  return proposal.handovers.some(item => item.quote === words) ? { kind: 'handover' } : null
}

// ─── The free edit ──────────────────────────────────────────────────────────

/** A sentence of the draft and the one of the prompt it stands for. */
export interface DraftPiece { text: string; start: number; end: number; sentence: number | null; same: boolean }
export interface DraftSentences {
  changed: Map<number, string>
  removed: Set<number>
  added: Array<{ after: number; text: string }>
  /** Headings, code and the like, by where they start in the prompt. */
  raw: Map<number, SentenceChange>
  /** New ones, after the block (by its place in `promptBlocks`) they follow; -1 = first. */
  rawAdded: Array<{ after: number; type: Unit['type']; text: string }>
  rawCount: number
  pieces: DraftPiece[]
}
/** A frozen translation aliases only the same original occurrence in the current prompt. */
function draftAliases(view: PromptView, base: DraftBase): Array<string | null> {
  const shown = base.sentences ?? [], current = texts(view, 'o')
  if (base.text === view.text) return shown
  const previous = promptSentences(base.text).map(row => base.text.slice(row.start, row.end)), aliases = current.map(() => null as string | null)
  if (shown.length === previous.length) pairSentences(previous, current).toNew.forEach((to, index) => { if (to?.same) aliases[to.index] = shown[index] })
  return aliases
}
/** What the free edit did to each sentence and to what stands between them, in the words the person left. */
export const draftSentences = once((view: PromptView): DraftSentences => {
  const { draft } = view, out: DraftSentences = { changed: new Map(), removed: new Set(), added: [], raw: new Map(), rawAdded: [], rawCount: 0, pieces: [] }
  if (!draft) return out
  const base = texts(view, 'o'), shown = draft.locale ? draft.base.sentences ?? [] : [], other = draft.locale ? draftAliases(view, draft.base) : []
  const next = cutDraft(draft.text, shown).map(({ start, end }) => ({ text: draft.text.slice(start, end), start, end })), { toNew, added } = pairSentences(base, next.map(piece => piece.text), other)
  out.pieces = next.map(piece => ({ ...piece, sentence: null, same: false }))
  toNew.forEach((to, index) => {
    if (!to) { out.removed.add(index); return }
    Object.assign(out.pieces[to.index], { sentence: index, same: to.same })
    if (!to.same) out.changed.set(index, next[to.index].text)
  })
  for (const index of added) out.added.push({ after: toNew.reduce((last, to, at) => to && to.index < index ? at : last, -1), text: next[index].text })

  const blocks = promptBlocks(view), units = unitsOf(blocks), drafted = unitsOf(promptBlocks({ text: draft.text, sentences: promptSentences(draft.text) }))
  const blockAt = (start: number) => blocks.reduce((last, block, at) => block.start <= start ? at : last, -1)
  for (const type of ['heading', 'code', 'line'] as const) {
    const old = units.filter(unit => unit.type === type), fresh = drafted.filter(unit => unit.type === type), pairs = pairSentences(old.map(unit => unit.text), fresh.map(unit => unit.text))
    pairs.toNew.forEach((to, index) => {
      if (!to) out.raw.set(old[index].start, { kind: 'cut', text: '' })
      else if (!to.same) out.raw.set(old[index].start, { kind: 'swap', text: fresh[to.index].text })
    })
    for (const index of pairs.added) {
      const { text, start } = fresh[index]
      const before = out.pieces.filter(piece => piece.sentence !== null && piece.start < start).at(-1), beside = pairs.toNew.reduce((last, to, at) => to && fresh[to.index].start < start ? old[at].start : last, -1)
      out.rawAdded.push({ type, text, after: blockAt(Math.max(before ? view.sentences[before.sentence!].start : -1, beside)) })
    }
  }
  out.rawCount = out.raw.size + out.rawAdded.length
  return out
})

/** The view as it reads while the host keeps a draft. */
export const withDraft = (view: PromptView, draft: { text: string; locale: string | null; baseRev: number; base?: DraftBase | null } | null): PromptView => {
  if (!draft) return { ...view, draft: null }
  const { text, locale, baseRev } = draft
  const base = draft.base ? { rev: baseRev, ...draft.base } : view.draft?.baseRev === baseRev && view.draft.locale === locale ? view.draft.base : { rev: baseRev, text: view.text, translated: locale && renderTranslation(view.text, texts(view, 'p')), ...(locale && view.translation ? { sentences: [...view.translation.sentences] } : {}) }
  const other = locale ? draftAliases(view, base) : [], shown = locale ? base.sentences ?? [] : []
  const pairing = pairSentences(texts(view, 'o'), cutDraft(text, shown).map(({ start, end }) => text.slice(start, end)), other)
  return { ...view, proposal: view.proposal?.state === 'running' ? view.proposal : null, draft: { text, locale, baseRev, base, savedAt: Date.now(), ...draftChanges(pairing) } }
}
