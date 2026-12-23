import { Review } from '../../service/Review'
import { msg, t as uiText, useLocale as useUiLocale } from './messages'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ChevronRight } from 'lucide-react'
import { Button, Checkbox, Input, Pressable } from '../../view-ui/Controls'
import { ConnectionDetail, ConnectionList, RemoveConnection, useConnectionNav } from '../../view-ui/Connections'
import { CredentialButton, credentialLabel } from '../../view-ui/CredentialButton'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import { SettingsSection } from '../../view-ui/Settings'
import './view.css'

const call = (method, input) => globalThis.atelierView.call('atelier-linear-tools.' + method, input)
const pickTitle = '選擇 Linear API 金鑰'

/** Reads one procedure while the view is shown and keeps the last answer on screen during refreshes. */
function useReading(active, read, deps) {
  const [value, setValue] = useState(undefined)
  const [warning, warn] = useState('')
  const refresh = useRef(() => {})
  useEffect(() => {
    // The host refuses calls from a view it does not show.
    if (!active) return
    let closed = false,
      reading = false,
      pending = false,
      failures = 0,
      last
    const run = async () => {
      if (closed) return
      if (reading) return void (pending = true)
      reading = true
      try {
        const next = await read()
        if (closed) return
        failures = 0
        warn('')
        const text = JSON.stringify(next)
        if (text !== last) {
          last = text
          setValue(next)
        }
      } catch {
        // Offline means repeated failure, not one slow read.
        if (!closed && (last === undefined || ++failures >= 2)) warn(uiText('目前無法讀取 Linear 建單。'))
      } finally {
        reading = false
        if (pending) {
          pending = false
          run()
        }
      }
    }
    refresh.current = run
    run()
    const timer = setInterval(run, 15000)
    return () => {
      closed = true
      clearInterval(timer)
    }
  }, [active, ...deps])
  return [value, warning, () => refresh.current()]
}

/** Runs one write at a time; the controls lock only once a write takes a while. */
function useWriting(after) {
  const [busy, lock] = useState(false)
  const [error, report] = useState('')
  const writing = useRef(false)
  async function run(method, input, done) {
    if (writing.current) return
    writing.current = true
    const timer = setTimeout(() => lock(true), 1000)
    try {
      const result = await call(method, input)
      report('')
      done?.(result)
    } catch (e) {
      report(e?.message || '操作未完成，請稍後再試。')
    } finally {
      clearTimeout(timer)
      writing.current = false
      lock(false)
      after()
    }
  }
  return { busy, error, report, run }
}

const titleOf = (data) => [data.who.name, data.who.orgName].filter(Boolean).join(' · ') || 'Linear'
const rulesOf = data => data.rules ?? (data.projectId && data.teamKey ? [{ ...data, enabled: true }] : [])
const stateOf = rules => !rules.length ? uiText('需要設定') : rules.some(r => r.enabled) ? uiText('已連線') : uiText('已暫停')
const projectName = (projects, id) => projects.find(p => p.id === id)?.name || uiText('已刪除')
const sourceName = r => [r.teamKey, r.linearProjectName || r.linearProjectId].filter(Boolean).join(' · ')

function rowOf(data, projects) {
  const rules = rulesOf(data)
  return {
    id: data.id,
    name: titleOf(data),
    state: stateOf(rules),
    attention: !rules.length,
    project: rules.length > 1 ? msg`${rules.length} 條工單規則` :
      rules.length ? [projectName(projects, rules[0].projectId), sourceName(rules[0])].join(' · ') : '',
    error: data.credential.missing ? uiText('保管庫項目已刪除') : '',
  }
}

