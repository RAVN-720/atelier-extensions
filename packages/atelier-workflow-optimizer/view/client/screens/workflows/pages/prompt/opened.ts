import { useMemo, useRef } from 'react'
import type { PromptView } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import { align, follow, samePlace, sentencesOf, type Place } from './align'
import type { Unsent } from './store'

/** A card that is open: what it is about, in the text it was opened on. */
export interface Opened { place: Place; texts: readonly string[]; id?: string }
export interface OpenedAt {
  /** Where that is now. */
  place: Place | null
  /** It is nowhere, and these words were typed in it. */
  lost: Unsent[] | null
  /** It is nowhere and nothing was typed. */
  gone: boolean
}
export function useOpened(opened: Opened | null, view: PromptView | null, unsent: readonly Unsent[]): OpenedAt {
  const last = useRef<{ of: Opened | null; ids: string[] }>({ of: null, ids: [] })
  const found = useMemo(() => opened && view ? follow(opened.place, opened.texts, view) : null, [opened, view])
  if (!opened || !found) return { place: null, lost: null, gone: false }
  if (typeof found === 'object') {
    last.current = { of: opened, ids: unsent.filter(item => item.place && !item.why && item.value.trim() && samePlace(item.place, found.place)).map(item => item.id) }
    return { place: found.place, lost: null, gone: false }
  }
  const words = last.current.of === opened ? unsent.filter(item => last.current.ids.includes(item.id)) : []
  return { place: null, lost: words.length ? words : null, gone: !words.length }
}

/** A name for each sentence that stays with it while the text around it changes, so its card stays the same element. */
export function useSentenceIds(view: PromptView | null): readonly number[] {
  const known = useRef<{ texts: readonly string[]; ids: number[]; next: number }>({ texts: [], ids: [], next: 0 })
  if (!view) return known.current.ids
  const texts = sentencesOf(view), was = known.current
  if (texts !== was.texts) {
    let { next } = was
    const ids: number[] = []
    align(was.texts, texts).forEach((spot, index) => { if (typeof spot === 'number') ids[spot] = was.ids[index] })
    known.current = { texts, ids: texts.map((_, index) => ids[index] ?? next++), next }
  }
  return known.current.ids
}
