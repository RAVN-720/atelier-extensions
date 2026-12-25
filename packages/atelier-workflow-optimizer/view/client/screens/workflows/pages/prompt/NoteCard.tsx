import { Input, Pressable, MultilineInput } from '../../../../../../../../view-ui/Controls'
import { Dialog } from '../../../../../../../../view-ui/Overlay'
import { Button } from '../../../../../renderer/components/scene/controls'
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import { ArrowRight, ArrowUp, Boxes, Braces, Check, ChevronDown, CircleDot, FileText, Folder, Globe, Pencil, Plus, Route, Sparkles, Ticket, Trash2, Workflow, type LucideIcon } from 'lucide-react'
import type { PromptDestination, PromptIssue, PromptIssueKind, PromptLayerKey, PromptMoveTarget } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import { resolveText } from '../../../../../../../../view-ui/localized-text'
import { ESCAPE, useEscape } from '../escape'
import { SHARP } from '../../../../../renderer/components/scene/icons'
import type { WorkflowPageMessages } from '../messages'
import { outcomeOf, sameDestination, type Choice } from './document'
import type { Unsent } from './store'

const flag = (on: boolean) => on ? '' : undefined
export const LAYER_ICONS: Record<PromptLayerKey, LucideIcon> = { global: Globe, atelier: Boxes, project: Folder, workflow: Workflow, step: CircleDot, skill: Sparkles, doc: FileText, schema: Braces, task: Ticket, routing: Route }
const ORDER: PromptLayerKey[] = ['global', 'atelier', 'project', 'workflow', 'step', 'skill', 'doc', 'schema', 'task', 'routing']

/** Places by layer, from the widest to the narrowest; a new skill follows the others. */
export const orderedDestinations = (destinations: readonly PromptDestination[]): PromptDestination[] =>
  destinations.map((place, index) => ({ place, index })).sort((a, b) => ORDER.indexOf(a.place.layer) - ORDER.indexOf(b.place.layer) || Number(a.place.layer === 'skill' && !a.place.id) - Number(b.place.layer === 'skill' && !b.place.id) || a.index - b.index).map(item => item.place)
/** The name beside the layer: only where a layer has several places. */
export function placeName(place: PromptMoveTarget & { names?: PromptDestination['names'] }, locales: readonly string[], text: WorkflowPageMessages): string | null {
  if (place.layer === 'skill' && !place.id) return place.name ?? text.newSkill
  if (place.layer !== 'step' && place.layer !== 'skill') return null
  return resolveText('name', place.name ?? '', { texts: { name: place.names ?? {} } }, locales).text || null
}

/** Where the waiting change takes a sentence, as its card says it. */
export function outcomeText(outcome: ReturnType<typeof outcomeOf>, destinations: readonly PromptDestination[], locales: readonly string[], text: WorkflowPageMessages): string | null {
  if (!outcome) return null
  if (outcome.kind === 'handover') return text.handedOver
  const name = placeName({ ...outcome.target, names: destinations.find(place => sameDestination(place, outcome.target))?.names }, locales, text) ?? (outcome.target.layer === 'doc' ? outcome.target.name : null)
  return `${text.moveTo(text.layer[outcome.target.layer])}${name ? ` ${name}` : ''}`
}

export interface NoteProps {
  issue: PromptIssue | null
  choice: Choice | null
  /** Why 優化 left it as it is; said where the finding's reason is. */
  skipped?: string | null
  destinations: readonly PromptDestination[]
  /** The text an edit starts from. */
  source: string
  locale: string | null
  editable: boolean
  disabled: boolean
  text: WorkflowPageMessages
  locales: readonly string[]
  /** A choice was made, an input was focused, the list was opened: the card stays. */
  onPin: () => void
  /** `part`: the half-typed words the choice is made of; they are done with once the host has them. */
  onChoose: (choice: Choice | null, part: Unsent['part'] | null) => void
  onEditing?: (on: boolean) => void
  /** Resume this saved rewrite, even if another field's card was already mounted. */
  resumeEdit?: string
  /** Half-typed words of this place: they outlive the card. */
  typed: (part: Unsent['part']) => string | undefined
  onType: (part: Unsent['part'], value: string | null) => void
  /** Where applying the waiting change takes these words; said where the finding's reason is. */
  outcome?: string | null
}

