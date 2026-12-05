import { useState, type KeyboardEvent } from 'react'
import type { OwnerSummary } from '../../shared/contracts/owners'

/** A mention may start the text or follow whitespace or opening punctuation (same leads as `parseOwnerMentions`). */
const LEAD = /[\s(（，,。:：]/
const BREAK = /[\s@]/

export interface MentionToken { start: number; end: number; query: string; tail: string }

/** The `@token` the caret sits in: `start` is the `@`, `end` the caret, `query` the text between `@` and the caret. */
export function mentionTokenAt(text: string, caret: number): MentionToken | null {
  let from = caret
  while (from > 0 && !BREAK.test(text[from - 1])) from--
  const at = from - 1
  if (at < 0 || text[at] !== '@' || (at > 0 && !LEAD.test(text[at - 1]))) return null
  return { start: at, end: caret, query: text.slice(from, caret), tail: /^[\w.-]*/.exec(text.slice(caret))![0] }
}

/** Prefix matches on handle or name first, then substring matches; case-insensitive, list order kept within each group. */
export function matchOwners(owners: readonly OwnerSummary[], query: string): OwnerSummary[] {
  const q = query.toLowerCase()
  if (!q) return [...owners]
  const prefix: OwnerSummary[] = [], substring: OwnerSummary[] = []
  for (const owner of owners) {
    const handle = owner.handle.toLowerCase(), name = owner.name.toLowerCase()
    if (handle.startsWith(q) || name.startsWith(q)) prefix.push(owner)
    else if (handle.includes(q) || name.includes(q)) substring.push(owner)
  }
  return [...prefix, ...substring]
}

/** Complete the handle at the caret, preserving adjacent words, then insert a separator. */
export function insertMention(text: string, token: MentionToken, handle: string): { text: string; caret: number } {
  const continuation = handle.toLowerCase().startsWith(token.query.toLowerCase()) ? handle.slice(token.query.length) : ''
  let consumed = 0
  while (consumed < continuation.length && consumed < token.tail.length && continuation[consumed].toLowerCase() === token.tail[consumed].toLowerCase()) consumed++
  const after = text.slice(token.end + consumed)
  const mention = `@${handle}`
  const next = text.slice(0, token.start) + mention + (/^\s/.test(after) ? '' : ' ') + after
  return { text: next, caret: token.start + mention.length + 1 }
}

type Result = { handled: boolean; next?: { text: string; caret: number } }

/** Discord-style @owner picker state for one textarea. The caller owns the text and caret. */
export function useMentionAutocomplete({ text, caret, owners }: { text: string; caret: number; owners: OwnerSummary[] }) {
  const token = mentionTokenAt(text, caret)
  const matches = token ? matchOwners(owners, token.query) : []
  const key = token ? `${token.start}:${token.query}` : ''
  // Esc dismisses the token as typed; typing on or coming back to it reopens.
  const [dismissed, setDismissed] = useState<string | null>(null)
  if (dismissed !== null && key !== dismissed) setDismissed(null)
  const [pick, setPick] = useState({ key: '', index: 0 })
  const open = !!token && key !== dismissed && matches.length > 0
  const active = open && pick.key === key ? Math.min(pick.index, matches.length - 1) : 0

  const choose = (index: number) => {
    const owner = matches[index]
    return token && owner ? insertMention(text, token, owner.handle) : { text, caret }
  }
  const close = () => { if (token) setDismissed(key) }
  const highlight = (index: number) => setPick({ key, index })
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): Result => {
    // keyCode 229: Safari reports the Enter that confirms an IME candidate this way, after composition ends.
    if (!open || e.nativeEvent.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey) return { handled: false }
    const move = (step: number) => { e.preventDefault(); highlight((active + step + matches.length) % matches.length); return { handled: true } }
    switch (e.key) {
      case 'ArrowDown': return move(1)
      case 'ArrowUp': return move(-1)
      // Esc closes only the picker, not a sheet or dialog around the composer.
      case 'Escape': e.preventDefault(); e.stopPropagation(); close(); return { handled: true }
      case 'Tab': if (e.shiftKey) return { handled: false }
      // falls through
      case 'Enter': e.preventDefault(); e.stopPropagation(); return { handled: true, next: choose(active) }
      default: return { handled: false }
    }
  }
  return { open, query: token?.query ?? '', matches: open ? matches : [], active, onKeyDown, choose, close, highlight }
}
