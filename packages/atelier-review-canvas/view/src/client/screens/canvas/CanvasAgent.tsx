import viewCatalog from '../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../../../../../view-ui/Controls'
import { EmptyState, List, ListItem } from '../../../../../../../view-ui/Layout'
import { MobileMarkdown } from '../MobileConversation'
import { canvasReferenceParts } from '../../owners/mention-pill'
import { AgentWorking } from '../AgentWorking'
import { CanvasEdits } from './CanvasEdits'
import { Fragment, useRef, useState } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import type { CanvasDetail, CanvasMessage, CanvasReplyOutcome, CanvasTaskDecision, CanvasThread } from '../../../shared/contracts/canvas'
import { TextArea } from '../../../renderer/components/ui'
import { textLang } from '../../../shared/stage-decision'
import { useCanvasState } from '../../canvas/useCanvases'
import type { CanvasState, CanvasStore } from '../../canvas/canvas-store'

/** Mutations never clear confirmed content; the store re-reads after a successful write. */
function useCanvasAction(store: CanvasStore) {
  const pending = useRef(false)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const run = async (path: string, input: unknown): Promise<boolean> => {
    if (pending.current) return false
    pending.current = true; setBusy(true)
    try {
      await store.client.call(path, input)
      setError('')
      await store.reread()
      return true
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); return false }
    finally { pending.current = false; setBusy(false) }
  }
  return { run, busy, error }
}

function openReference(store: CanvasStore, canvasId: string, pageId: string | null) {
  store.openView({ canvasId, pageId, mode: 'pages', from: null })
}
/** Only known canvas names become links; all other user text stays literal. */
export function CanvasMessageText({ store, text }: { store: CanvasStore; text: string }) {
  const parts = canvasReferenceParts(text, store.get().list?.canvases ?? [])
  return <>{parts.map((part, index) => typeof part === 'string' ? <Fragment key={index}>{part}</Fragment> : <Pressable type="button" className="cv-reference" key={index} onClick={event => { event.stopPropagation(); void (async () => {
    await openNumberReference(store, part.canvasId, part.pageNumber)
  })() }}>{part.text}</Pressable>)}</>
}

async function openNumberReference(store: CanvasStore, canvasId: string, pageNumber: number | null) {
  if (pageNumber !== null && !store.get().details[canvasId]) { store.open(canvasId); await store.reread() }
  const pageId = pageNumber === null ? null : store.get().details[canvasId]?.doc.pages[pageNumber - 1]?.id
  if (pageId !== undefined) openReference(store, canvasId, pageId)
}
function CanvasAgentMarkdown({ store, text }: { store: CanvasStore; text: string }) {
  return <MobileMarkdown canvasReferences={store.get().list?.canvases} onCanvasReference={(id, page) => { void openNumberReference(store, id, page) }}>{text}</MobileMarkdown>
}

