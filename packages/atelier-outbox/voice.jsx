import { readConfirmed, saveConfirmed, trackRead } from '../../view-ui/confirmed'
import { compiledMessages } from '../../view-ui/catalog'
import viewCatalog from './messages.compiled.json'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, Folder, MessageSquarePlus, MessagesSquare, BookOpen, ExternalLink, X, ArrowUp, ArrowDown, PenLine, Plus, Ellipsis, Pause, Trash2 } from 'lucide-react'
import { PromptEditor, PromptDocumentEditor, documentText, openDocument } from '@atelier/prompt-editor'
import '@atelier/prompt-editor/style.css'
import { Button, Pressable, MultilineInput, Input } from '../../view-ui/Controls'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import { SelectField } from '../../view-ui/SelectField'
import { InlineName, PropertyBar, PopoverSegment } from '../../view-ui/Properties'
import './voice.css'

const { t: uiText } = compiledMessages(viewCatalog)
const message = error => error?.message || '無法讀取語氣設定，請再試一次。'
const documentFor = text => openDocument(text, () => null)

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

function Writing({ editor, profile, edit }) {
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
      <div ref={paper} className="voice-paper" data-empty={!text.trim()}>
        <PromptDocumentEditor ref={editor} className="prompt-editor" label="代寫語氣指南" session={session}
          onChange={doc => edit({ text: documentText(doc) })}/>
      </div>
      {quote && !composing && <Button className="voice-add" onMouseDown={e => e.preventDefault()} onClick={() => compose(quote)}
        disabled={quote.quote.length > 2000 || comments.length >= 50}><MessageSquarePlus/>{quote.quote.length > 2000 ? '請選取 2,000 字以內' : comments.length >= 50 ? '已達 50 則註解' : '加註解'}</Button>}
    </div>
    <aside className="voice-notes" aria-label="註解">
      <h3 className="line"><MessagesSquare/>註解 {comments.length || ''}</h3>
      {composing && <div className="voice-compose">
        <q>{composing.quote}</q>
        <MultilineInput ref={input} aria-label="註解內容" placeholder="希望這段怎麼改？" value={note} rows={3} maxLength={1500}
          onChange={e => write(e.target.value)}/>
        <div className="line"><Button className="end" onClick={() => { compose(null); write('') }}>取消</Button><Button disabled={!note.trim()} onClick={add}>加入註解</Button></div>
      </div>}
      <small>點文字編輯，選取文字加註解。下次學習會參考註解。</small>
      {resolved && <div className="line"><small>下次學習會略過這則註解。</small>
        <Pressable onClick={() => { edit({comments:[...comments,resolved]}); remember(null) }}>復原</Pressable>
      </div>}
      {comments.map(c => <section key={c.id}>
        <div className="line"><Pressable onClick={() => reveal(c)}><q>{c.quote}</q></Pressable>
          <Pressable className="end" title="下次學習將略過這則註解" onClick={() => {
            remember(c); edit({ comments: comments.filter(other => other.id !== c.id) })
          }}>解決</Pressable>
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

function GuideList({ profile, act, show }) {
  const { guides, guideId } = profile
  return <nav className="voice-list" aria-label={uiText('語氣指南')} data-part="voice-list">
    <header className="line">
      <h3>{uiText('語氣指南')}</h3>
      <Pressable className="line end" onClick={() => show('create')}><Plus/>新增語氣</Pressable>
    </header>
    {guides.length > 1 && <small>依序選第一份符合的已套用語氣。</small>}
    <SelectField className="voice-picker" aria-label="切換語氣" value={guideId} onChange={id => act('switch', id)}
      options={guides.map((g,i) => ({ value:g.guideId, label:(g.guideId === 'default' ? '' : (i + 1) + ' · ') + g.name + (g.active ? '' : '（未套用）') }))}/>
    <div className="voice-links">
      {guides.map((g,i) => <Pressable key={g.guideId} aria-current={guideId === g.guideId}
        onClick={() => { if (guideId !== g.guideId) void act('switch', g.guideId) }}>
        <span className="line">{g.guideId === 'default' ? <BookOpen/> : <span className="voice-order">{i + 1}</span>}
          <strong>{g.name}</strong>{(!g.active || g.changed) && <small className="end">{g.active ? '有修改' : '未套用'}</small>}
        </span>
        <small>{g.guideId === 'default' ? fallback : g.when}</small>
      </Pressable>)}
    </div>
  </nav>
}

function GuideSettings({ profile, edit, act, show, status, busy, changed }) {
  const { name, when, applied, appliedWhen, guideId, guides } = profile
  const index = guides.findIndex(g => g.guideId === guideId)
  const custom = guideId !== 'default'
  const [condition, setCondition] = useState(when)
  return <div className="voice-title">
    <div className="line">
      <h3>{custom ? <InlineName name="語氣名稱" value={name} maxLength={60} onCommit={name => edit({ name })}/> : name}</h3>
      <div className="line end voice-actions">
        {(!profile.learning || profile.learning.status === 'failed') && <Button variant={!profile.text ? 'primary' : 'secondary'} onClick={() => show('learn')}><BookOpen/>從對話學習</Button>}
        {!!changed && <Button variant="primary" aria-disabled={busy} onClick={() => profile.text.trim() ? act('apply') : show('disable')}>
          {profile.text.trim() ? uiText('套用') : '停用語氣'}</Button>}
      </div>
      {(custom || applied) && <PropertyBar name="管理語氣">
        <PopoverSegment name="管理語氣" Icon={Ellipsis} value="管理">{close =>
          <div className="voice-menu" data-part="voice-menu">
            {custom && guides.length > 2 && <>
              <small>調整順序後立即生效</small>
              <Pressable disabled={!index || busy} onClick={() => { close(); act('up') }}><ArrowUp/>往前移</Pressable>
              <Pressable disabled={index >= guides.length - 2 || busy} onClick={() => { close(); act('down') }}><ArrowDown/>往後移</Pressable>
            </>}
            {applied && <Pressable onClick={() => { close(); show('disable') }}><Pause/>停用語氣</Pressable>}
            {custom && <Pressable className="voice-remove" onClick={() => { close(); show('delete') }}><Trash2/>刪除語氣<small>無法復原</small></Pressable>}
          </div>}
        </PopoverSegment>
      </PropertyBar>}
    </div>
    <div className="voice-when line">
      <span>何時使用</span>
      {custom ? <PropertyBar name="使用條件">
        <PopoverSegment name="何時使用" Icon={PenLine} value={when} onOpenChange={open => { if (open) setCondition(when) }}>
          {close => <div className="voice-fields">
            <label>何時使用<MultilineInput autoFocus value={condition} onChange={e => setCondition(e.target.value)} maxLength={500} rows={3} placeholder={example}/></label>
            <div className="line"><Button className="end" onClick={close}>取消</Button>
              <Button variant="primary" disabled={!condition.trim()} onClick={() => { edit({ when:condition.trim() }); close() }}>儲存草稿</Button></div>
          </div>}
        </PopoverSegment>
      </PropertyBar> : <span>{fallback}</span>}
    </div>
    <small role="status">{status}{custom && applied && appliedWhen !== when && <> 目前生效的條件為「{appliedWhen}」。</>}</small>
  </div>
}

function CreateGuide({ act, busy, close, Modal, error }) {
  const [name, setName] = useState(''), [when, setWhen] = useState('')
  return <Modal label="新增語氣" close={close}>
    <div className="voice-dialog voice-fields">
      <label>語氣名稱<Input autoFocus value={name} onChange={e => setName(e.target.value)} maxLength={60} placeholder="例如：向主管回報"/></label>
      <label>何時使用<MultilineInput value={when} onChange={e => setWhen(e.target.value)} maxLength={500} rows={3} placeholder={example}/></label>
      <small>新增的語氣排在最前面，套用後才會用來代寫。</small>
      {error && <div role="alert">{error}</div>}
      <footer className="line">
        <Button className="end" onClick={close}>取消</Button>
        <Button variant="primary" disabled={!name.trim() || !when.trim()} aria-disabled={busy}
          onClick={() => act('create', {name:name.trim(),when:when.trim()})}>建立語氣</Button>
      </footer>
    </div>
  </Modal>
}

// One serialized save stream per open project. The host keeps confirmed values per member.
// A late save acknowledges only the snapshot it sent.
function ProjectVoice({ call, project, select, close, selector, Modal, openTask }) {
  const editor = useRef(null), draft = useRef(), pending = useRef(), dirty = useRef(false), generation = useRef(0)
  const acting = useRef(false)
  const [profile, set] = useState(), [error, warn] = useState(''), [readError, stale] = useState('')
  const [dialog, show] = useState(''), [busy, lock] = useState(false), [unsaved, mark] = useState(false)
  const projectId = project.id
  function update(value) { draft.current = value; set(value) }
  async function read() {
    const at = ++generation.current
    try {
      const guideId = draft.current?.guideId ?? 'default'
      const next = await trackRead(call('voice', { projectId, guideId }), 'voice')
      if (at !== generation.current) return
      saveConfirmed(['voice', projectId, guideId], next)
      stale('')
      if (dirty.current || pending.current || acting.current || editor.current?.focused()) {
        if (draft.current && JSON.stringify(next.learning) !== JSON.stringify(draft.current.learning)) update({ ...draft.current, learning: next.learning })
      } else if (JSON.stringify(next) !== JSON.stringify(draft.current)) update(next)
    } catch (e) { if (at === generation.current && e?.definitive) stale(message(e)) }
  }
  useEffect(() => {
    void readConfirmed(['voice',projectId,'default']).then(value => {
      if (value && !draft.current && !dirty.current && generation.current === 1) update(value)
    })
    void read()
    const refresh = () => { if (!document.hidden) void read() }
    const timer = setInterval(() => { if (!draft.current || draft.current.learning?.status === 'pending') refresh() }, 4000)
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
    if (acting.current) return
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
        next = await call('voiceLearn', scope)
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
  const learning = profile?.learning
  const changed = profile && hasChanges(profile)
  const status = unsaved ? '尚未儲存' : changed ? '草稿已儲存，套用後從下一次代寫生效。' :
    profile?.applied ? uiText('已套用') : uiText('未套用')
  return <>
    <header className="voice-top line">
      <Button variant="icon" title="返回訊息匣" aria-label="返回訊息匣" onClick={() => act('leave')}><ArrowLeft/></Button>
      <h2>{uiText('代寫語氣')}</h2>
      {selector(id => act('leave', id))}
    </header>
    {readError && <div role="alert">{readError} <Button onClick={read}>重試</Button></div>}
    {error && dialog !== 'create' && <div role="alert">{error} {unsaved && <>
      <Button onClick={() => act('retry')}>重試儲存</Button>
      <Button onClick={() => show('leave')}>放棄未儲存的修改並返回</Button>
    </>}</div>}
    {!profile ? !readError && <LoadingSkeleton label="代寫語氣"/> :
      <div className="voice-layout">
        <GuideList profile={profile} act={act} show={show}/>
        <div className="voice-sheet panel">
        <GuideSettings key={profile.guideId} profile={profile} act={act} busy={busy} status={status} changed={changed} edit={edit} show={show}/>
        {learning && <div className="voice-result line">
          {learning.status === 'pending' ? <span role="status">學習任務已建立，完成後可在這裡查看建議。</span> :
           learning.status === 'failed' ? <span role="alert">{learning.error}</span> :
             <Button onClick={() => show('review')}><BookOpen/>查看學習結果</Button>}
          {learning.taskId && <Pressable onClick={() => openTask(learning.taskId)}>查看任務<ExternalLink/></Pressable>}
          <Button className="end" variant="icon" title="略過這次結果" aria-label="略過這次結果" onClick={() => show('discard')}><X/></Button>
        </div>}
        <Writing key={"writing-"+profile.guideId} profile={profile} editor={editor} edit={edit}/>
        </div>
      </div>}
    {dialog === 'create' && <CreateGuide act={act} busy={busy} Modal={Modal} error={error} close={() => { show(''); if (!unsaved) warn('') }}/>}
    {dialog && dialog !== 'create' && <Modal close={() => show('')} label={{delete:'刪除語氣？',leave:'放棄未儲存的修改？',learn:'從對話學習',review:'學習結果',discard:'略過這次結果？',disable:'停用語氣？'}[dialog]}>
      <div className="voice-dialog">
        {dialog === 'delete' && <p>「{profile.name}」的內容、條件與註解都會刪除，無法復原。{learning?.status === 'pending' && '已開始的學習任務仍會執行，結果會略過。'}</p>}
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
        {dialog === 'disable' && <p>之後代寫時會跳過「{profile.name}」。內容與註解會保留。</p>}
        <footer className="line">
          <Button className="end" onClick={() => show('')}>取消</Button>
          <Button variant={dialog === 'delete' ? 'danger' : 'primary'} aria-disabled={busy} onClick={() => dialog === 'leave' ? close() : act(dialog === 'review' ? 'use' : dialog)}>
            {({delete:'刪除語氣',leave:'放棄並返回',learn:'開始學習',review:'取代草稿',discard:'略過結果',disable:'停用語氣'})[dialog]}</Button>
        </footer>
      </div>
    </Modal>}
  </>
}

export function Voice({ call, initial, close, ...props }) {
  const [projects, set] = useState(), [id, select] = useState(initial), [error, warn] = useState('')
  const read = () => trackRead(call('voiceProjects'), 'voiceProjects').then(value => {
    set(value); saveConfirmed('voiceProjects', value); warn('')
  }).catch(e => { if (e?.definitive) warn(message(e)) })
  useEffect(() => {
    void readConfirmed('voiceProjects').then(saved => { if (saved) set(old => old ?? saved) })
    void read()
    const timer = setInterval(() => { if (!document.hidden) void read() }, 30000)
    return () => clearInterval(timer)
  }, [])
  const project = projects?.find(p => p.id === id) || projects?.[0]
  return <div className="outbox voice" data-part="outbox-voice">
    {!project ? <>
      <Button className="voice-back" onClick={close}><ArrowLeft/>返回訊息匣</Button>
      {error ? <div role="alert">{error}<Button onClick={read}>重試</Button></div> : projects ? <p>有進行中的專案後就能設定代寫語氣。</p> : <LoadingSkeleton label="專案"/>}
    </> : <ProjectVoice {...props} key={project.id} call={call} project={project} close={close} select={select}
      selector={onChange => <SelectField className="voice-project" aria-label="專案" icon={<Folder/>} value={project.id}
        options={projects.map(p => ({ value:p.id, label:p.name }))} onChange={onChange}/>}/>}
  </div>
}
