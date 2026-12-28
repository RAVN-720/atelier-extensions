import { readConfirmed, saveConfirmed, trackRead } from '../../view-ui/confirmed'
import { useConnectionRead } from '../../view-ui/connection-read'
import viewCatalog from './messages.compiled.json'
import { compiledMessages, getLocale, useLocale as useUiLocale } from '../../view-ui/catalog'
const { t: uiText, msg } = compiledMessages(viewCatalog)
// 訊息匣: every outgoing message by conversation thread, this package's proposals and core task-outbox drafts alike.
import { Fragment, useState, useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { ArrowDownUp, ArrowLeft, ArrowRight, Bot, CalendarClock, Check, EyeOff, PenLine, Plus, ChevronDown, CircleAlert, CircleHelp, CirclePause, Clock, ExternalLink, FileText, Github, Hourglass, ListTodo, MessageSquare, MessageSquareReply,
  Paperclip, Presentation, Rows3, Search, Send, Settings2, SkipForward, Slack, SlidersHorizontal, Undo2, WifiOff, X } from 'lucide-react'
import { Button, Checkbox, Input, MultilineInput, Pressable, Radio } from '../../view-ui/Controls'
import { CredentialButton, credentialLabel } from '../../view-ui/CredentialButton'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import { Popover } from '../../view-ui/Overlay'
import { SelectField } from '../../view-ui/SelectField'
import replies from './acknowledgments.cjs'
import threadsModule from './threads.cjs'
import './view.css'
import './append.css'
import { useAppend } from '../../view-ui/useAppend'
import { Voice } from './voice'
import { DraftInput, DraftText } from './mention-editor'

const { names, fromOutbox, fromCore, coreEdit, groupThreads, isEarlierReply, orders, groupRows, messageRef, slackRef, slackText, slackMarkup, peopleTitle } = threadsModule
const bridge = globalThis.atelierView
const call = (method, args = {}) => bridge.call('atelier-outbox.' + method, args)
const tabs = { get pending() { return uiText('需要我處理') }, get working() { return uiText('正在處理中') }, get scheduled() { return uiText('已排程') }, get sent() { return uiText('已完成') }, get sending() { return uiText('傳送中') }, get attention() { return uiText('需處理') }, get superseded() { return uiText('已失效') }, get dismissed() { return uiText('已略過') } }
const mainTabs = ['pending', 'working', 'scheduled', 'sent']
// What the task behind a message is doing now.
const work = {
  replying: ['Agent 正在回覆', MessageSquareReply], working: ['Agent 正在處理', Bot], person: ['等你處理', CircleHelp],
  queued: ['等待中', Hourglass], paused: ['已暫停', CirclePause], idle: ['目前沒有執行', Clock], completed: ['已完成', Check]
}
const groupings = { get project() { return uiText('專案') }, get task() { return uiText('任務') }, get source() { return uiText('來源') }, get none() { return uiText('不分組') } }
const orderings = { get activity() { return uiText('最新活動') }, get send() { return uiText('送出時間') }, get waiting() { return uiText('等最久') } }
const categories = { get notify() { return uiText('只通知指定任務') }, get availability() { return uiText('行程與出勤') }, get received() { return uiText('確認收到') }, get thanks() { return uiText('回應致謝') }, get other() { return uiText('其他') } }
// A draft's Slack text and place with names for ids; `body` stays what is sent, `text` is what people read and edit.
const named = known => d => {
  const ref = slackRef(d)
  if (!ref) return { ...d, text: d.body }
  const slack = slackText(known, ref.workspace)
  const channel = slack.channel(ref.ids.find(id => d.target.includes('/archives/' + id)))
  return { ...d, ...(d.mentionPlatform ? { text: d.body } : slack.edit(d.body)), context: slack.read(d.context), place: d.recipient ? d.place : channel || d.place }
}
// A message someone sent, with names for ids.
const received = known => m => {
  const ref = messageRef(m)
  if (!ref) return { ...m, place: m.workspace }
  const slack = slackText(known, ref.workspace)
  return { ...m, author: known?.[m.workspace + '/' + m.author] || uiText('Slack 成員'), text: slack.read(m.text), place: slack.channel(ref.ids[1]) }
}
// The agent's proposed time, while it can still be met.
const proposal = d => d.proposedAt && d.proposedAt > Date.now() + 60000 ? d.proposedAt : null
const failure = error => error?.message || uiText('目前無法完成操作，請再試一次。')
// A refusal that 直接送出設定 fixes: no account for the DM or the GitHub comment, or its vault item is gone.
const needsAccount = error => ['slack_account_missing', 'account_missing'].includes(error?.code)
const stamp = row => ({ id: row.id, revision: row.revision })
const matches = (a, b) => a.id === b.id && a.revision === b.revision && JSON.stringify(a.skipOptions) === JSON.stringify(b.skipOptions)
const LEAVE_MS = 220, MENU_MS = 160, TOAST_MS = 2600, UNDO_MS = 6000
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const local = (at, timeZone) => {
  const fields = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at)
  const p = Object.fromEntries(fields.map(({ type, value }) => [type, value]))
  return p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute
}
// Round-trip a wall clock through the zone, rejecting DST gaps.
function instant(value, zone) {
  const wall = Date.parse(value + 'Z')
  if (!Number.isFinite(wall)) return null
  let t = wall
  for (let i = 0; i < 3; i++) t += wall - Date.parse(local(t, zone) + 'Z')
  return local(t, zone) === value ? t : null
}
const dayAfter = (zone, n) => new Date(Date.parse(local(Date.now(), zone).slice(0, 10) + 'T00:00Z') + n * 86400000).toISOString().slice(0, 10)
const weekday = day => new Intl.DateTimeFormat(getLocale(), { timeZone: 'UTC', weekday: 'short' }).format(Date.parse(day + 'T12:00Z'))
function presets(zone) {
  const options = [[dayAfter(zone, 1), '09:00', uiText('明天 09:00')], [dayAfter(zone, 1), '13:30', uiText('明天 13:30')], [dayAfter(zone, 2), '09:00', weekday(dayAfter(zone, 2)) + ' 09:00']]
  return options.map(([day, time, label]) => ({ label, at: instant(day + 'T' + time, zone) })).filter(o => o.at && o.at > Date.now() + 60000)
}
const formatters = new Map()
function hm(t, zone) {
  if (!formatters.has(zone)) formatters.set(zone, new Intl.DateTimeFormat(getLocale(), { timeZone: zone, month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }))
  return formatters.get(zone).format(t)
}
// The conversations drafts answer, read live and kept in this page's memory only (never stored).
const talks = new Map(), talkListeners = new Set(), talkReads = new Map()
const talkKey = ref => JSON.stringify([ref.projectId, ref.origin, ref.id])
function setTalk(key, patch) {
  talks.set(key, { ...talks.get(key), ...patch })
  talkListeners.forEach(listener => listener())
}
function useTalks() {
  const [, bump] = useState(0)
  useEffect(() => {
    const listener = () => bump(n => n + 1)
    talkListeners.add(listener)
    return () => { talkListeners.delete(listener) }
  }, [])
  return talks
}
// A refresh keeps pages already loaded further back.
function mergeTalk(old, next) {
  if (!old || next.kind === 'github' || next.threaded || old.channel !== next.channel || old.target !== next.target) return next
  const first = next.messages[0]?.ts
  const older = first ? old.messages.filter(m => m.ts < first) : []
  return older.length ? { ...next, messages: [...older, ...next.messages], earlier: old.earlier, people: { ...old.people, ...next.people } } : next
}
function loadTalk(ref) {
  const key = talkKey(ref)
  if (talkReads.has(key)) return talkReads.get(key)
  setTalk(key, { loading: true })
  const read = trackRead(call('conversation', ref), 'conversation')
    .then(data => setTalk(key, { data: mergeTalk(talks.get(key)?.data, data), error: null, failures: 0, loading: false }),
      error => setTalk(key, { error, failures: (talks.get(key)?.failures || 0) + 1, loading: false }))
    .finally(() => talkReads.delete(key))
  talkReads.set(key, read)
  return read
}
async function loadEarlier(ref) {
  const key = talkKey(ref), current = talks.get(key)?.data
  if (!current?.messages.length || talkReads.has(key + ':earlier')) return
  const read = call('conversation', { ...ref, before: current.messages[0].ts }).then(page => {
    const latest = talks.get(key)?.data || current
    const seen = new Set(latest.messages.map(m => m.ts))
    setTalk(key, { data: { ...latest, earlier: page.earlier, people: { ...page.people, ...latest.people },
      messages: [...page.messages.filter(m => !seen.has(m.ts)), ...latest.messages] }, pageError: null })
  }, error => setTalk(key, { pageError: error })).finally(() => talkReads.delete(key + ':earlier'))
  talkReads.set(key + ':earlier', read)
  return read
}
const permalink = /^https:\/\/[a-z0-9-]+\.slack\.com\/archives\/[CDG][A-Z0-9]+(?:\/p\d{16}|$)/
/** The conversation a thread answers: its newest draft, this package's first, or the message a task handles. */
function talkRef(t) {
  if (t.source === 'github') {
    const original = /^https:\/\/github\.com\/[^/]+\/[^/]+\/(pull|issues)\/\d+/
    const draft = [...t.drafts].reverse().find(d => d.source === 'github' && original.test(d.target))
    if (draft) return { origin: draft.origin, id: draft.id }
    const message = t.messages.at(-1)
    return message && original.test(message.url) ? { origin: 'message', id: message.url, projectId: t.projectId } : null
  }
  if (t.source !== 'slack') return null
  const latest = t.messages.find(m => m.id === t.currentMessageId)
  const current = t.drafts.find(d => d.key === t.currentDraftKey)
  if (current && permalink.test(current.target)) return { origin: current.origin, id: current.id }
  if (latest && (t.latestSlackStamp || t.state === 'working' || latest.attention) && permalink.test(latest.url)) return { origin: 'message', id: latest.url, projectId: t.projectId }
  const drafts = [...t.drafts].reverse().filter(d => d.source === 'slack' && permalink.test(d.target))
  const d = drafts.find(x => x.origin === 'outbox' && x.state === t.state) || drafts.find(x => x.origin === 'outbox') || drafts[0]
  if (d) return { origin: d.origin, id: d.id }
  const m = t.messages[t.messages.length - 1]
  return m && permalink.test(m.url) ? { origin: 'message', id: m.url, projectId: t.projectId } : null
}
/** 「回覆 <name>」 for a DM or group DM once its conversation names the people in it. */
function talkTitle(t, talk, known) {
  if (!talk || !t.drafts.length || !['dm', 'group'].includes(talk.kind)) return null
  const who = peopleTitle(talk.peers.map(id => talk.people[id] || known?.[talk.workspace + '/' + id]))
  return who ? uiText('回覆 ') + who : null
}

const ago = t => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? uiText('剛剛') : m < 60 ? m + uiText(' 分鐘前') : m < 1440 ? Math.round(m / 60) + uiText(' 小時前') : Math.round(m / 1440) + uiText(' 天前') }

function AsanaMark(props) {
  return <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" {...props}>
    <circle cx="12" cy="7" r="4.2"/><circle cx="6" cy="16" r="4.2"/><circle cx="18" cy="16" r="4.2"/></svg>
}
function NotionMark(props) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true" {...props}>
    <rect x="3.5" y="3.5" width="17" height="17" rx="2.5"/><path d="M8.5 16.5v-9l7 9v-9"/></svg>
}
const marks = { discord: MessageSquare, slack: Slack, github: Github, asana: AsanaMark, slides: Presentation, notion: NotionMark, other: MessageSquare }
const requestSources = {
  'atelier-slack-triage': 'slack', 'atelier-github-pr': 'github', 'atelier-asana-sync': 'asana',
  'atelier-notion-sync': 'notion', 'atelier-linear-tools': 'linear', 'atelier-google-calendar': 'calendar', 'atelier-slides-sync': 'slides'
}
const sourceName = (source, service) => ({ linear: 'Linear', calendar: uiText('Google 日曆') })[source] || names[source] || service || uiText('其他')
function SourceMark({ source, name, size = 'md' }) {
  const Icon = marks[source] || MessageSquare
  return <span className="source-mark" data-source={source} data-size={size} title={name} aria-label={name} role="img"><Icon/></span>
}

