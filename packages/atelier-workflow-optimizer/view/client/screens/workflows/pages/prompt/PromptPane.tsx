import { Pressable } from '../../../../../../../../view-ui/Controls'
import { Dialog } from '../../../../../../../../view-ui/Overlay'
import { Button } from '../../../../../renderer/components/scene/controls'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Check, Pencil } from 'lucide-react'
import type { PromptDecision, PromptSpan, PromptTarget } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import { LoadingSkeleton } from '../../../../../../../../view-ui/LoadingSkeleton'
import { useSustained } from '../../../../../../../../view-ui/useSustained'
import type { WorkflowPagesAPI } from '../api'
import { ESCAPE, useEscape } from '../escape'
import { SHARP } from '../../../../../renderer/components/scene/icons'
import { languageName, type WorkflowPageMessages } from '../messages'
import { issueAt, placeKey, placeOf, samePlace, sameSpan, sentencesOf, WHOLE, type Place } from './align'
import { Article } from './Article'
import { useOpened, useSentenceIds, type Opened } from './opened'
import { decisionOf, draftSentences, hasTranslation, languageOf, outcomeOf, proposalChanges, selectionDecisions, sentenceOfIssue, sentenceText, skippedReason, spanFrom, type Choice, type PromptLanguage } from './document'
import { placeAt, pointsOf, rangeOf } from './dom'
import { Editor, type EditorHandle } from './Editor'
import { AskField, NoteCard, outcomeText } from './NoteCard'
import { Leftovers, LostWords } from './Leftovers'
import { Merging } from './Merging'
import { settle as settleMerge, type Merge } from './merge'
import { openPage, type EditPage } from './page'
import { draftBehind, optimizeBlocked, ScoreColumn } from './ScoreColumn'
import type { Unsent } from './store'
import { usePrompt } from './usePrompt'
import { WholeInstructions } from './WholeInstructions'

const flag = (on: boolean) => on ? '' : undefined
const PEEK = 120, PEEK_NEXT = 160, LEAVE = 220
/** Room a card keeps from the page's lower edge. */
const EDGE = 12

export interface PromptPaneProps {
  api: WorkflowPagesAPI
  target: PromptTarget
  /** The pane is on screen. */
  on: boolean
  /** Read it already: its page is one step away. */
  wanted: boolean
  /** The versions of a skill cover the text. */
  covered?: boolean
  /** The name above a skill's text: in the reader's language, and as agents know it. */
  titles?: Record<PromptLanguage, string>
  language: PromptLanguage
  onLanguage: (language: PromptLanguage) => void
  revision?: number
  /** Nothing may start a run or carry one out now; choices are kept and sent later. */
  disabled: boolean
  offline: boolean
  canEdit: boolean
  text: WorkflowPageMessages
  locales: readonly string[]
  onChanged: () => void
}

/** Selected text whose card is open. */
interface Selected extends Opened { language: PromptLanguage }

/** Decisions about selected words are painted over the text: it keeps its shaping and its line breaks. */
function paint(article: HTMLElement | null, pick: PromptSpan | null, held: Array<{ span: PromptSpan; cut: boolean }>) {
  const registry = typeof CSS === 'undefined' ? undefined : CSS.highlights
  if (!registry || typeof Highlight === 'undefined') return
  const ranges = (spans: PromptSpan[]) => article ? spans.map(span => rangeOf(article, span)).filter(Boolean) as Range[] : []
  registry.set('wfp-pick', new Highlight(...ranges(pick ? [pick] : [])))
  registry.set('wfp-cut', new Highlight(...ranges(held.filter(item => item.cut).map(item => item.span))))
  registry.set('wfp-set', new Highlight(...ranges(held.filter(item => !item.cut).map(item => item.span))))
}