function Connection({ active, data, projects, busy, run, report, back, notice }) {
  useUiLocale()
  const rules = rulesOf(data)
  const [editing, edit] = useState(null)
  const rule = rules.find(r => r.id === editing)
  const adding = editing === 'new'
  const close = () => edit(null)
  return (
    <ConnectionDetail
      title="Linear"
      name={titleOf(data)}
      state={stateOf(rules)}
      attention={!rules.length}
      onBack={back}
      alerts={
        <>
          {notice}
          {data.credential.missing && <p role="alert">{uiText("保管庫項目已刪除")}</p>}
        </>
      }
      remove={
        <RemoveConnection
          disabled={busy}
          onRemove={() => run('disconnect', { id: data.id })}
          note={uiText("移除這個帳號的所有規則與任務選擇，無法復原。Linear 工單、任務和保管庫項目會保留。")}
        />
      }
    >
      <SettingsSection title={uiText('帳號設定')}>
        <div data-part="credential">
          <span>
            {uiText("保管庫項目")}
            <strong>{data.credential.missing ? uiText('已刪除') : credentialLabel(data.credential)}</strong>
          </span>
          <CredentialButton
            title={uiText(pickTitle)}
            disabled={busy}
            onPick={(item) => run('connect', { id: data.id, credential: item.id })}
            onError={report}
          >
            {uiText("更換")}
          </CredentialButton>
        </div>
      </SettingsSection>
      <SettingsSection
        title={uiText('工單規則')}
        action={!rule && !adding && (
          <Button variant={rules.length ? 'secondary' : 'primary'} disabled={busy} onClick={() => edit('new')}>
            {uiText('新增工單規則')}
          </Button>
        )}
      >
        {rule || adding ? (
          <Fields key={editing} active={active} id={data.id} rule={rule} projects={projects} busy={busy} run={run} close={close} />
        ) : rules.length ? (
          <ul role="list" data-part="rules">
            {rules.map(r => (
              <li key={r.id}>
                <Pressable data-part="connection-row" data-id={r.id} onClick={() => edit(r.id)}>
                  <span data-part="connection-row-text">
                    <strong>{sourceName(r)}</strong>
                    <small>{projectName(projects, r.projectId)}</small>
                  </span>
                  <small data-part="connection-state">{r.enabled ? uiText('已啟用') : uiText('已暫停')}</small>
                  <ChevronRight size={18} aria-hidden="true" />
                </Pressable>
              </li>
            ))}
          </ul>
        ) : <small>{uiText('尚未新增工單規則。')}</small>}
      </SettingsSection>
    </ConnectionDetail>
  )
}

// Read available teams and projects only when a person opens the editor.
// Keep the selected value visible even if access has changed or the request fails.
function Options({ active, id, teamKey, value, fallback, onPick }) {
  const [rows, setRows] = useState([])
  const [failed, fail] = useState(false)
  const [retry, again] = useState(0)
  useEffect(() => {
    if (!active) return
    let closed = false
    async function read() {
      const options = []
      let cursor
      do {
        const page = await call('sources', { id, teamKey, cursor })
        if (closed) return
        options.push(...page.options)
        cursor = page.cursor
      } while (cursor)
      setRows(options)
      fail(false)
    }
    read().catch(() => { if (!closed) fail(true) })
    return () => { closed = true }
  }, [active, id, teamKey, retry])
  return (
    <>
      <label>{teamKey ? uiText('Linear 專案') : uiText('Linear 團隊')}
        <select value={value} onChange={e => onPick(e.target.value)}>
          <option value="" disabled={!teamKey}>{teamKey ? uiText('不限專案') : uiText('選擇團隊')}</option>
          {value && !rows.some(r => r.id === value) && <option value={value}>{fallback || value}</option>}
          {rows.map(row => <option key={row.id} value={row.id}>{teamKey ? row.name : [row.id, row.name].join(' · ')}</option>)}
        </select>
      </label>
      {failed && <footer><small role="alert">{uiText('無法取得 Linear 來源。')}</small><Button onClick={() => again(x => x + 1)}>{uiText('重試')}</Button></footer>}
    </>
  )
}