/** What a card lets the person decide, as state and the parts the two layouts arrange. */
export function useNote({ issue, choice, destinations, source, locale, text, locales, disabled, onPin, onChoose, onEditing, typed, onType, resumeEdit }: NoteProps) {
  const [listing, setListing] = useState(false)
  const [rewriting, setRewriting] = useState(false)
  const resumed = useRef<string | undefined>(undefined), editingChanged = useRef(onEditing)
  editingChanged.current = onEditing
  useEffect(() => {
    if (resumeEdit) { setRewriting(true); editingChanged.current?.(true) }
    else if (resumed.current) setRewriting(false)
    resumed.current = resumeEdit
  }, [resumeEdit])
  const asked = typed('ask')
  const setEditing = (value: boolean) => { setRewriting(value); onEditing?.(value) }
  const places = orderedDestinations(destinations)
  const target = issue && (issue.kind === 'layering' || issue.kind === 'contradiction') ? issue.target : null
  const known = target && (places.find(place => sameDestination(place, target)) ?? null)
  const moveTo = choice?.kind === 'move' ? choice.target ?? target : null
  const label = (place: PromptMoveTarget | null) => {
    if (!place) return text.moveTo('')
    const found = places.find(item => sameDestination(item, place)), name = placeName({ ...place, names: found?.names }, locales, text)
    return { layer: text.moveTo(text.layer[place.layer]), name: place.layer === 'doc' ? place.name : name }
  }
  const choose = (next: Choice | null, part: Unsent['part'] | null = null) => { if (!disabled) onChoose(next, part) }
  const editing = rewriting ? typed('edit') ?? (choice?.kind === 'edit' ? choice.text : source) : null
  /** The same choice again takes it back. */
  const toggle = (kind: 'move' | 'keep' | 'delete') => choose(choice?.kind === kind ? null : { kind })
  const send = () => { const value = (asked ?? '').trim(); if (asked !== undefined) choose(value ? { kind: 'instruct', instruction: value } : null, 'ask') }
  return {
    listing, editing, places, target, known, moveTo, label, choose, toggle, setEditing, setListing,
    openList: () => { setListing(value => !value); onPin() },
    moveHere: (place: PromptDestination) => { setListing(false); choose({ kind: 'move', target: { layer: place.layer, id: place.id, name: place.name } }) },
    edit: () => { setEditing(true); setListing(false); onPin() },
    finish: () => {
      const value = (editing ?? '').trim()
      setEditing(false)
      if (!value || value === source) { onType('edit', null); choose(null) } else { onType('edit', value); choose({ kind: 'edit', text: value, locale }, 'edit') }
    },
    cancel: () => { onType('edit', null); setEditing(false) },
    type: (value: string) => onType('edit', value),
    askValue: asked ?? (choice?.kind === 'instruct' ? choice.instruction : ''), setAsk: (value: string) => onType('ask', value), send
  }
}

/** Telling the agent. Enter sends, unless it belongs to an input method. */
export function AskField({ value, placeholder, label, on, disabled, onChange, onSend, onFocus, sendLabel }: { value: string; placeholder: string; label: string; sendLabel: string; on: boolean; disabled?: boolean; onChange: (value: string) => void; onSend: () => void; onFocus?: () => void }) {
  const composing = useRef(false)
  const key = (event: KeyboardEvent) => { if (event.key === 'Enter' && !composing.current && !event.nativeEvent.isComposing) { event.preventDefault(); onSend() } }
  return <div className="wfp-ask" data-on={flag(on)}>
    <Input type="text" aria-label={label} placeholder={placeholder} value={value} readOnly={disabled} onChange={event => onChange(event.target.value)} onKeyDown={key} onFocus={onFocus} onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}/>
    <Pressable type="button" aria-label={sendLabel} onClick={onSend}><ArrowUp size={16} strokeWidth={2} {...SHARP}/></Pressable>
  </div>
}

function ChoiceButton({ icon: Icon, on, onClick, children, label }: { icon: LucideIcon; on: boolean; onClick: () => void; children: ReactNode; label?: string }) {
  return <Pressable type="button" data-on={flag(on)} aria-pressed={on} aria-label={label} onClick={onClick}><Icon size={15} strokeWidth={1.8} {...SHARP}/><span>{children}</span></Pressable>
}

