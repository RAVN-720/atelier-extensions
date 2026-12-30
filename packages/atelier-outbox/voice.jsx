import { readConfirmed, saveConfirmed, trackRead } from '../../view-ui/confirmed'
import { compiledMessages, useLocale } from '../../view-ui/catalog'
import viewCatalog from './messages.compiled.json'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, Folder, MessageSquarePlus, MessagesSquare, BookOpen, ExternalLink, X, ArrowUp, ArrowDown, PenLine, Plus, Ellipsis, Pause, Trash2 } from 'lucide-react'
import { PromptEditor, PromptDocumentEditor, documentText, openDocument } from '@atelier/prompt-editor'
import '@atelier/prompt-editor/style.css'
import { Button, Pressable, MultilineInput, Input } from '../../view-ui/Controls'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import { SelectField } from '../../view-ui/SelectField'
import { InlineName, PropertyBar, PopoverSegment } from '../../view-ui/Properties'
import { Modal } from './modal'
import './voice.css'

const labels = compiledMessages(viewCatalog)
const { t: uiText } = labels
const original = compiledMessages({})
const message = error => error?.message || '無法讀取語氣設定，請再試一次。'
const documentFor = text => openDocument(text, () => null)

/** The host refuses calls from a page that is not in front, so reads wait and run again on return. */
function useFront(read) {
  const host = globalThis.atelierView
  const front = useRef(!host?.onState)
  useEffect(() => {
    let mounted = false
    const stop = host?.onState?.(state => {
      const returned = !front.current && state.active !== false
      front.current = state.active !== false
      if (returned && mounted) void read()
    })
    mounted = true
    return stop
  }, [])
  return front
}