export function PromptPane({ api, target, on, wanted, covered = false, titles, language: wantedLanguage, onLanguage, revision, disabled, offline, canEdit, text, locales, onChanged }: PromptPaneProps) {
  const document_ = usePrompt(api, target, { wanted, active: on, revision, offline, onChanged })
  const { view, state, store, unsent } = document_
  const root = useRef<HTMLDivElement>(null), articles = useRef<Record<PromptLanguage, HTMLElement | null>>({ o: null, p: null }), editor = useRef<EditorHandle>(null)
  const [peek, setPeek] = useState<Opened | null>(null)
  const [open, setOpen] = useState<Opened | null>(null)
  const [selected, setSelected] = useState<Selected | null>(null)
  const [resuming, setResuming] = useState<Unsent | null>(null)
  const [merging, setMerging] = useState<Merge | null>(null)
  const [page, setPage] = useState<EditPage | null>(null), editing = page !== null
  const [rewriting, setRewriting] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), selecting = useRef(false)
  const language = view ? languageOf(view, wantedLanguage) : 'o', editable = !!view?.editable && canEdit
  const reading = on && !covered && !editing
  const article = useCallback(() => articles.current[language], [language]), locked = useSustained(state === 'run', 1000)
  const refs = useMemo(() => ({ o: (node: HTMLElement | null) => { articles.current.o = node }, p: (node: HTMLElement | null) => { articles.current.p = node } }), [])
  const draft = useMemo(() => view ? draftSentences(view) : null, [view])
  const changes = useMemo(() => view && state === 'diff' ? { o: proposalChanges(view, 'o'), p: proposalChanges(view, 'p') } : null, [view, state])
  // A card follows its sentence through every newer text. Where that is gone, it stays with what was typed in it.
  const peekAt = useOpened(peek, view, unsent), openAt = useOpened(open, view, unsent), pickedAt = useOpened(selected, view, unsent), ids = useSentenceIds(view)
  const span = pickedAt.place?.kind === 'span' ? pickedAt.place.span : null, lost = reading && state !== 'run' ? pickedAt.lost ?? openAt.lost : null
  const about = reading && state !== 'run' && !selected ? peekAt.place ?? openAt.place : null, shown = about && view ? placeKey(view, about) : null
  const live = useRef({ state, selected, rewriting, reading, language, view, peek: peekAt.place, open: openAt.place, shown })
  live.current = { state, selected, rewriting, reading, language, view, peek: peekAt.place, open: openAt.place, shown }
  const opened = useCallback((place: Place): Opened => ({ place, texts: sentencesOf(live.current.view!), id: crypto.randomUUID() }), [])

  const settle = useCallback(() => { clearTimeout(timer.current); setPeek(null); setOpen(null); setSelected(null); setRewriting(false); setMerging(null); setResuming(null) }, [])
  // Leaving the pane leaves nothing open; what was typed is kept first.
  useEffect(() => {
    if (on && !covered) return
    editor.current?.flush()
    settle()
    setPage(null)
  }, [on, covered, settle])
  useEffect(() => () => clearTimeout(timer.current), [])
  useEffect(() => {
    if (peekAt.gone) setPeek(null)
    if (openAt.gone) { setOpen(null); setRewriting(false) }
    if (pickedAt.gone) setSelected(null)
  }, [peekAt.gone, openAt.gone, pickedAt.gone])
  useEffect(() => { if (merging && !draftBehind(document_)) setMerging(null) })

  const onPeek = useCallback((place: Place) => {
    const now = live.current
    clearTimeout(timer.current)
    if (now.state === 'run' || now.state === 'done' || now.selected || selecting.current || now.rewriting || (now.peek && samePlace(now.peek, place))) return
    timer.current = setTimeout(() => setPeek(opened(place)), now.peek ? PEEK_NEXT : PEEK)
  }, [opened])
  const onLeave = useCallback(() => { clearTimeout(timer.current); timer.current = setTimeout(() => setPeek(null), LEAVE) }, [])
  const pin = useCallback((place: Place) => { clearTimeout(timer.current); setOpen(opened(place)); setPeek(null) }, [opened])
  const onMark = useCallback((target: Place, event: { clientX: number; clientY: number } | null) => {
    const selection = getSelection()
    if (event && selection && !selection.isCollapsed) return
    const now = live.current, node = articles.current[now.language]
    // Words already decided open what was decided about them.
    const place = event && node ? placeAt(node, event.clientX, event.clientY) : null
    const held = place && now.view ? selectionDecisions(now.view).find(({ span }) => span!.locale === (now.language === 'p' ? now.view!.translation?.locale ?? null : null)
      && (place.sentence > span!.from.sentence || (place.sentence === span!.from.sentence && place.offset >= span!.from.offset))
      && (place.sentence < span!.to.sentence || (place.sentence === span!.to.sentence && place.offset <= span!.to.offset))) : null
    clearTimeout(timer.current)
    setPeek(null)
    setRewriting(false)
    if (held) { setOpen(null); setSelected({ ...opened({ kind: 'span', span: held.span! }), language: now.language }); return }
    setSelected(null)
    if (now.state !== 'run' && (now.view?.editable || (target.kind === 'sentence' && target.issue))) setOpen(now.open && samePlace(now.open, target) ? null : opened(target))
  }, [opened])

  // A free selection, made with the mouse or the keyboard, in either language.
  useEffect(() => {
    if (!on) return
    const grab = () => {
      selecting.current = false
      const now = live.current, node = articles.current[now.language], selection = getSelection()
      if (!now.reading || !now.view?.editable || !canEdit || !node || !selection || selection.isCollapsed || !selection.rangeCount || now.state === 'run' || now.state === 'diff') return
      const range = selection.getRangeAt(0)
      if (!node.contains(range.commonAncestorContainer)) return
      const points = pointsOf(node, range), span = points && spanFrom(now.view, now.language, points.from, points.to)
      if (!span || (now.selected?.place.kind === 'span' && sameSpan(now.selected.place.span, span))) return
      clearTimeout(timer.current)
      setPeek(null); setOpen(null); setRewriting(false)
      setSelected({ ...opened({ kind: 'span', span }), language: now.language })
    }
    let pending: ReturnType<typeof setTimeout> | undefined
    const down = (event: MouseEvent) => {
      clearTimeout(pending)
      const at = event.target instanceof Element ? event.target : null
      if (at && root.current?.contains(at) && at.closest('.wfp-article:not(.wfp-editor)')) selecting.current = true
      if (live.current.selected && !at?.closest('.wfp-selection')) setSelected(null)
    }
    const later = (delay: number) => { clearTimeout(pending); pending = setTimeout(grab, delay) }
    const up = () => { if (selecting.current) later(0) }
    // Keyboard and touch handles can move the range without firing a mouseup.
    const changed = () => { if (!selecting.current && !getSelection()?.isCollapsed) later(100) }
    document.addEventListener('mousedown', down)
    document.addEventListener('mouseup', up)
    document.addEventListener('selectionchange', changed)
    return () => {
      clearTimeout(pending)
      selecting.current = false
      document.removeEventListener('mousedown', down)
      document.removeEventListener('mouseup', up)
      document.removeEventListener('selectionchange', changed)
    }
  }, [on, canEdit, opened])

  // The card opens under the words it is about, or above them when there is no room.
  const at = useRef<[string, string] | null>(null)
  const place = useCallback(() => {
    // The extension runs in its own document. Measure the layer that positions the card.
    const page = root.current, node = article(), card = root.current?.querySelector<HTMLElement>('.wfp-note[data-on]')
    if (!page || !node || !card) return
    const words = selected ? span && rangeOf(node, span) : node.querySelector(`[data-m="${CSS.escape(shown ?? '')}"]`)
    const boxes = words ? [...words.getClientRects?.() ?? []].filter(box => box.width > 1) : []
    if (!boxes.length) {
      card.style.left = at.current?.[0] ?? `${node.offsetLeft}px`
      card.style.top = at.current?.[1] ?? `${node.offsetTop}px`
      return
    }
    const box = page.getBoundingClientRect(), scale = box.width / page.offsetWidth || 1, first = boxes[0], last = boxes[boxes.length - 1], width = card.offsetWidth, height = card.offsetHeight
    const right = Math.min(node.offsetLeft + node.offsetWidth, page.offsetWidth - EDGE)
    const x = Math.max(EDGE, Math.min((last.left - box.left) / scale - EDGE, right - width))
    const below = (last.bottom - box.top) / scale + 8, up = below + height > page.offsetHeight - EDGE
    const y = up ? (first.top - box.top) / scale - height - 6 : below
    card.style.left = `${x.toFixed(1)}px`
    card.style.top = `${Math.max(node.offsetTop, Math.min(y, page.offsetHeight - height - EDGE)).toFixed(1)}px`
    at.current = [card.style.left, card.style.top]
    card.style.transformOrigin = `${Math.max(0, Math.min(width, ((last.left + last.right) / 2 - box.left) / scale - x)).toFixed(0)}px ${up ? '100%' : '0'}`
  }, [article, selected, span, shown])
  useLayoutEffect(() => { if (on) place() })
  useEffect(() => {
    if (!on) return
    const node = article(), frame = { id: 0 }
    const later = () => { cancelAnimationFrame(frame.id); frame.id = requestAnimationFrame(place) }
    // The text settles into place after its entrance and once its face has loaded.
    const settled = setTimeout(later, 700)
    node?.addEventListener('scroll', later)
    window.addEventListener('resize', later)
    void document.fonts?.ready.then(later)
    const watch = typeof MutationObserver === 'undefined' ? null : new MutationObserver(later)
    if (root.current) watch?.observe(root.current, { subtree: true, attributes: true, attributeFilter: ['data-listing', 'data-editing'] })
    return () => { clearTimeout(settled); cancelAnimationFrame(frame.id); node?.removeEventListener('scroll', later); window.removeEventListener('resize', later); watch?.disconnect() }
  }, [on, article, place])
  const locale = language === 'p' ? view?.translation?.locale ?? null : null
  useLayoutEffect(() => {
    if (!on) return
    const held = view && state !== 'diff' ? selectionDecisions(view).filter(item => item.span!.locale === locale).map(item => ({ span: item.span!, cut: item.choice.kind === 'delete' })) : []
    paint(reading ? article() : null, selected && selected.language === language ? span : null, held)
    return () => paint(null, null, [])
  }, [on, reading, view, state, selected, span, language, locale, article])

  const close = useCallback(() => {
    const at = document.activeElement, mark = root.current?.contains(at) && at?.closest('.wfp-note') ? article()?.querySelector<HTMLElement>(`[data-m="${CSS.escape(live.current.shown ?? '')}"]`) : null
    settle()
    mark?.focus({ preventScroll: true })
  }, [settle, article])
  const stop = useCallback(() => { const typed = editor.current?.flush() ?? false; if (!typed) store.again(); setPage(null); return typed }, [store])
  useEscape(ESCAPE.prompt, on && editing, () => { stop(); root.current?.querySelector<HTMLElement>('.wfp-edit')?.focus({ preventScroll: true }) })
  useEscape(ESCAPE.card, on && !!(selected || shown || lost || merging), close)

  if (!view) return <div ref={root} className="wfp-prompt">{on && <div className="wfp-article" data-in="">{document_.readFailed ? <p role="alert">{text.promptUnread} <Button type="button" onClick={store.retry}>{text.retry}</Button></p> : <LoadingSkeleton label={text.prompt}/>}</div>}</div>

  const choose = (place: Place, choice: Choice | null, part: Unsent['part'] | null) => {
    if (place.kind !== 'span') pin(place)
    const held = place.kind === 'span' ? view.decisions.find(decision => sameSpan(place.span, decision.span)) : place.kind === 'sentence' ? decisionOf(view, place.sentence, issueAt(view, place)) : undefined
    if (!choice) { if (held) store.takeOff(held) } else store.decide(place, choice, part ? store.field(place, part)?.id ?? null : null)
  }
  const toggleEditing = () => {
    if (editing) { stop(); return }
    if (state === 'run') return
    const next = openPage(view, language)
    if (!next) return
    settle()
    // A draft goes on in the language it was written in.
    if (next.language !== language) onLanguage(next.language)
    setPage(next)
  }
  const onSave = (from: EditPage, { text: written, reopened }: { text: string | null; reopened: PromptDecision[] }) => {
    // A decision about a newer text was not this page's to open again.
    if (from.rev === view.rev) for (const decision of reopened) store.takeOff(decision)
    store.saveDraft(from, written)
  }
  const press = () => {
    if (disabled || state === 'run' || state === 'done') return
    // What is being written comes first: a change made without it is no longer the one to carry out.
    const typed = stop()
    settle()
    if (state === 'diff') { if (!typed) store.apply() } else if (!optimizeBlocked({ ...document_, ...store.get() })) store.optimize()
  }
  const dismiss = () => { if (disabled) return; stop(); settle(); store.dismiss() }
  const switchTo = (next: PromptLanguage) => { stop(); settle(); onLanguage(next) }
  const field = store.field(WHOLE, 'ask'), whole = field?.value ?? '', sendWhole = () => { const instruction = whole.trim(); if (instruction) store.decide(WHOLE, { kind: 'instruct', instruction }, field!.id) }
  /** Only what the person changed goes on top of the newest; where both changed the same words, they say which. */
  const keep = () => {
    stop(); settle()
    const merge = store.merge()
    if (merge?.conflicts.length) setMerging(merge); else store.keepDraft(merge ? settleMerge(merge, () => 'mine') : undefined)
  }
  /** Tab goes from the words into their card and back out to where it was. */
  const tab = (event: KeyboardEvent) => {
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return
    const at = event.target as Element, mark = at.closest<HTMLElement>('.pe-mark[data-m]'), card = at.closest<HTMLElement>('.wfp-note')
    const controls = (node: Element) => [...node.querySelectorAll<HTMLElement>('button, input, textarea')].filter(control => control.getClientRects().length && getComputedStyle(control).visibility !== 'hidden')
    if (mark && !event.shiftKey && mark.dataset.m === shown) {
      const [first] = [...root.current!.querySelectorAll('.wfp-note[data-on]')].flatMap(controls)
      if (first) { event.preventDefault(); pin(about!); first.focus({ preventScroll: true }) }
    } else if (card && shown) {
      const list = controls(card), back = article()?.querySelector<HTMLElement>(`[data-m="${CSS.escape(shown)}"]`)
      if (event.shiftKey && at === list[0]) { event.preventDefault(); back?.focus({ preventScroll: true }) }
      // From the words the browser goes on to what follows them.
      else if (!event.shiftKey && at === list.at(-1)) back?.focus({ preventScroll: true })
    }
  }
  const both = hasTranslation(view)
  const chosen = span && view.decisions.find(decision => sameSpan(span, decision.span))
  const cards = [...view.issues.map(issue => ({ index: sentenceOfIssue(view, issue), issue })), ...view.sentences.map((_, index) => ({ index, issue: null }))]
    .filter(card => card.index >= 0).map(card => ({ ...card, place: placeOf(view, card.index, card.issue) })).map(card => ({ ...card, key: placeKey(view, card.place) })).filter(card => card.issue || card.key === shown)
  const typedIn = (place: Place) => ({ resumeEdit: resuming?.part === 'edit' && resuming.place && samePlace(resuming.place, place) ? resuming.id : undefined, typed: (part: Unsent['part']) => store.field(place, part)?.value, onType: (part: Unsent['part'], value: string | null) => store.type(place, part, value) })
  const common = { destinations: view.destinations, locale, editable, disabled: false, text, locales }
  const outcome = (index: number) => state === 'diff' ? outcomeText(outcomeOf(view, index), view.destinations, locales, text) : null
  return <div ref={root} className="wfp-prompt" data-state={state} data-covered={flag(covered)} data-locked={flag(locked)} onKeyDown={tab}>
    <ScoreColumn document={document_} on={on} disabled={disabled || !canEdit} text={text} onPress={press} onDismiss={dismiss} onKeep={keep}/>
    <Leftovers view={view} prompt={document_} on={on && !covered} text={text} className="wfp-dropped" hidden={item => !!lost?.some(other => other.id === item.id) || (!!span && !item.why && item.place?.kind === 'span' && sameSpan(item.place.span, span) && store.field(item.place, item.part)?.id === item.id)}
      onOpen={item => {
        stop(); settle(); store.resumeField(item.id); setResuming(item)
        if (item.place?.kind === 'span') { const language = item.place.span.locale ? 'p' : 'o'; onLanguage(language); setSelected({ ...opened(item.place), language }) }
        else if (item.place?.kind === 'sentence') pin(item.place)
        else root.current?.querySelector<HTMLInputElement>('.wfp-compose .wfp-ask input')?.focus()
      }}/>
    {both && <div className="wfp-language" role="group" aria-label={text.language} data-off={flag(covered)}>
      {(['p', 'o'] as const).map(item => <Pressable key={item} type="button" data-on={flag(language === item)} aria-pressed={language === item} onClick={() => switchTo(item)}>{languageName(item === 'p' ? view.translation!.locale : view.originalLocale)}{item === 'o' && <small>{text.original}</small>}</Pressable>)}
    </div>}
    {editable && <Pressable type="button" className="wfp-edit" aria-label={editing ? text.finishEditing : text.edit} data-off={flag(covered)} data-on={flag(editing)} aria-pressed={editing} aria-disabled={state === 'run' || undefined} onClick={toggleEditing}>
      {editing ? <Check size={16} {...SHARP}/> : <Pencil size={16} strokeWidth={1.8} {...SHARP}/>}
      {editing ? text.done : text.edit}
    </Pressable>}
    {(both ? ['o', 'p'] as const : ['o'] as const).map(item => <Article key={item} ref={refs[item]} view={view} language={item} title={titles ? titles[both ? item : 'p'] : null} on={!covered && !editing && language === item} shown={shown} draft={draft!} changes={changes?.[item] ?? null} editable={editable} onMark={onMark} onPeek={onPeek} onLeave={onLeave}/>)}
    {editable && <div className="wfp-compose" data-off={flag(covered)}>
      <WholeInstructions view={view} text={text} onTakeOff={store.takeOff}/>
      <AskField value={whole} placeholder={text.askWhole} label={text.askPrompt} sendLabel={text.sendToAgent} on={false} onChange={value => store.type(WHOLE, 'ask', value || null)} onSend={sendWhole}/>
    </div>}
    {editable && <Editor ref={editor} page={on ? page : null} title={titles ? titles[both ? page?.language ?? language : 'p'] : null} label={text.editPrompt} article={article} onSave={onSave}/>}
    <div className="wfp-notes">
      {cards.map(({ key, index, issue, place }) => <NoteCard key={`${ids[index]}:${issue ? `${issue.kind}:${place.kind === 'sentence' ? place.issue!.nth : 0}` : ''}`} {...common} {...typedIn(place)} on={shown === key} issue={issue} choice={decisionOf(view, index, issue)?.choice ?? null} skipped={skippedReason(view, issue, decisionOf(view, index, issue))} outcome={outcome(index)} source={sentenceText(view, index, language)} onPin={() => pin(place)} onChoose={(choice, part) => choose(place, choice, part)}
        onEditing={value => { setRewriting(value); pin(place) }} onEnter={() => { if (issue && peekAt.place) onPeek(place); else clearTimeout(timer.current) }} onLeave={onLeave}/>)}
      {selected && span && <div className="wfp-selection"><NoteCard key={selected.id} {...common} {...typedIn({ kind: 'span', span })} on={reading} selection issue={null} choice={chosen?.choice ?? null} skipped={skippedReason(view, null, chosen || null)} source={span.quote} locale={span.locale} onPin={() => {}} onChoose={(choice, part) => choose({ kind: 'span', span }, choice, part)}/></div>}
      {lost && <div className="wfp-selection"><Dialog className="wfp-note" data-kind="plain" data-on="" data-lost="" aria-label={text.lostWords}><LostWords items={lost} quote={lost[0].quote} store={store} text={text} onDone={settle}/></Dialog></div>}
    </div>
    {merging && <Merging merge={merging} text={text} onCancel={() => setMerging(null)} onDone={merged => { setMerging(null); store.keepDraft(merged) }}/>}
  </div>
}
