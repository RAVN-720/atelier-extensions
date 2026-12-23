import { Review } from '../../service/Review'
import { msg, t as uiText, useLocale as useUiLocale } from './messages'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button } from '../../view-ui/Controls'
import { ConnectionDetail, ConnectionList, RemoveConnection, syncTime, useConnectionNav } from '../../view-ui/Connections'
import { CredentialButton, credentialLabel } from '../../view-ui/CredentialButton'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import { SettingsSection } from '../../view-ui/Settings'

const call = (op, input = {}) => globalThis.atelierView.call('atelier-notion-sync.' + op, input)
const pickTitle = '選擇 Notion 權杖'

const titleOf = (data) => [data.name, data.workspace].filter(Boolean).join(' · ') || 'Notion'
const projectName = (projects, id) => projects.find((p) => p.id === id)?.name || ''

function rowOf(data, projects) {
  const { status } = data
  return {
    id: data.id,
    name: titleOf(data),
    state: data.enabled ? uiText('同步中') : uiText('已暫停'),
    project: projectName(projects, data.projectId),
    synced: status?.at,
    error:
      status?.error ||
      (!data.credential ? uiText('保管庫項目已刪除') : '') ||
      (status?.failures > 0 ? status.failures + uiText(' 頁讀取失敗，會自動重試。') : ''),
  }
}

function Connection({ data, projects, disabled, run, onError, back, notice }) {
  useUiLocale()
  const { id, enabled, status } = data
  return (
    <ConnectionDetail
      title="Notion"
      name={titleOf(data)}
      state={enabled ? uiText('同步中') : uiText('已暫停')}
      onBack={back}
      alerts={
        <>
          {notice}
          {status?.error && <p role="alert">{status.error}</p>}
          {!data.credential && <p role="alert">{uiText("保管庫項目已刪除")}</p>}
          {status?.failures > 0 && <p role="alert">{status.failures} {uiText("頁讀取失敗，會自動重試。")}</p>}
        </>
      }
      remove={
        <RemoveConnection
          disabled={disabled}
          onRemove={() => run('disconnect', { id })}
          note={uiText("停止同步並清除讀取紀錄，無法復原。保管庫項目和已開的任務會保留。")}
        />
      }
    >
      <Fields
        key={[data.projectId, data.workflowId, enabled].join(':')}
        data={data}
        projects={projects}
        disabled={disabled}
        run={run}
        onError={onError}
      />
    </ConnectionDetail>
  )
}

function Fields({ data, projects, disabled, run, onError }) {
  useUiLocale()
  const { id, enabled, credential, status, busy } = data
  const [projectId, setProject] = useState(data.projectId || '')
  const [workflowId, setWorkflow] = useState(data.workflowId || '')
  const workflows = projects.find((p) => p.id === projectId)?.workflows || []
  const changed = projectId !== (data.projectId || '') || workflowId !== (data.workflowId || '')
  return (
    <>
      <SettingsSection title={uiText('帳號設定')}>
        <div data-part="credential">
          <span>
            {uiText("保管庫項目")}
            <strong>{credentialLabel(credential) || uiText('已刪除')}</strong>
          </span>
          <CredentialButton
            title={uiText(pickTitle)}
            disabled={disabled}
            onPick={(item) => run('connect', { id, credential: item.id })}
            onError={onError}
          >
            {uiText("更換")}
          </CredentialButton>
        </div>
      </SettingsSection>
      <SettingsSection title={uiText('同步設定')}>
        {status?.at && <small>{msg`上次同步 ${syncTime(status.at)} · ${status.pages} 頁 · 收到 ${status.delivered} 則留言`}</small>}
        <label>
          {uiText("專案")}
          <select value={projectId} onChange={(e) => (setProject(e.target.value), setWorkflow(''))}>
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
          {uiText("新任務的工作流程")}
          <select value={workflowId} onChange={(e) => setWorkflow(e.target.value)}>
            <option value="">{uiText("預設")}</option>
            {workflows.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </label>
        <footer>
          {(!enabled || changed) && (
            <Button
              variant="primary"
              disabled={disabled || !projectId}
              onClick={() => run('configure', { id, projectId, workflowId, enabled: true })}
            >
              {enabled ? uiText('儲存') : uiText('啟用同步')}
            </Button>
          )}
          {enabled && (
            <>
              <Button disabled={disabled || busy} onClick={() => run('sync', { id })}>
                {busy ? uiText('同步中…') : uiText('立即同步')}
              </Button>
              <Button
                disabled={disabled}
                onClick={() => run('configure', { id, projectId: data.projectId, workflowId: data.workflowId, enabled: false })}
              >
                {uiText("暫停同步")}
              </Button>
            </>
          )}
        </footer>
      </SettingsSection>
    </>
  )
}

function App() {
  useUiLocale()
  const [data, setData] = useState(null), [error, setError] = useState(''), [offline, setOffline] = useState(false)
  const [pending, setPending] = useState(false)
  const writing = useRef(false)
  const latest = useRef(0), failures = useRef(0)
  const nav = useConnectionNav(data ? data.connections.map((c) => c.id) : [])
  async function load() {
    const id = ++latest.current
    try {
      const next = await call('list')
      if (id !== latest.current) return
      failures.current = 0
      setOffline(false)
      setData((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next))
    } catch {
      if (id === latest.current && ++failures.current >= 2) setOffline(true)
    }
  }
  useEffect(() => {
    // Calls are refused until the host marks the view active, so the first read waits for that.
    let active = false
    const stop = globalThis.atelierView.onState((state) => {
      if (state.active && !active) load()
      active = state.active
    })
    const timer = setInterval(() => active && load(), 15000)
    return () => (stop(), clearInterval(timer))
  }, [])
  async function run(op, input) {
    if (writing.current) return
    writing.current = true
    const timer = setTimeout(() => setPending(true), 1000)
    setError('')
    try {
      await call(op, input)
      await load()
    } catch (e) {
      setError(e.message || uiText('請檢查連線。'))
    } finally {
      clearTimeout(timer)
      writing.current = false
      setPending(false)
    }
  }
  const notice = <>{offline && <p role="alert">{uiText('無法讀取設定。')}</p>}{error && <p role="alert">{error}</p>}</>
  if (!data) return offline ? notice : <LoadingSkeleton label="Notion" />
  const current = data.connections.find((c) => c.id === nav.selected)
  if (current)
    return (
      <Connection
        key={current.id}
        data={current}
        projects={data.projects}
        disabled={pending}
        run={run}
        onError={setError}
        back={nav.back}
        notice={notice}
      />
    )
  return (
    <ConnectionList
      title="Notion"
      rows={data.connections.map((c) => rowOf(c, data.projects))}
      onOpen={nav.open}
      focus={nav.returnTo}
      add={
        <CredentialButton
          title={uiText(pickTitle)}
          variant="primary"
          disabled={pending}
          onPick={(item) => (nav.expectNew(), run('connect', { credential: item.id }))}
          onError={setError}
        >
          {pending ? uiText('連線中…') : uiText('新增連線')}
        </CredentialButton>
      }
    >
      {notice}
      <Review call={call} />
    </ConnectionList>
  )
}
createRoot(document.getElementById('root')).render(<App />)
