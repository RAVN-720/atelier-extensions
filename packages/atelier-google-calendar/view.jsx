import { msg, t as uiText, useLocale as useUiLocale } from './messages'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ConnectAccountButton } from '../../view-ui/ConnectAccountButton'
import { ConnectionList, ConnectionDetail, RemoveConnection } from '../../view-ui/Connections'
import { SettingsSection } from '../../view-ui/Settings'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import { Create } from '../../google-service/Create'
import { Review } from '../../service/Review'
import './view.css'

const call = (op, input = {}) => globalThis.atelierView.call('atelier-google-calendar.' + op, input)
const title = 'Google 日曆'
const connectTitle = '連接 Google 帳號'
const states = { get connected() { return uiText('已連線') }, get reauth() { return uiText('需要重新連接') } }

/** The one Google account Timebox reads meetings from and writes its blocks to. */
function App() {
  useUiLocale()
  const [data, setData] = useState(null), [error, setError] = useState(''), [pending, setPending] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const latest = useRef(0), failures = useRef(0)
  async function load() {
    const id = ++latest.current
    try {
      const next = await call('status')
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
  const notice = <>
    {unavailable && <p role="alert">{uiText('無法讀取設定。')}</p>}
    {error && <p role="alert">{error}</p>}
  </>
  if (!data) return unavailable ? notice : <LoadingSkeleton label={uiText(title)} />
  const { state, kind, account } = data
  const connected = state !== 'disconnected'
  const connect = (
    <ConnectAccountButton
      provider="google"
      account={kind === 'account' ? account : undefined}
      title={uiText(connectTitle)}
      variant={!connected || state === 'reauth' ? 'primary' : undefined}
      disabled={pending}
      onConnect={grant => run('link', { credential: grant.id })}
      onError={setError}
    >
      {kind === 'account' ? uiText('重新連接') : uiText('連接 Google 帳號')}
    </ConnectAccountButton>
  )
  if (!connected) return (
    <ConnectionList title={uiText(title)} rows={[]} add={connect}>
      {notice}
      <Review call={call} />
    </ConnectionList>
  )
  return (
    <ConnectionDetail
      title={uiText(title)}
      name={account || uiText('OAuth 用戶端')}
      state={states[state]}
      attention={state === 'reauth'}
      alerts={<>
        {notice}
        {data.error && <p role="alert">{data.error}</p>}
      </>}
      remove={
        <RemoveConnection
          disabled={pending}
          onRemove={() => run('disconnect')}
          note={
            kind === 'account'
              ? msg`時間盒不再讀寫 Google 日曆，無法復原。沒有其他擴充使用這個帳號時，Atelier 會撤銷 Google 授權。Google 日曆裡的「${data.calendarName}」會保留。`
              : msg`時間盒不再讀寫 Google 日曆並刪除儲存的授權，無法復原。Google 日曆裡的「${data.calendarName}」會保留。`
          }
        />
      }
    >
      <Review call={call} />
      {data.canCreate && (
        <SettingsSection title={uiText('主要日曆')}>
          <Create event key={account} disabled={pending} submit={input => run('create', { account, ...input })} />
        </SettingsSection>
      )}
      <SettingsSection title={uiText('帳號設定')} action={connect}>
        {data.calendarName && <div data-part="calendar-source">
          <span>{uiText('時間盒日曆')}</span>
          <strong>{data.calendarName}</strong>
        </div>}
        {!data.canCreate && state === 'connected' && <p>{uiText('重新連接 Google 帳號以管理日曆和活動。')}</p>}
      </SettingsSection>
    </ConnectionDetail>
  )
}
createRoot(document.getElementById('root')).render(<App />)
