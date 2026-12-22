import { getLocale, t as uiText, useLocale as useUiLocale } from './messages'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, Checkbox } from '../../view-ui/Controls'
import { ConnectionDetail, ConnectionList, RemoveConnection, useConnectionNav } from '../../view-ui/Connections'
import { CredentialButton, credentialLabel } from '../../view-ui/CredentialButton'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import './view.css'

const call = (op, input = {}) => globalThis.atelierView.call('atelier-slides-sync.' + op, input)
const pickTitle = '選擇 Google 授權 JSON'

const projectName = (projects, id) => projects.find((p) => p.id === id)?.name || ''

function rowOf(data, projects) {
  const { status } = data
  return {
    id: data.id,
    name: data.email,
    state: data.enabled ? uiText('同步中') : uiText('已暫停'),
    project: projectName(projects, data.projectId),
    synced: status?.at,
    error:
      status?.error ||
      (!data.saved && !data.credential ? uiText('保管庫項目已刪除') : '') ||
      (status?.failures > 0 ? status.failures + uiText(' 份簡報讀取失敗，會自動重試。') : ''),
  }
}

function Connection({ data, projects, disabled, run, onError, back, notice }) {
  useUiLocale()
  const { id, email, enabled, saved, status } = data
  return (
    <ConnectionDetail
      title={uiText("Google 簡報留言")}
      name={email}
      state={enabled ? uiText('同步中') : uiText('已暫停')}
      onBack={back}
      alerts={
        <>
          {notice}
          {status?.error && <p role="alert">{status.error}</p>}
          {status?.discoveryError && <p role="alert">{uiText("簡報清單讀取失敗，這輪只同步專案監看的簡報，會自動重試。")}</p>}
          {status?.failures > 0 && <p role="alert">{status.failures} {uiText("份簡報讀取失敗，會自動重試。")}</p>}
          {!saved && !data.credential && <p role="alert">{uiText("保管庫項目已刪除")}</p>}
        </>
      }
      remove={
        <RemoveConnection
          disabled={disabled}
          onRemove={() => run('disconnect', { id })}
          note={
            saved
              ? uiText('停止同步並清除讀取紀錄和先前輸入的授權，無法復原。已開的任務會保留。')
              : uiText('停止同步並清除讀取紀錄，無法復原。保管庫項目和已開的任務會保留。')
          }
        />
      }
    >
      <Fields
        key={[data.projectId, data.owned, data.personal, enabled].join(':')}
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
  const { id, enabled, saved, credential, status, busy } = data
  const [projectId, setProject] = useState(data.projectId || '')
  const [owned, setOwned] = useState(data.owned)
  const [personal, setPersonal] = useState(data.personal)
  const changed = projectId !== (data.projectId || '') || owned !== data.owned || personal !== data.personal
  return (
    <section>
      {status?.at && (
        <span>
          {new Date(status.at).toLocaleString(getLocale())} · {status.scanned} {uiText("份簡報 · 接收")} {status.delivered} {uiText("則")}
        </span>
      )}
      <div data-part="credential">
        <span>
          {uiText("保管庫項目")}
          <strong>{saved ? uiText('先前輸入的授權') : credentialLabel(credential) || uiText('已刪除')}</strong>
        </span>
        <CredentialButton
          title={uiText(pickTitle)}
          disabled={disabled}
          onPick={(item) => run('connect', { id, credential: item.id })}
          onError={onError}
        >
          {saved ? uiText('改用保管庫項目') : uiText('更換')}
        </CredentialButton>
      </div>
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
      <fieldset>
        <legend>{uiText("除了專案監看的簡報，也同步")}</legend>
        <label>
          <Checkbox name="owned" checked={owned} onChange={(e) => setOwned(e.target.checked)} />
          {uiText("我擁有的簡報")}
        </label>
        <label>
          <Checkbox name="personal" checked={personal} onChange={(e) => setPersonal(e.target.checked)} />
          {uiText("提及我、指派給我或我參與的討論")}
        </label>
      </fieldset>
      <footer>
        {(!enabled || changed) && (
          <Button
            variant="primary"
            disabled={disabled || !projectId}
            onClick={() => run('configure', { id, projectId, owned, personal, enabled: true })}
          >
            {enabled ? uiText('儲存') : uiText('啟用同步')}
          </Button>
        )}
        {enabled && (
          <>
            <Button disabled={disabled || busy} onClick={() => run('sync', { id })}>
              {busy ? uiText('同步中…') : uiText('立即同步')}
            </Button>
            <Button disabled={disabled} onClick={() => run('configure', { id, enabled: false })}>
              {uiText("暫停同步")}
            </Button>
          </>
        )}
        {!enabled && <span>{uiText("只同步啟用後的留言。")}</span>}
      </footer>
    </section>
  )
}

function App() {
  useUiLocale()
  const [data, setData] = useState(null), [error, setError] = useState(''), [pending, setPending] = useState(false)
  const latest = useRef(0), failures = useRef(0)
  const nav = useConnectionNav(data ? data.connections.map((c) => c.id) : [])
  async function load() {
    const id = ++latest.current
    try {
      const next = await call('list')
      if (id !== latest.current) return
      failures.current = 0
      setData((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next))
    } catch {
      if (id === latest.current && ++failures.current >= 2) setError(uiText('無法讀取設定。'))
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
    setPending(true)
    setError('')
    try {
      await call(op, input)
      await load()
    } catch (e) {
      setError(e.message || uiText('請檢查連線。'))
    } finally {
      setPending(false)
    }
  }
  if (!data) return error ? <p role="alert">{error}</p> : <LoadingSkeleton label={uiText("Google 簡報留言")} />
  const notice = error && <p role="alert">{error}</p>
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
      title={uiText("Google 簡報留言")}
      rows={data.connections.map((c) => rowOf(c, data.projects))}
      onOpen={nav.open}
      focus={nav.returnTo}
      add={
        <CredentialButton
          title={uiText(pickTitle)}
          variant={data.connections.length ? undefined : 'primary'}
          disabled={pending}
          onPick={(item) => (nav.expectNew(), run('connect', { credential: item.id }))}
          onError={setError}
        >
          {pending ? uiText('連線中…') : uiText('新增連線')}
        </CredentialButton>
      }
    >
      {notice}
    </ConnectionList>
  )
}
createRoot(document.getElementById('root')).render(<App />)
