import { t as uiText, useLocale as useUiLocale } from './messages'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, Input } from '../../view-ui/Controls'
import { ConnectionDetail, ConnectionList, RemoveConnection, useConnectionNav } from '../../view-ui/Connections'
import { CredentialButton, credentialLabel } from '../../view-ui/CredentialButton'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import './view.css'

const call = (op, input = {}) => globalThis.atelierView.call('atelier-google.' + op, input)
const pickTitle = '選擇 Google OAuth 用戶端'
const states = { get ready() { return uiText('已連線') }, get reauth() { return uiText('需要重新授權') }, get project() { return uiText('選擇專案') } }
const open = (url) => globalThis.atelierView.openExternal(url)

/** The consent page is open in the browser; the person pastes back the address it could not load. */
function Authorization({ id, pending, disabled, run }) {
  useUiLocale()
  const [address, setAddress] = useState('')
  return (
    <div data-part="authorize">
      <span>
        {uiText("授權後瀏覽器會顯示無法連線，把網址列的網址貼到這裡。")}
        <a href={pending.url} onClick={(e) => (e.preventDefault(), open(pending.url))}>
          {uiText("再次開啟授權頁")}
        </a>
      </span>
      <Input
        aria-label={uiText("授權後的網址")}
        placeholder="http://127.0.0.1:8765/?state=…&code=…"
        value={address}
        disabled={disabled}
        onChange={(e) => setAddress(e.target.value)}
      />
      <footer>
        <Button variant="primary" disabled={disabled || !address.trim()} onClick={() => run('finish', { id, address })}>
          {uiText("完成連線")}
        </Button>
        <Button disabled={disabled} onClick={() => run('cancel', { id })}>
          {uiText("取消")}
        </Button>
      </footer>
    </div>
  )
}

const projectName = (projects, id) => projects.find((p) => p.id === id)?.name || ''
const adding = 'pending'

function rowOf(data, projects) {
  return {
    id: data.id,
    name: data.email,
    state: states[data.state],
    attention: data.state !== 'ready',
    project: projectName(projects, data.projectId),
    error: data.error || (!data.credential ? uiText('OAuth 用戶端已刪除') : ''),
  }
}

function Connection({ data, projects, disabled, run, begin, onError, back, notice }) {
  useUiLocale()
  const { id, email, state, error } = data
  return (
    <ConnectionDetail
      title="Google"
      name={email}
      state={states[state]}
      attention={state !== 'ready'}
      onBack={back}
      alerts={
        <>
          {notice}
          {error && <p role="alert">{error}</p>}
        </>
      }
      remove={
        <RemoveConnection
          disabled={disabled}
          onRemove={() => run('disconnect', { id })}
          note={uiText("撤銷 Google 授權並刪除這個連線，無法復原。保管庫項目會保留。")}
        />
      }
    >
      <Fields key={data.projectId} data={data} projects={projects} disabled={disabled} run={run} begin={begin} onError={onError} />
    </ConnectionDetail>
  )
}

function Fields({ data, projects, disabled, run, begin, onError }) {
  useUiLocale()
  const { id, state, credential, capabilities, pending } = data
  const [projectId, setProject] = useState(data.projectId || '')
  const changed = projectId !== (data.projectId || '')
  return (
    <section>
      <span>{uiText("權限")} {capabilities.length ? capabilities.join('、') : uiText('只有帳號身分')}</span>
      <div data-part="credential">
        <span>
          {uiText("OAuth 用戶端")}
          <strong>{credentialLabel(credential) || uiText('已刪除')}</strong>
        </span>
        <CredentialButton
          title={uiText(pickTitle)}
          disabled={disabled}
          onPick={(item) => begin({ id, credential: item.id })}
          onError={onError}
        >
          {uiText("更換")}
        </CredentialButton>
      </div>
      <label>
        {uiText("專案")}
        <select value={projectId} disabled={disabled} onChange={(e) => setProject(e.target.value)}>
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
      {pending && <Authorization id={id} pending={pending} disabled={disabled} run={run} />}
      <footer>
        {changed && (
          <Button variant="primary" disabled={disabled || !projectId} onClick={() => run('configure', { id, projectId })}>
            {uiText("儲存")}
          </Button>
        )}
        {!pending && (
          <Button variant={state === 'reauth' ? 'primary' : undefined} disabled={disabled} onClick={() => begin({ id })}>
            {uiText("重新授權")}
          </Button>
        )}
      </footer>
    </section>
  )
}

function App() {
  useUiLocale()
  const [data, setData] = useState(null), [error, setError] = useState(''), [pending, setPending] = useState(false)
  const latest = useRef(0), failures = useRef(0)
  const nav = useConnectionNav(data ? [...data.connections.map((c) => c.id), ...(data.pending ? [adding] : [])] : [])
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
      const result = await call(op, input)
      await load()
      return result
    } catch (e) {
      setError(e.message || uiText('請檢查連線。'))
    } finally {
      setPending(false)
    }
  }
  async function begin(input) {
    const result = await run('begin', input)
    if (result?.url) open(result.url)
  }
  if (!data) return error ? <p role="alert">{error}</p> : <LoadingSkeleton label="Google" />
  const notice = error && <p role="alert">{error}</p>
  if (nav.selected === adding && data.pending)
    return (
      <ConnectionDetail
        title="Google"
        name={uiText("新增連線")}
        state={credentialLabel(data.pending.credential)}
        onBack={nav.back}
        alerts={notice}
      >
        <section>
          <Authorization pending={data.pending} disabled={pending} run={run} />
        </section>
      </ConnectionDetail>
    )
  const current = data.connections.find((c) => c.id === nav.selected)
  if (current)
    return (
      <Connection
        key={current.id}
        data={current}
        projects={data.projects}
        disabled={pending}
        run={run}
        begin={begin}
        onError={setError}
        back={nav.back}
        notice={notice}
      />
    )
  const rows = data.connections.map((c) => rowOf(c, data.projects))
  if (data.pending) rows.push({ id: adding, name: uiText('新增連線'), state: credentialLabel(data.pending.credential) })
  return (
    <ConnectionList
      title="Google"
      rows={rows}
      onOpen={nav.open}
      focus={nav.returnTo}
      add={
        !data.pending && (
          <CredentialButton
            title={uiText(pickTitle)}
            variant={data.connections.length ? undefined : 'primary'}
            disabled={pending}
            onPick={(item) => (nav.expectNew(), begin({ credential: item.id }))}
            onError={setError}
          >
            {uiText("新增連線")}
          </CredentialButton>
        )
      }
    >
      {notice}
    </ConnectionList>
  )
}
createRoot(document.getElementById('root')).render(<App />)
