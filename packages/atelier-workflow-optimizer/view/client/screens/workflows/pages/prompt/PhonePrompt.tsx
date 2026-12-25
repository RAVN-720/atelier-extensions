import { Pressable } from '../../../../../../../../view-ui/Controls'
import { Button } from '../../../../../renderer/components/scene/controls'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Pencil } from 'lucide-react'
import { LoadingSkeleton } from '../../../../../../../../view-ui/LoadingSkeleton'
import type { PromptDecision, PromptSpan } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import { useSustained } from '../../../../../../../../view-ui/useSustained'
import { ESCAPE, useEscape } from '../escape'
import { SHARP } from '../../../../../renderer/components/scene/icons'
import { languageName } from '../messages'
import { issueAt, placeKey, samePlace, sameSpan, sentencesOf, WHOLE, type Place } from './align'
import { Article } from './Article'
import { useOpened, type Opened } from './opened'
import { decisionOf, draftSentences, hasTranslation, languageOf, outcomeOf, planCount, proposalChanges, sentenceText, skippedReason, spanFrom, type PromptLanguage } from './document'
import { pointsOf } from './dom'
import { Editor, type EditorHandle } from './Editor'
import { Leftovers, LostWords } from './Leftovers'
import { Merging } from './Merging'
import { settle as settleMerge, type Merge } from './merge'
import { AskField, outcomeText } from './NoteCard'
import type { Unsent } from './store'
import { openPage, type EditPage } from './page'
import type { PromptPaneProps } from './PromptPane'
import { PhoneSheet, SheetLayer } from './PhoneSheet'
import { Dimensions, draftBehind, offersOptimize, optimizeBlocked, optimizeLabel, planAction, promptProblem, Ripple, ScoreRing } from './ScoreColumn'
import { usePrompt } from './usePrompt'
import { WholeInstructions } from './WholeInstructions'

const flag = (on: boolean) => on ? '' : undefined
/** A selection is offered once its handles have rested. */
const SELECTION_REST = 350

