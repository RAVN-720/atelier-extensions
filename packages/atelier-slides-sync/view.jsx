import { getLocale, msg, t as uiText, useLocale as useUiLocale } from './messages'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, Checkbox } from '../../view-ui/Controls'
import { ConnectionDetail, ConnectionList, RemoveConnection, useConnectionNav } from '../../view-ui/Connections'
import { ConnectAccountButton } from '../../view-ui/ConnectAccountButton'
import { CredentialButton, credentialLabel } from '../../view-ui/CredentialButton'
import { SettingsSection } from '../../view-ui/Settings'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import { Create } from '../../google-service/Create'
import { Review } from '../../service/Review'
import './view.css'

const call = (op, input = {}) => globalThis.atelierView.call('atelier-slides-sync.' + op, input)
const pickTitle = '選擇 Google 授權 JSON'
const connectTitle = '連接 Google 帳號'
const stateOf = (data) => (data.reauth ? uiText('需要重新連接') : data.enabled ? uiText('同步中') : data.canCreate ? uiText('已連線') : uiText('已暫停'))

const projectName = (projects, id) => projects.find((p) => p.id === id)?.name || ''

function rowOf(data, projects) {
  const { status } = data
  return {
    id: data.id,
    name: data.email,
    state: stateOf(data),
    attention: data.reauth,
    project: projectName(projects, data.projectId),
    synced: status?.at,
    error:
      status?.error ||
      (!data.saved && !data.credential && data.kind !== 'account' ? uiText('保管庫項目已刪除') : '') ||
      (status?.failures > 0 ? status.failures + uiText(' 份簡報讀取失敗，會自動重試。') : ''),
  }
}

function Connection({ data, projects, disabled, run, onError, back, notice }) {
  useUiLocale()
  const { id, email, enabled, saved, status, kind } = data
  return (
    <ConnectionDetail
      title={uiText("Google 簡報")}
      name={email}
      state={stateOf(data)}
      attention={data.reauth}
      onBack={back}
      alerts={
        <>
          {notice}
          {status?.error && <p role="alert">{status.error}</p>}
          {status?.discoveryError && <p role="alert">{uiText("簡報清單讀取失敗，這輪只同步專案監看的簡報，會自動重試。")}</p>}
          {status?.failures > 0 && <p role="alert">{status.failures} {uiText("份簡報讀取失敗，會自動重試。")}</p>}
          {!saved && !data.credential && kind !== 'account' && <p role="alert">{uiText("保管庫項目已刪除")}</p>}
          {data.reauth && !status?.error && <p role="alert">{uiText("請重新連接這個 Google 帳號。")}</p>}
        </>
      }
      remove={
        <RemoveConnection
          disabled={disabled}
          onRemove={() => run('disconnect', { id })}
          note={
            kind === 'account'
              ? uiText('停止同步並清除讀取紀錄，無法復原。已開的任務會保留；沒有其他擴充使用這個帳號時，Atelier 會撤銷 Google 授權。')
              : saved
                ? uiText('停止同步並清除讀取紀錄和先前輸入的授權，無法復原。已開的任務會保留。')
                : uiText('停止同步並清除讀取紀錄，無法復原。保管庫項目和已開的任務會保留。')
          }
        />
      }
    >
      <Review call={call} />
      {data.canCreate && (
        <SettingsSection title={uiText('簡報')}>
          <Create disabled={disabled} submit={input => run('create', { id, ...input })} />
        </SettingsSection>
      )}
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
  const { id, email, enabled, saved, credential, status, busy, kind, reauth, canCreate } = data
  const [projectId, setProject] = useState(data.projectId || '')
  const [owned, setOwned] = useState(data.owned)
  const [personal, setPersonal] = useState(data.personal)
  const changed = projectId !== (data.projectId || '') || owned !== data.owned || personal !== data.personal
  const reconnect = (
    <ConnectAccountButton
      provider="google"
      account={email}
      title={uiText(connectTitle)}
      variant={reauth ? 'primary' : undefined}
      disabled={disabled}
      onConnect={(grant) => run('connect', { id, credential: grant.id })}
      onError={onError}
    >
      {uiText("重新連接")}
    </ConnectAccountButton>
  )
  return <>
    <SettingsSection title={uiText('留言同步')}>
      {status?.at ? (
        <small>
          {msg`上次同步 ${new Date(status.at).toLocaleString(getLocale())} · 檢查 ${status.scanned} 份簡報，收到 ${status.delivered} 則留言`}
        </small>
      ) : null}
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
      <fieldset data-part="comment-sources">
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
      </footer>
      {!enabled && <small>{uiText("只同步啟用後的留言。")}</small>}
    </SettingsSection>
    <SettingsSection title={uiText('帳號設定')} action={reconnect}>
      {!canCreate && !reauth && <p>{uiText('重新連接 Google 帳號以新增與編輯簡報。')}</p>}
      {kind !== 'account' && (
        <details data-part="advanced">
          <summary>{uiText("進階 · Google 授權 JSON")}</summary>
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
        </details>
      )}
    </SettingsSection>
  </>
}

function App() {
  useUiLocale()
  const [data, setData] = useState(null), [error, setError] = useState(''), [pending, setPending] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const latest = useRef(0), failures = useRef(0)
  const nav = useConnectionNav(data ? data.connections.map((c) => c.id) : [])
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
      setError(uiText(e.message || '請檢查連線。'))
    } finally {
      setPending(false)
    }
  }
  async function connect(input) {
    const result = await run('connect', input)
    if (result?.id) nav.open(result.id)
  }
  const notice = <>
    {unavailable && <p role="alert">{uiText('無法讀取設定。')}</p>}
    {error && <p role="alert">{error}</p>}
  </>
  if (!data) return unavailable ? notice : <LoadingSkeleton label={uiText("Google 簡報")} />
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
      title={uiText("Google 簡報")}
      rows={data.connections.map((c) => rowOf(c, data.projects))}
      onOpen={nav.open}
      focus={nav.returnTo}
      add={
        <ConnectAccountButton
          provider="google"
          title={uiText(connectTitle)}
          variant="primary"
          disabled={pending}
          onConnect={(grant) => connect({ credential: grant.id })}
          onError={setError}
        >
          {pending ? uiText('連線中…') : uiText('連接 Google 帳號')}
        </ConnectAccountButton>
      }
      advanced={
        <details data-part="advanced">
          <summary>{uiText("進階 · Google 授權 JSON")}</summary>
          <CredentialButton title={uiText(pickTitle)} disabled={pending} onPick={(item) => connect({ credential: item.id })} onError={setError}>
            {uiText("用授權 JSON 新增連線")}
          </CredentialButton>
        </details>
      }
    >
      {notice}
      <Review call={call} />
    </ConnectionList>
  )
}
createRoot(document.getElementById('root')).render(<App />)
