import { getLocale, t as uiText, useLocale as useUiLocale } from './messages'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, Checkbox, Input } from '../../view-ui/Controls'
import { ConnectionDetail, ConnectionList, RemoveConnection, useConnectionNav } from '../../view-ui/Connections'
import { ConnectAccountButton } from '../../view-ui/ConnectAccountButton'
import { CredentialButton, credentialLabel } from '../../view-ui/CredentialButton'
import { SettingsSection } from '../../view-ui/Settings'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import './view.css'

const call = (op, input = {}) => globalThis.atelierView.call('atelier-google.' + op, input)
const pickTitle = '選擇 Google OAuth 用戶端'
const connectTitle = '連接 Google 帳號'
const states = { get ready() { return uiText('已連線') }, get reauth() { return uiText('需要重新連接') }, get project() { return uiText('選擇專案') } }
const open = (url) => globalThis.atelierView.openExternal(url)

/** Only the custom client needs the redirect address pasted back into Atelier. */
function Authorization({ id, pending, disabled, run }) {
  useUiLocale()
  const [address, setAddress] = useState('')
  return (
    <div data-part="authorize">
      <div>
        <Button disabled={disabled} onClick={() => open(pending.url)}>{uiText("開啟 Google 授權頁")}</Button>
      </div>
      <span>{uiText("同意後，瀏覽器可能顯示無法連線。請在 15 分鐘內複製網址列的完整網址，貼到下方。")}</span>
      <Input
        autoComplete="off"
        spellCheck={false}
        autoCapitalize="none"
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

const projectIdsOf = data => data.projectIds ?? (data.projectId ? [data.projectId] : [])
const projectName = (projects, id) => projects.find((p) => p.id === id)?.name || ''
const adding = 'pending'

function rowOf(data, projects) {
  return {
    id: data.id,
    name: data.email,
    state: states[data.state],
    attention: data.state !== 'ready',
    project: projectIdsOf(data).map(id => projectName(projects, id)).filter(Boolean).join(getLocale() === 'en' ? ', ' : '、'),
    error: data.error || (!data.credential && data.kind !== 'account' ? uiText('OAuth 用戶端已刪除') : ''),
  }
}

function Connection({ data, projects, disabled, run, begin, link, onError, back, notice }) {
  useUiLocale()
  const { id, email, state, error, kind } = data
  return (
    <ConnectionDetail
      title={uiText("Google 帳號")}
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
              ? uiText('刪除這個連線，無法復原。沒有其他擴充使用這個帳號時，Atelier 會撤銷 Google 授權。')
              : uiText('撤銷 Google 授權並刪除這個連線，無法復原。保管庫項目會保留。')
          }
        />
      }
    >
      <Fields key={JSON.stringify(projectIdsOf(data))} data={data} projects={projects} disabled={disabled} run={run} begin={begin} link={link} onError={onError} />
    </ConnectionDetail>
  )
}