const RESULT_LABEL: Record<CanvasReplyOutcome['kind'], string> = {
  get applied() { return uiText('已改好') }, get answered() { return uiText('已回答') }, get item() { return uiText('要改') }, get ask() { return uiText('要你決定') }, get declined() { return uiText('建議不改') }, get task() { return uiText('另開任務') }, get requirement() { return uiText('需求改變') }
}
const selectOps = (state: CanvasState) => state.ops
const selectPressBusy = (state: CanvasState) => state.press.busy
/** An agent reply's words and outcomes; the row around it names the author. */
export function CanvasAgentMessage({ store, message, detail }: { store: CanvasStore; message: CanvasMessage; detail: CanvasDetail }) {
  useUiLocale()
  const ops = useCanvasState(store, selectOps), pressing = useCanvasState(store, selectPressBusy)
  const pending = Object.values(ops).flat().filter(op => op.kind === 'outcome' && op.messageId === message.id)
  return <div className="cv-agent-message">
    <CanvasAgentMarkdown store={store} text={message.body}/>
    {message.results?.map(result => {
      const selection = pending.find(op => op.kind === 'outcome' && op.outcomeId === result.id)
      const busy = !!selection || pressing
      const choices = result.kind === 'ask' ? result.options ?? []
        : result.kind === 'declined' ? [uiText('同意'), uiText('列為要改')]
          : result.kind === 'task' ? [uiText('建立任務'), uiText('不建立')] : result.kind === 'requirement' ? [uiText('確認修改'), uiText('不修改')] : []
      return <section key={result.id} className="cv-agent-result" data-kind={result.kind} aria-label={RESULT_LABEL[result.kind]}>
        <b>{RESULT_LABEL[result.kind]}</b>
        <CanvasAgentMarkdown store={store} text={result.text}/>
        {result.kind === 'applied' && result.editIds?.length ? <CanvasEdits store={store} detail={detail} editIds={result.editIds}/> : null}
        {result.locations?.length ? <List>{result.locations.map((location, index) => <ListItem key={index} lang={textLang(location)}>{location}</ListItem>)}</List> : null}
        {!!result.related?.length && <div className="cv-related"><b>{uiText("也影響")}</b><List>{result.related.map((target, index) => {
          const canvas = store.get().list?.canvases.find(entry => entry.id === target.canvasId)
          const page = store.get().details[target.canvasId]?.doc.pages.findIndex(entry => entry.id === target.pageId) ?? -1
          return <ListItem key={index}><Pressable type="button" className="cv-reference" onClick={event => { event.stopPropagation(); openReference(store, target.canvasId, target.pageId) }}>#{canvas?.title ?? uiText('相關畫布')}{page >= 0 ? `/${page + 1}` : ''}</Pressable>：{target.text}</ListItem>
        })}</List><Pressable type="button" className="cv-act" disabled={busy || result.relatedResolution} onClick={() => store.chooseOutcome(message.id, result.id, '一併處理')}>{result.relatedResolution ? uiText('已請對方處理') : uiText('一併處理')}</Pressable></div>}
        {result.kind === 'requirement'  && <dl><dt>{uiText("原本")}</dt><dd>{result.before}</dd><dt>{uiText("改為")}</dt><dd>{result.after}</dd></dl>}
        {result.resolution ? <p className="cv-agent-resolution">{uiText("你的決定：")}{result.resolution}</p> : choices.length > 0 && <div className="cv-agent-choices">{choices.map(choice =>
          <Pressable type="button" className="cv-act" key={choice} disabled={busy} onClick={() => store.chooseOutcome(message.id, result.id, choice)}>{choice}</Pressable>)}</div>}
        {selection?.kind === 'outcome' && <p className="cv-agent-status" role="status">{uiText("已選擇「")}{selection.body}」，{selection.state === 'failed' ? uiText('尚未送達，可在下方重試或捨棄。') : uiText('正在確認送達。')}</p>}
      </section>
    })}
  </div>
}

export function CanvasAgentStatus({ store, thread }: { store: CanvasStore; thread: CanvasThread }) {
  useUiLocale()
  const { run, busy, error } = useCanvasAction(store)
  const agent = thread.agent
  if (!agent) return null
  return <div className="cv-agent-status" role={agent.status === 'failed' || agent.status === 'disabled' ? 'alert' : undefined}>
    {agent.status === 'queued' || agent.status === 'running' ? <AgentWorking label={agent.status === 'queued' ? uiText('等待回覆') : uiText('正在回覆')}/> : <span>{agent.error || (agent.status === 'disabled' ? uiText('這個畫布尚未開放 agent 回覆') : uiText('回覆失敗'))}</span>}
    {agent.status === 'failed' && <Pressable type="button" className="cv-act" disabled={busy} onClick={() => void run('canvas.retryAgent', { threadId: thread.id })}>{uiText("重試回覆")}</Pressable>}
    {error && <p className="cv-failed" role="alert">{error}</p>}
  </div>
}

