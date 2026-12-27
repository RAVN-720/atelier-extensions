import viewCatalog from '../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../../../../../view-ui/Controls'
import { ListItem } from '../../../../../../../view-ui/Layout'
import { textLang } from '../../../shared/stage-decision'
import { MAX_BODY, needsOwnComment, tooLong, type Unsent } from '../../canvas/canvas-model'
import { pageWith } from '../../../shared/canvas-doc'
import type { CanvasState, CanvasStore } from '../../canvas/canvas-store'

/** Its canvas is listed and has been read: the words can still go there. */
export const hasCanvas = (state: CanvasState, word: Unsent) => state.host === 'on' && !!state.details[word.canvasId] && !!state.list?.canvases.some(canvas => canvas.id === word.canvasId)
/** 測試結果 · 調整售價 */
export function wordPlace(state: CanvasState, word: Unsent): string {
  const detail = state.details[word.canvasId]
  return [detail?.canvas.title, detail && pageWith(detail.doc, word.pageId)?.title].filter(Boolean).join(' · ')
}
/** A reply, edit or 還要改 whose comment was taken back. */
const isLoose = (state: CanvasState, word: Unsent) => !!word.op && word.op.kind !== 'comment' && !state.details[word.canvasId]?.threads.some(thread => thread.id === word.op!.threadId)

/** What can be done with words the daemon does not have. Wherever they are shown, the same buttons. */
export function UnsentActions({ store, state, word, addFeedback = state.decision?.addFeedback }: { store: CanvasStore; state: CanvasState; word: Unsent; addFeedback?: (text: string) => void }) {
  useUiLocale()
  const { op, draft, canvasId } = word
  const discard = () => op ? store.discard(canvasId, op.key) : draft ? store.clearDraft(canvasId, draft.slot) : store.dropStray(word.key.slice('local:'.length))
  const reachable = hasCanvas(state, word)
  return <span className="cv-word-actions">
    {reachable && op?.state === 'failed' && <Pressable type="button" className="cv-act" onClick={() => store.retry(canvasId, op.key)}>{op.kind !== 'choose' && op.kind !== 'outcome' && op.kind !== 'restoreEdit' && (isLoose(state, word) || needsOwnComment(op)) ? uiText('改成新意見') : uiText('重試')}</Pressable>}
    {reachable && draft && !tooLong(draft.text) && <Pressable type="button" className="cv-act" onClick={() => store.settle(canvasId, draft.slot)}>{uiText("加入")}</Pressable>}
    {op?.kind !== 'choose' && op?.kind !== 'outcome' && op?.kind !== 'restoreEdit' && (!reachable || op?.refused || tooLong(word.text) || (state.decision && store.unreadable(state.decision.visitId)?.reason)) && addFeedback && <Pressable type="button" className="cv-act" onClick={() => { addFeedback(word.text.trim()); discard() }}>{uiText("放進補充回饋")}</Pressable>}
    <Pressable type="button" className="cv-act" disabled={(op?.kind === 'choose' || op?.kind === 'outcome' || op?.kind === 'restoreEdit') && op.state !== 'failed'} onClick={discard}>{uiText("捨棄")}</Pressable>
  </span>
}

export function UnsentRow({ store, state, word, addFeedback }: { store: CanvasStore; state: CanvasState; word: Unsent; addFeedback?: (text: string) => void }) {
  useUiLocale()
  const note = word.error || (tooLong(word.text) ? msg`最多 ${MAX_BODY} 字，這一則有 ${word.text.trim().length} 字。` : '')
  return <ListItem data-append-key={word.key} className="cv-word" data-state={word.op?.state ?? 'draft'}>
    <span className="cv-item-text"><b lang={textLang(word.text)}>{word.text}</b>{wordPlace(state, word) && <small>{wordPlace(state, word)}</small>}{note && <small className="cv-word-error" role="alert">{note}</small>}</span>
    <UnsentActions store={store} state={state} word={word} addFeedback={addFeedback}/>
  </ListItem>
}
