import { Pressable, MultilineInput } from '../../../../../../../../view-ui/Controls'
import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import type { PromptView } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import { SHARP } from '../../../../../renderer/components/scene/icons'
import type { WorkflowPageMessages } from '../messages'
import type { Choice } from './document'
import type { Clash, PromptState, PromptStore, Unsent, Why } from './store'
import { promptSentences } from '../../../../../shared/prompt-spans'

/** On screen for this long, in a window that is looked at, is seen. */
const SEEN = 2000

export const choiceName = (choice: Choice, text: WorkflowPageMessages): string => text.dropChoice[choice.kind]
export const choiceWords = (choice: Choice): string => choice.kind === 'edit' ? choice.text : choice.kind === 'instruct' ? choice.instruction : ''

/** Choices whose words are gone: said once, and kept in front of the reader until they go on. */
function useDropped(view: PromptView, store: PromptStore, on: boolean): [PromptView['dropped'], () => void] {
  const [shown, setShown] = useState<PromptView['dropped']>([]), ids = view.dropped.map(item => item.id).join()
  useEffect(() => {
    if (!on) { setShown([]); return }
    if (!view.dropped.length) return
    setShown(before => [...before, ...view.dropped.filter(item => !before.some(known => known.id === item.id))])
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = () => { clearTimeout(timer); if (document.visibilityState === 'visible') timer = setTimeout(() => store.seeDropped(view.dropped.map(item => item.id)), SEEN) }
    look()
    document.addEventListener('visibilitychange', look)
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', look) }
  }, [ids, on, store])
  return [shown, () => setShown([])]
}

/** What can be done with words, or a choice, that have no place of their own any more. */
export function Settle({ id, why, spots, spoken, store, text, onDone }: { id: string; why: Why; spots: readonly number[]; /** There are words to hand on. */ spoken: boolean; store: PromptStore; text: WorkflowPageMessages; onDone?: () => void }) {
  const act = (run: () => void) => () => { run(); onDone?.() }
  return <div className="wfp-settle">
    {why === 'unsure' && spots.map(spot => <Pressable key={spot} type="button" onClick={act(() => store.settleAt(id, spot))}>{text.nthSentence(spot + 1)}</Pressable>)}
    {why === 'other' && <Pressable type="button" onClick={act(() => store.insist(id))}>{text.keepEdit}</Pressable>}
    {spoken && <Pressable type="button" onClick={act(() => store.rescue(id, text.rescue))}>{text.toWhole}</Pressable>}
    <Pressable type="button" onClick={act(() => { store.drop(id); store.dropHeld(id) })}>{text.throwAway}</Pressable>
  </div>
}
const reason = (why: Why | null, text: WorkflowPageMessages) => why === 'gone' ? text.sentenceChanged : why === 'unsure' ? text.sentenceUnsure : why === 'other' ? text.decidedElsewhere : text.choiceRefused

/** Everything that waits for the person and has no card on the page: nothing that was typed is out of reach. */
export function Leftovers({ view, prompt, on, hidden, onOpen, text, className }: {
  view: PromptView; prompt: PromptState & { store: PromptStore }; on: boolean
  /** Shown elsewhere on the page. */
  hidden: (item: Unsent) => boolean; onOpen: (item: Unsent) => void; text: WorkflowPageMessages; className: string
}) {
  const { store, unsent, held, unread, clash } = prompt, [dropped, forget] = useDropped(view, store, on)
  const words = unsent.filter(item => item.value.trim() && (item.why || !item.place || item.place.kind === 'span' || (item.place && store.field(item.place, item.part)?.id !== item.id)) && !hidden(item))
  const mine = clash ? changedLines(clash) : []
  if (!dropped.length && !words.length && !held.length && !unread && !clash) return null
  return <div className={className} role="status">
    {dropped.map(item => <p key={item.id} data-append-key={item.id}>{text.dropped(choiceName(item.choice, text), item.quote, item.reason)}</p>)}
    {clash && <div className="wfp-leftover"><p><small>{text.mineKept}</small></p>{(mine.length ? mine : [clash.text.slice(0, 400)]).map((line, index) => <p key={index}>{line}</p>)}</div>}
    {words.map(item => <div key={item.id} data-append-key={item.id} className="wfp-leftover"><p>{item.quote && <q>{item.quote}</q>}{(item.why || !item.place) && <small>{reason(item.why ?? 'gone', text)}</small>}</p><p>{item.value}</p>
      {item.why || !item.place ? <Settle id={item.id} why={item.why ?? 'gone'} spots={item.spots} spoken store={store} text={text}/> : <div className="wfp-settle"><Pressable type="button" onClick={() => onOpen(item)}>{text.goOn}</Pressable><Pressable type="button" onClick={() => store.drop(item.id)}>{text.throwAway}</Pressable></div>}
    </div>)}
    {held.map(item => <div key={item.id} data-append-key={item.id} className="wfp-leftover"><p>{choiceName(item.choice, text)}{item.quote && <q>{item.quote}</q>}<small>{reason(item.why, text)}</small></p>{choiceWords(item.choice) && <p>{choiceWords(item.choice)}</p>}
      <Settle id={item.id} why={item.why} spots={item.spots} spoken={!!choiceWords(item.choice)} store={store} text={text}/>
    </div>)}
    {unread > 0 && <p>{text.unread(unread)}</p>}
    {(dropped.length > 0 || unread > 0) && <Pressable type="button" className="wfp-dropped-close" aria-label={text.close} onClick={() => { forget(); store.readUnread() }}><X size={14} strokeWidth={2} {...SHARP}/></Pressable>}
  </div>
}
/** The sentences of an edit that its base does not have. */
function changedLines({ text, base }: Clash): string[] {
  const cut = (value: string) => promptSentences(value).map(({ start, end }) => value.slice(start, end)), known = new Set(base ? cut(base.translated ?? base.text) : [])
  return base ? cut(text).filter(line => !known.has(line)) : []
}
/** Half-typed words whose sentence changed under them. */
export function LostWords({ items, quote, store, text, onDone }: { items: readonly Unsent[]; quote: string; store: PromptStore; text: WorkflowPageMessages; onDone: () => void }) {
  return <>
    <p className="wfp-reason"><b>{reason(items[0]?.why ?? 'gone', text)}</b><span>{quote}</span></p>
    {items.map(item => <div key={item.id} data-append-key={item.id} className="wfp-lost-words">
      <MultilineInput aria-label={text.lostWords} value={item.value} onChange={event => store.retype(item.id, event.target.value)}/>
      <Settle id={item.id} why={item.why ?? 'gone'} spots={item.spots} spoken store={store} text={text} onDone={items.length > 1 ? undefined : onDone}/>
    </div>)}
  </>
}
