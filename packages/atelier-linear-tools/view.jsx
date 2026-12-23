import { Review } from '../../service/Review'
import { t as uiText, useLocale as useUiLocale } from './messages'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, Input } from '../../view-ui/Controls'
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
      report(e?.message || uiText('操作未完成，請稍後再試。'))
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
const configuredOf = (data) => !!(data.projectId && data.teamKey)

function rowOf(data, projects) {
  return {
    id: data.id,
    name: titleOf(data),
    state: configuredOf(data) ? uiText('已連線') : uiText('需要設定'),
    attention: !configuredOf(data),
    project: [projects.find((p) => p.id === data.projectId)?.name, data.teamKey].filter(Boolean).join(' · '),
    error: data.credential.missing ? uiText('保管庫項目已刪除') : '',
  }
}

function Connection({ data, projects, busy, run, report, back, notice }) {
  useUiLocale()
  return (
    <ConnectionDetail
      title="Linear"
      name={titleOf(data)}
      state={configuredOf(data) ? uiText('已連線') : uiText('需要設定')}
      attention={!configuredOf(data)}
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
          note={uiText("停止這個專案的 Linear 建單，並清除連線設定與各任務的選擇，無法復原。Linear 工單、任務和保管庫項目會保留。")}
        />
      }
    >
      {/* A saved change resets the form to what was saved. */}
      <Fields key={JSON.stringify([data.projectId, data.teamKey, data.assignee])} data={data} projects={projects} busy={busy} run={run} report={report} />
    </ConnectionDetail>
  )
}

function Fields({ data, projects, busy, run, report }) {
  useUiLocale()
  const [projectId, setProject] = useState(data.projectId)
  const [teamKey, setTeam] = useState(data.teamKey)
  const [assignee, setAssignee] = useState(data.assignee)
  const configured = configuredOf(data)
  const changed = projectId !== data.projectId || teamKey.trim().toUpperCase() !== data.teamKey || assignee.trim() !== data.assignee
  return (
    <>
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
      <SettingsSection title={uiText('工單設定')}>
        <label>
          {uiText("專案")}
          <select value={projectId} onChange={(e) => setProject(e.target.value)}>
            <option value="" disabled>
              {uiText("選擇專案")}
            </option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {uiText("Linear 團隊代號")}
          <Input value={teamKey} placeholder="ENG" onChange={(e) => setTeam(e.target.value)} />
        </label>
        <label>
          {uiText("負責人 ID")}
          <Input value={assignee} placeholder={uiText("留空指派給自己")} onChange={(e) => setAssignee(e.target.value)} />
        </label>
        {(!configured || changed) && (
          <footer>
            <Button
              variant="primary"
              disabled={busy || !projectId || !teamKey.trim()}
              onClick={() => run('configure', { id: data.id, projectId, teamKey, assignee })}
            >
              {configured ? uiText('儲存') : uiText('啟用')}
            </Button>
          </footer>
        )}
      </SettingsSection>
    </>
  )
}

function Settings({ active }) {
  useUiLocale()
  const [data, warning, refresh] = useReading(active, () => call('list', {}), [])
  const { busy, error, report, run } = useWriting(refresh)
  const nav = useConnectionNav(data ? data.connections.map((c) => c.id) : [])
  if (data === undefined) return warning ? <p role="alert">{warning}</p> : <LoadingSkeleton label="Linear" />
  const notice = (warning || error) && <p role="alert">{warning || error}</p>
  const current = data.connections.find((c) => c.id === nav.selected)
  if (current)
    return (
      <Connection
        key={current.id}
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
          {uiText("新增連線")}
        </CredentialButton>
      }
    >
      {notice}
      <Review call={call} />
    </ConnectionList>
  )
}

function Link({ taskId, teamKey, run, busy, close }) {
  useUiLocale()
  const [ticket, setTicket] = useState('')
  const [found, setFound] = useState(null)
  return (
    <div data-part="link">
      <div data-part="row">
        <Input aria-label={uiText("工單編號")} placeholder={teamKey + '-12'} value={ticket} onChange={(e) => setTicket(e.target.value)} />
        <Button variant="primary" disabled={busy || !ticket.trim()} onClick={() => run('decide', { taskId, action: 'link', ticket }, close)}>
          {uiText("連結")}
        </Button>
        <Button disabled={busy} onClick={() => run('search', { taskId }, (r) => setFound(r.issues))}>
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
  // A task outside the connected projects shows nothing.
  if (!data) return null
  const pending = busy || data.busy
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
        <Button disabled={pending} onClick={() => run('decide', { taskId, action: 'undo' })}>
          {uiText("復原")}
        </Button>
      </div>
    )
  if (!data.open) return null
  return (
    <div data-part="linear-task">
      {(error || data.error) && <p role="alert">{error || data.error}</p>}
      <div data-part="row">
        {data.retry ? (
          <Button variant="primary" disabled={pending} onClick={() => run('decide', { taskId, action: data.retry })}>
            {uiText("重試")}
          </Button>
        ) : (
          <Button variant="primary" disabled={pending} onClick={() => run('decide', { taskId, action: 'create' })}>
            {data.state === 'creating' || data.busy ? uiText('建立中…') : uiText('建立 Linear 工單')}
          </Button>
        )}
        {!linking && (
          <Button disabled={pending} onClick={() => setLinking(true)}>
            {uiText("連結既有工單")}
          </Button>
        )}
        <Button disabled={pending} onClick={() => run('decide', { taskId, action: 'skip' })}>
          {uiText("略過")}
        </Button>
      </div>
      {linking && <Link taskId={taskId} teamKey={data.teamKey} run={run} busy={pending} close={() => setLinking(false)} />}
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
