import { Pressable } from '../../../../../../../../view-ui/Controls'
import { Drawer } from '../../../../../../../../view-ui/Overlay'
import { List, ListItem } from '../../../../../../../../view-ui/Layout'
import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import type { PromptDestination, PromptLayerKey, PromptTargetKind } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import { ESCAPE, useEscape } from '../escape'
import { SHARP } from '../../../../../renderer/components/scene/icons'
import { sameDestination } from './document'
import { AskField, LAYER_ICONS, placeName, Rewrite, useNote, type NoteProps } from './NoteCard'
import { Ripple } from './ScoreColumn'

const flag = (on: boolean) => on ? '' : undefined
/** The layers people move text between first; the rest follow below the fold. */
const LAYERS: PromptLayerKey[] = ['project', 'workflow', 'step', 'skill', 'doc', 'schema', 'global', 'atelier', 'task', 'routing']
/** A sheet let go past this much of its height, or thrown faster than this, closes. */
const CLOSE_AT = .35, CLOSE_SPEED = .6

/** A sheet over the whole page: nothing behind it can be reached, it can be thrown down, and the focus goes back where it was. */
export function SheetLayer({ label, kind = 'plain', editing = false, onEscape, onClose, text, children }: { label: string; kind?: string; editing?: boolean; /** Escape closes something inside first. */ onEscape?: () => boolean; onClose: () => void; text: NoteProps['text']; children: (leave: () => void) => ReactNode }) {
  const sheet = useRef<HTMLDivElement>(null), layerNode = useRef<HTMLDivElement>(null), drag = useRef<{ id: number; y: number; at: number; last: number; speed: number } | null>(null)
  const [leaving, setLeaving] = useState(false)
  const leave = () => {
    if (leaving) return
    setLeaving(true)
    if (sheet.current) sheet.current.style.transform = 'translateY(100%)'
    setTimeout(onClose, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 240)
  }
  useEscape(ESCAPE.sheet, true, () => { if (!onEscape?.()) leave() })
  // Nothing behind it can be reached, and the focus goes back where it was.
  useLayoutEffect(() => {
    const opener = document.activeElement, behind: Element[] = []
    for (let node: Element | null = layerNode.current; node && !node.classList.contains('wfp'); node = node.parentElement) {
      for (const other of node.parentElement?.children ?? []) if (other !== node && !other.hasAttribute('inert')) { other.setAttribute('inert', ''); behind.push(other) }
    }
    sheet.current?.focus({ preventScroll: true })
    return () => { for (const node of behind) node.removeAttribute('inert'); if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true }) }
  }, [])
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (!(event.target as Element).closest('.wfp-grabber, .wfp-quote') || leaving) return
    drag.current = { id: event.pointerId, y: event.clientY, at: event.timeStamp, last: event.clientY, speed: 0 }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const now = drag.current
    if (!now || now.id !== event.pointerId) return
    const dy = event.clientY - now.y
    now.speed = (event.clientY - now.last) / Math.max(1, event.timeStamp - now.at)
    now.last = event.clientY
    now.at = event.timeStamp
    event.currentTarget.style.transition = 'none'
    // It follows the finger down and resists being pulled up.
    event.currentTarget.style.transform = `translateY(${dy > 0 ? dy : dy * .2}px)`
  }
  const up = (event: PointerEvent<HTMLDivElement>) => {
    const now = drag.current
    if (!now || now.id !== event.pointerId) return
    drag.current = null
    event.currentTarget.style.transition = ''
    if (now.speed > CLOSE_SPEED || (now.speed > -.1 && event.clientY - now.y > event.currentTarget.offsetHeight * CLOSE_AT)) leave()
    else event.currentTarget.style.transform = ''
  }
  return <div ref={layerNode} className="wfp-sheet-layer" data-leaving={flag(leaving)}>
    <Pressable type="button" className="wfp-scrim" aria-label={text.closeSheet} onClick={leave}/>
    <Drawer ref={sheet} className="wfp-sheet" data-kind={kind} data-editing={flag(editing)} aria-modal="true" aria-label={label} tabIndex={-1}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={event => {
        if (event.key !== 'Tab') return
        const list = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input, textarea')].filter(control => control.getClientRects().length), at = list.indexOf(document.activeElement as HTMLElement)
        if (event.shiftKey ? at <= 0 : at === list.length - 1) { event.preventDefault(); list.at(event.shiftKey ? -1 : 0)?.focus() }
      }}>
      <i className="wfp-grabber"/>
      {children(leave)}
    </Drawer>
  </div>
}