// Quote ranges use visible text, so Markdown prefixes and list markers never shift a comment.
// Match a moved phrase only when it is unique. Keep the original quote when its text disappears.
function locate(root, { quote, offset }) {
  const text = root.textContent
  let start = offset
  if (!Number.isInteger(start) || !text.startsWith(quote, start)) {
    start = text.indexOf(quote)
    if (start < 0 || start !== text.lastIndexOf(quote)) return null
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const range = document.createRange(), end = start + quote.length
  let pos = 0, node
  while ((node = walker.nextNode())) {
    const next = pos + node.length
    if (pos <= start && start < next) range.setStart(node, start - pos)
    if (end <= next) { range.setEnd(node, end - pos); return range }
    pos = next
  }
  return null
}

function Writing({ editor, profile, edit, learn, t }) {
  const [session] = useState(() => ({ doc: documentFor(profile.text) }))
  const [quote, select] = useState(null), [composing, compose] = useState(null)
  const [note, write] = useState(''), [resolved, remember] = useState(null)
  const paper = useRef(null), input = useRef(null)
  useEffect(() => {
    function selection() {
      const sel = window.getSelection()
      if (!sel?.rangeCount || sel.isCollapsed || !paper.current.contains(sel.anchorNode) || !paper.current.contains(sel.focusNode)) return select(null)
      const range = sel.getRangeAt(0), quote = range.toString()
      const lead = document.createRange()
      lead.selectNodeContents(paper.current)
      lead.setEnd(range.startContainer, range.startOffset)
      select(quote.trim() ? { quote, offset: lead.toString().length } : null)
    }
    document.addEventListener('selectionchange', selection)
    return () => document.removeEventListener('selectionchange', selection)
  }, [])
  const { text, comments } = profile
  useLayoutEffect(() => {
    const view = editor.current?.view()
    if (view && documentText(view.doc) !== text && !editor.current.focused()) view.reset(documentFor(text))
    if (!globalThis.CSS?.highlights || !globalThis.Highlight) return
    const marks = comments.map(c => locate(paper.current, c)).filter(Boolean)
    CSS.highlights.set('voice-quote', new Highlight(...marks))
    return () => CSS.highlights.delete('voice-quote')
  }, [text, comments])
  useEffect(() => { if (composing) input.current?.focus() }, [composing])
  function add() {
    if (!note.trim()) return
    edit({ comments: [...comments, { ...composing, id: crypto.randomUUID(), note: note.trim() }] })
    compose(null); write('')
  }
  function reveal(comment) {
    const range = locate(paper.current, comment)
    if (!range) return
    range.startContainer.parentElement.scrollIntoView({block:'center'})
    const sel = window.getSelection()
    sel.removeAllRanges(); sel.addRange(range)
  }
  return <div className="voice-body">
    <div className="voice-page">
      <div ref={paper} className="voice-paper" data-empty={!text.trim()}
        data-placeholder={learn ? '直接寫下你平常怎麼回覆，或從對話學習。' : t('直接寫下你平常怎麼回覆。')}>
        <PromptDocumentEditor ref={editor} className="prompt-editor" label={t('代寫語氣指南')} session={session}
          onChange={doc => edit({ text: documentText(doc) })}/>
      </div>
      {quote && !composing && <Button className="voice-add" onMouseDown={e => e.preventDefault()} onClick={() => compose(quote)}
        disabled={quote.quote.length > 2000 || comments.length >= 50}><MessageSquarePlus/>{t(quote.quote.length > 2000 ? '請選取 2,000 字以內' : comments.length >= 50 ? '已達 50 則註解' : '加註解')}</Button>}
    </div>
    <aside className="voice-notes" data-append-scope={profile.projectId+":"+profile.guideId} aria-label={t('註解')}>
      <h3 className="line"><MessagesSquare/>{t('註解')} {comments.length || ''}</h3>
      {composing && <div className="voice-compose">
        <q>{composing.quote}</q>
        <MultilineInput ref={input} aria-label={t('註解內容')} placeholder={t('希望這段怎麼改？')} value={note} rows={3} maxLength={1500}
          onChange={e => write(e.target.value)}/>
        <div className="line"><Button className="end" onClick={() => { compose(null); write('') }}>{t('取消')}</Button><Button disabled={!note.trim()} onClick={add}>{t('加入註解')}</Button></div>
      </div>}
      <small>{learn ? '點文字編輯，選取文字加註解。下次學習會參考註解。' : t('點文字編輯，選取文字加註解。')}</small>
      {resolved && <div className="line">{learn && <small>下次學習會略過這則註解。</small>}
        <Pressable onClick={() => { edit({comments:[...comments,resolved]}); remember(null) }}>{t('復原')}</Pressable>
      </div>}
      {comments.map(c => <section key={c.id} data-append-key={"comment:"+c.id}>
        <div className="line"><Pressable onClick={() => reveal(c)}><q>{c.quote}</q></Pressable>
          <Pressable className="end" title={learn ? '下次學習將略過這則註解' : undefined} onClick={() => {
            remember(c); edit({ comments: comments.filter(other => other.id !== c.id) })
          }}>{t('解決')}</Pressable>
        </div>
        <p>{c.note}</p>
      </section>)}
    </aside>
  </div>
}

const hasChanges = g => g.text.trim() !== g.applied || (!!g.applied && (g.name !== g.appliedName || g.when !== g.appliedWhen))
const fallback = '沒有其他條件符合時'
const example = '例如：在 Slack 私訊主管，或向主管回報進度時'
const draftFields = ({ text, comments, name, when }) => ({ text, comments, name, when })

function GuideList({ profile, act, show, t }) {
  const { guides, guideId } = profile
  const name = g => g.guideId === 'default' ? t(g.name) : g.name
  return <nav className="voice-list" aria-label={uiText('語氣指南')} data-part="voice-list">
    <header className="line">
      <h3>{uiText('語氣指南')}</h3>
      <Pressable className="line end" onClick={() => show('create')}><Plus/>{t('新增語氣')}</Pressable>
    </header>
    {guides.length > 1 && <small>{t('依序選第一份符合的已套用語氣。')}</small>}
    <SelectField className="voice-picker" aria-label={t('切換語氣')} value={guideId} onChange={id => act('switch', id)}
      options={guides.map((g,i) => ({ value:g.guideId, label:(g.guideId === 'default' ? '' : (i + 1) + ' · ') + name(g) + (g.active ? '' : t('（未套用）')) }))}/>
    <div className="voice-links" data-append-scope={profile.projectId}>
      {guides.map((g,i) => <Pressable key={g.guideId} data-append-key={"guide:"+g.guideId} aria-current={guideId === g.guideId}
        onClick={() => { if (guideId !== g.guideId) void act('switch', g.guideId) }}>
        <span className="line">{g.guideId === 'default' ? <BookOpen/> : <span className="voice-order">{i + 1}</span>}
          <strong>{name(g)}</strong>{(!g.active || g.changed) && <small className="end">{t(g.active ? '有修改' : '未套用')}</small>}
        </span>
        <small>{g.guideId === 'default' ? t(fallback) : g.when}</small>
      </Pressable>)}
    </div>
  </nav>
}

function GuideSettings({ profile, edit, act, show, status, busy, changed, learn, t, msg }) {
  const { name, when, applied, appliedWhen, guideId, guides } = profile
  const index = guides.findIndex(g => g.guideId === guideId)
  const custom = guideId !== 'default'
  const [condition, setCondition] = useState(when)
  return <div className="voice-title">
    <div className="line">
      <h3>{custom ? <InlineName name={t('語氣名稱')} value={name} maxLength={60} onCommit={name => edit({ name })}/> : t(name)}</h3>
      <div className="line end voice-actions">
        {learn && (!profile.learning || profile.learning.status === 'failed') && <Button variant={!profile.text ? 'primary' : 'secondary'} onClick={() => show('learn')}><BookOpen/>從對話學習</Button>}
        {!!changed && <Button variant="primary" aria-disabled={busy} onClick={() => profile.text.trim() ? act('apply') : show('disable')}>
          {profile.text.trim() ? uiText('套用') : t('停用語氣')}</Button>}
      </div>
      {(custom || applied) && <PropertyBar name={t('管理語氣')}>
        <PopoverSegment name={t('管理語氣')} Icon={Ellipsis} value={t('管理')}>{close =>
          <div className="voice-menu" data-part="voice-menu">
            {custom && guides.length > 2 && <>
              <small>{t('調整順序後立即生效')}</small>
              <Pressable disabled={!index || busy} onClick={() => { close(); act('up') }}><ArrowUp/>{t('往前移')}</Pressable>
              <Pressable disabled={index >= guides.length - 2 || busy} onClick={() => { close(); act('down') }}><ArrowDown/>{t('往後移')}</Pressable>
            </>}
            {applied && <Pressable onClick={() => { close(); show('disable') }}><Pause/>{t('停用語氣')}</Pressable>}
            {custom && <Pressable className="voice-remove" onClick={() => { close(); show('delete') }}><Trash2/>{t('刪除語氣')}<small>{t('無法復原')}</small></Pressable>}
          </div>}
        </PopoverSegment>
      </PropertyBar>}
    </div>
    <div className="voice-when line">
      <span>{t('何時使用')}</span>
      {custom ? <PropertyBar name={t('使用條件')}>
        <PopoverSegment name={t('何時使用')} Icon={PenLine} value={when} onOpenChange={open => { if (open) setCondition(when) }}>
          {close => <div className="voice-fields">
            <label>{t('何時使用')}<MultilineInput autoFocus value={condition} onChange={e => setCondition(e.target.value)} maxLength={500} rows={3} placeholder={t(example)}/></label>
            <div className="line"><Button className="end" onClick={close}>{t('取消')}</Button>
              <Button variant="primary" disabled={!condition.trim()} onClick={() => { edit({ when:condition.trim() }); close() }}>{t('儲存草稿')}</Button></div>
          </div>}
        </PopoverSegment>
      </PropertyBar> : <span>{t(fallback)}</span>}
    </div>
    <small role="status">{status}{custom && applied && appliedWhen !== when && <> {msg`目前生效的條件為「${appliedWhen}」。`}</>}</small>
  </div>
}

function CreateGuide({ act, busy, close, error, t }) {
  const [name, setName] = useState(''), [when, setWhen] = useState('')
  return <Modal label={t('新增語氣')} close={close}>
    <div className="voice-dialog voice-fields">
      <label>{t('語氣名稱')}<Input autoFocus value={name} onChange={e => setName(e.target.value)} maxLength={60} placeholder={t('例如：向主管回報')}/></label>
      <label>{t('何時使用')}<MultilineInput value={when} onChange={e => setWhen(e.target.value)} maxLength={500} rows={3} placeholder={t(example)}/></label>
      <small>{t('新增的語氣排在最前面，套用後才會用來代寫。')}</small>
      {error && <div role="alert">{error}</div>}
      <footer className="line">
        <Button className="end" onClick={close}>{t('取消')}</Button>
        <Button variant="primary" disabled={!name.trim() || !when.trim()} aria-disabled={busy}
          onClick={() => act('create', {name:name.trim(),when:when.trim()})}>{t('建立語氣')}</Button>
      </footer>
    </div>
  </Modal>
}

// One serialized save stream per open project. The host keeps confirmed values per member.
// A late save acknowledges only the snapshot it sent.
function ProjectVoice({ call, project, select, close, selector, learn, openTask, t, msg }) {
  const editor = useRef(null), draft = useRef(), pending = useRef(), dirty = useRef(false), generation = useRef(0)
  const acting = useRef(false)
  const [profile, set] = useState(), [error, warn] = useState(''), [readError, stale] = useState('')
  const [dialog, show] = useState(''), [busy, lock] = useState(false), [unsaved, mark] = useState(false)
  const projectId = project.id
  function update(value) { draft.current = value; set(value) }
  const front = useFront(read)
  async function read() {
    if (!front.current) return
    const at = ++generation.current
    try {
      const guideId = draft.current?.guideId ?? 'default'
      const next = await trackRead(call('voice', { projectId, guideId }), 'voice')
      if (at !== generation.current) return
      saveConfirmed(['voice', projectId, guideId], learn ? next : { ...next, learning:null })
      stale('')
      if (dirty.current || pending.current || acting.current || editor.current?.focused()) {
        if (learn && draft.current && JSON.stringify(next.learning) !== JSON.stringify(draft.current.learning)) update({ ...draft.current, learning: next.learning })
      } else if (JSON.stringify(next) !== JSON.stringify(draft.current)) update(next)
    } catch (e) {
      if (at === generation.current && front.current && e?.definitive) stale(message(e))
    }
  }
  useEffect(() => {
    void readConfirmed(['voice',projectId,'default']).then(value => {
      if (value && value.projectId === projectId && !draft.current && !dirty.current && generation.current === 1) update(value)
    })
    void read()
    const refresh = () => { if (!document.hidden) void read() }
    const timer = setInterval(() => { if (!draft.current || (learn && draft.current.learning?.status === 'pending')) refresh() }, 4000)
    document.addEventListener('visibilitychange', refresh)
    return () => { clearInterval(timer); generation.current++; document.removeEventListener('visibilitychange', refresh) }
  }, [])
  function save() {
    if (pending.current) return pending.current
    const run = async () => {
      while (dirty.current) {
        const sent = draft.current
        const { guideId, revision } = sent
        const fields = draftFields(sent)
        const next = await call('voiceSave', { projectId, guideId, revision, ...fields })
        generation.current++
        if (Object.keys(fields).every(key => draft.current[key] === fields[key])) {
          dirty.current = false; mark(false); update(next)
        } else update({ ...next, ...draftFields(draft.current) })
      }
      return true
    }
    pending.current = run().catch(e => { warn(message(e)); return false }).finally(() => { pending.current = null })
    return pending.current
  }
  function edit(patch) {
    update({ ...draft.current, ...patch }); dirty.current = true; mark(true)
    if (!acting.current) void save().then(ok => { if (ok) warn('') })
  }
  async function act(action, target) {
    if (acting.current || (!learn && ['learn','use','discard'].includes(action))) return
    acting.current = true
    lock(true)
    let failed = false
    try {
      editor.current?.flush()
      if (!await save()) { failed = true; show(''); return }
      warn('')
      if (action === 'leave') return target ? select(target) : close()
      if (action === 'retry') return
      const { revision, guideId, text, learning } = draft.current
      const scope = { projectId, guideId, revision }
      let next
      if (action === 'switch') {
        next = await call('voice', { projectId, guideId:target })
      } else if (['create','delete','up','down'].includes(action)) {
        next = await call('voiceManage', { ...scope, action, ...target })
      } else if (action === 'learn') {
        next = await learn(scope)
      } else {
        next = await call('voiceSave', { ...scope, ...draftFields(draft.current),
          text: action === 'use' ? learning.text : text, apply: action === 'apply', disable: action === 'disable',
          discardLearning: action === 'use' || action === 'discard' ? learning.id : undefined })
      }
      if (action === 'switch') {
        // If typing continued during the read, persist it under the previous guide.
        editor.current?.flush()
        if (!await save()) { failed = true; return }
      }
      generation.current++
      stale('')
      update({ ...next, ...(dirty.current && next.guideId === guideId && draftFields(draft.current)) })
      show('')
    } catch (e) { warn(message(e)); if (action !== 'create') show('') }
    finally {
      acting.current = false
      lock(false)
      if (dirty.current && !pending.current && !failed) void save()
    }
  }
  const learning = learn && profile?.learning
  const changed = profile && hasChanges(profile)
  const status = unsaved ? t('尚未儲存') : changed ? t('草稿已儲存，套用後從下一次代寫生效。') :
    profile?.applied ? uiText('已套用') : uiText('未套用')
  return <>
    <header className="voice-top line">
      {close && <Button variant="icon" title="返回訊息匣" aria-label="返回訊息匣" onClick={() => act('leave')}><ArrowLeft/></Button>}
      <h2>{uiText('代寫語氣')}</h2>
      {selector(id => act('leave', id))}
    </header>
    {readError && <div role="alert">{readError} <Button onClick={read}>{t('重試')}</Button></div>}
    {error && dialog !== 'create' && <div role="alert">{error} {unsaved && <>
      <Button onClick={() => act('retry')}>{t('重試儲存')}</Button>
      {close && <Button onClick={() => show('leave')}>放棄未儲存的修改並返回</Button>}
    </>}</div>}
    {!profile ? !readError && <LoadingSkeleton label={t('代寫語氣')}/> :
      <div className="voice-layout">
        <GuideList t={t} profile={profile} act={act} show={show}/>
        <div className="voice-sheet panel">
        <GuideSettings t={t} msg={msg} learn={learn} key={profile.guideId} profile={profile} act={act} busy={busy} status={status} changed={changed} edit={edit} show={show}/>
        {learning && <div className="voice-result line">
          {learning.status === 'pending' ? <span role="status">學習任務已建立，完成後可在這裡查看建議。</span> :
           learning.status === 'failed' ? <span role="alert">{learning.error}</span> :
             <Button onClick={() => show('review')}><BookOpen/>查看學習結果</Button>}
          {learning.taskId && <Pressable onClick={() => openTask(learning.taskId)}>查看任務<ExternalLink/></Pressable>}
          <Button className="end" variant="icon" title="略過這次結果" aria-label="略過這次結果" onClick={() => show('discard')}><X/></Button>
        </div>}
        <Writing t={t} learn={learn} key={"writing-"+profile.guideId} profile={profile} editor={editor} edit={edit}/>
        </div>
      </div>}
    {dialog === 'create' && <CreateGuide act={act} busy={busy} t={t} error={error} close={() => { show(''); if (!unsaved) warn('') }}/>}
    {dialog && dialog !== 'create' && <Modal close={() => show('')} label={t({delete:'刪除語氣？',leave:'放棄未儲存的修改？',learn:'從對話學習',review:'學習結果',discard:'略過這次結果？',disable:'停用語氣？'}[dialog])}>
      <div className="voice-dialog">
        {dialog === 'delete' && <p>{msg`「${profile.name}」的內容、條件與註解都會刪除，無法復原。`}{learning?.status === 'pending' && '已開始的學習任務仍會執行，結果會略過。'}</p>}
        {dialog === 'leave' && <p>放棄後無法復原，請先複製要保留的文字。</p>}
        {dialog === 'learn' && <>
          <p>Agent 會為「{profile.name}」建立學習任務，從「{project.name}」有權讀取的 Slack、Asana、Notion 和 GitHub 對話中，整理你在不同平台、對不同人的用語。</p>
          {profile.when && <p>「{profile.name}」只學習符合以下情境的訊息。<br/>{profile.when}</p>}
          <small>只學習你寫的訊息，並參考這份指南和註解。結果由你決定是否套用。</small>
        </>}
        {dialog === 'review' && learning?.text && <>
          <small>{learning.sources.map(s => s.channel + ' ' + s.count + ' 則').join('　')}</small>
          <PromptEditor className="voice-preview" label="建議的語氣指南" disabled value={learning.text} onChange={() => {}}/>
          <small>取代後無法復原舊草稿，註解會保留。套用前，代寫語氣維持不變。</small>
        </>}
        {dialog === 'discard' && <p>這次的建議將無法復原。已開始的學習任務仍會執行，結果不會寫入指南。</p>}
        {dialog === 'disable' && <p>{msg`之後代寫時會跳過「${profile.guideId === 'default' ? t(profile.name) : profile.name}」。內容與註解會保留。`}</p>}
        <footer className="line">
          <Button className="end" onClick={() => show('')}>{t('取消')}</Button>
          <Button variant={dialog === 'delete' ? 'danger' : 'primary'} aria-disabled={busy} onClick={() => dialog === 'leave' ? close() : act(dialog === 'review' ? 'use' : dialog)}>
            {t({delete:'刪除語氣',leave:'放棄並返回',learn:'開始學習',review:'取代草稿',discard:'略過結果',disable:'停用語氣'}[dialog])}</Button>
        </footer>
      </div>
    </Modal>}
  </>
}

export function Voice({ call, initial, close, learn, openTask }) {
  useLocale()
  const { t, msg } = learn ? original : labels
  const [projects, set] = useState(), [id, select] = useState(initial), [error, warn] = useState('')
  const generation = useRef(0)
  const preview = list => learn ? list : list.slice(0,1).map(({id}) => ({id}))
  const front = useFront(read)
  async function read() {
    if (!front.current) return
    const at = ++generation.current
    try {
      const value = await trackRead(call('voiceProjects'), 'voiceProjects')
      if (at !== generation.current) return
      set(old => JSON.stringify(old) === JSON.stringify(value) ? old : value)
      saveConfirmed('voiceProjects', preview(value))
      warn('')
    } catch (e) {
      if (at === generation.current && front.current && e?.definitive) warn(message(e))
    }
  }
  useEffect(() => {
    void readConfirmed('voiceProjects').then(saved => { if (Array.isArray(saved)) set(old => old ?? preview(saved)) })
    void read()
    const timer = setInterval(() => { if (!document.hidden) void read() }, 30000)
    return () => { clearInterval(timer); generation.current++ }
  }, [])
  const project = projects?.find(p => p.id === id) || projects?.[0]
  return <div className="outbox voice" data-part="outbox-voice">
    {!project ? <>
      {close && <Button className="voice-back" onClick={close}><ArrowLeft/>返回訊息匣</Button>}
      {error ? <div role="alert">{error}<Button onClick={read}>{t('重試')}</Button></div> : projects ? <p>{learn ? '有進行中的專案後就能設定代寫語氣。' : uiText('參與專案的任務後，就能在這裡設定語氣。')}</p> : <LoadingSkeleton label={t('專案')}/>}
    </> : <ProjectVoice msg={msg} learn={learn} openTask={openTask} t={t} key={project.id} call={call} project={project} close={close} select={select}
      selector={onChange => project.name !== undefined && <SelectField className="voice-project" aria-label={t('專案')} icon={<Folder/>} value={project.id}
        options={projects.map(p => ({ value:p.id, label:p.name }))} onChange={onChange}/>}/>}
  </div>
}
