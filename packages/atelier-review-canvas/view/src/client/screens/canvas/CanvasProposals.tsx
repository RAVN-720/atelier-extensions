import viewCatalog from '../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../../../../../view-ui/Controls'
import { List, ListItem } from '../../../../../../../view-ui/Layout'
import { useState } from 'react'
import type { CanvasDetail, CanvasProposal } from '../../../shared/contracts/canvas'
import type { CanvasStore } from '../../canvas/canvas-store'
import { useCanvasState } from '../../canvas/useCanvases'
import { UnsentRow } from './UnsentWords'

/** Choices stay attached to the version the person read, including when a send is retried. */
export function CanvasProposals({ store, detail, hidden = false }: { store: CanvasStore; detail: CanvasDetail; hidden?: boolean }) {
  useUiLocale()
  if (!detail.doc.proposals?.length) return null
  return <section className="cv-proposals" hidden={hidden} aria-label={uiText("提案與選擇")}>{detail.doc.proposals.map(proposal => <Proposal key={`${detail.canvas.id}:${proposal.id}`} store={store} detail={detail} proposal={proposal}/>)}</section>
}
function Proposal({ store, detail, proposal }: { store: CanvasStore; detail: CanvasDetail; proposal: CanvasProposal }) {
  useUiLocale()
  const state = useCanvasState(store, value => value)
  const [selected, setSelected] = useState<string[]>([])
  const [snapshot, setSnapshot] = useState<CanvasDetail | null>(null)
  const [error, setError] = useState('')
  const stale = snapshot !== null && (snapshot.canvas.rev !== detail.canvas.rev || snapshot.canvas.version !== detail.canvas.version)
  const choice = detail.selections?.find(entry => entry.proposalId === proposal.id && entry.rev === detail.canvas.rev)
  const openItems = detail.threads.flatMap(thread => thread.items.filter(item => item.state === 'open'))
  const pending = store.unsent().filter(word => word.canvasId === detail.canvas.id && word.op?.kind === 'choose' && word.op.proposalId === proposal.id)
  return <section className="cv-proposal">
    <h3>{proposal.title}</h3>
    {choice ? <p role="status">{uiText("已選定：")}{choice.labels.join('、')}</p> : <>
      <div className="cv-proposal-options" role="group" aria-label={proposal.title}>
        {proposal.options.map(option => <Pressable type="button" className="cv-act cv-proposal-option" key={option.id} aria-pressed={selected.includes(option.id)} disabled={!!pending.length}
          onClick={() => { setError(''); setSnapshot(detail); setSelected(current => proposal.multiple && !stale ? current.includes(option.id) ? current.filter(id => id !== option.id) : [...current, option.id] : [option.id]) }}>{option.label}</Pressable>)}
      </div>
      {!!openItems.length && <div className="cv-proposal-notes"><p>{uiText("確認時一併記錄這些意見：")}</p><List>{openItems.map(item => <ListItem key={item.id} data-append-key={item.id}>{item.text}</ListItem>)}</List></div>}
      <Pressable type="button" className="cv-act cv-proposal-confirm" disabled={!selected.length || !!pending.length || stale} onClick={() => setError(store.choose(snapshot ?? detail, proposal.id, selected))}>{uiText("確認選擇")}</Pressable>
      {stale && <p role="status">{uiText("畫布已有更新，原來的選擇仍保留。請看過新版，再點選要送出的選項。")}</p>}
      {error && <p className="cv-failed" role="alert">{error}</p>}
    </>}
    {!!pending.length && <List className="cv-items">{pending.map(word => <UnsentRow key={word.key} store={store} state={state} word={word}/>)}</List>}
  </section>
}