/** The card of a place at fault, a sentence or a selection, as a sheet. */
export function PhoneSheet(props: NoteProps & { selection?: boolean; quote: string; /** Where the text is now. */ layer: PromptTargetKind; onClose: () => void }) {
  const [editing, setEditing] = useState<(() => void) | null>(null)
  return <SheetLayer label={props.issue ? props.text.issue[props.issue.kind] : props.selection ? props.text.selection : props.text.sentence} kind={props.issue?.kind} editing={!!editing} onEscape={() => { editing?.(); return !!editing }} onClose={props.onClose} text={props.text}>{leave => <SheetNote {...props} leave={leave} onRewrite={setEditing}/>}</SheetLayer>
}
function SheetNote({ quote, layer, leave, onRewrite, ...props }: NoteProps & { selection?: boolean; quote: string; layer: PromptTargetKind; leave: () => void; onRewrite: (close: (() => void) | null) => void }) {
  const { issue, choice, text, locales, editable } = props, note = useNote(props)
  const start = choice?.kind === 'move' ? note.moveTo : note.target
  const [picked, setPicked] = useState<PromptLayerKey | null>(start?.layer ?? null)
  const [place, setPlace] = useState<PromptDestination | null>(note.places.find(item => sameDestination(item, start)) ?? null)
  const rewriting = note.editing !== null
  useLayoutEffect(() => { onRewrite(rewriting ? () => () => note.setEditing(false) : null) }, [rewriting])
  const places = (key: PromptLayerKey) => note.places.filter(item => item.layer === key)
  const pick = (key: PromptLayerKey) => { const options = places(key); setPicked(key); setPlace(options.length === 1 ? options[0] : options.find(item => sameDestination(item, start)) ?? null) }
  const name = place ? placeName(place, locales, text) : picked && note.target && picked === note.target.layer ? placeName(note.target, locales, text) : null
  const suggested = !!start && picked === start.layer && (!place || sameDestination(place, start))
  const apply = () => {
    if (!picked || (!place && !suggested)) return
    note.choose(place && !sameDestination(place, note.target) ? { kind: 'move', target: { layer: place.layer, id: place.id, name: place.name } } : note.target && suggested ? { kind: 'move' } : { kind: 'move', target: { layer: place!.layer, id: place!.id, name: place!.name } })
    leave()
  }
  return <>
      <p className="wfp-quote">{quote}</p>
      {note.editing !== null ? <Rewrite note={note} text={text} label={text.editSentence}/> : <>
        {editable && <>
          <AskField value={note.askValue} placeholder={text.askHow} label={props.selection ? text.askSelection : text.askSentence} sendLabel={text.sendToAgent} on={choice?.kind === 'instruct'} disabled={props.disabled} onChange={note.setAsk} onSend={() => { note.send(); leave() }}/>
          <div className="wfp-sheet-more"><Pressable type="button" data-on={flag(choice?.kind === 'edit')} onClick={note.edit}><Pencil size={17} strokeWidth={1.7} {...SHARP}/><span>{text.edit}</span></Pressable><Pressable type="button" data-on={flag(choice?.kind === 'delete')} onClick={() => { note.toggle('delete'); leave() }}><Trash2 size={17} strokeWidth={1.7} {...SHARP}/><span>{text.remove}</span></Pressable></div>
          <h3>{text.whichLayer}</h3>
          <List className="wfp-layers">{LAYERS.filter(key => key === layer || places(key).length).map(key => {
            const Icon = LAYER_ICONS[key], options = places(key), open = picked === key && options.length > 1
            return [<ListItem key={key} data-current={flag(key === layer)} data-picked={flag(picked === key)}><Pressable type="button" aria-pressed={picked === key} disabled={!options.length} onClick={() => pick(key)}><Icon size={17} strokeWidth={1.7} {...SHARP}/><span>{text.layer[key]}</span>{key === layer && picked !== key && <small>{text.here}</small>}</Pressable></ListItem>,
              ...(open && !(issue && suggested) ? options.map(option => <ListItem key={`${key}:${option.id ?? ''}`} className="wfp-layer-place" data-picked={flag(sameDestination(option, place))}><Pressable type="button" aria-pressed={sameDestination(option, place)} onClick={() => setPlace(option)}><span>{placeName(option, locales, text)}</span></Pressable></ListItem>) : [])]
          })}</List></>}
        {(issue || props.skipped || props.outcome) && <p className="wfp-why">{props.skipped ?? props.outcome ?? issue!.reason}</p>}
        {name && <b className="wfp-own">{name}</b>}
        {editable && <>
          <div className="wfp-sheet-actions">{issue ? <Pressable type="button" className="wfp-ghost" data-on={flag(choice?.kind === 'keep')} onClick={() => { note.toggle('keep'); leave() }}>{text.keepHere}</Pressable> : <Pressable type="button" className="wfp-ghost" onClick={leave}>{text.cancel}</Pressable>}
            <Pressable type="button" className="wfp-cta wfp-cta-framed" aria-disabled={!(place || suggested) || undefined} onClick={apply}><Ripple/><span>{text.moveThere}</span></Pressable></div>
        </>}
      </>}
  </>
}
