import { msg, t as uiText, useLocale as useUiLocale } from './messages'
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ConnectAccountButton } from '../../view-ui/ConnectAccountButton'
import { RemoveConnection } from '../../view-ui/Connections'
import { PageHeader } from '../../view-ui/Layout'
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
  const latest = useRef(0), failures = useRef(0)
  async function load() {
    const id = ++latest.current
    try {
      const next = await call('status')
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
      setError(uiText(e.message || '請檢查連線。'))
    } finally {
      setPending(false)
    }
  }
  if (!data) return error ? <p role="alert">{error}</p> : <LoadingSkeleton label={uiText(title)} />
  const { state, kind, account } = data
  const connected = state !== 'disconnected'
  const link = (grant) => run('link', { credential: grant.id })
  return (
    <main data-part="calendar-account">
      <PageHeader>
        <h1>{uiText(title)}</h1>
      </PageHeader>
      <Review call={call} />
      {error && <p role="alert">{error}</p>}
      {connected && data.error && <p role="alert">{data.error}</p>}
      {connected && (
        <section>
          <div data-part="account">
            <strong>{account || uiText('OAuth 用戶端')}</strong>
            <small data-tone={state === 'reauth' ? 'error' : undefined}>{states[state]}</small>
          </div>
          <span>{data.calendarName}</span>
          {data.canCreate ? (
            <Create event key={account} disabled={pending} submit={input => run('create', { account, ...input })} />
          ) : state === 'connected' && <p>{uiText('重新連接 Google 帳號以管理日曆和活動。')}</p>}
        </section>
      )}
      <footer>
        <ConnectAccountButton
          provider="google"
          account={kind === 'account' ? account : undefined}
          title={uiText(connectTitle)}
          variant={!connected || state === 'reauth' ? 'primary' : undefined}
          disabled={pending}
          onConnect={link}
          onError={setError}
        >
          {kind === 'account' ? uiText('重新連接') : uiText('連接 Google 帳號')}
        </ConnectAccountButton>
        {connected && (
          <RemoveConnection
            disabled={pending}
            onRemove={() => run('disconnect')}
            note={
              kind === 'account'
                ? msg`時間盒不再讀寫 Google 日曆，無法復原。沒有其他擴充使用這個帳號時，Atelier 會撤銷 Google 授權。Google 日曆裡的「${data.calendarName}」會保留。`
                : msg`時間盒不再讀寫 Google 日曆並刪除儲存的授權，無法復原。Google 日曆裡的「${data.calendarName}」會保留。`
            }
          />
        )}
      </footer>
    </main>
  )
}
createRoot(document.getElementById('root')).render(<App />)