// Keeps a closing surface mounted until its exit animation ends; it stops taking input at once.
function useExit(open, ms = MENU_MS) {
  const [mounted, setMounted] = useState(open)
  useEffect(() => {
    if (open) { setMounted(true); return }
    const timer = setTimeout(() => setMounted(false), ms)
    return () => clearTimeout(timer)
  }, [open, ms])
  return { mounted: open || mounted, state: open ? 'open' : 'closing' }
}
function useMenu() {
  const [open, setOpen] = useState(false), trigger = useRef(null)
  const { mounted, state } = useExit(open)
  const close = refocus => { setOpen(false); if (refocus) trigger.current?.focus() }
  return { open, setOpen, trigger, mounted, state, close }
}

function SlidingTabs({ tab, counts, onChange }) {
  const box = useRef(null), [bar, setBar] = useState(null)
  const shown = Object.keys(tabs).filter(key => mainTabs.includes(key) || counts[key] || tab === key)
  useLayoutEffect(() => {
    const el = box.current?.querySelector('[aria-selected=true]')
    if (!el) return
    setBar({ left: el.offsetLeft, width: el.offsetWidth })
    // The tabs scroll inside their own row; keep the chosen one in view without moving the page.
    const row = box.current
    if (el.offsetLeft < row.scrollLeft) row.scrollLeft = el.offsetLeft
    else if (el.offsetLeft + el.offsetWidth > row.scrollLeft + row.clientWidth) row.scrollLeft = el.offsetLeft + el.offsetWidth - row.clientWidth
  }, [tab, shown.join()])
  return <div className="line inbox-tabs" role="tablist" ref={box}>
    {shown.map(key => <Pressable key={key} role="tab" aria-selected={tab === key} onClick={() => onChange(key)}>{tabs[key]}<small>{counts[key] || 0}</small></Pressable>)}
    {bar && <span className="tab-bar" aria-hidden="true" style={{ transform: `translateX(${bar.left}px)`, width: bar.width }}/>}
  </div>
}

function DisplayMenu({ grouping, setGrouping, ordering, setOrdering }) {
  useUiLocale()
  const menu = useMenu()
  return <div className="anchor">
    <Button ref={menu.trigger} className="display-trigger" aria-expanded={menu.open} aria-haspopup="dialog" onClick={() => menu.setOpen(!menu.open)}>
      <SlidersHorizontal/>{uiText("顯示")}</Button>
    {menu.mounted && <Popover label={uiText("顯示設定")} trigger={menu.trigger} align="end" className="pop display-menu" data-state={menu.state} onClose={menu.close}>
      <div className="line setting"><span><Rows3/>{uiText("分組")}</span>
        <SelectField aria-label={uiText("分組")} size="sm" value={grouping} onChange={setGrouping} options={Object.entries(groupings).map(([value, label]) => ({ value, label }))}/></div>
      <div className="line setting"><span><ArrowDownUp/>{uiText("排序")}</span>
        <SelectField aria-label={uiText("排序")} size="sm" value={ordering} onChange={setOrdering} options={Object.entries(orderings).map(([value, label]) => ({ value, label }))}/></div>
    </Popover>}
  </div>
}

function WorkState({ state }) {
  useUiLocale()
  const [label, Icon] = work[state] || work.idle
  return <span className="line work-state" data-state={state}><Icon/>{uiText(label)}</span>
}
/** The tasks handling this conversation's messages; each opens its task. */
function Working({ tasks, openTask }) {
  useUiLocale()
  return <section className="working" aria-label={uiText("處理這則訊息的任務")}>
    {tasks.map(t => <Pressable key={t.id} className="line work-task" title={uiText('前往任務：') + t.title} onClick={() => openTask(t.id)}>
      <WorkState state={t.state}/>
      <span className="identity"><strong>{t.title}</strong>{(t.step || t.detail) && <small>{[t.step, t.detail].filter(Boolean).join(' · ')}</small>}</span>
      <span className="line end go">{uiText("前往任務")}<ArrowRight/></span>
    </Pressable>)}
  </section>
}

const canSkip = t => t.source === 'slack' && t.state === 'working'

function previewText(t) {
  if (t.preview != null) return t.preview
  const message = t.latestSlackStamp ? t.messages.find(m => m.id === t.currentMessageId) : t.messages.at(-1)
  const lead = [...t.drafts].reverse().find(d => d.state === t.state) || t.drafts[t.drafts.length - 1]
  return t.request ? t.task : !lead || t.state === 'working' || (t.state === 'attention' && message?.attention)
    ? (lead && message?.author && t.title !== message.author && message.text ? message.author + '：' : '') + (message?.text || '')
    : message?.text ? [message.author, message.text].filter(Boolean).join('：') : uiText('新訊息：') + (lead.text || lead.actions?.[0]?.title || '')
}

// This host store is scoped to the package and workspace connection. Persist
// list presentation only, never action payloads, files or unsaved edits.
const previewKey = 'inbox-preview-v2'
function savePreview(threads, data) {
  const previews = threads.map(t => ({
    id:t.id, title:t.title, project:t.project, task:t.task, service:t.service, source:t.source,
    place:t.place, latest:t.latest, nextSend:t.nextSend, pending:t.pending, state:t.state,
    preview:String(previewText(t) || '').slice(0,200), request:!!t.request,
    tasks:t.tasks.slice(0,1).map(({state}) => ({state})), messages:[],
    drafts:t.drafts.filter(d => d.state === 'scheduled').slice(0,1).map(({state,sendAt}) => ({state,sendAt}))
  }))
  const summary = { previews, canSkip:data.canSkip, canIgnore:data.canIgnore }
  if (bridge.saveConfirmed) return saveConfirmed(previewKey, summary)
  const raw = JSON.stringify(summary)
  bridge.setDrafts?.({[previewKey]:raw.length <= 512000 ? raw : null})?.catch(() => {})
}

async function restorePreview() {
  const value = bridge.readConfirmed ? await readConfirmed(previewKey) : JSON.parse((await bridge.getDrafts?.())?.[previewKey] || 'null')
  if (!Array.isArray(value?.previews) || !value.previews.every(t => typeof t?.id === 'string' &&
    typeof t.project === 'string' && typeof t.preview === 'string' && Array.isArray(t.tasks) &&
    (t.state !== 'working' || t.tasks[0]) && Array.isArray(t.drafts) && Array.isArray(t.messages))) return
  for (const t of value.previews) t.nextSend ??= Infinity
  return {...value, items:[], core:[], messages:[]}
}

function ThreadRow({ phase, ignore, t, zone, current, onSelect, picked, toggle, selectable, leaving, skip, busy }) {
  useUiLocale()
  const scheduled = t.drafts.find(d => d.state === 'scheduled' && d.sendAt)
  const snippet = previewText(t)
  const soon = scheduled && scheduled.sendAt - Date.now() < 6 * 86400000
  return <div className="row-wrap" data-append={phase} inert={leaving || undefined} data-leaving={leaving || undefined}><div className="row-clip"><div className="line row thread-row" data-current={current}>
    {selectable && !t.request && (!skip || canSkip(t)) && <Checkbox checked={picked} onChange={() => toggle([t])} aria-label={uiText('選取 ') + t.title}/>}
    <Pressable aria-current={current} onClick={() => onSelect(t.id)}>
      <SourceMark source={t.source} name={sourceName(t.source, t.service)}/>
      <span className="identity">
        <span className="line"><strong>{t.title}</strong></span>
        {t.place && <small>{t.place}</small>}
        {snippet && <small className="snippet">{snippet}</small>}
      </span>
      <span className="row-meta">
        {scheduled && !t.pending ? <small className="line"><CalendarClock/>{soon ? hm(scheduled.sendAt, zone).replace(/^\d+\/\d+（(.+?)）\s*/, '$1 ') : hm(scheduled.sendAt, zone)}</small>
          : <small>{t.latest ? ago(t.latest) : ''}</small>}
        {t.state === 'working' && <WorkState state={t.tasks[0].state}/>}
        {t.pending > 0 && <em className="count" aria-label={t.pending + uiText(' 則草稿')}>{t.pending}</em>}
      </span>
    </Pressable>
    {t.state === 'working' && (ignore || (skip && canSkip(t))) && <div className="thread-tools">
      {ignore && <Button variant="icon" className="row-ignore" title={uiText('忽略訊息')} aria-haspopup="dialog"
        aria-label={uiText('忽略訊息') + ' ' + t.title} disabled={busy} onClick={() => ignore(t)}><EyeOff/></Button>}
      {skip && canSkip(t) && <Button variant="icon" className="row-skip" title={uiText("略過")} aria-label={uiText('略過 ') + t.title} disabled={busy} onClick={() => skip([t])}><SkipForward/></Button>}
    </div>}
  </div></div></div>
}

function Queue({ rows, motionScope, grouping, current, leaving, picked, ...rest }) {
  useUiLocale()
  const [folded, fold] = useState(new Set())
  const { visible, phase } = useAppend(rows, { scope: motionScope, duration: LEAVE_MS, leaving })
  return <div className="queue">{groupRows(visible, grouping).map(([key, items]) => {
    const count = items.filter(row => phase(row) !== 'exit').length
    const name = grouping === 'source' ? sourceName(key, items[0].service) : grouping === 'task' ? items[0].task : key
    return <section key={key} inert={!count || undefined}>
      {key && <div className="group-title line">
        <Pressable aria-expanded={!folded.has(key)} onClick={() => { const next = new Set(folded); next.has(key) ? next.delete(key) : next.add(key); fold(next) }}>
          <ChevronDown className="fold"/>
          {grouping === 'source' && <SourceMark source={key} name={name} size="sm"/>}<strong>{name}</strong>
          {grouping === 'task' && <small>{items[0].project}</small>}
          <small className="end">{count} {uiText("串")}</small>
        </Pressable>
      </div>}
      <div className="group-body" data-folded={folded.has(key) || undefined}><div>
        {items.map(t => <ThreadRow key={t.id} t={t} current={t.id === current} phase={phase(t)} leaving={leaving.has(t.id) || phase(t) === 'exit'} picked={picked.has(t.id)} {...rest}/>)}
      </div></div>
    </section>
  })}</div>
}

const photo = type => /^image\/(png|jpeg|gif|webp|avif)$/i.test(type)
function FilePreview({ file, item, show }) {
  useUiLocale()
  const [src, setSrc] = useState(null)
  const [error, setError] = useState(false)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    if (!photo(file.mimeType)) return
    let disposed = false
    const source = file.dataBase64 ? Promise.resolve(file) : call('file', { id: item.id, fileId: file.id })
    source.then(f => {
      if (disposed) return
      if (!photo(f.mimeType) || !f.dataBase64) throw Error()
      setSrc('data:' + f.mimeType + ';base64,' + f.dataBase64)
    }).catch(() => { if (!disposed) setError(true) })
    return () => { disposed = true }
  }, [item.id, file.id, file.dataBase64, file.mimeType, attempt])
  return <Pressable className="file" title={file.name} onClick={() => {
    if (error) { setError(false); setSrc(null); retry(n => n + 1) }
    else show({ src, name: file.name, size: file.size })
  }}>{src && !error ? <img alt="" src={src} onError={() => setError(true)}/> : <FileText/>}
    <span>{error ? uiText('重試預覽') : file.name}</span></Pressable>
}
function encode(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve({ name: file.name, size: file.size, mimeType: file.type || 'application/octet-stream', dataBase64: reader.result.split(',')[1] })
    reader.onerror = () => reject(Error(uiText('無法讀取附件。')))
    reader.readAsDataURL(file)
  })
}
function Modal({ children, close, label }) {
  useUiLocale()
  const ref = useRef(null)
  useEffect(() => { ref.current.showModal() }, [])
  return <dialog ref={ref} aria-label={label} onCancel={event => { event.preventDefault(); close() }}>
    <header className="line"><h2>{label}</h2><Button className="end" variant="icon" onClick={close} aria-label={uiText("關閉")}><X/></Button></header>
    {children}
  </dialog>
}