export function PlaceList({ note, text, locales, open }: { note: ReturnType<typeof useNote>; text: WorkflowPageMessages; locales: readonly string[]; open: boolean }) {
  return <div className="wfp-places" data-in={flag(open)}>{open && note.places.map(place => {
    const Icon = place.layer === 'skill' && !place.id ? Plus : LAYER_ICONS[place.layer], name = placeName(place, locales, text)
    return <Pressable key={`${place.layer}:${place.id ?? ''}`} type="button" data-on={flag(sameDestination(note.moveTo, place))} onClick={() => note.moveHere(place)}><Icon size={15} strokeWidth={1.7} {...SHARP}/><span>{text.layer[place.layer]}</span>{name && <b>{name}</b>}</Pressable>
  })}</div>
}

export function Rewrite({ note, text, label }: { note: ReturnType<typeof useNote>; text: WorkflowPageMessages; label: string }) {
  return <div className="wfp-rewrite"><MultilineInput aria-label={label} value={note.editing ?? ''} onChange={event => note.type(event.target.value)}/><footer><Button type="button" onClick={note.finish}>{text.done}</Button><Button type="button" data-quiet="" onClick={note.cancel}>{text.cancel}</Button></footer></div>
}

const MARKED: ReadonlySet<PromptIssueKind> = new Set(['layering', 'contradiction'])
/** The card under the words it is about. */
export function NoteCard({ on, selection, cardRef, onEnter, onLeave, ...props }: NoteProps & { on: boolean; selection?: boolean; cardRef?: Ref<HTMLDivElement>; onEnter?: () => void; onLeave?: () => void }) {
  const { issue, choice, text, locales, editable } = props, note = useNote(props)
  const moving = note.label(note.moveTo ?? (issue && MARKED.has(issue.kind) ? note.target : null))
  const can = !!note.target && !!issue && issue.action === 'move'
  const about = issue ? text.issue[issue.kind] : selection ? text.selection : text.sentence
  useEscape(ESCAPE.rewrite, on && (note.editing !== null || note.listing), () => { if (note.editing !== null) note.setEditing(false); else note.setListing(false) })
  const words = typeof moving === 'string' ? moving : <>{moving.layer}{moving.name && <b>{moving.name}</b>}</>
  return <Dialog ref={cardRef} className="wfp-note" data-kind={issue?.kind ?? 'plain'} data-on={flag(on)} data-editing={flag(note.editing !== null)} data-listing={flag(note.listing)} aria-label={about} inert={!on || undefined} onMouseEnter={onEnter} onMouseLeave={onLeave} style={{} as CSSProperties}>
    {(issue || props.skipped || props.outcome) && <p className="wfp-reason"><b>{about}</b><span>{props.skipped ?? props.outcome ?? issue!.reason}</span></p>}
    {editable && <>
      <div className="wfp-choices">
        {can ? <span className="wfp-split"><ChoiceButton icon={ArrowRight} on={choice?.kind === 'move'} onClick={() => note.toggle('move')}>{words}</ChoiceButton><Pressable type="button" className="wfp-chevron" aria-label={text.otherLayers} aria-expanded={note.listing} onClick={note.openList}><ChevronDown size={15} strokeWidth={2} {...SHARP}/></Pressable></span>
          : <ChoiceButton icon={ArrowRight} on={choice?.kind === 'move'} onClick={note.openList}>{choice?.kind === 'move' && typeof moving !== 'string' ? `${moving.layer}${moving.name ? ` ${moving.name}` : ''}` : text.moveTo('')}</ChoiceButton>}
        {issue && <ChoiceButton icon={Check} on={choice?.kind === 'keep'} onClick={() => note.toggle('keep')}>{text.keep}</ChoiceButton>}
        <ChoiceButton icon={Pencil} on={choice?.kind === 'edit'} onClick={note.edit}>{text.edit}</ChoiceButton>
        <ChoiceButton icon={Trash2} on={choice?.kind === 'delete'} onClick={() => note.toggle('delete')}>{text.remove}</ChoiceButton>
      </div>
      <AskField value={note.askValue} placeholder={text.askHow} label={selection ? text.askSelection : text.askSentence} sendLabel={text.sendToAgent} on={choice?.kind === 'instruct'} disabled={props.disabled} onChange={note.setAsk} onSend={note.send} onFocus={props.onPin}/>
      <PlaceList note={note} text={text} locales={locales} open={note.listing}/>
      <Rewrite note={note} text={text} label={selection ? text.editSelection : text.editSentence}/>
    </>}
  </Dialog>
}
