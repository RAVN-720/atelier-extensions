import type { PromptChoice, PromptSpan } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import { PROMPT_LAYER_KEYS } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import type { Place } from './align'

/** Reading what was kept on the device: whatever is not what it should be is no entry. Pure. */
type Row = Record<string, unknown>
const isRow = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown): value is string => typeof value === 'string'
const count = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0
const nullable = <T>(check: (value: unknown) => value is T) => (value: unknown): value is T | null => value === null || check(value)
const orNull = nullable(text)

export function readSpan(value: unknown): PromptSpan | null {
  if (!isRow(value) || !isRow(value.from) || !isRow(value.to) || !text(value.quote) || !orNull(value.locale)) return null
  const { from, to, locale, quote } = value
  return count(from.sentence) && count(from.offset) && count(to.sentence) && count(to.offset) ? { from: { sentence: from.sentence, offset: from.offset }, to: { sentence: to.sentence, offset: to.offset }, locale, quote } : null
}
export function readChoice(value: unknown): PromptChoice | null {
  if (!isRow(value)) return null
  switch (value.kind) {
    case 'keep': case 'delete': return { kind: value.kind }
    case 'edit': return text(value.text) && orNull(value.locale) ? { kind: 'edit', text: value.text, locale: value.locale } : null
    case 'instruct': return text(value.instruction) ? { kind: 'instruct', instruction: value.instruction } : null
    case 'move': {
      const { target } = value
      if (target === undefined) return { kind: 'move' }
      if (!isRow(target) || !text(target.layer) || !(PROMPT_LAYER_KEYS as readonly string[]).includes(target.layer) || !orNull(target.id) || !orNull(target.name)) return null
      return { kind: 'move', target: { layer: target.layer as (typeof PROMPT_LAYER_KEYS)[number], id: target.id, name: target.name } }
    }
    default: return null
  }
}
const ISSUES = ['layering', 'contradiction', 'duplication', 'clarity']
export function readPlace(value: unknown): Place | null {
  if (!isRow(value)) return null
  if (value.kind === 'whole') return { kind: 'whole' }
  if (value.kind === 'span') { const span = readSpan(value.span); return span && { kind: 'span', span } }
  if (value.kind !== 'sentence' || !count(value.sentence)) return null
  const { issue } = value
  if (issue === null || issue === undefined) return { kind: 'sentence', sentence: value.sentence, issue: null }
  return isRow(issue) && text(issue.kind) && ISSUES.includes(issue.kind) && count(issue.nth) ? { kind: 'sentence', sentence: value.sentence, issue: { kind: issue.kind as never, nth: issue.nth } } : null
}

export interface StoredField { place: Place; part: 'ask' | 'edit'; value: string; quote: string; rev: number; at: number }
export function readField(value: unknown): StoredField | null {
  const place = isRow(value) ? readPlace(value.place) : null
  return isRow(value) && place && (value.part === 'ask' || value.part === 'edit') && text(value.value) && text(value.quote) && count(value.rev) ? { place, part: value.part, value: value.value, quote: value.quote, rev: value.rev, at: count(value.at) ? value.at : 0 } : null
}
/** The text an edit was made on, as the host has it and as the page showed it. */
export interface DraftBase { text: string; translated: string | null; sentences?: Array<string | null> }
export type StoredOp =
  | { kind: 'decide'; place: Place; quote: string; choice: PromptChoice | null; decisionId: string | null; field: string | null; typed: string | null; /** What was decided there when it was made; undefined: whatever it is. */ seen?: string | null }
  | { kind: 'draft'; text: string; locale: string | null; base: DraftBase | null; expected: number | null | undefined }
  | { kind: 'discard'; expected: number | null | undefined }
  | { kind: 'seen'; ids: string[] }
