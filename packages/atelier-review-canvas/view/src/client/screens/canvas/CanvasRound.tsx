import viewCatalog from '../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../../../../../view-ui/Controls'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, LayoutGrid, RotateCcw, X } from 'lucide-react'
import type { CanvasDetail, CanvasItem } from '../../../shared/contracts/canvas'
import { formatDecisionTime, textLang } from '../../../shared/stage-decision'
import { answerable, isPageAnchor, isWaiting, ITEM_LABEL, mainBlock, reopenSlot, roundOf, tooLong, unsentWords, type CanvasOp, type RoundItem } from '../../canvas/canvas-model'
import type { CanvasStore } from '../../canvas/canvas-store'
import { NoteComposer } from '../NoteComposer'
import { PinBadge } from '../TestReportNotes'
import { reducedMotion } from '../viewer-springs'
import { CanvasShot } from './CanvasShot'
import { canvasPlace, ownText } from '../../../shared/canvas-doc'
import { LengthNote } from './CanvasThreads'
import { UnsentActions } from './UnsentWords'

/** What the item says once a page has several: the user's own words for this item. */
const wordsOf = ({ item, thread }: RoundItem) => item.text || thread.messages[0]?.body || ''
const firstLine = (text: string) => text.split('\n')[0]

/** 上一輪的意見: every item the last decision sent, answered one by one. */
export function CanvasRoundList({ items, itemId, onPick, onPages, pageCount }: { items: RoundItem[]; itemId: string; onPick: (id: string) => void; onPages: () => void; pageCount: number }) {
  useUiLocale()
  const ref = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const list = ref.current, current = list?.querySelector<HTMLElement>('[aria-current="true"]')
    if (list && current && typeof list.scrollTo === 'function') list.scrollTo({ top: current.offsetTop - (list.clientHeight - current.offsetHeight) / 2, behavior: reducedMotion() ? 'auto' : 'smooth' })
  }, [itemId])
  return <nav ref={ref} className="cv-rail cv-list" aria-label={uiText("上一輪的意見")}>
    <Pressable type="button" className="cv-round-link" onClick={onPages}><LayoutGrid size={15} aria-hidden="true"/><span>{uiText("全部")} {pageCount} {uiText("頁")}</span></Pressable>
    {items.map(entry => <Pressable key={entry.item.id} type="button" className="cv-li" aria-current={entry.item.id === itemId || undefined} data-state={entry.item.state} onClick={() => onPick(entry.item.id)}>
      <PinBadge number={entry.thread.number} screen={isPageAnchor(entry.thread.anchor)}/>
      <span><b lang={textLang(wordsOf(entry))}>{firstLine(wordsOf(entry))}</b>{(entry.section ?? entry.page) && <small lang={textLang((entry.section ?? entry.page)!.title)}>{(entry.section ?? entry.page)!.title}</small>}</span>
      <ItemMark item={entry.item}/>
    </Pressable>)}
  </nav>
}

function ItemMark({ item }: { item: CanvasItem }) {
  useUiLocale()
  if (item.state === 'verified') return <Check className="cv-mark" data-state="verified" size={16} role="img" aria-label={uiText("可以")}/>
  if (item.state === 'reopened') return <RotateCcw className="cv-mark" data-state="reopened" size={15} role="img" aria-label={uiText("還要改")}/>
  if (item.state === 'not_done') return <X className="cv-mark" data-state="not_done" size={16} role="img" aria-label={uiText("沒做到")}/>
  return null
}

