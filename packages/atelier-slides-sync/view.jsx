import { CommentRules, ruleCount } from '../../view-ui/CommentRules'
import { t as uiText, useLocale as useUiLocale } from './messages'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ConnectionDetail, ConnectionList, RemoveConnection, useConnectionNav } from '../../view-ui/Connections'
import { ConnectAccountButton } from '../../view-ui/ConnectAccountButton'
import { CredentialButton, credentialLabel } from '../../view-ui/CredentialButton'
import { SettingsSection } from '../../view-ui/Settings'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import { Create } from '../../google-service/Create'
import { Review } from '../../service/Review'

const call = (op, input = {}) => globalThis.atelierView.call('atelier-slides-sync.' + op, input)
const pickTitle = '選擇 Google 授權 JSON'
const connectTitle = '連接 Google 帳號'
const stateOf = (data) => (data.reauth ? uiText('需要重新連接') : data.enabled ? uiText('同步中') : data.canCreate ? uiText('已連線') : uiText('已暫停'))

function rowOf(data) {
  const { status } = data
  return {
    id: data.id,
    name: data.email,
    state: stateOf(data),
    attention: data.reauth,
    project: data.rules?.length ? ruleCount(data) : '',
    synced: status?.at,
    error:
      (status?.error && uiText(status.error)) ||
      (!data.saved && !data.credential && data.kind !== 'account' ? uiText('保管庫項目已刪除') : '') ||
      (status?.failures > 0 ? status.failures + uiText(' 份簡報讀取失敗，會自動重試。') : ''),
  }
}

function Connection({ data, projects, disabled, run, onError, back, notice }) {
  useUiLocale()
  const { id, email, saved, credential, kind, reauth, canCreate } = data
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
          {!saved && !data.credential && kind !== 'account' && <p role="alert">{uiText("保管庫項目已刪除")}</p>}
          {data.reauth && <p role="alert">{uiText("請重新連接這個 Google 帳號。")}</p>}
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
      <CommentRules data={data} projects={projects} disabled={disabled} run={run} uiText={uiText} />
      {data.canCreate && (
        <SettingsSection title={uiText('簡報')}>
          <Create disabled={disabled} submit={input => run('create', { id, ...input })} />
        </SettingsSection>
      )}
    </ConnectionDetail>
  )
}

function App() {
  useUiLocale()
  const [data, setData] = useState(null), [error, setError] = useState(''), [pending, setPending] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const latest = useRef(0), failures = useRef(0), writing = useRef(false)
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
    if (writing.current) return
    writing.current = true
    const timer = setTimeout(() => setPending(true), 1000)
    setError('')
    try {
      const result = await call(op, input)
      await load()
      return result
    } catch (e) {
      setError(uiText(e.message || '請檢查連線。'))
    } finally {
      clearTimeout(timer)
      writing.current = false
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
      rows={data.connections.map(rowOf)}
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