/** Send times: now, the agent's proposal, presets and a custom time, all in the reader's own zone. */
function TimeMenu({ menu, zone, proposal, selected, onPick, title = uiText('送出時間'), now = true }) {
  useUiLocale()
  const [custom, setCustom] = useState(false)
  const [time, setTime] = useState(dayAfter(zone, 1) + 'T10:00')
  const at = instant(time, zone)
  const invalid = !at || at <= Date.now() + 60000
  const options = presets(zone)
  const listed = proposal && !options.some(o => o.at === proposal) ? [{ label: uiText('Agent 建議'), at: proposal }, ...options] : options
  const pick = when => { menu.close(false); onPick(when) }
  return <Popover role="menu" label={title} trigger={menu.trigger} align="end" className="pop send-menu" data-state={menu.state} onClose={menu.close}>
    <small className="menu-title">{title}</small>
    {now && <Pressable role="menuitemradio" aria-checked={selected === null} onClick={() => pick(null)}><Send/>{uiText("立即送出")}</Pressable>}
    {listed.map(o => <Pressable key={o.at} role="menuitemradio" aria-checked={selected === o.at} onClick={() => pick(o.at)}>
      <CalendarClock/>{o.label}<small className="end">{hm(o.at, zone)}</small></Pressable>)}
    <Pressable role="menuitem" aria-expanded={custom} onClick={() => setCustom(!custom)}><Clock/>{uiText("自訂時間")}</Pressable>
    <div className="reveal" data-open={custom || undefined}><div><div className="line custom-time">
      <Input type="datetime-local" aria-label={uiText("自訂送出時間")} value={time} onChange={e => setTime(e.target.value)} tabIndex={custom ? 0 : -1}/>
      <Button variant="primary" disabled={invalid} tabIndex={custom ? 0 : -1} onClick={() => pick(at)}>{uiText("排程")}</Button>
    </div><small className="zone">{zone}</small></div></div>
  </Popover>
}

const onlyRequest = d => !!d.request?.trim() && !d.actions?.length && !d.body.trim()
const emptyMessage = d => d.editable && !d.actions?.length && !d.body.trim() && !d.request?.trim()
const requestNotice = () => uiText('不回覆原串，只把指示交給原任務。')
const requestLabel = () => uiText('核准並交給任務')

const ruleLabel = rule => getLocale() === 'en' && rule.labelEn ? rule.labelEn : rule.label

// The thread scrolls independently. Keep the menu outside its clipping region
// and within the visible viewport when the keyboard moves the anchor.
function SkipMenu({ menu, options, pick, busy }) {
  const trigger = menu.trigger.current
  const [style, place] = useState()
  useLayoutEffect(() => {
    const viewport = window.visualViewport
    function position() {
      const rect = trigger.getBoundingClientRect()
      const x = viewport?.offsetLeft || 0, y = viewport?.offsetTop || 0
      const w = viewport?.width || window.innerWidth, h = viewport?.height || window.innerHeight
      const width = Math.min(340, w - 16)
      const left = Math.max(x + 8, Math.min(rect.left, x + w - width - 8))
      const above = rect.top - y - 14, below = y + h - rect.bottom - 14
      if (Math.max(above, below) < 150 || rect.bottom < y || rect.top > y + h) {
        place({ left, width, top: y + 8, maxHeight: h - 16 })
      } else place(above >= below
        ? { left, width, bottom: window.innerHeight - rect.top + 6, top: 'auto', maxHeight: above, transformOrigin: 'bottom left' }
        : { left, width, top: rect.bottom + 6, maxHeight: below })
    }
    position()
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    viewport?.addEventListener('resize', position)
    viewport?.addEventListener('scroll', position)
    return () => {
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
      viewport?.removeEventListener('resize', position)
      viewport?.removeEventListener('scroll', position)
    }
  }, [trigger])
  const title = uiText('自動略過來自…的訊息')
  return createPortal(<Popover role="menu" label={title} trigger={menu.trigger} className="pop skip-menu" style={style}
    data-state={menu.state} inert={!menu.open} onClose={menu.close}>
    <small className="menu-title">{title}</small>
    {options.map(rule => <Pressable key={rule.kind + ':' + rule.subject} role="menuitem" disabled={busy}
      onClick={() => { menu.close(false); pick({ kind: rule.kind, subject: rule.subject }) }}>{ruleLabel(rule)}</Pressable>)}
  </Popover>, trigger.closest('.inbox'))
}

function SkipButton({ d, act, busy }) {
  useUiLocale()
  const menu = useMenu()
  const once = <Button disabled={busy} onClick={() => act('dismiss', d)}>{uiText("略過")}</Button>
  const options = d.item.skipOptions
  if (!options?.length) return once
  return <div data-part="skip" className="split-skip" data-open={menu.open || undefined}>
    {once}
    <Button ref={menu.trigger} className="split-arrow" disabled={busy} aria-label={uiText('自動略過來自…的訊息')}
      aria-haspopup="menu" aria-expanded={menu.open} onClick={() => menu.setOpen(!menu.open)}><ChevronDown/></Button>
    {menu.mounted && <SkipMenu menu={menu} options={options} busy={busy} pick={rule => act('dismiss', d, rule)}/>}
  </div>
}

// Slack-style: the main half approves as proposed, the arrow changes when.
function SendButton({ d, zone, busy, send }) {
  useUiLocale()
  const menu = useMenu()
  const at = proposal(d)
  const label = onlyRequest(d) ? requestLabel() : d.actions?.length ? uiText('核准並執行') : uiText('核准並送出')
  return <div className="anchor split-send" data-open={menu.open || undefined}>
    <Button variant="primary" disabled={busy} onClick={() => send(at)}>
      {at ? <CalendarClock/> : <Send/>}{at ? uiText('核准，') + hm(at, zone) + uiText(' 送出') : label}</Button>
    <Button variant="primary" ref={menu.trigger} className="split-arrow" disabled={busy} aria-label={uiText("修改送出時間")} aria-haspopup="menu" aria-expanded={menu.open}
      onClick={() => menu.setOpen(!menu.open)}><ChevronDown/></Button>
    {menu.mounted && <TimeMenu menu={menu} zone={zone} proposal={at} selected={at} onPick={send}/>}
  </div>
}

function RescheduleButton({ d, zone, busy, move }) {
  useUiLocale()
  const menu = useMenu()
  return <div className="anchor reschedule" data-open={menu.open || undefined}>
    <Button ref={menu.trigger} disabled={busy} aria-haspopup="menu" aria-expanded={menu.open} onClick={() => menu.setOpen(!menu.open)}>
      <CalendarClock/>{uiText("變更時間")}<ChevronDown className="chevron"/></Button>
    {menu.mounted && <TimeMenu menu={menu} zone={zone} title={uiText("變更送出時間")} selected={d.sendAt} now={d.origin === 'outbox'} onPick={move}/>}
  </div>
}

// A calendar invite as Google receives it: the event's own time zone, the rules in words, every guest.
function Invite({ d }) {
  useUiLocale()
  const v = d.invite
  return <dl className="invite" data-part="invite">
    <dt>{uiText("標題")}</dt><dd><strong>{v.title}</strong></dd>
    <dt>{uiText("時間")}</dt><dd>{v.when} <small>{v.timeZone}</small></dd>
    {v.repeat.length > 0 && <><dt>{uiText("重複")}</dt><dd>{v.repeat.join('\n')}</dd></>}
    <dt>{uiText("邀請")}</dt><dd>{v.attendees.join('、')}</dd>
    {v.location && <><dt>{uiText("地點")}</dt><dd>{v.location}</dd></>}
    <dt>Meet</dt><dd>{v.meet ? uiText('附會議連結') : uiText('不附')}</dd>
    {v.account && <><dt>{uiText("寄件帳號")}</dt><dd>{v.account}</dd></>}
    {d.item.body && <><dt>{uiText("說明")}</dt><dd>{d.item.body}</dd></>}
  </dl>
}

function DmState({ d, rule, settings }) {
  useUiLocale()
  const r = d.item
  if (!r.workspace && !r.learningScope) return null
  return <div className="line dm-state" data-part="dm-category">
    <strong className="domain">{r.learningScope || r.workspace}</strong><span>{categories[r.category]}</span>
    {r.automatic ? <span>{uiText("自動核准")}</span> : !r.eligible || r.issue ? <small>{uiText("需本人核准")}</small> : rule?.enabled && <small>{uiText("連續直接核准")} {rule.streaks[r.category]}/3</small>}
    <Button className="end" onClick={settings}>{uiText("核准規則")}</Button>
  </div>
}

function PhoneEditor({ d, label, value, change, done, busy, opinion }) {
  const dialog = useRef(null), field = useRef(null)
  const [issue, setIssue] = useState('')
  useLayoutEffect(() => {
    const el = dialog.current
    el.showModal()
    field.current.focus()
    // Opening the host dialog can blur the iframe after the original tap.
    bridge.setExpanded(true).then(() => requestAnimationFrame(() => {
      if (el.open && (document.activeElement === document.body || document.activeElement === el))
        field.current?.focus({ preventScroll: true })
    })).catch(error => setIssue(failure(error)))
    return () => {
      el.close()
      bridge.setExpanded(false).catch(() => {})
    }
  }, [])
  return <dialog ref={dialog} className="phone-editor" aria-label={label}
    onCancel={event => { event.preventDefault(); done() }}>
    <div className="line">
      <div><strong>{d.recipient || d.place || d.title}</strong>
        <small>{sourceName(d.source, d.service)} · {label}</small></div>
      <Button className="end" onClick={done}>{d.mentionPlatform && !opinion ? uiText("完成編輯") : uiText("完成")}</Button>
    </div>
    {issue && <small role="alert">{issue}</small>}
    {opinion ? <MultilineInput ref={field} aria-label={label} value={value} readOnly={busy} onChange={e => change(e.target.value)}/>
      : <DraftInput mobile field={field} d={d} change={change} busy={busy} call={call}/>}
  </dialog>
}

function TaskRequest({ d, update, save, busy }) {
  useUiLocale()
  const [opened, open] = useState(false)
  const change = (request, now) => update(d.item, () => ({request}), now)
  if (!d.editable) return d.request && <div className="follow-up" data-part="request">
    <strong>{uiText('交給原任務的指示')}</strong><p>{d.request}</p>
  </div>
  if (!opened && !d.request) return <Button data-part="add-request" disabled={busy} onClick={() => open(true)}>
    <Plus/>{uiText('交代原任務')}
  </Button>
  return <div className="follow-up" data-part="request">
    <div className="line"><strong>{msg`核准後交給「${d.task}」`}</strong>
      <Button className="end" disabled={busy} onClick={() => { open(false); if (d.request) change('', true) }}>
        {uiText('移除')}
      </Button>
    </div>
    <MultilineInput aria-label={uiText('交給原任務的指示')} autoFocus={opened} rows={2}
      placeholder={uiText('交代原任務接下來要做的事')} readOnly={busy} value={d.request}
      onChange={e => change(e.target.value)} onBlur={() => save(d.id)}/>
    <small>{!d.body.trim() && !d.actions?.length ? requestNotice() : d.body.trim()
      ? uiText('訊息送出後，原任務會收到這段話並自行處理，例如建立任務或通知其他任務。')
      : uiText('不回覆原串。核准的操作完成後，才把指示交給原任務。')}</small>
  </div>
}

function RequestResult({ d, act, busy }) {
  useUiLocale()
  return <div data-part="request">
    <p>{d.request}</p>
    {d.requestState === 'failed' ? <div className="line warning" role="alert">
      <span>{uiText('未能交給原任務：')}{uiText(d.requestReason)}</span>
      <Button data-part="retry-request" disabled={busy} onClick={() => act('retryRequest', d)}>{uiText('重新交辦')}</Button>
    </div> : <small>{d.requestState === 'done' ? uiText('已交給原任務') : uiText('等待交給原任務')}</small>}
  </div>
}