/** One item: the picture and words it was sent with, and the page as it is now with what the step reported. */
export function CanvasRoundItem({ store, detail, entry, ops, phone, onAnswered, onOpenPage, inactive }: {
  store: CanvasStore
  detail: CanvasDetail
  entry: RoundItem
  ops: CanvasOp[]
  phone: boolean
  /** Moves on to the next one still waiting. */
  onAnswered: () => void
  onOpenPage: (pageId: string, sectionId: string | null) => void
  inactive: boolean
}) {
  useUiLocale()
  const { item, thread, page, section } = entry, thing = section ?? page, canvasId = detail.canvas.id
  const [side, setSide] = useState<'then' | 'now'>('now')
  useEffect(() => setSide('now'), [item.id])
  const slot = reopenSlot(item.id), draft = store.draft(canvasId, slot)
  const block = canvasPlace(detail.doc, thread.anchor)?.block ?? mainBlock(thing)
  const text = thing ? [ownText(thing.title, block?.text), thing.reason].filter(Boolean).join('\n') || thing.title : uiText('這一頁已經拿掉')
  const can = answerable(item, detail.canvas.decisionVisitId)
  // The words this item carried; an earlier round's words in the same thread come first.
  const words = thread.messages.filter(message => message.createdAt <= item.createdAt || message.body === item.text).map(message => message.body)
  const followUp = thread.messages.filter(message => message.createdAt > item.createdAt && message.body !== item.text)
  const failed = unsentWords(canvasId, ops, []).filter(word => word.op!.state === 'failed' && word.op!.threadId === thread.id)
  const [voice, setVoice] = useState(false)
  const current = detail.revisions.find(revision => revision.rev === detail.canvas.rev)
  const then = <section className="test-report-column" aria-label={uiText("你當時看到的")} hidden={phone && side !== 'then'}>
    {!phone && <div className="test-report-column-head"><h3>{uiText("你當時看到的")}</h3><small>{uiText("第")} {roundOf(detail, thread.anchorRev)} {uiText("輪 ·")} {formatDecisionTime(thread.createdAt)}</small></div>}
    {!phone && <Words list={words.length ? words : [wordsOf(entry)]}/>}
    {thread.crop && <CanvasShot key={thread.crop.sha256} client={store.client} canvasId={canvasId} image={thread.crop} alt={msg`意見 ${thread.number} 當時的畫面`}/>}
  </section>
  const now = <section className="test-report-column" aria-label={uiText("現在")} data-tone={item.state === 'not_done' ? 'fail' : 'pass'} hidden={phone && side !== 'now'}>
    {!phone && <div className="test-report-column-head"><h3>{uiText("現在")}</h3><small>{uiText("第")} {roundOf(detail, detail.canvas.rev)} {uiText("輪 ·")} {formatDecisionTime(detail.doc.completedAt ?? current?.createdAt ?? detail.canvas.updatedAt)}</small></div>}
    {!phone && <Report item={item}/>}
    {block?.image ? <CanvasShot key={block.image.sha256} client={store.client} canvasId={canvasId} image={block.image} alt={msg`${thing?.title ?? ''} 現在的畫面`}/>
      : <div className="cv-text-page"><p lang={textLang(text)}>{text}</p></div>}
  </section>
  const target = { kind: 'reopen' as const, threadId: thread.id, itemId: item.id }
  const reopen = () => store.startDraft(canvasId, slot, target)
  const verdict = <div className="cv-verdict">
    {failed.map(word => <div key={word.key} className="cv-failed" role="alert">{word.error}<UnsentActions store={store} state={store.get()} word={word}/></div>)}
    {/* A recording ends in the words of the item it was started on, so its field stays until then. */}
    {(draft || voice) && <div className="cv-reopen" hidden={!draft}><NoteComposer client={store.client} className="test-report-composer cv-composer" label={msg`還要改：意見 ${thread.number}`} placeholder={uiText("還要改什麼")} sendLabel={uiText("還要改")} autoFocus inactive={inactive || !draft}
      value={draft?.text ?? ''} canSubmit={!!draft?.text.trim() && !tooLong(draft.text)} after={<LengthNote text={draft?.text ?? ''}/>}
      onChange={text => store.type(canvasId, slot, target, text)}
      dictation={() => text => store.dictate(canvasId, slot, target, text)} onVoice={busy => { setVoice(busy); store.setVoice(busy) }}
      onEscape={() => { if (draft?.text.trim()) (document.activeElement as HTMLElement | null)?.blur(); else store.clearDraft(canvasId, slot) }}
      onSubmit={() => { store.settle(canvasId, slot); onAnswered() }}/>
      <Pressable type="button" className="test-report-viewer-btn" aria-label={uiText("取消")} title={uiText("取消")} onClick={() => store.clearDraft(canvasId, slot)}><X size={17} aria-hidden="true"/></Pressable></div>}
    {draft ? null
      : can ? <>
        <Pressable type="button" className="cv-answer" data-main="true" onClick={() => { store.write(canvasId, { kind: 'verify', threadId: thread.id, itemId: item.id }); onAnswered() }}><Check size={17} aria-hidden="true"/>{uiText("可以")}</Pressable>
        <Pressable type="button" className="cv-answer" onClick={reopen}>{uiText("還要改")}</Pressable>
      </> : item.state === 'verified' || item.state === 'reopened' ? <p className="cv-answered" data-state={item.state}><ItemMark item={item}/><b>{ITEM_LABEL[item.state]}</b>{followUp.map(message => message.body).join('\n')}</p> : null}
    {!phone && page && !draft && <Pressable type="button" className="cv-link" onClick={() => onOpenPage(page.id, section?.id ?? null)}>{uiText("看這一頁")}</Pressable>}
  </div>
  if (phone) return <div className="cv-round-phone">
    <Words list={words.length ? words : [wordsOf(entry)]}/>
    {thread.crop && <div className="cv-seg" role="group" aria-label={uiText("當時和現在")}>
      <Pressable type="button" aria-pressed={side === 'then'} onClick={() => setSide('then')}>{uiText("當時")}</Pressable>
      <Pressable type="button" aria-pressed={side === 'now'} onClick={() => setSide('now')}>{uiText("現在")}</Pressable>
    </div>}
    {then}{now}
    <Report item={item}/>
    {verdict}
  </div>
  return <>{then}<div className="cv-round-now">{now}{verdict}</div></>
}

function Words({ list }: { list: string[] }) {
  return <div className="cv-quote">{list.map((text, index) => <p key={index} lang={textLang(text)}>{text}</p>)}</div>
}
/** What the step that worked on it said. */
function Report({ item }: { item: CanvasItem }) {
  useUiLocale()
  if (!item.result) return null
  const failed = item.state === 'not_done'
  return <div className="cv-quote" data-report={failed ? 'not_done' : 'done'}><p lang={textLang(item.result)}><b>{failed ? uiText('沒做到') : uiText('已改')}</b>{item.result}</p></div>
}

/** 可以 / 還要改 / 待看 / 沒做到 of the round, for the footer. */
export function roundStats(items: RoundItem[]) {
  const of = (state: CanvasItem['state']) => items.filter(({ item }) => item.state === state).length
  return { ok: of('verified'), again: of('reopened'), left: items.filter(({ item }) => isWaiting(item) && item.state !== 'not_done').length, notDone: of('not_done') }
}