function Fields({ data, projects, disabled, run, begin, link, onError }) {
  useUiLocale()
  const { id, email, state, credential, capabilities, pending, kind } = data
  const saved = projectIdsOf(data)
  const [projectIds, setProjects] = useState(saved)
  const changed = projectIds.length !== saved.length || saved.some(id => !projectIds.includes(id))
  const account = kind === 'account'
  const reconnect = !pending && (
    <ConnectAccountButton
      provider="google"
      account={email}
      title={uiText(connectTitle)}
      variant={state === 'reauth' && !changed ? 'primary' : undefined}
      disabled={disabled}
      onConnect={(grant) => link({ id, credential: grant.id })}
      onError={onError}
    >
      {uiText("重新連接")}
    </ConnectAccountButton>
  )
  return (
    <>
      <SettingsSection title={uiText('帳號設定')} action={reconnect}>
        {pending && <Authorization id={id} pending={pending} disabled={disabled} run={run} />}
        <div data-part="google-permissions">
          <span>{uiText("權限")}</span>
          <strong>{capabilities.length ? capabilities.map(uiText).join(getLocale() === 'en' ? ', ' : '、') : uiText('只有帳號身分')}</strong>
        </div>
        {!account && !pending && (
          <details data-part="advanced">
            <summary>{uiText("進階 · 自己的 OAuth 用戶端")}</summary>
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
            <footer>
              <Button disabled={disabled} onClick={() => begin({ id })}>
                {uiText("用這個用戶端重新授權")}
              </Button>
            </footer>
          </details>
        )}
      </SettingsSection>
      <SettingsSection title={uiText('可寄送日曆邀請的專案')}>
        {!projects.length && <p>{uiText('尚無可選擇的專案。')}</p>}
        {projects.map(p => (
          <label key={p.id}>
            <Checkbox value={p.id} checked={projectIds.includes(p.id)} disabled={disabled}
              onChange={e => setProjects(e.target.checked ? [...projectIds, p.id] : projectIds.filter(k => k !== p.id))} />
            {p.name}
          </label>
        ))}
        {changed && <footer>
          <Button variant="primary" disabled={disabled} onClick={() => run('configure', { id, projectIds: projectIds.filter(key => projects.some(p => p.id === key)) })}>{uiText('儲存')}</Button>
          <Button disabled={disabled} onClick={() => setProjects(saved)}>{uiText('取消')}</Button>
        </footer>}
      </SettingsSection>
    </>
  )
}

function App() {
  useUiLocale()
  const [data, setData] = useState(null), [error, setError] = useState(''), [pending, setPending] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const latest = useRef(0), failures = useRef(0)
  const nav = useConnectionNav(data ? [...data.connections.map((c) => c.id), ...(data.pending ? [adding] : [])] : [])
  async function load() {
    const id = ++latest.current
    try {
      const next = await call('list')
      if (id !== latest.current) return
      failures.current = 0
      setUnavailable(false)
      setData((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next))
    } catch {
      if (id === latest.current && ++failures.current >= 2) setUnavailable(true)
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
  async function link(input) {
    const result = await run('link', input)
    if (result?.id) nav.open(result.id)
  }
  const notice = <>
    {unavailable && <p role="alert">{uiText('無法讀取設定。')}</p>}
    {error && <p role="alert">{error}</p>}
  </>
  if (!data) return unavailable ? notice : <LoadingSkeleton label={uiText("Google 帳號")} />
  if (nav.selected === adding && data.pending)
    return (
      <ConnectionDetail
        title={uiText("Google 帳號")}
        name={uiText('等待 Google 授權')}
        state={credentialLabel(data.pending.credential)}
        onBack={nav.back}
        alerts={notice}
      >
        <SettingsSection title={uiText('Google 授權')}>
          <Authorization pending={data.pending} disabled={pending} run={run} />
        </SettingsSection>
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
  if (data.pending) rows.push({ id: adding, name: uiText('等待 Google 授權'), state: credentialLabel(data.pending.credential) })
  return (
    <ConnectionList
      title={uiText("Google 帳號")}
      rows={rows}
      onOpen={nav.open}
      focus={nav.returnTo}
      add={
        <ConnectAccountButton
          provider="google"
          title={uiText(connectTitle)}
          variant="primary"
          disabled={pending}
          onConnect={(grant) => link({ credential: grant.id })}
          onError={setError}
        >
          {uiText("連接 Google 帳號")}
        </ConnectAccountButton>
      }
      advanced={
        !data.pending && (
          <details data-part="advanced">
            <summary>{uiText("進階 · 自己的 OAuth 用戶端")}</summary>
            <CredentialButton
              title={uiText(pickTitle)}
              disabled={pending}
              onPick={(item) => (nav.expectNew(), begin({ credential: item.id }))}
              onError={setError}
            >
              {uiText("用 OAuth 用戶端新增連線")}
            </CredentialButton>
          </details>
        )
      }
    >
      {notice}
    </ConnectionList>
  )
}
createRoot(document.getElementById('root')).render(<App />)