function Fields({ active, id, rule, projects, busy, run, close }) {
  useUiLocale()
  const [projectId, setProject] = useState(rule?.projectId || '')
  const [teamKey, setTeam] = useState(rule?.teamKey || '')
  const [linearProjectId, setLinearProject] = useState(rule?.linearProjectId || '')
  const [assignee, setAssignee] = useState(rule?.assignee || '')
  const [enabled, enable] = useState(rule?.enabled ?? true)
  const [manual, setManual] = useState(false)
  const [confirm, ask] = useState(false)
  const chooseTeam = value => {
    setTeam(value)
    setLinearProject('')
  }
  return (
    <>
      <label>{uiText('Atelier 專案')}
        <select value={projectId} onChange={e => setProject(e.target.value)}>
          <option value="" disabled>{uiText('選擇專案')}</option>
          {projectId && !projects.some(p => p.id === projectId) && <option value={projectId} disabled>{uiText('已刪除')}</option>}
          {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      {manual ? <>
        <label>{uiText('Linear 團隊代號')}
          <Input value={teamKey} placeholder="ENG" onChange={e => chooseTeam(e.target.value.toUpperCase().trim())} />
        </label>
        <label>{uiText('Linear 專案 ID')}
          <Input value={linearProjectId} placeholder={uiText('不限專案')} onChange={e => setLinearProject(e.target.value.trim())} />
        </label>
      </> : <>
        <Options active={active} id={id} value={teamKey} onPick={chooseTeam} />
        {teamKey && <Options key={teamKey} active={active} id={id} teamKey={teamKey} value={linearProjectId}
          fallback={rule?.linearProjectId === linearProjectId ? rule?.linearProjectName : ''} onPick={setLinearProject} />}
      </>}
      <Button onClick={() => setManual(!manual)}>{manual ? uiText('從清單選擇') : uiText('手動輸入')}</Button>
      <label>{uiText('負責人 ID')}
        <Input value={assignee} placeholder={uiText('留空指派給自己')} onChange={e => setAssignee(e.target.value)} />
      </label>
      <label><Checkbox checked={enabled} onChange={e => enable(e.target.checked)} />{uiText('啟用規則')}</label>
      <footer>
        <Button disabled={busy} onClick={close}>{uiText('取消')}</Button>
        <Button variant="primary" disabled={busy || !projectId || !teamKey}
          onClick={() => run('configure', { id, ruleId: rule?.id ?? null, projectId, teamKey, linearProjectId, assignee, enabled }, close)}>
          {uiText('儲存')}
        </Button>
      </footer>
      {rule && <footer>
        <Button variant="danger" disabled={busy} onBlur={() => ask(false)}
          onClick={() => confirm ? run('configure', { id, ruleId: rule.id, remove: true }, close) : ask(true)}>
          {confirm ? uiText('確認移除') : uiText('移除規則')}
        </Button>
        <small role={confirm ? 'status' : undefined}>{uiText('規則移除後無法復原。已有的工單與任務連結會保留。')}</small>
      </footer>}
    </>
  )
}

function Settings({ active }) {
  useUiLocale()
  const [data, warning, refresh] = useReading(active, () => call('list', {}), [])
  const { busy, error, report, run } = useWriting(refresh)
  const nav = useConnectionNav(data ? data.connections.map((c) => c.id) : [])
  if (data === undefined) return warning ? <p role="alert">{warning}</p> : <LoadingSkeleton label="Linear" />
  const notice = (warning || error) && <p role="alert">{uiText(warning || error)}</p>
  const current = data.connections.find((c) => c.id === nav.selected)
  if (current)
    return (
      <Connection
        key={current.id}
        active={active}
        data={current}
        projects={data.projects}
        busy={busy}
        run={run}
        report={report}
        back={nav.back}
        notice={notice}
      />
    )
  return (
    <ConnectionList
      title="Linear"
      rows={data.connections.map((c) => rowOf(c, data.projects))}
      onOpen={nav.open}
      focus={nav.returnTo}
      add={
        <CredentialButton
          title={uiText(pickTitle)}
          variant="primary"
          disabled={busy}
          onPick={(item) => (nav.expectNew(), run('connect', { credential: item.id }))}
          onError={report}
        >
          {uiText(pickTitle)}
        </CredentialButton>
      }
    >
      {notice}
      <Review call={call} />
    </ConnectionList>
  )
}

function Link({ taskId, teamKey, sourceId, run, busy, close }) {
  useUiLocale()
  const [ticket, setTicket] = useState('')
  const [found, setFound] = useState(null)
  return (
    <div data-part="link">
      <div data-part="row">
        <Input aria-label={uiText("工單編號")} placeholder={teamKey + '-12'} value={ticket} onChange={(e) => setTicket(e.target.value)} />
        <Button variant="primary" disabled={busy || !ticket.trim()} onClick={() => run('decide', { taskId, sourceId, action: 'link', ticket }, close)}>
          {uiText("連結")}
        </Button>
        <Button disabled={busy} onClick={() => run('search', { taskId, sourceId }, (r) => setFound(r.issues))}>
          {uiText("找相似工單")}
        </Button>
      </div>
      {found && !found.length && <small>{uiText("沒有標題相近的工單。")}</small>}
      {found?.map((issue) => (
        <Button key={issue.ticket} data-part="candidate" aria-pressed={ticket === issue.ticket} onClick={() => setTicket(issue.ticket)}>
          <strong>{issue.ticket}</strong>
          <span>{issue.title}</span>
        </Button>
      ))}
    </div>
  )
}

function TaskSection({ active, taskId }) {
  useUiLocale()
  const [data, , refresh] = useReading(active, () => call('task', { taskId }), [taskId])
  const { busy, error, run } = useWriting(refresh)
  const [linking, setLinking] = useState(false)
  const [choice, choose] = useState('')
  // A task outside the connected projects shows nothing.
  if (!data) return null
  const source = data.sources?.find(s => s.id === (data.sourceId || (!data.retry && choice)))
  const sourceId = source?.id
  const pending = busy || data.busy || (!!data.sources && !source)
  if (data.state === 'linked')
    return (
      <div data-part="linear-task">
        <span>
          {uiText("Linear 工單")} <a href={data.issue.url}>{data.issue.ticket}</a>
        </span>
      </div>
    )
  if (data.state === 'skipped')
    return (
      <div data-part="linear-task">
        <span>{uiText("不建 Linear 工單")}</span>
        <Button disabled={busy || data.busy} onClick={() => run('decide', { taskId, action: 'undo' })}>
          {uiText("復原")}
        </Button>
      </div>
    )
  if (!data.open) return null
  return (
    <div data-part="linear-task">
      {data.sources?.length > 1 && (
        <label>{uiText('Linear 來源')}
          <select value={sourceId || ''} disabled={busy || data.busy || !!data.retry} onChange={e => { choose(e.target.value); setLinking(false) }}>
            <option value="" disabled>{uiText('選擇來源')}</option>
            {data.sources.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </label>
      )}
      {(error || data.error) && <p role="alert">{uiText(error || data.error)}</p>}
      <div data-part="row">
        {data.retry ? (
          <Button variant="primary" disabled={pending} onClick={() => run('decide', { taskId, sourceId, action: data.retry })}>
            {uiText("重試")}
          </Button>
        ) : (
          <Button variant="primary" disabled={pending} onClick={() => run('decide', { taskId, sourceId, action: 'create' })}>
            {data.state === 'creating' || data.busy ? uiText('建立中…') : uiText('建立 Linear 工單')}
          </Button>
        )}
        {!data.retry && !linking && (
          <Button disabled={pending} onClick={() => setLinking(true)}>
            {uiText("連結既有工單")}
          </Button>
        )}
        {!data.retry && <Button disabled={pending} onClick={() => run('decide', { taskId, sourceId, action: 'skip' })}>
          {uiText("略過")}
        </Button>}
      </div>
      {!data.retry && linking && <Link key={sourceId} taskId={taskId} teamKey={source?.teamKey || data.teamKey} sourceId={sourceId} run={run} busy={pending} close={() => setLinking(false)} />}
    </div>
  )
}

/** The host mounts the same script for the settings page and for each task; a task brings its id. */
function App() {
  const [scope, setScope] = useState(null)
  const [active, setActive] = useState(false)
  useEffect(
    () =>
      globalThis.atelierView.onState((state) => {
        setActive(!!state.active)
        if (!state.active) return
        const taskId = typeof state.params?.taskId === 'string' ? state.params.taskId : ''
        setScope((old) => (old === taskId ? old : taskId))
      }),
    [],
  )
  if (scope === null) return null
  return scope ? <TaskSection key={scope} active={active} taskId={scope} /> : <Settings active={active} />
}

createRoot(document.getElementById('root')).render(<App />)