export type OpState = 'waiting' | 'held' | 'refused' | 'clash'
/** Why something waits for the person: its sentence changed, it may be one of several, the host refused it, something else was decided there meanwhile. */
export type Why = 'gone' | 'unsure' | 'refused' | 'other'
export interface StoredPending { op: StoredOp; rev: number; state: OpState; why: Why | null }
const expected = (value: unknown): number | null | undefined => value === null || count(value) ? value : undefined
export function readOp(value: unknown): StoredPending | null {
  if (!isRow(value) || !isRow(value.op) || !count(value.rev)) return null
  const { op, rev } = value, state: OpState = value.state === 'held' || value.state === 'refused' || value.state === 'clash' ? value.state : 'waiting'
  const why = value.why === 'gone' || value.why === 'unsure' || value.why === 'refused' || value.why === 'other' ? value.why : null
  switch (op.kind) {
    case 'decide': {
      const place = readPlace(op.place), choice = op.choice === null ? null : readChoice(op.choice)
      if (!place || (op.choice !== null && !choice) || !text(op.quote)) return null
      return { rev, state, why, op: { kind: 'decide', place, quote: op.quote, choice, decisionId: text(op.decisionId) ? op.decisionId : null, field: text(op.field) ? op.field : null, typed: text(op.typed) ? op.typed : null, ...(orNull(op.seen) ? { seen: op.seen } : {}) } }
    }
    case 'draft': {
      const base = isRow(op.base) && text(op.base.text) && orNull(op.base.translated) ? { text: op.base.text, translated: op.base.translated, ...(Array.isArray(op.base.sentences) && op.base.sentences.every(orNull) ? { sentences: op.base.sentences as Array<string | null> } : {}) } : null
      return text(op.text) && orNull(op.locale) ? { rev, state, why, op: { kind: 'draft', text: op.text, locale: op.locale, base, expected: expected(op.expected) } } : null
    }
    case 'discard': return { rev, state, why, op: { kind: 'discard', expected: expected(op.expected) } }
    case 'seen': return Array.isArray(op.ids) && op.ids.every(text) ? { rev, state, why, op: { kind: 'seen', ids: op.ids as string[] } } : null
    default: return null
  }
}

/** What the first version kept: choices by finding or words, fields by the words of their card. `unread`: entries that are none. */
export function readFirst(value: unknown): { fields: Array<Omit<StoredField, 'place' | 'rev'> & { place: Place | null }>; ops: StoredPending[]; unread: number } {
  const out = { fields: [] as ReturnType<typeof readFirst>['fields'], ops: [] as StoredPending[], unread: 0 }
  if (value === null) return out
  if (!isRow(value)) return { ...out, unread: 1 }
  const ops = value.ops === undefined ? [] : Array.isArray(value.ops) ? value.ops : [null], fields = value.fields === undefined ? {} : isRow(value.fields) ? value.fields : { '': null }
  for (const item of ops) {
    const op = isRow(item) && isRow(item.op) ? item.op : null, rev = isRow(item) && count(item.rev) ? item.rev : null
    if (op && rev !== null && op.kind === 'draft' && text(op.text) && orNull(op.locale)) out.ops.push({ rev, state: 'waiting', why: null, op: { kind: 'draft', text: op.text, locale: op.locale, base: null, expected: undefined } })
    else if (op && rev !== null && op.kind === 'discard') out.ops.push({ rev, state: 'waiting', why: null, op: { kind: 'discard', expected: undefined } })
    else if (op && rev !== null && op.kind === 'decide') {
      const span = readSpan(op.span), choice = op.choice === null ? null : readChoice(op.choice)
      const place: Place | null = span ? { kind: 'span', span } : op.span === null && op.issueId === null ? { kind: 'whole' } : null
      if (place && (op.choice === null || choice)) out.ops.push({ rev, state: 'waiting', why: null, op: { kind: 'decide', place, quote: span?.quote ?? '', choice, decisionId: null, field: null, typed: null } })
      else if (!(op.issueId !== null && choice)) out.unread++
      // About a finding: its words are kept, the place is asked for.
      else if (choice.kind === 'instruct' || choice.kind === 'edit') out.fields.push({ place: null, part: choice.kind === 'edit' ? 'edit' : 'ask', value: choice.kind === 'edit' ? choice.text : choice.instruction, quote: '', at: 0 })
      else out.unread++
    } else out.unread++
  }
  for (const [name, value_] of Object.entries(fields)) {
    if (!text(value_)) { out.unread++; continue }
    if (name === 'whole') { out.fields.push({ place: { kind: 'whole' }, part: 'ask', value: value_, quote: '', at: 0 }); continue }
    const card = /^(?:issue:\w+:-?\d+:)?sentence:\d+:([\s\S]*)\/(ask|edit)$/.exec(name) ?? /^selection:[^:]*:([\s\S]*)\/(ask|edit)$/.exec(name)
    if (card) out.fields.push({ place: null, part: card[2] as 'ask' | 'edit', value: value_, quote: card[1], at: 0 })
    else out.unread++
  }
  return out
}