function Draft({ mobile, d, zone, rule, settings, act, busy, update, save, revert, uploading, setBody, openTask, inThread }) {
  useUiLocale()
  const input = useRef(null), box = useRef(null)
  const [preview, show] = useState(null)
  const [adding, setAdding] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [asking, setAsking] = useState(false)
  const outbox = d.origin === 'outbox', r = d.item
  const editable = d.editable
  const [editing, edit] = useState(null)
  const changeBody = (text, mentions) => setBody(d, d.save ? d.save(text) : text, mentions)
  const opinion = editing === 'feedback'
  function finish() {
    if (!opinion && outbox) save(r.id)
    edit(null)
  }
  useLayoutEffect(() => {
    if (!box.current) return
    const el = box.current
    const grow = () => { el.style.height = 'auto'; el.style.height = (el.scrollHeight + 2) + 'px' }
    grow()
    window.addEventListener('resize', grow)
    return () => window.removeEventListener('resize', grow)
  }, [d.text, editable])
  async function add(files) {
    if (!files.length) return
    uploading(n => n + 1); setAdding(true)
    try {
      if (files.length + r.attachments.length > 8 || [...files, ...r.attachments].reduce((sum, f) => sum + f.size, 0) > 3 * 1024 * 1024) throw Error(uiText('每則訊息最多 8 個附件，合計上限 3 MB。'))
      const additions = await Promise.all(files.map(encode))
      update(r, current => ({ attachments: [...current.attachments, ...additions] }), true)
    } catch (e) { act.fail(e) } finally { uploading(n => n - 1); setAdding(false) }
  }
  const anchor = outbox ? 'draft-' + d.id : undefined
  if (d.state === 'sent') return <div id={anchor} tabIndex={-1} className="msg mine" data-state="sent">
    <span className="avatar" aria-hidden="true">{uiText("我")}</span>
    <div><div className="line"><strong>{uiText("我")}</strong>{d.sentAt && <small>{hm(d.sentAt, zone)}</small>}
      {!onlyRequest(d) && !inThread && <small className="sent"><Check/>{d.invite ? uiText('已建立活動並寄出邀請') : uiText('已送出並核對')}</small>}
      {/^https:\/\//.test(d.receipt) && <a className="receipt" href={d.receipt}><ExternalLink/></a>}</div>
      {d.invite ? <Invite d={d}/> : !onlyRequest(d) && !inThread && <p>{d.text ? <DraftText d={d}/> : d.actions?.map(a => a.title).join('、')}</p>}
      {d.request && <RequestResult d={d} act={act} busy={busy}/>}</div>
  </div>
  const scheduled = d.state === 'scheduled', pending = d.state === 'pending'
  return <section id={anchor} tabIndex={-1} className="draft" data-state={d.state}>
    <div className="line draft-head">
      <h3>✦ {pending ? (d.invite ? uiText('日曆邀請') : uiText('回覆草稿')) : tabs[d.state]}</h3>
      <Pressable className="task-pill" title={uiText('開啟任務：') + d.task} onClick={() => openTask(d.taskId)}><ListTodo/><span>{d.task}</span></Pressable>
      {outbox && r.mode === 'agent' && !r.workspace && <small className="line agent"><Bot/>{uiText("Agent 代送")}</small>}
      {scheduled && d.sendAt && <small className="end line"><CalendarClock/>{hm(d.sendAt, zone)}</small>}
      {pending && d.proposedAt && !proposal(d) && <small className="end line"><CalendarClock/>{uiText("建議時間")} {hm(d.proposedAt, zone)} {uiText("已過")}</small>}
    </div>
    {outbox && <DmState d={d} rule={rule} settings={settings}/>}
    {d.reason && !pending && <p className="warning">{d.reason}</p>}
    {d.invite?.note && <p className="note" data-part="invite-note">{uiText("請先確認：")}{d.invite.note}</p>}
    {d.invite ? <Invite d={d}/> : editable && mobile ? <Pressable className="body phone-preview" disabled={busy}
      aria-description={d.text} aria-label={uiText("回覆草稿")} onClick={() => edit('body')}>
      {d.text ? <DraftText d={d}/> : uiText("輸入回覆")} <PenLine aria-hidden="true"/>
    </Pressable> : editable ? <DraftInput field={box} d={d} change={changeBody} busy={busy} call={call}
      onBlur={() => outbox && save(r.id)}/> : d.text && <p className="body"><DraftText d={d}/></p>}
    {outbox && <TaskRequest d={d} update={update} save={save} busy={busy}/>}
    {r.issue && <div className="line warning" role="alert">{r.issue}<Button onClick={() => save(r.id)}>{uiText("重試")}</Button><Button onClick={() => revert(r.id)}>{uiText("捨棄修改")}</Button></div>}
    {d.actions?.map((a, i) => <div key={i} className="follow-up" data-part="follow-up">
      <div className="line"><strong>{i + 1}. {a.title}</strong>
        {editable && <Button className="end" disabled={busy} onClick={() => update(r, v => ({ actions: v.actions.filter((_, j) => i !== j) }), true)}>{uiText("移除操作")}</Button>}</div>
      {editable && a.kind !== 'task.notify' ? <MultilineInput aria-label={a.title} readOnly={busy} value={a.body}
        onChange={e => { const body = e.target.value; update(r, v => ({ actions: v.actions.map((x, j) => i === j ? { ...x, body } : x) })) }}
        onBlur={() => save(r.id)}/> : <p>{a.body}</p>}
    </div>)}
    {outbox && r.attachments.length > 0 && <div className="attachments">
      <div className="files">{r.attachments.map((file, i) => <div className="line asset" key={file.id || i + file.name}>
        <FilePreview file={file} item={r} show={show}/>
        {editable && <Button variant="icon" title={uiText("移除附件")} aria-label={uiText('移除附件 ') + file.name} disabled={busy || adding}
          onClick={() => update(r, () => ({ attachments: r.attachments.filter(f => f !== file) }), true)}><X/></Button>}
      </div>)}</div>
    </div>}
    {outbox && editable && r.mode === 'agent' && <input type="file" hidden multiple ref={input} onChange={e => { add(Array.from(e.target.files)); e.target.value = '' }}/>}
    {pending && <div className="reveal" data-open={asking || undefined}><div><div className="line feedback">
      {mobile ? <Pressable className="phone-preview" disabled={busy} tabIndex={asking ? 0 : -1}
        aria-description={feedback} aria-label={uiText("給 Agent 的修改意見")} onClick={() => edit('feedback')}>{feedback || uiText("輸入修改意見")} <PenLine aria-hidden="true"/></Pressable>
        : <Input aria-label={uiText("給 Agent 的修改意見")} placeholder={uiText("輸入修改意見")} value={feedback} onChange={e => setFeedback(e.target.value)} tabIndex={asking ? 0 : -1}/>}
      <Button disabled={!feedback.trim() || busy} tabIndex={asking ? 0 : -1} onClick={async () => { if (await act('revise', d, feedback)) { setAsking(false); setFeedback('') } }}>{uiText("送出意見")}</Button>
    </div></div></div>}
    {(pending || scheduled) && <div className="line draft-actions">
      {scheduled ? <>
        <Button disabled={busy} onClick={() => act('cancel', d)}><Undo2/>{r.automatic ? uiText('取消自動送出') : uiText('取消排程')}</Button>
        {d.reschedulable && <><RescheduleButton d={d} zone={zone} busy={busy} move={when => act(when === null ? 'send' : 'reschedule', d, when)}/></>}
      </> : <>
        <SkipButton key={JSON.stringify(d.item.skipOptions)} d={d} act={act} busy={busy}/>
        <Button aria-pressed={asking} disabled={busy} onClick={() => { setAsking(!asking); if (mobile && !asking) edit('feedback') }}><MessageSquareReply/>{uiText("請 Agent 修改")}</Button>
        {outbox && editable && r.mode === 'agent' && <Button variant="icon" className="attach" title={uiText("新增附件")} aria-label={uiText("新增附件")} disabled={busy || adding}
          onClick={() => input.current.click()}><Paperclip/></Button>}
        {d.invite ? <Button variant="primary" disabled={busy} onClick={() => act('send', d)}><Send/>{uiText("核准並寄出邀請")}</Button>
          : <SendButton d={d} zone={zone} busy={busy || emptyMessage(d)} send={when => act(when ? 'schedule' : 'send', d, when)}/>}
      </>}
    </div>}
    {editing && (opinion ? pending : editable) && <PhoneEditor d={d} busy={busy} done={finish} opinion={opinion}
      label={opinion ? uiText("給 Agent 的修改意見") : uiText("回覆草稿")}
      value={opinion ? feedback : d.text} change={opinion ? setFeedback : changeBody}/>}
    {preview && <Modal label={preview.name} close={() => show(null)}>{preview.src ? <img className="large" src={preview.src} alt={preview.name}/> : <p>{preview.size.toLocaleString()} bytes</p>}</Modal>}
  </section>
}

function Markup({ parts }) {
  return parts.map((p, i) => p.mention ? <mark key={i} className="mention">{p.text}</mark>
    : p.href ? <a key={i} href={p.href} title={p.href}>{p.text}</a>
    : p.pre ? <pre key={i}>{p.text}</pre> : p.code ? <code key={i}>{p.text}</code>
    : p.bold ? <strong key={i}>{p.text}</strong> : p.italic ? <em key={i}>{p.text}</em> : p.strike ? <s key={i}>{p.text}</s> : p.text)
}
function Conversation({ talk: ref, zone, known, connections, focus, fallback }) {
  useUiLocale()
  const all = useTalks()
  const key = talkKey(ref), entry = all.get(key)
  useEffect(() => {
    loadTalk(ref)
    let last = Date.now()
    const timer = setInterval(() => {
      const error = talks.get(key)?.error
      if (!document.hidden && !needsAccount(error) && (error || Date.now() - last >= 60000)) {
        last = Date.now()
        loadTalk(ref)
      }
    }, 6000)
    return () => clearInterval(timer)
  }, [key])
  if (!entry?.data) {
    if (entry?.error && !entry.loading && (entry.failures >= 2 || entry.error.definitive || needsAccount(entry.error) || !bridge.trackRead)) return needsAccount(entry.error)
      ? <div className="line talk-note" role="status" data-part="conversation-missing">{failure(entry.error)}<Button onClick={connections}>{uiText("直接送出設定")}</Button></div>
      : <div className="line warning" role="alert" data-part="conversation-error">{failure(entry.error)}<Button onClick={() => loadTalk(ref)}>{uiText("重試")}</Button></div>
    return fallback ? null : <LoadingSkeleton label={uiText("對話")}/>
  }
  const talk = entry.data, messages = talk.messages
  const people = { ...Object.fromEntries(Object.entries(known || {}).filter(([k]) => k.startsWith(talk.workspace + '/')).map(([k, v]) => [k.slice(talk.workspace.length + 1), v])), ...talk.people }
  const at = messages.findIndex(m => focus ? m.ts.replace('.', '') === focus : m.ts === talk.target)
  const previous = focus ? messages.filter(m => m.ts.replace('.', '') < focus) : []
  const upto = at < 0 ? messages.length - 1 : at
  const github = talk.kind === 'github'
  const name = m => github ? m.user : m.mine ? uiText('我') : m.bot || people[m.user] || m.user || uiText('Slack 成員')
  const line = m => <div key={m.id || m.ts} data-append-key={key + ':' + (m.id || m.ts)} className={'msg talk-msg' + (m.mine ? ' mine' : '')} data-part="conversation-message" data-mine={m.mine || undefined} data-target={m === messages[at] || undefined}>
    <span className="avatar" aria-hidden="true">{[...name(m)][0]}</span>
    <div><div className="line"><strong>{name(m)}</strong><small>{hm(Number(m.ts) * 1000, zone)}</small>
      {github && m.url && <a className="receipt" href={m.url} aria-label={uiText("開啟原串")}><ExternalLink/></a>}
      {m.edited && <small>{uiText("已編輯")}</small>}{m === messages[at] && <small className="talk-target">{uiText("回覆這則")}</small>}</div>
      {m.text && <p>{github ? m.text : <Markup parts={slackMarkup(m.text, people)}/>}</p>}
      {m.files?.length > 0 && <small className="line talk-files"><Paperclip/>{m.files.join('、')}</small>}
      {!talk.threaded && m.replies > 0 && <small>{m.replies} {uiText("則討論串回覆")}</small>}</div>
  </div>
  return <section className="conversation" aria-label={github ? uiText("GitHub 對話") : uiText("Slack 對話")} data-part="conversation">
    {!messages.length && !fallback && <small>{uiText("目前沒有留言")}</small>}
    {!talk.threaded && talk.earlier && <Button className="talk-more" onClick={() => loadEarlier(ref)}>{uiText("載入較早的訊息")}</Button>}
    {entry.pageError && <div className="line warning" role="alert">{failure(entry.pageError)}<Button onClick={() => loadEarlier(ref)}>{uiText("重試")}</Button></div>}
    {previous.length > 0 && <details className="thread-history">
      <summary>{uiText('較早的訊息')} ({previous.length})</summary>
      {previous.map(line)}
    </details>}
    {messages.map((m, i) => i >= previous.length && <Fragment key={m.id || m.ts}>
      {i === upto + 1 && <small className="talk-divider">{uiText("之後的訊息")}</small>}
      {line(m)}
    </Fragment>)}
    {entry.error?.definitive && <div className="line warning" role="alert">{failure(entry.error)}<Button onClick={() => loadTalk(ref)}>{uiText("重試")}</Button></div>}
  </section>
}

function Thread({ t, tab, zone, learning, skip, ignore, back, known, connections, ...rest }) {
  useUiLocale()
  const shownTalk = useTalks().get(t.talk ? talkKey(t.talk) : '')?.data
  const originals = shownTalk?.messages || []
  // Intake already has the source while Slack fetches the rest of the thread.
  // A stale or partial conversation must not replace a confirmed follow-up.
  const focus = t.latestSlackStamp
  const current = t.messages.find(m => m.id === t.currentMessageId)
  const missing = focus && current?.text && !originals.some(m => m.ts.replace('.', '') === focus)
  const working = missing ? [current] : (shownTalk || focus) ? [] : t.messages.filter(m => m.text)
  const heard = new Set([...t.messages, ...originals].map(m => m.text.trim()))
  const notes = [...new Set(t.drafts.filter(d => !isEarlierReply(t, d) && (!focus || d.target?.includes('/p' + focus))).map(d => d.context?.trim()).filter(text => text && !heard.has(text)))]
  // Keep unmatched delivery receipts separate from the platform's current text.
  const receipts = new Set(originals.flatMap(m => m.url ? [m.url.toLowerCase(), m.id] : [m.ts, m.ts.replace('.', '')]).filter(Boolean))
  const shown = d => receipts.has(d.receipt.toLowerCase()) || receipts.has(/\/p(\d{16})/.exec(d.receipt)?.[1])
  // A matched reply already appears in the thread; only its instruction result stays here.
  const sent = t.drafts.filter(d => d.state === 'sent' && (d.request || !shown(d)))
  const hidden = ['dismissed', 'superseded']
  const history = t.drafts.filter(d => isEarlierReply(t, d))
  const open = t.drafts.filter(d => !isEarlierReply(t, d) && d.state !== 'sent' && (!hidden.includes(d.state) || tab === d.state))
  const rule = d => learning?.find(r => r.projectId === d.projectId && r.workspace === (d.item.learningScope || d.item.workspace))
  return <article className="panel thread">
    <header className="line">
      <Button variant="icon" className="thread-back" aria-label={uiText("返回列表")} title={uiText("返回列表")} onClick={back}><ArrowLeft/></Button>
      <SourceMark source={t.source} name={sourceName(t.source, t.service)} size="lg"/>
      <div><small>{t.project}</small><h2>{t.title}</h2><small>{sourceName(t.source, t.service)}{t.place ? ' · ' + t.place : ''}</small></div>
      {/^https:\/\//.test(t.target) && <a className="btn end open-thread" href={t.target} title={t.target}><ExternalLink/>{uiText("開啟原串")}</a>}
      {ignore && t.state === 'working' && <Button aria-haspopup="dialog" className="thread-ignore" disabled={rest.busy} onClick={() => ignore(t)}><EyeOff/>{uiText('忽略')}</Button>}
      {skip && canSkip(t) && <Button className={/^https:\/\//.test(t.target) ? 'thread-skip' : 'end thread-skip'} disabled={rest.busy} onClick={() => skip([t])}><SkipForward/>{uiText("略過")}</Button>}
    </header>
    {(t.talk || working.length > 0) && <div className="timeline">
      {working.map(m => <blockquote key={m.id} data-append-key={m.id}><strong>{m.author}<small>{hm(m.postedAt, zone)}</small></strong>{m.text}</blockquote>)}
      {t.talk && <Conversation talk={t.talk} zone={zone} known={known} connections={connections} focus={focus} fallback={working.length > 0}/>}
    </div>}
    {t.tasks.length > 0 && t.state === 'working' && <Working tasks={t.tasks} openTask={rest.openTask}/>}
    {open.map(d => <Draft key={d.key} d={d} zone={zone} rule={rule(d)} {...rest}/>)}
    {history.length > 0 && <details className="thread-history earlier-drafts">
      <summary>{uiText('較早的草稿')} ({history.length})</summary>
      {history.map(d => <Draft key={d.key} d={d} zone={zone} rule={rule(d)} {...rest}/>)}
    </details>}
    {sent.length > 0 && <section className="deliveries">
      <h3>{uiText("送出紀錄")}</h3>
      {sent.map(d => <Draft key={d.key} d={d} zone={zone} inThread={shown(d)} {...rest}/>)}
    </section>}
    {notes.length > 0 && <aside className="agent-notes">
      <h3><Bot aria-hidden="true"/>{uiText("Agent 補充")}</h3>
      {notes.map(text => <p key={text}>{text}</p>)}
    </aside>}
    {t.tasks.length > 0 && t.state !== 'working' && <Working tasks={t.tasks} openTask={rest.openTask}/>}
  </article>
}

// Only confirmed revisions can enter a decision. Keep local changes on failed or stale writes.
function useQueue() {
  const [destination, navigate] = useState(null)
  const [mobile, setMobile] = useState(false)
  const [data, setData] = useState(null), [error, setError] = useState(false)
  const [edits, setEdits] = useState(new Map()), drafts = useRef(new Map())
  const inflight = useRef(new Map()), version = useRef(0), timers = useRef(new Map()), deadline = useRef(null), naming = useRef(null)
  function put(items) {
    version.current++
    setData(old => ({ ...old, items: old.items.map(row => {
      const next = items.find(item => item.id === row.id)
      return next && next.revision >= row.revision ? next : row
    }) }))
  }
  function removeRequest(packageId, id) {
    setData(old => ({ ...old, requests: { ...old.requests,
      items: old.requests.items.filter(row => row.packageId !== packageId || row.id !== id) } }))
  }
  function watchRead() {
    deadline.current ??= setTimeout(() => setError(true), 20000)
  }
  async function read() {
    watchRead()
    const seq = ++version.current
    try {
      const result = await call('list')
      if (seq !== version.current) return
      result.core = result.core || []
      result.messages = result.messages || []
      setData(old => {
        let next = result
        // Keep the last confirmed rows for a provider that failed to refresh.
        if (next.requests?.failed.length) {
          const held = (old?.previews || old?.held || []).filter(t => t.request &&
            next.requests.failed.some(id => t.id.startsWith(id + ':')))
          if (held.length) next = { ...next, held }
        }
        if (next.requests?.failed.length && old?.requests) {
          next = { ...next, requests: { ...next.requests, items: [...next.requests.items, ...old.requests.items.filter(r => next.requests.failed.includes(r.packageId))] } }
        }
        return old && !old.previews && old.canSkip === next.canSkip && JSON.stringify(old.requests) === JSON.stringify(next.requests) && old.canIgnore === next.canIgnore && JSON.stringify(old.messages) === JSON.stringify(next.messages) && JSON.stringify(old.names) === JSON.stringify(next.names) && JSON.stringify(old.learning) === JSON.stringify(next.learning) && old.items.length === next.items.length &&
        old.items.every((r, i) => matches(r, next.items[i]) && r.state === next.items[i].state &&
          r.requestState === next.items[i].requestState && r.requestReason === next.items[i].requestReason && r.eligible === next.items[i].eligible && r.automatic === next.items[i].automatic) &&
        old.core.length === next.core.length && old.core.every((r, i) => matches(r, next.core[i])) ? old : next
      })
      if (!result.requests?.failed.length) {
        clearTimeout(deadline.current)
        deadline.current = null
        setError(false)
      }
      if (result.namesPending) { clearTimeout(naming.current); naming.current = setTimeout(read, 1500) }
    } catch { /* Keep the last snapshot and the original deadline through retries. */ }
  }
  useEffect(() => {
    let active = false, rev, timer, reading = false, pending = false, restored = false
    async function refreshQueue() {
      if (!active) return
      if (reading) { pending = true; return }
      reading = true
      try { await read() } finally { reading = false; if (pending) { pending = false; refreshQueue() } }
    }
    let previous
    const stop = bridge.onState(state => {
      const { draftId, connectionId, packageId, requestId } = state.params || {}
      const key = JSON.stringify([draftId, connectionId, packageId, requestId])
      if (state.active && previous !== key) {
        previous = key
        navigate(draftId || connectionId || (packageId && requestId) ? { draftId, connectionId, packageId, requestId } : null)
      }
      setMobile(state.params?.mode === "mobile")
      if (state.active && (bridge.readConfirmed || state.params?.mode === 'mobile') && !restored) {
        restored = true
        restorePreview().then(value => {
          if (active && value) setData(old => old ?? value)
        }).catch(() => {})
      }
      const refresh = state.active && (!active || state.revision !== rev)
      active = state.active; rev = state.revision
      if (refresh && !timer) timer = setTimeout(() => { timer = null; refreshQueue() }, 120)
    })
    const tick = setInterval(refreshQueue, 6000)
    return () => { active = false; version.current++; clearTimeout(deadline.current); stop(); clearInterval(tick); clearTimeout(timer); clearTimeout(naming.current) }
  }, [])
  function setDraft(id, draft) {
    if (draft) drafts.current.set(id, draft)
    else drafts.current.delete(id)
    setEdits(new Map(drafts.current))
  }
  async function save(id) {
    clearTimeout(timers.current.get(id))
    if (inflight.current.has(id)) return inflight.current.get(id)
    if (!drafts.current.has(id)) return
    const job = async () => {
      while (drafts.current.has(id)) {
        const draft = drafts.current.get(id)
        try {
          const next = await call('save', { ...stamp(draft), body: draft.body, request: draft.request ?? '', mentions: draft.mentions, actions: draft.actions, attachments: draft.attachments.map(f => f.id ? { id: f.id } : { name: f.name, mimeType: f.mimeType, dataBase64: f.dataBase64 }) })
          // A local edit returns a bare queue row. Keep the same source's
          // menu until the next provider refresh revalidates its scopes.
          const sameSource = next.projectId === draft.projectId && next.taskId === draft.taskId && next.target === draft.target
          put([sameSource && draft.skipOptions && !next.skipOptions ? { ...next, skipOptions: draft.skipOptions } : next])
          const latest = drafts.current.get(id)
          if (!latest || latest === draft) {
            setDraft(id, null)
            return next
          }
          setDraft(id, { ...latest, revision: next.revision, attachments: latest.attachments.map(file => {
            const index = draft.attachments.indexOf(file)
            return index < 0 ? file : next.attachments[index]
          }) })
        } catch (e) {
          const latest = drafts.current.get(id)
          if (latest) setDraft(id, { ...latest, issue: uiText(failure(e)) })
          return
        }
      }
    }
    const promise = job().finally(() => inflight.current.delete(id))
    inflight.current.set(id, promise)
    return promise
  }
  function update(item, patch, now = false) {
    const current = drafts.current.get(item.id) || item
    setDraft(item.id, { ...current, ...patch(current), issue: null })
    clearTimeout(timers.current.get(item.id))
    if (now) save(item.id)
    else timers.current.set(item.id, setTimeout(() => save(item.id), 650))
  }
  return { destination, navigate, mobile, data, read, error, removeRequest, put, edits, update, save, revert: id => setDraft(id, null), unsaved: id => drafts.current.has(id) }
}

const accountOf = ({ projectId, service, workspace }) => ({ projectId, service, workspace })

function focusNotice(element) {
  if (!element) return
  const history = element.closest('details')
  if (history) history.open = true
  element.focus({ preventScroll:true })
  element.scrollIntoView?.({ block:'center' })
}

function Account({ account, project, disabled, connect, onError, focused }) {
  useUiLocale()
  const anchor = useRef(null)
  useLayoutEffect(() => { if (focused) focusNotice(anchor.current) }, [focused])
  const { service, workspace, userId, credential, saved, account: login } = account
  const [removing, setRemoving] = useState(false)
  const slack = service === 'Slack'
  return <section ref={anchor} tabIndex={-1} aria-label={project + ' · ' + service}>
    <strong>{project} · {service}</strong>
    {slack && <small>{workspace} · {userId}</small>}
    <div className="line"><span>{saved ? uiText('先前儲存的權杖') : credential ? (login || credentialLabel(credential)) + (credential.sharedBy ? uiText(' · 來自 ') + credential.sharedBy.name : '') : uiText('保管庫項目已刪除')}</span>
      <CredentialButton className="end" title={uiText('選擇 ') + service + uiText(' 權杖')} disabled={disabled} onError={onError}
        onPick={item => connect({ ...accountOf(account), credential: item.id })}>{uiText("更換")}</CredentialButton>
      <Button variant={removing ? 'danger' : 'secondary'} disabled={disabled} onBlur={() => setRemoving(false)}
        onClick={() => removing ? connect({ ...accountOf(account), credential: null }) : setRemoving(true)}>{removing ? uiText('確認移除') : uiText('移除連線')}</Button></div>
    {removing && <small role="status">{uiText("已排程的直接發送不會送出，會移到「需處理」。")}</small>}
    {slack && <small>{uiText("更換或移除會清除這個工作區的核准次數，並關閉自動核准。")}</small>}
  </section>
}

function Connections({ close, connectionId }) {
  useUiLocale()
  const [data, load] = useConnectionRead(() => call('connections'))
  const [problem, warn] = useState('')
  const [projectId, setProject] = useState(''), [service, setService] = useState(''), [domain, setDomain] = useState('')
  const [busy, lock] = useState(false)
  async function connect(input) {
    warn(''); lock(true)
    try {
      await call('connect', input)
      setProject(''); setService(''); setDomain('')
      await load()
    } catch (e) { warn(failure(e)) }
    finally { lock(false) }
  }
  const selected = connectionId && data?.connections.find(a => a.connectionId === connectionId)
  const free = place => !data.connections.some(a => a.projectId === projectId && a.service === place.service && a.workspace === place.workspace)
  const workspaces = data?.workspaces.filter(w => w.projectId === projectId && free({ ...w, service: 'Slack' })) || []
  const services = !projectId ? [] : [...['GitHub', 'Asana', 'Discord Webhook', 'Discord Bot'].filter(name => free({ service: name })), ...(workspaces.length ? ['Slack'] : [])]
  const slack = service === 'Slack'
  return <Modal label={uiText("直接送出設定")} close={() => { if (!busy) close() }}>
    <div className="connections">
      {!data && !problem && <LoadingSkeleton/>}
      {data && <>
        {data.connections.map(a => <Account key={[a.projectId, a.service, a.workspace].join(':')} account={a} focused={a === selected} disabled={busy} connect={connect} onError={warn}
          project={data.projects.find(p => p.id === a.projectId)?.name || a.projectId}/>)}
        <section aria-label={uiText("新增連線")}>
          <strong>{uiText("新增連線")}</strong>
          <label>{uiText("專案")}<select value={projectId} disabled={busy} onChange={e => { setProject(e.target.value); setService(''); setDomain('') }}>
            <option value="" disabled>{uiText("選擇專案")}</option>
            {data.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          <label>{uiText("服務")}<select value={service} disabled={busy || !projectId} onChange={e => { setService(e.target.value); setDomain('') }}>
            <option value="" disabled>{uiText("選擇服務")}</option>
            {services.map(name => <option key={name}>{name}</option>)}</select></label>
          {slack && <label>{uiText("Slack 工作區")}<select value={domain} disabled={busy} onChange={e => setDomain(e.target.value)}>
            <option value="" disabled>{uiText("選擇工作區")}</option>
            {workspaces.map(w => <option key={w.workspace} value={w.workspace}>{w.workspace}</option>)}</select></label>}
          {projectId && !service.startsWith('Discord ') && !data.workspaces.some(w => w.projectId === projectId) && <small>{uiText("專案收到第一則 Slack 私訊草稿後，才能連接原工作區。")}</small>}
          {service.startsWith('Discord ') && data.discord?.filter(item => !item.projectId || item.projectId === projectId).map(item => <Button key={item.id} variant="primary" disabled={busy}
            onClick={() => connect({ projectId, service, credential: item.id })}>{uiText('使用 ') + credentialLabel(item)}</Button>)}
          {service === 'GitHub' && data.github?.map(item => <Button key={item.id} variant="primary" disabled={busy}
            onClick={() => connect({ projectId, service, credential: item.id })}>{uiText('使用 ') + (item.account || credentialLabel(item))}</Button>)}
          <CredentialButton variant={service === 'GitHub' && data.github?.length ? undefined : 'primary'} title={uiText('選擇 ') + service + uiText(' 權杖')} disabled={busy || !service || (slack && !domain)} onError={warn}
            onPick={item => connect({ projectId, service, ...(slack ? { workspace: domain } : {}), credential: item.id })}>{uiText("選擇保管庫項目")}</CredentialButton>
        </section>
      </>}
      {problem && <p role="alert">{problem}</p>}
    </div>
  </Modal>
}

/** Keep the source pinned to the selected message even if a newer reply arrives during confirmation. */
function IgnoreRules({ target, close, changed }) {
  useUiLocale()
  const [rows, setRows] = useState(null), [problem, warn] = useState(''), [attempt, retry] = useState(0)
  const [choice, select] = useState(null), [busy, lock] = useState(false)
  const pending = useRef(false)
  const messageId = target?.messageId
  useEffect(() => {
    let disposed = false
    const key = ['ignore', messageId]
    void readConfirmed(key).then(saved => {
      if (!disposed && saved) setRows(old => old ?? saved)
    })
    const result = messageId ? call('ignoreOptions', { messageId }) : call('ignored')
    const timer = setInterval(() => { if (!disposed && !document.hidden) retry(n => n + 1) }, 30000)
    trackRead(result, 'ignore').then(value => {
      if (disposed) return
      saveConfirmed(key, value)
      setRows(value)
      warn('')
    }, e => { if (!disposed && e?.definitive) warn(failure(e)) })
    return () => { disposed = true; clearInterval(timer) }
  }, [messageId, attempt])
  async function apply(rule) {
    if (!rule || pending.current) return
    pending.current = true
    const timer = setTimeout(() => lock(true), 1000)
    try {
      if (messageId) {
        await call('ignore', { messageId, kind: rule.kind, subject: rule.subject })
        close()
      } else {
        await call('unignore', { id: rule.id })
        setRows(old => old.filter(item => item.id !== rule.id))
      }
      warn('')
      changed()
    } catch (e) { warn(failure(e)) }
    finally { pending.current = false; clearTimeout(timer); lock(false) }
  }
  const dismiss = () => { if (!pending.current) close() }
  return <Modal label={messageId ? uiText('忽略訊息') : uiText('忽略規則')} close={dismiss}>
    <div data-part="ignore-rules" className="ignore-rules">
      {messageId && <strong>{target.project} · {target.service} · {target.title}</strong>}
      {!rows && !problem && <LoadingSkeleton label={uiText('忽略規則')}/>}
      {problem && <div className="line"><p role="alert">{problem}</p>
        {!rows && <Button className="end" onClick={() => retry(n => n + 1)}>{uiText('重試')}</Button>}</div>}
      {rows && !rows.length && <p>{messageId ? uiText('這則訊息目前沒有可用的忽略選項。') : uiText('目前沒有忽略規則。')}</p>}
      {rows?.length > 0 && (messageId ? <>
        <div role="radiogroup" aria-label={uiText('忽略範圍')}>
          {rows.map(rule => <label key={rule.kind + ':' + rule.subject} className="line">
            <Radio name="scope" checked={choice === rule} disabled={busy} onChange={() => { if (!pending.current) select(rule) }}/>
            <span>{ruleLabel(rule)}</span>
          </label>)}
        </div>
        <p>{uiText('符合的訊息會從「正在處理中」隱藏，之後也不再同步。既有任務會繼續執行，草稿會保留。這項操作不會送出訊息。')}</p>
        <footer className="line">
          <Button className="end" disabled={busy} onClick={dismiss}>{uiText('取消')}</Button>
          <Button variant="primary" disabled={!choice || busy} onClick={() => apply(choice)}>{uiText('確認忽略')}</Button>
        </footer>
      </> : <>
        <p>{uiText('取消忽略後會恢復同步新訊息。既有任務不受影響。')}</p>
        {rows.map(rule => <section className="line" key={rule.id} data-append-key={rule.id}>
          <div><small>{rule.project} · {rule.service}</small><p>{ruleLabel(rule)}</p></div>
          <Button className="end" disabled={busy} aria-label={uiText('取消忽略') + ' ' + ruleLabel(rule)} onClick={() => apply(rule)}>{uiText('取消忽略')}</Button>
        </section>)}
      </>)}
    </div>
  </Modal>
}

function Learning({ data, read, close }) {
  useUiLocale()
  const [problem, warn] = useState(''), [busy, lock] = useState(false)
  const pending = useRef(false)
  async function toggle({ projectId, workspace, enabled }) {
    if (pending.current) return
    pending.current = true
    const timer = setTimeout(() => lock(true), 1000)
    try {
      await call('learning', { projectId, workspace, enabled: !enabled })
      warn('')
      await read()
    } catch (e) { warn(failure(e)) }
    finally { pending.current = false; clearTimeout(timer); lock(false) }
  }
  return <Modal label={uiText("自動核准規則")} close={close}>
    <div className="learning" data-part="dm-learning">
      <p>{uiText("各工作區分開計算。開啟後，同類原稿連續 3 次直接送出，第 4 次起可自動核准下列短回覆或指定任務的連結通知，60 秒後核對來源再執行。可在「已排程」取消。")}</p>
      <small>{uiText("短回覆限一小時內的有效來源，簡報自建稿起算，批次核准同類只算一次。修改、排程或取消會重算該類次數。需要決策、含敏感內容或附件的草稿仍需本人核准。")}</small>
      {(data.learning || []).map(rule => <section data-append-key={rule.projectId + rule.workspace} key={rule.projectId + ':' + rule.workspace}>
        <h3>{data.items.find(x => x.projectId === rule.projectId)?.project || rule.projectId}</h3>
        <small>{rule.workspace.replace(':notify:', uiText(' → 任務 '))}</small>
        {Object.entries(rule.streaks).filter(([k]) => k !== 'availability' || !rule.workspace.includes(':')).map(([key, n]) => <div key={key} className="line">
          <div className="phrases">{categories[key]}<small>{key === 'notify' ? uiText('僅轉交原始連結，不變更工作方向') : replies[key]?.join(' ／ ')}</small></div>
          <span className="end" data-active={rule.enabled && n >= 3}>{!rule.enabled ? uiText('需本人核准') : n >= 3 ? uiText('自動核准') : n + ' / 3'}</span>
        </div>)}
        {rule.enabled && <small>{uiText("關閉會清除次數，尚未領取的自動送出會回到待確認。")}</small>}
        <Button disabled={busy} variant={rule.enabled ? 'secondary' : 'primary'} onClick={() => toggle(rule)}>
          {rule.enabled ? uiText('關閉並清除次數') : uiText('開始記錄核准並依規則自動送出')}
        </Button>
      </section>)}
      {problem && <p role="alert">{problem}</p>}
    </div>
  </Modal>
}

/** Several threads at once: their texts are not on screen, so the person reads them here first. */
function Batch({ batch, zone, close, submit, busy, problem, settings }) {
  useUiLocale()
  const { action, drafts } = batch
  const empty = action !== 'cancel' && drafts.some(({ d }) => emptyMessage(d))
  const title = action === 'cancel' ? uiText('取消排程') : action === 'send' && drafts.every(({d}) => onlyRequest(d))
    ? requestLabel() : action === 'send' ? uiText('立即送出') : uiText('依建議時間排程')
  return <Modal label={title + ' · ' + drafts.length + uiText(' 則')} close={() => { if (!busy) close() }}>
    <div className="review">{drafts.map(({ d, when }) => <section key={d.key}>
      <small>{d.project} › {d.task}</small>
      <h3>{d.title}</h3>
      <div>{sourceName(d.source, d.service)}{d.place ? ' · ' + d.place : ''}</div>
      <p>{emptyMessage(d) ? uiText('請先填寫訊息內容。') : onlyRequest(d) ? requestNotice() : d.text ? <DraftText d={d}/> : uiText('僅執行下列操作，不回覆原串。')}</p>
      {d.actions?.map((a, i) => <div key={i}><strong>{i + 1}. {a.title}</strong><p>{a.body}</p></div>)}
      {d.request?.trim() && <div data-part="request"><strong>{uiText('交給原任務的指示')}</strong><p>{d.request.trim()}</p></div>}
      {d.attachments.map(file => <small className="line" key={file.id}><Paperclip/>{file.name}</small>)}
      <strong>{action === 'cancel' ? uiText('取消排程，不會送出') : onlyRequest(d) ? (when ? hm(when, zone) : requestLabel()) : when ? hm(when, zone) + uiText(' 送出') : uiText('立即送出')}</strong>
    </section>)}</div>
    {problem && <p role="alert">{problem}</p>}
    <footer className="line">{settings && <Button disabled={busy} onClick={settings}>{uiText("直接送出設定")}</Button>}
      <Button className="end" disabled={busy} onClick={close}>{uiText("返回")}</Button>
      <Button variant="primary" disabled={busy || empty} onClick={submit}>{uiText("確認")}{title}</Button></footer>
  </Modal>
}

function Inbox() {
  useUiLocale()
  const [settings, configure] = useState(false)
  const { destination, navigate, mobile, data, error, read, removeRequest, put, edits, save, update, revert, unsaved } = useQueue()
  const [tab, setTab] = useState('pending'), [grouping, setGrouping] = useState('project'), [ordering, setOrdering] = useState('activity')
  const [current, choose] = useState(''), [query, search] = useState(''), [source, setSource] = useState('')
  const [picked, pick] = useState(new Set()), [leaving, setLeaving] = useState(new Set())
  const [coreBodies, setCoreBodies] = useState(new Map()), [uploads, setUploads] = useState(0)
  const [busy, lock] = useState(false), [toast, setToast] = useState(null), [batch, review] = useState(null), [problem, warn] = useState('')
  const [fix, setFix] = useState(false)
  const talkCache = useTalks()
  const toastExit = useExit(!!toast?.open, 200)
  const toastTimer = useRef(null), running = useRef(false)
  useEffect(() => {
    bridge.getDeviceState?.().then(value => {
      const saved = value?.inbox
      if (saved?.grouping in groupings) setGrouping(saved.grouping)
      if (saved?.ordering in orderings) setOrdering(saved.ordering)
    }).catch(() => {})
  }, [])
  // Times read and picked here are the reader's: the host may run in another zone.
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || data?.timeZone || 'UTC'
  const all = data ? [
    ...data.items.map(r => fromOutbox(r.state === 'pending' ? edits.get(r.id) || r : r)),
    ...data.core.map(r => {
      const d = fromCore(r, data.names), edit = coreBodies.get(r.id)
      return d.editable && edit && edit.revision === r.revision ? { ...d, body: edit.body, mentions: edit.mentions } : d
    })
  ].map(named(data.names)) : []
  const threads = data?.previews ?? groupThreads(all, (data?.messages || []).map(received(data?.names))).map(t => {
    const talk = talkRef(t)
    const title = talk && talkTitle(t, talkCache.get(talkKey(talk))?.data, data?.names)
    return { ...t, talk, ...(title ? { title } : {}) }
  })
  for (const row of data?.requests?.items || []) {
    threads.push({
      id: row.packageId + ':' + row.id, request: row, source: requestSources[row.packageId],
      title: row.request.operation, place: row.account, project: row.project, task: row.task, taskId: row.taskId,
      state: 'pending', latest: row.createdAt || 0, nextSend: Infinity, drafts: [], messages: [], tasks: []
    })
  }
  useEffect(() => {
    if ((mobile || bridge.saveConfirmed) && data && !data.previews && !edits.size && !coreBodies.size && !data.requests?.failed.length) {
      savePreview(threads, data)
    }
  }, [mobile, data, edits, coreBodies])
  // A provider outage must not remove its cached requests or authorize them.
  if (data?.held) threads.push(...data.held)
  const counts = Object.fromEntries(Object.keys(tabs).map(k => [k, threads.filter(t => t.state === k).length]))
  const needle = query.trim().toLowerCase()
  const rows = threads.filter(t => (t.state === tab || leaving.has(t.id)) && (!source || t.source === source) &&
    (!needle || [t.project, t.task, t.place, t.title, t.preview, ...t.drafts.flatMap(d => [d.text, d.context, d.task, d.recipient]), ...t.messages.flatMap(m => [m.author, m.text]), ...t.tasks.map(x => x.title)].join(' ').toLowerCase().includes(needle)))
    .sort(orders[ordering])
  // A phone detail stays open when an edit removes the last search match.
  const focused = !data?.previews && threads.find(t => t.id === current)
  const follow = focused && !leaving.has(current) && ['pending','working'].includes(tab) &&
    ['pending','working'].includes(focused.state) && focused.state !== tab
  useEffect(() => {
    if (follow) { setTab(focused.state); pick(new Set()) }
  }, [follow, focused?.state])
  const selected = follow ? focused : !data?.previews && (mobile ? threads : rows).find(t => t.id === current && (t.state === tab || leaving.has(t.id)))
  // Resolve the identifier only against live drafts. Consume it once, so an
  // unchanged snapshot never takes the reader back after they navigate away.
  useLayoutEffect(() => {
    if (!destination || !data || data.previews) return
    const { draftId, connectionId, packageId, requestId } = destination
    if (connectionId) {
      configure({ connectionId })
      navigate(null)
      return
    }
    const thread = requestId
      ? threads.find(t => t.request?.packageId === packageId && t.request.id === requestId)
      : threads.find(t => t.drafts.some(d => d.origin === 'outbox' && d.id === draftId))
    if (!thread) return
    if (settings || selected !== thread) {
      configure(false)
      search(''); setSource(''); pick(new Set())
      setTab(thread.state); choose(thread.id)
      return
    }
    if (draftId) focusNotice(document.getElementById('draft-' + draftId))
    navigate(null)
  }, [destination, data, selected, settings])
  const candidate = selected || (mobile ? null : rows[0])
  const item = candidate?.preview != null ? null : candidate
  // 略過 needs host API 1.31; an older host lists 正在處理中 without it.
  const ignore = !data?.previews && tab === 'working' && data?.canIgnore ? thread => {
    const message = [...thread.messages].reverse().find(m => !m.completed)
    if (message) configure({ messageId: message.id, project: thread.project, service: thread.service, title: thread.title })
  } : null
  const skippable = tab === 'working' && !!data?.canSkip
  const selectable = tab === 'pending' || tab === 'scheduled' || skippable
  const eligible = skippable ? rows.filter(canSkip) : rows.filter(t => !t.request)
  const chosen = data?.previews ? [] : eligible.filter(t => picked.has(t.id))
  const barExit = useExit(selectable && chosen.length > 0, 200)
  // Rows name the people of a DM, so the conversations on this tab load one at a time, the newest first.
  const unread = rows.filter(t => t.talk && t.source === 'slack' && /\/archives\/[DG]/.test(t.target) && t.drafts.length && !talkCache.has(talkKey(t.talk))).slice(0, 12).map(t => t.talk)
  useEffect(() => {
    let stopped = false
    ;(async () => { for (const ref of unread) { if (stopped) return; await loadTalk(ref) } })()
    return () => { stopped = true }
  }, [unread.map(talkKey).join()])
  const hint = error && <Button variant="icon" data-part="sync-hint" title={uiText('重試')} aria-label={uiText('重試')} onClick={read}><WifiOff size={15}/></Button>
  if (!data) return <>{hint}<LoadingSkeleton label={uiText("訊息匣")}/></>
  const present = [...new Set(threads.filter(t => t.state === tab).map(t => t.source))]
  const failed = [...edits.values()].filter(r => r.issue)
  const state = tab === 'scheduled' ? 'scheduled' : 'pending'

  function display(next) {
    if (next.grouping) setGrouping(next.grouping)
    if (next.ordering) setOrdering(next.ordering)
    bridge.setDeviceState?.({ inbox: { grouping, ordering, ...next } })?.catch?.(() => {})
  }
  function flash(text, undo = null) {
    setToast({ text, open: true, undo })
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(v => v && { ...v, open: false }), undo ? UNDO_MS : TOAST_MS)
  }
  // A failure stays until closed, with the place that fixes it when there is one.
  function fail(e) {
    clearTimeout(toastTimer.current)
    setToast({ text: failure(e), open: true, bad: true, settings: needsAccount(e) })
  }
  function toggle(list) {
    const remove = list.every(t => picked.has(t.id)), next = new Set(picked)
    list.forEach(t => remove ? next.delete(t.id) : next.add(t.id))
    pick(next)
  }
  function setBody(d, body, mentions) {
    if (d.origin === 'outbox') update(d.item, () => ({ body, mentions }))
    else setCoreBodies(m => new Map(m).set(d.id, { revision: d.ref.revision, body, mentions }))
  }
  // One decision on one draft, through the queue that owns it.
  async function run(kind, d, value) {
    if (kind === 'retryRequest') return call('retryRequest', {id:d.id})
    const skip = kind === 'dismiss' && value ? { skipRule: value } : {}
    if (d.origin === 'core') {
      const edited = kind === 'send' || kind === 'schedule' ? coreEdit(d) : {}
      const input = kind === 'send' ? { action: 'approve', sendAt: null, ...edited } : kind === 'schedule' ? { action: 'approve', sendAt: value, ...edited }
        : kind === 'revise' ? { action: 'revise', feedback: value } : kind === 'reschedule' ? { action: 'reschedule', sendAt: value } : { action: kind }
      await call('taskDecide', { ...d.ref, ...input, ...skip })
      setCoreBodies(m => { const n = new Map(m); n.delete(d.id); return n })
      return
    }
    const ref = await confirmed(d)
    if (kind === 'dismiss') return void await call('dismiss', { ...ref, ...skip })
    if (kind === 'revise') return void await call('feedback', { ...ref, feedback: value })
    await decide([ref], kind, value)
  }
  // Decisions enter only saved revisions.
  async function confirmed(d) {
    // A blur and an immediate click can share a save before React renders the new revision.
    const saved = unsaved(d.id) ? await save(d.id) : null
    if (unsaved(d.id)) throw Error(uiText('修改尚未儲存，請先重試或捨棄修改。'))
    const latest = saved || data.items.find(r => r.id === d.id)
    if (!latest || latest.revision <= d.ref.revision) return d.ref
    // A batch can sit open across a refresh. Never substitute another draft for the one reviewed.
    const reviewed = r => JSON.stringify([r.body, (r.mentions || []).map(m => [m.start, m.end, m.id, m.label, m.scope]),
      r.target, r.recipient, r.service, r.actions, r.request?.trim() || '', r.taskId,
      r.attachments?.map((f, i) => [d.item.attachments[i]?.id && f.id, f.name, f.size, f.mimeType])])
    if (reviewed(latest) !== reviewed(d.item)) throw Error(uiText('訊息已變更，請重新確認。'))
    return stamp(latest)
  }
  async function decide(refs, kind, value) {
    const result = await call('decide', { items: refs, action: kind === 'reschedule' ? 'schedule' : kind, ...(value ? { sendAt: value } : {}) })
    if (result?.items) put(result.items)
  }
  const moves = (kind, d) => kind !== 'retryRequest' && kind !== 'reschedule' && !(kind === 'revise' && d.origin === 'outbox')
  const said = (kind, d, value) => kind === 'retryRequest' ? uiText('等待交給原任務')
    : kind === 'send' ? (onlyRequest(d) ? uiText('已核准交辦') : uiText('已核准送出'))
    : kind === 'schedule' || kind === 'reschedule' ? uiText('已排程 ') + hm(value, zone) + uiText('，可在「已排程」取消')
    : kind === 'cancel' ? (d.origin === 'outbox' ? uiText('已取消排程，回到需要我處理') : uiText('已取消排程，訊息沒有送出'))
    : kind === 'dismiss' ? value ? uiText('已略過，可在「忽略規則」取消自動略過。') : uiText('已略過') : uiText('已交回「') + d.task + uiText('」修改')
  // A decision that moves the thread to another tab collapses its row, then the list updates.
  async function act(kind, d, value) {
    if (running.current) return false
    running.current = true; lock(true)
    const thread = threads.find(t => t.drafts.some(x => x.key === d.key))
    try {
      await run(kind, d, value)
      const others = thread?.drafts.filter(x => x.key !== d.key && x.state === thread.state && !isEarlierReply(thread, x)).length
      if (thread && !others && moves(kind, d)) setLeaving(s => new Set(s).add(thread.id))
      flash(said(kind, d, value))
      await Promise.all([read(), sleep(LEAVE_MS)])
      return true
    } catch (e) { fail(e); read(); return false }
    finally {
      if (thread) setLeaving(s => { const n = new Set(s); n.delete(thread.id); return n })
      running.current = false; lock(false)
    }
  }
  act.fail = fail
  function ask(action) {
    const drafts = chosen.flatMap(t => t.drafts.filter(d => d.state === state && !isEarlierReply(t, d)))
      .map(d => ({ d, when: action === 'schedule' ? proposal(d) || instant(dayAfter(zone, 1) + 'T10:00', zone) : null }))
    if (!drafts.length) return
    warn(''); setFix(false); review({ action, drafts })
  }
  async function submitBatch() {
    if (running.current) return
    running.current = true; lock(true)
    const ids = new Set(chosen.map(t => t.id))
    setLeaving(s => new Set([...s, ...ids]))
    const problems = []
    let account = false
    // This package's drafts go in one decision per time and Slack workspace, so a batch counts once toward approval rules.
    const groups = new Map()
    for (const entry of batch.drafts) {
      const { d, when } = entry
      const key = d.origin === 'core' ? d.key : [when || 0, d.item.workspace || d.target.match(/^https:\/\/([a-z0-9-]+\.slack\.com)\//)?.[1] || ''].join('|')
      groups.set(key, [...groups.get(key) || [], entry])
    }
    for (const entries of groups.values()) {
      const [{ d, when }] = entries
      try {
        if (d.origin === 'core') await run(batch.action, d, when)
        else await decide(await Promise.all(entries.map(entry => confirmed(entry.d))), batch.action, when)
      } catch (e) { account ||= needsAccount(e); problems.push(entries.map(entry => entry.d.title).join('、') + '：' + failure(e)) }
    }
    await Promise.all([read(), sleep(LEAVE_MS)])
    setLeaving(s => { const n = new Set(s); ids.forEach(id => n.delete(id)); return n })
    running.current = false; lock(false)
    if (problems.length) { warn(problems.join('\n')); setFix(account); return }
    review(null); pick(new Set())
    flash(batch.action === 'send' && batch.drafts.every(({d}) => onlyRequest(d)) ? uiText('已核准交辦') : batch.action === 'cancel' ? uiText('已取消排程') : batch.action === 'send' ? uiText('已核准送出') : uiText('已排程，可在「已排程」取消'))
  }
  // 略過 closes every task handling the conversation, also when a task handles other messages too; nothing is sent.
  async function skip(list) {
    if (running.current || !list.length || !list.every(canSkip)) return
    running.current = true; lock(true)
    const ids = new Set(list.map(t => t.id))
    const taskIds = [...new Set(list.flatMap(t => t.tasks.filter(x => x.state !== 'completed').map(x => x.id)))]
    setLeaving(s => new Set([...s, ...ids]))
    try {
      const result = await call('taskSkip', { taskIds })
      const back = result.skipped.filter(x => x.undo).map(x => x.id)
      const undo = back.length ? () => restore(back) : null
      pick(new Set())
      await Promise.all([read(), sleep(LEAVE_MS)])
      if (result.failed.length) {
        clearTimeout(toastTimer.current)
        setToast({ text: (result.skipped.length ? result.failed.length + uiText(' 個任務無法略過：') : '') + result.failed[0].reason, open: true, bad: true, undo })
      } else flash(list.length > 1 ? uiText('已略過 ') + list.length + uiText(' 串') : uiText('已略過'), undo)
    } catch (e) { fail(e); read() }
    finally {
      setLeaving(s => { const n = new Set(s); ids.forEach(id => n.delete(id)); return n })
      running.current = false; lock(false)
    }
  }
  async function restore(taskIds) {
    if (running.current) return
    running.current = true; lock(true)
    setToast(v => v && { ...v, open: false })
    try {
      await call('taskRestore', { taskIds })
      await read()
      flash(uiText('已復原'))
    } catch (e) { fail(e) }
    finally { running.current = false; lock(false) }
  }
  async function decideRequest({ packageId, id }, approve) {
    if (running.current) return
    running.current = true
    lock(true)
    try {
      const { state } = await call('reviewService', { packageId, id, approve })
      removeRequest(packageId, id)
      if (state === 'completed') flash(uiText('操作已完成。'))
      else if (state === 'rejected') flash(uiText('已拒絕操作。'))
      else fail(new Error(state === 'refused' ? uiText('服務拒絕了要求，請檢查權限與內容。') : uiText('結果尚未確認，請先到服務確認。')))
    } catch (e) { fail(e) }
    finally { await read(); running.current = false; lock(false) }
  }
  const openTask = taskId => bridge.emit('openTask', taskId)
  if (settings === 'voice') return <Voice call={call} initial={item?.projectId} close={() => configure(false)} Modal={Modal} openTask={openTask}/>
  return <div data-part="outbox" className="outbox inbox" data-phone={mobile || undefined}>
    <header className="line top inbox-top">
      <SlidingTabs tab={tab} counts={counts} onChange={key => { setTab(key); pick(new Set()); choose('') }}/>
      <span className="end"/>
      <DisplayMenu grouping={grouping} setGrouping={value => display({ grouping: value })} ordering={ordering} setOrdering={value => display({ ordering: value })}/>
      {!!data.learning?.length && <Button className="display-trigger" onClick={() => configure('learning')}>{uiText("自動核准規則")}</Button>}
      <Button className="display-trigger voice-trigger" onClick={() => configure('voice')}><PenLine/>{uiText("代寫語氣")}</Button>
      <Button variant="icon" aria-label={uiText("直接送出設定")} title={uiText("直接送出設定")} onClick={() => configure(true)}><Settings2/></Button>
    </header>
    {(settings === 'ignored' || settings?.messageId) && <IgnoreRules target={settings === 'ignored' ? null : settings}
      close={() => configure(false)} changed={() => { pick(new Set()); read(); if (settings?.messageId) flash(uiText('已忽略，可到「忽略規則」恢復同步。')) }}/>}
    {settings === 'learning' && <Learning data={data} read={read} close={() => configure(false)}/>}
    {(settings === true || settings?.connectionId) && <Connections connectionId={settings.connectionId} close={() => configure(false)}/>}
    {failed.length > 0 && <div role="alert">{failed.length} {uiText("則修改尚未儲存")} <Button onClick={() => { setTab('pending'); choose(threads.find(t => t.drafts.some(d => d.id === failed[0].id))?.id || '') }}>{uiText("查看")}</Button></div>}
    {/* A narrow page shows the list or the open thread, not both squeezed. */}
    <main data-pane={selected && item ? 'detail' : 'list'}>
      <aside>
        <div className="line rail">
          {selectable && eligible.length > 0 && <Checkbox aria-label={uiText("選取全部")} ref={el => { if (el) el.indeterminate = chosen.length > 0 && chosen.length < eligible.length }}
            checked={eligible.length > 0 && chosen.length === eligible.length} disabled={!eligible.length} onChange={() => toggle(eligible)}/>}
          {hint || <Search/>}<Input type="search" placeholder={uiText("搜尋訊息串、專案或內容")} aria-label={uiText("搜尋")} value={query} onChange={e => { search(e.target.value); pick(new Set()) }}/>
        </div>
        <div className="line source-filter" role="group" aria-label={uiText("來源")}>
          <Pressable aria-pressed={!source} onClick={() => setSource('')}>{uiText("全部")}</Pressable>
          {[...threadsModule.sources, 'linear', 'calendar', 'other'].filter(s => present.includes(s) || source === s).map(s =>
            <Pressable key={s} aria-pressed={source === s} onClick={() => { setSource(source === s ? '' : s); pick(new Set()) }} title={sourceName(s)}>
              <SourceMark source={s} name={sourceName(s)} size="sm"/>{sourceName(s)}</Pressable>)}
          {(ignore || (tab === 'pending' && data.canIgnore && !data.previews)) && <Pressable className="end" aria-haspopup="dialog" onClick={() => configure('ignored')}><EyeOff/>{uiText('忽略規則')}</Pressable>}
        </div>
        <Queue motionScope={JSON.stringify([tab,source,needle,grouping,ordering])} ignore={ignore} rows={rows} zone={zone} current={item?.id} onSelect={choose} grouping={grouping} picked={picked} toggle={toggle} selectable={selectable} leaving={leaving}
          skip={skippable ? skip : null} busy={busy}/>
      </aside>
      {item?.request ? <article className="panel thread service-request" key={item.id}>
        <header className="line">
          <Button variant="icon" className="thread-back" aria-label={uiText("返回列表")} onClick={() => choose('')}><ArrowLeft/></Button>
          <SourceMark source={item.source} name={sourceName(item.source)} size="lg"/>
          <div><small>{item.project}</small><h2>{item.title}</h2><small>{sourceName(item.source)} · {item.place}</small></div>
        </header>
        <Pressable className="line work-task" onClick={() => openTask(item.taskId)}>{item.task}<ArrowRight/></Pressable>
        <pre dir="ltr">{JSON.stringify(item.request.request, null, 2).replace(/[\u202a-\u202e\u2066-\u2069]/g, c => '\\u' + c.charCodeAt(0).toString(16))}</pre>
        <p>{uiText('執行一次並將結果提供給此任務。變更可能無法復原。')}</p>
        <div className="line end">
          <Button disabled={busy} onClick={() => decideRequest(item.request, false)}>{uiText('拒絕')}</Button>
          <Button variant="primary" disabled={busy} onClick={() => decideRequest(item.request, true)}>{uiText('執行一次')}</Button>
        </div>
      </article> : item ? <Thread ignore={ignore} mobile={mobile} key={item.id} t={item} tab={tab} zone={zone} learning={data.learning} settings={() => configure('learning')} act={act} busy={busy} skip={skippable ? skip : null}
        back={() => choose('')} known={data.names} connections={() => configure(true)}
        update={update} save={save} revert={revert} uploading={setUploads} setBody={setBody} openTask={openTask}/>
        : candidate ? null : <div className="panel empty">{query || source ? uiText('沒有符合的訊息串') : uiText('目前沒有') + tabs[tab] + uiText('的訊息')}</div>}
    </main>
    {barExit.mounted && <footer className="line bar panel" data-state={barExit.state}>
      <strong>{uiText("已選")} {chosen.length} {uiText("串")}</strong>
      {tab !== 'working' && <small>{chosen.reduce((n, t) => n + t.drafts.filter(d => d.state === state && !isEarlierReply(t, d)).length, 0)} {uiText("則草稿")}</small>}
      <div className="line actions end">
        {tab === 'working' ? <Button variant="primary" disabled={busy} onClick={() => skip(chosen)}><SkipForward/>{uiText("略過")}</Button>
          : tab === 'scheduled' ? <Button disabled={busy} onClick={() => ask('cancel')}><Undo2/>{uiText("取消排程")}</Button> : <>
          <Button disabled={busy || uploads > 0} onClick={() => ask('send')}><Send/>{uiText("立即送出")}</Button>
          <Button variant="primary" disabled={busy || uploads > 0} onClick={() => ask('schedule')}><CalendarClock/>{uiText("依建議時間排程")}</Button>
        </>}
      </div>
    </footer>}
    {batch && <Batch batch={batch} zone={zone} busy={busy} problem={problem} submit={submitBatch} close={() => { review(null); warn('') }}
      settings={fix ? () => { review(null); warn(''); configure(true) } : null}/>}
    {toastExit.mounted && toast && <div className="toast" role={toast.bad ? 'alert' : 'status'} data-tone={toast.bad ? 'bad' : undefined} data-state={toastExit.state}>
      {toast.bad ? <CircleAlert/> : <Check/>}{toast.text}
      {toast.settings && <Button onClick={() => { setToast(v => ({ ...v, open: false })); configure(true) }}>{uiText("直接送出設定")}</Button>}
      {toast.undo && <Button disabled={busy} onClick={toast.undo}><Undo2/>{uiText("復原")}</Button>}
      <Button variant="icon" aria-label={uiText("關閉")} onClick={() => setToast(v => ({ ...v, open: false }))}><X/></Button></div>}
  </div>
}
createRoot(document.getElementById('root')).render(<Inbox/>)
