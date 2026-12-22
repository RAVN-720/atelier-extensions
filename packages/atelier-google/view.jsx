import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, Input } from '../../view-ui/Controls'
import { ConnectionDetail, ConnectionList, RemoveConnection, useConnectionNav } from '../../view-ui/Connections'
import { ConnectAccountButton } from '../../view-ui/ConnectAccountButton'
import { CredentialButton, credentialLabel } from '../../view-ui/CredentialButton'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import './view.css'

const call = (op, input = {}) => globalThis.atelierView.call('atelier-google.' + op, input)
const pickTitle = '選擇 Google OAuth 用戶端'
const connectTitle = '連接 Google 帳號'
const states = { ready: '已連線', reauth: '需要重新連接', project: '選擇專案' }
const open = (url) => globalThis.atelierView.openExternal(url)

/** The consent page is open in the browser; the person pastes back the address it could not load. */
function Authorization({ id, pending, disabled, run }) {
  const [address, setAddress] = useState('')
  return (
    <div data-part="authorize">
      <span>
        授權後瀏覽器會顯示無法連線，把網址列的網址貼到這裡。
        <a href={pending.url} onClick={(e) => (e.preventDefault(), open(pending.url))}>
          再次開啟授權頁
        </a>
      </span>
      <Input
        aria-label="授權後的網址"
        placeholder="http://127.0.0.1:8765/?state=…&code=…"
        value={address}
        disabled={disabled}
        onChange={(e) => setAddress(e.target.value)}
      />
      <footer>
        <Button variant="primary" disabled={disabled || !address.trim()} onClick={() => run('finish', { id, address })}>
          完成連線
        </Button>
        <Button disabled={disabled} onClick={() => run('cancel', { id })}>
          取消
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
    error: data.error || (!data.credential && data.kind !== 'account' ? 'OAuth 用戶端已刪除' : ''),
  }
}

function Connection({ data, projects, disabled, run, begin, link, onError, back, notice }) {
  const { id, email, state, error, kind } = data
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
          note={
            kind === 'account'
              ? '刪除這個連線，無法復原。沒有其他擴充使用這個帳號時，Atelier 會撤銷 Google 授權。'
              : '撤銷 Google 授權並刪除這個連線，無法復原。保管庫項目會保留。'
          }
        />
      }
    >
      <Fields key={data.projectId} data={data} projects={projects} disabled={disabled} run={run} begin={begin} link={link} onError={onError} />
    </ConnectionDetail>
  )
}

function Fields({ data, projects, disabled, run, begin, link, onError }) {
  const { id, email, state, credential, capabilities, pending, kind } = data
  const [projectId, setProject] = useState(data.projectId || '')
  const changed = projectId !== (data.projectId || '')
  const account = kind === 'account'
  return (
    <section>
      <span>權限 {capabilities.length ? capabilities.join('、') : '只有帳號身分'}</span>
      <label>
        專案
        <select value={projectId} disabled={disabled} onChange={(e) => setProject(e.target.value)}>
          <option value="" disabled>
            選擇專案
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
            儲存
          </Button>
        )}
        {!pending && (
          <ConnectAccountButton
            provider="google"
            account={email}
            title={connectTitle}
            variant={state === 'reauth' && !changed ? 'primary' : undefined}
            disabled={disabled}
            onConnect={(grant) => link({ id, credential: grant.id })}
            onError={onError}
          >
            重新連接
          </ConnectAccountButton>
        )}
      </footer>
      {!account && !pending && (
        <details data-part="advanced">
          <summary>進階 · 自己的 OAuth 用戶端</summary>
          <div data-part="credential">
            <span>
              OAuth 用戶端
              <strong>{credentialLabel(credential) || '已刪除'}</strong>
            </span>
            <CredentialButton
              title={pickTitle}
              disabled={disabled}
              onPick={(item) => begin({ id, credential: item.id })}
              onError={onError}
            >
              更換
            </CredentialButton>
          </div>
          <footer>
            <Button disabled={disabled} onClick={() => begin({ id })}>
              用這個用戶端重新授權
            </Button>
          </footer>
        </details>
      )}
    </section>
  )
}

function App() {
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
      if (id === latest.current && ++failures.current >= 2) setError('無法讀取設定。')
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
      setError(e.message || '請檢查連線。')
    } finally {
      setPending(false)
    }
  }
  async function begin(input) {
    const result = await run('begin', input)
    if (result?.url) open(result.url)
  }
  async function link(input) {
    const result = await run('link', input)
    if (result?.id) nav.open(result.id)
  }
  if (!data) return error ? <p role="alert">{error}</p> : <LoadingSkeleton label="Google" />
  const notice = error && <p role="alert">{error}</p>
  if (nav.selected === adding && data.pending)
    return (
      <ConnectionDetail
        title="Google"
        name="新增連線"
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
        link={link}
        onError={setError}
        back={nav.back}
        notice={notice}
      />
    )
  const rows = data.connections.map((c) => rowOf(c, data.projects))
  if (data.pending) rows.push({ id: adding, name: '新增連線', state: credentialLabel(data.pending.credential) })
  return (
    <ConnectionList
      title="Google"
      rows={rows}
      onOpen={nav.open}
      focus={nav.returnTo}
      add={
        <>
          <ConnectAccountButton
            provider="google"
            title={connectTitle}
            variant="primary"
            disabled={pending}
            onConnect={(grant) => link({ credential: grant.id })}
            onError={setError}
          >
            連接 Google 帳號
          </ConnectAccountButton>
          {!data.pending && (
            <details data-part="advanced">
              <summary>進階 · 自己的 OAuth 用戶端</summary>
              <CredentialButton
                title={pickTitle}
                disabled={pending}
                onPick={(item) => (nav.expectNew(), begin({ credential: item.id }))}
                onError={setError}
              >
                用 OAuth 用戶端新增連線
              </CredentialButton>
            </details>
          )}
        </>
      }
    >
      {notice}
    </ConnectionList>
  )
}
createRoot(document.getElementById('root')).render(<App />)