const selectDecisionDraftVersion = (state: CanvasState) => state.decisionDraftVersion
export function CanvasDecisions({ store, detail }: { store: CanvasStore; detail: CanvasDetail }) {
  useUiLocale()
  useCanvasState(store, selectDecisionDraftVersion)
  const drafts = store.decisionEdits(detail)
  const decisions = (detail.decisions ?? []).filter(decision => !decision.supersededBy && !drafts.some(draft => draft.current?.id === decision.id))
  return <section className="cv-decisions" aria-label={uiText("決定紀錄")}>
    {drafts.map(draft => <Decision key={draft.id} store={store} id={draft.id} restoreId={draft.restoreId} original={draft.original} decision={draft.current}/>)}
    {decisions.map(decision => <Decision key={decision.id} store={store} id={decision.id} original={decision} decision={decision}/>)}
    {!drafts.length && !decisions.length && <EmptyState className="cv-agent-status">{uiText("還沒有決定紀錄")}</EmptyState>}
  </section>
}
function Decision({ store, id, restoreId = id, original, decision }: { store: CanvasStore; id: string; restoreId?: string; original?: CanvasTaskDecision; decision: CanvasTaskDecision | null }) {
  useUiLocale()
  const [editing, setEditing] = useState(() => store.decisionDraft(id) !== null)
  const text = store.decisionDraft(id) ?? decision?.text ?? ''
  const change = (value: string) => store.saveDecisionDraft(id, value, original)
  const saved = () => { store.saveDecisionDraft(id, null); setEditing(false) }
  const { run, busy, error } = useCanvasAction(store)
  const conflict = !decision || decision.id !== id
  const submit = () => {
    if (!text.trim() || busy) return
    void run('canvas.updateDecision', { id: decision?.id ?? restoreId, text, ...(!decision ? { restore: true } : {}) }).then(ok => {
      if (ok && store.decisionDraft(id) === text) saved()
    })
  }
  return <article className="cv-decision">
    <div className="cv-agent-author"><b>{(original ?? decision)?.scope === 'canvas' ? uiText('這個畫布') : store.canvasHost.kind === 'task' ? uiText('整個任務') : uiText('整個主體')}</b>
      {!editing && decision && <>
        <Pressable type="button" className="cv-x" aria-label={msg`修改決定：${decision.text}`} disabled={busy} onClick={() => { change(decision.text); setEditing(true) }}><Pencil size={15}/></Pressable>
        <Pressable type="button" className="cv-x" aria-label={msg`刪除決定：${decision.text}`} disabled={busy} onClick={() => void run('canvas.updateDecision', { id: decision.id, remove: true })}><Trash2 size={15}/></Pressable>
      </>}
    </div>
    {editing || store.decisionDraft(id) !== null ? <form onSubmit={event => { event.preventDefault(); submit() }}>
      {conflict && <div role="status"><b>{decision ? uiText('其他裝置已更新這個決定') : uiText('這個決定已在其他裝置刪除')}</b>{decision && <p lang={textLang(decision.text)}>{uiText("目前的決定：")}{decision.text}</p>}</div>}
      <TextArea label={conflict ? uiText('你的決定草稿') : uiText('決定內容')} value={text} onChange={change}/><p className="cv-agent-status">{uiText("尚未儲存的修改會留在這部裝置；儲存後才供 agent 參考。")}</p>
      <div className="cv-agent-choices"><Pressable type="submit" className="cv-act" disabled={!text.trim() || busy}>{!decision ? uiText('另存為新決定') : conflict ? uiText('以草稿取代目前決定') : uiText('儲存決定')}</Pressable><Pressable type="button" className="cv-act" disabled={busy} onClick={saved}>{conflict ? uiText('捨棄草稿') : uiText('取消')}</Pressable></div>
    </form> : <p lang={textLang(decision?.text ?? '')}>{decision?.text}</p>}
    {(original ?? decision)?.quote && <blockquote lang={textLang((original ?? decision)!.quote)}>{(original ?? decision)!.quote}</blockquote>}
    {error && <p className="cv-failed" role="alert">{error}</p>}
  </article>
}