/** A prompt on a phone: the same article and choices; a card is a sheet. */
export function PhonePrompt({ api, target, language: wanted, onLanguage, revision, disabled, offline, canEdit, text, locales, onChanged, children }: Omit<PromptPaneProps, 'on' | 'wanted' | 'covered' | 'titles'> & { children?: ReactNode }) {
  const prompt = usePrompt(api, target, { wanted: true, active: true, revision, offline, onChanged })
  const { view, state, store, unsent } = prompt
  const articles = useRef<Record<PromptLanguage, HTMLElement | null>>({ o: null, p: null }), editor = useRef<EditorHandle>(null)
  const root = useRef<HTMLDivElement>(null)
  const [sheet, setSheet] = useState<Opened | null>(null), sheetAt = useOpened(sheet, view, unsent), [merging, setMerging] = useState<Merge | null>(null)
  const [resuming, setResuming] = useState<Unsent | null>(null)
  const [offered, setOffered] = useState<PromptSpan | null>(null)
  const [page, setPage] = useState<EditPage | null>(null), editing = page !== null, locked = useSustained(state === 'run', 1000)
  const refs = useMemo(() => ({ o: (node: HTMLElement | null) => { articles.current.o = node }, p: (node: HTMLElement | null) => { articles.current.p = node } }), [])
  const language = view ? languageOf(view, wanted) : 'o', editable = !!view?.editable && canEdit
  const article = useCallback(() => articles.current[language], [language])
  const draft = useMemo(() => view ? draftSentences(view) : null, [view])
  const changes = useMemo(() => view && state === 'diff' ? { o: proposalChanges(view, 'o'), p: proposalChanges(view, 'p') } : null, [view, state])
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const rest = () => {
      const selection = getSelection(), node = article()
      if (!view?.editable || !canEdit || editing || state === 'run' || state === 'diff' || !node || !selection || selection.isCollapsed || !selection.rangeCount || !node.contains(selection.getRangeAt(0).commonAncestorContainer)) { setOffered(null); return }
      const points = pointsOf(node, selection.getRangeAt(0))
      setOffered(points && spanFrom(view, language, points.from, points.to))
    }
    const change = () => { clearTimeout(timer); timer = setTimeout(rest, SELECTION_REST) }
    document.addEventListener('selectionchange', change)
    return () => { clearTimeout(timer); document.removeEventListener('selectionchange', change) }
  }, [view, language, editing, state, canEdit, article])
  useEffect(() => { if (sheetAt.gone) setSheet(null) }, [sheetAt.gone])
  useEffect(() => { if (merging && !draftBehind(prompt)) setMerging(null) })
  const stop = useCallback(() => { const typed = editor.current?.flush() ?? false; if (!typed) store.again(); setPage(null); return typed }, [store])
  useEscape(ESCAPE.prompt, editing, stop)
  if (!view || !draft) return <div className="wfp-prompt wfp-phone-prompt">{prompt.readFailed ? <p role="alert">{text.promptUnread} <Button type="button" onClick={store.retry}>{text.retry}</Button></p> : <LoadingSkeleton label={text.prompt}/>}{children}</div>

  const plan = planCount(view), problem = promptProblem(prompt, text), both = hasTranslation(view)
  const offer = editable && offersOptimize(prompt), behind = draftBehind(prompt)
  const press = () => {
    if (disabled || state === 'run' || state === 'done') return
    const typed = stop()
    if (state === 'diff') { if (!typed) store.apply() } else if (!optimizeBlocked({ ...prompt, ...store.get() })) store.optimize()
  }
  const dismiss = () => { if (disabled) return; stop(); store.dismiss() }
  const action = planAction(prompt, text, dismiss)
  const onSave = (from: EditPage, { text: written, reopened }: { text: string | null; reopened: PromptDecision[] }) => {
    if (from.rev === view.rev) for (const decision of reopened) store.takeOff(decision)
    store.saveDraft(from, written)
  }
  const edit = () => {
    const next = state === 'run' ? null : openPage(view, language)
    if (!next) return
    if (next.language !== language) onLanguage(next.language)
    setOffered(null)
    setPage(next)
  }
  const field = store.field(WHOLE, 'ask'), whole = field?.value ?? ''
  const keep = () => {
    stop()
    const merge = store.merge()
    if (merge?.conflicts.length) setMerging(merge); else store.keepDraft(merge ? settleMerge(merge, () => 'mine') : undefined)
  }
  const place = sheetAt.place, open = !place || place.kind === 'whole' ? null : place.kind === 'span'
    ? { issue: null, index: -1, quote: place.span.quote, decision: view.decisions.find(item => sameSpan(place.span, item.span)) ?? null, locale: place.span.locale }
    : { issue: issueAt(view, place), index: place.sentence, quote: sentenceText(view, place.sentence, language), decision: decisionOf(view, place.sentence, issueAt(view, place)) ?? null, locale: language === 'p' ? view.translation?.locale ?? null : null }
  const openSheet = (at: Place, resumed: Unsent | null = null) => { setResuming(resumed); setSheet({ place: at, texts: sentencesOf(view), id: crypto.randomUUID() }) }
  const choose = (at: Place, choice: Parameters<typeof store.decide>[1], part: Unsent['part'] | null) => {
    if (!choice) { if (open?.decision) store.takeOff(open.decision) } else store.decide(at, choice, part ? store.field(at, part)?.id ?? null : null)
  }
  const wholeField = editable && <><WholeInstructions view={view} text={text} onTakeOff={store.takeOff}/>
          <AskField value={whole} placeholder={text.askWhole} label={text.askPrompt} sendLabel={text.sendToAgent} on={false} onChange={value => store.type(WHOLE, 'ask', value || null)} onSend={() => { const instruction = whole.trim(); if (instruction) store.decide(WHOLE, { kind: 'instruct', instruction }, field!.id) }}/></>
  return <div ref={root} className="wfp-prompt wfp-phone-prompt" data-state={state} data-unscored={flag(!view.score)} data-locked={flag(locked)}>
    {view.score && <div className="wfp-phone-score"><ScoreRing view={view} on text={text}/><Dimensions view={view} done={state === 'done'} text={text}/></div>}
    {(both || (editable && !editing)) && <div className="wfp-phone-tools">
      <div>
        {both && <div className="wfp-language" role="group" aria-label={text.language}>{(['p', 'o'] as const).map(item => <Pressable key={item} type="button" data-on={flag(language === item)} aria-pressed={language === item} onClick={() => { stop(); onLanguage(item) }}>{languageName(item === 'p' ? view.translation!.locale : view.originalLocale)}{item === 'o' && <small>{text.original}</small>}</Pressable>)}</div>}
        {editable && !editing && <Pressable type="button" className="wfp-edit" aria-label={text.edit} aria-disabled={state === 'run' || undefined} onClick={edit}><Pencil size={17} strokeWidth={1.8} {...SHARP}/>{text.edit}</Pressable>}
      </div>
    </div>}
    <div className="wfp-phone-doc">
      {(both ? ['o', 'p'] as const : ['o'] as const).filter(item => item === language || editing).map(item => <Article key={item} ref={refs[item]} className="wfp-article wfp-phone-article" flat={target.kind === 'skill'} view={view} language={item} title={null} on={language === item && !editing} shown={place ? placeKey(view, place) : null} draft={draft} changes={changes?.[item] ?? null} editable={editable}
        onMark={(key, event) => { const selection = getSelection(); if (event && selection && !selection.isCollapsed) return; if (state !== 'run' && (editable || (key.kind === 'sentence' && key.issue))) openSheet(key) }} onPeek={() => {}} onLeave={() => {}}/>)}
      {editable && <Editor ref={editor} className="wfp-article wfp-phone-article wfp-editor" page={page} flat={target.kind === 'skill'} title={null} label={text.editPrompt} article={article} onSave={onSave}/>}
      <Leftovers view={view} prompt={prompt} on text={text} className="wfp-dropped wfp-phone-dropped" hidden={item => !!sheetAt.lost?.some(other => other.id === item.id)} onOpen={item => { stop(); store.resumeField(item.id); if (item.place?.kind === 'whole') { setSheet(null); root.current?.querySelector<HTMLInputElement>('.wfp-ask input')?.focus() } else if (item.place) openSheet(item.place, item) }}/>
      {(target.kind !== 'workflow' || children) && <div className="wfp-phone-tools">
        {target.kind !== 'workflow' && wholeField}
        {children}
      </div>}
    </div>
    {(offer || editing || offered || problem || target.kind === 'workflow') && <div className="wfp-phone-foot">
      {target.kind === 'workflow' && wholeField}
      {problem ? <p role="alert">{problem}</p> : prompt.note ? <p role="status">{prompt.note}</p> : state === 'diff' && !!view.proposal!.skipped.length ? <p aria-live="polite">{text.skipped(view.proposal!.skipped.length)}</p> : state === 'idle' && (plan.mine > 0 || plan.waiting > 0 || target.kind === 'workflow' && plan.automatic > 0) && <p aria-live="polite">{text.plan(plan)}</p>}
      <div>{action ? <Pressable type="button" className="wfp-ghost" onClick={action.run}>{action.label}</Pressable> : behind && <><Pressable type="button" className="wfp-ghost" onClick={store.discardDraft}>{text.discardEdit}</Pressable><Pressable type="button" className="wfp-cta wfp-cta-framed" onClick={keep}><span>{text.keepEdit}</span></Pressable></>}
        {offered ? <Pressable type="button" className="wfp-cta wfp-cta-framed" onPointerDown={event => event.preventDefault()} onClick={() => { openSheet({ kind: 'span', span: offered }); getSelection()?.removeAllRanges(); setOffered(null) }}><span>{text.adjustSelection}</span></Pressable>
          : editing ? <Pressable type="button" className="wfp-cta wfp-cta-framed" onClick={stop}><span>{text.finishEditing}</span></Pressable>
          : offer && !behind && <Pressable type="button" className="wfp-cta wfp-cta-framed" data-state={state} data-blocked={flag(optimizeBlocked(prompt))} aria-disabled={disabled || state === 'run' || state === 'done' || optimizeBlocked(prompt) || undefined} onClick={press}><Ripple/><span>{optimizeLabel(prompt, text)}</span><u/></Pressable>}</div>
    </div>}
    {open && place && root.current && createPortal(<PhoneSheet key={sheet!.id} selection={place.kind === 'span'} resumeEdit={resuming?.part === 'edit' && resuming.place && samePlace(resuming.place, place) ? resuming.id : undefined} typed={part => store.field(place, part)?.value} onType={(part, value) => store.type(place, part, value)} quote={open.quote} layer={target.kind} issue={open.issue} choice={open.decision?.choice ?? null} skipped={skippedReason(view, open.issue, open.decision)} outcome={state === 'diff' ? outcomeText(outcomeOf(view, open.index), view.destinations, locales, text) : null} destinations={view.destinations} source={open.quote} locale={open.locale} editable={editable} disabled={false} text={text} locales={locales} onPin={() => {}} onClose={() => { setSheet(null); setResuming(null) }}
      onChoose={(choice, part) => choose(place, choice, part)}/>, root.current.closest('.wfp-page') ?? root.current)}
    {sheetAt.lost && root.current && createPortal(<SheetLayer label={text.lostWords} text={text} onClose={() => { setSheet(null); setResuming(null) }}>{leave => <LostWords items={sheetAt.lost!} quote={sheetAt.lost![0].quote} store={store} text={text} onDone={leave}/>}</SheetLayer>, root.current.closest('.wfp-page') ?? root.current)}
    {merging && root.current && createPortal(<Merging merge={merging} text={text} onCancel={() => setMerging(null)} onDone={merged => { setMerging(null); store.keepDraft(merged) }}/>, root.current.closest('.wfp-page') ?? root.current)}
  </div>
}
