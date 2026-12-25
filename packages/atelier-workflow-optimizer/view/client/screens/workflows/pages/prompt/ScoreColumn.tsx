import { Pressable } from '../../../../../../../../view-ui/Controls'
import { Ring } from '../../../../../renderer/components/scene/icons'
import type { CSSProperties } from 'react'
import type { PromptView } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import { PROMPT_DIMENSION_KEYS } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import type { WorkflowPageMessages } from '../messages'
import { planCount } from './document'
import { editLanguage } from './page'
import type { PromptDocument } from './usePrompt'

const flag = (on: boolean) => on ? '' : undefined
const tone = (value: number) => value < 70 ? 'low' : value < 80 ? 'mid' : 'ok'

export function Ripple() {
  return <svg className="wfp-ripple" viewBox="0 0 120 44" preserveAspectRatio="xMinYMid slice" aria-hidden="true"><g fill="none" stroke="currentColor" strokeWidth="1">{[18, 28, 38, 48, 58].map(radius => <circle key={radius} cx="8" cy="44" r={radius}/>)}</g></svg>
}

export function ScoreRing({ view, on, text }: { view: PromptView; on: boolean; text: WorkflowPageMessages }) {
  const { score } = view
  if (!score) return null
  const ring = score.total >= 80 ? 'ok' : score.dimensions.contradiction < 100 || score.total < 70 ? 'low' : 'mid'
  return <div className="wfp-total" data-tone={ring}><Ring score={on ? score.total : 0} label={text.scoreName}/><b>{score.total}</b></div>
}

export function Dimensions({ view, done, text }: { view: PromptView; done: boolean; text: WorkflowPageMessages }) {
  if (!view.score) return null
  return <dl className="wfp-dimensions" data-done={flag(done)}>{PROMPT_DIMENSION_KEYS.map((key, index) => {
    const value = view.score!.dimensions[key]
    return <div key={key} data-tone={tone(value)} style={{ '--i': index, '--v': value } as CSSProperties}><dt>{text.dimension[key]}</dt><i/><dd>{value}</dd></div>
  })}</dl>
}

export const optimizeLabel = ({ view, state }: PromptDocument, text: WorkflowPageMessages): string =>
  state === 'run' ? text.optimizing : state === 'diff' ? text.apply(view!.proposal!.scoreBefore, view!.proposal!.scoreAfter) : state === 'done' ? text.applied : text.optimize

/** What went wrong, where the plan is read; null when nothing did. */
export const draftBehind = ({ view, clash }: PromptDocument): boolean => !!clash || (!!view?.draft && view.draft.baseRev < view.rev)
export function promptProblem(document: PromptDocument, text: WorkflowPageMessages): string | null {
  const { view, failure, message, clash } = document
  if (clash) return text.draftMet
  if (draftBehind(document)) return text.draftBehind
  // A rule would have been lost: the change was refused and says why.
  if (view?.proposal?.state === 'stale' && view.proposal.error) return view.proposal.error
  if (view?.draft && view.editable && !editLanguage(view, 'o')) return text.draftUntranslated
  if (failure) return failure === 'conflict' ? text.promptConflict : failure === 'waiting' ? text.promptWaiting : message ? text.promptRefused(message) : text.promptFailed
  return view?.proposal?.state === 'failed' ? view.proposal.error ?? text.optimizeFailed : null
}

/** Something to carry out, with or without a score: an unscored prompt is edited like any other. */
export function offersOptimize(document: PromptDocument): boolean {
  const { view, state } = document, plan = view && planCount(view)
  return !!view && !!plan && (!!view.score?.optimizable || plan.mine > 0 || view.issues.length > 0 || !!view.draft || state !== 'idle' || document.undoable !== null)
}

/** Nothing 優化 may do by itself and nothing decided, or an edit that waits for its own choice. */
export function optimizeBlocked(document: PromptDocument): boolean {
  const { view, state } = document
  if (!view || state !== 'idle') return false
  const plan = planCount(view)
  return draftBehind(document) || (plan.waiting > 0 && !plan.mine && !plan.automatic && !view.draft)
}

/** What the line under the button offers beside its words: calling a run off, dropping a change, taking an applied one back. */
export function planAction(document: PromptDocument, text: WorkflowPageMessages, onDismiss: () => void): { label: string; run: () => void } | null {
  const { state, store, undoable, applied } = document
  if (state === 'run') return { label: text.cancel, run: store.dismiss }
  if (state === 'diff') return { label: text.discard, run: onDismiss }
  return undoable !== null && !applied && state === 'idle' ? { label: text.undo, run: store.undo } : null
}

/** The score, its five parts and the one button that changes the prompt. */
export function ScoreColumn({ document, on, disabled, text, onPress, onDismiss, onKeep }: { document: PromptDocument; on: boolean; disabled: boolean; text: WorkflowPageMessages; onPress: () => void; onDismiss: () => void; onKeep: () => void }) {
  const { view, state, store } = document
  if (!view) return null
  const plan = planCount(view), problem = promptProblem(document, text), behind = draftBehind(document), action = planAction(document, text, onDismiss)
  const offered = view.editable && (offersOptimize(document) || !!problem || !!document.note)
  if (!view.score && !offered) return null
  const line = document.note ?? (state === 'idle' ? text.plan(plan) : state === 'diff' && view.proposal!.skipped.length ? text.skipped(view.proposal!.skipped.length) : '')
  return <div className="wfp-score" data-unscored={flag(!view.score)}>
    <ScoreRing view={view} on={on} text={text}/>
    <Dimensions view={view} done={state === 'done'} text={text}/>
    {offered && <div className="wfp-optimize">
      <Pressable type="button" className="wfp-cta" data-state={state} data-blocked={flag(optimizeBlocked(document))} aria-disabled={disabled || state === 'run' || state === 'done' || optimizeBlocked(document) || undefined} onClick={onPress}><Ripple/><span>{optimizeLabel(document, text)}</span><u/></Pressable>
      <div className="wfp-plan" data-stacked={flag(behind && !action)}>{problem ? <span role="alert">{problem}</span> : <span aria-live="polite">{line}</span>}
        {action ? <Pressable type="button" aria-disabled={disabled || undefined} onClick={() => { if (!disabled) action.run() }}>{action.label}</Pressable> : behind && <div><Pressable type="button" onClick={onKeep}>{text.keepEdit}</Pressable><Pressable type="button" onClick={store.discardDraft}>{text.discardEdit}</Pressable></div>}</div>
    </div>}
  </div>
}
