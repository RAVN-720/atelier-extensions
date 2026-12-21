import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, Checkbox } from '../../view-ui/Controls'
import { CredentialButton, credentialLabel } from '../../view-ui/CredentialButton'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import './view.css'

const call = (op, input = {}) => globalThis.atelierView.call('atelier-slides-sync.' + op, input)
const pickTitle = '選擇 Google 授權 JSON'

function Connection({ data, projects, disabled, run, onError }) {
  const { id, email, enabled, saved, credential, status, busy } = data
  const [projectId, setProject] = useState(data.projectId || '')
  const [owned, setOwned] = useState(data.owned)
  const [personal, setPersonal] = useState(data.personal)
  const [removing, setRemoving] = useState(false)
  const changed = projectId !== (data.projectId || '') || owned !== data.owned || personal !== data.personal
  return (
    <section aria-label={email}>
      <header>
        <strong>{email}</strong>
        <span>{enabled ? '同步中' : '已暫停'}</span>
      </header>
      {status?.at && (
        <span>
          {new Date(status.at).toLocaleString()} · {status.scanned} 份簡報 · 接收 {status.delivered} 則
        </span>
      )}
      {status?.error && <p role="alert">{status.error}</p>}
      {status?.discoveryError && <p role="alert">簡報清單讀取失敗，這輪只同步專案監看的簡報，會自動重試。</p>}
      {status?.failures > 0 && <p role="alert">{status.failures} 份簡報讀取失敗，會自動重試。</p>}
      <div data-part="credential">
        <span>
          保管庫項目
          <strong>{saved ? '先前輸入的授權' : credentialLabel(credential) || '已刪除'}</strong>
        </span>
        <CredentialButton
          title={pickTitle}
          disabled={disabled}
          onPick={(item) => run('connect', { id, credential: item.id })}
          onError={onError}
        >
          {saved ? '改用保管庫項目' : '更換'}
        </CredentialButton>
      </div>
      <label>
        專案
        <select value={projectId} onChange={(e) => setProject(e.target.value)}>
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
      <fieldset>
        <legend>除了專案監看的簡報，也同步</legend>
        <label>
          <Checkbox name="owned" checked={owned} onChange={(e) => setOwned(e.target.checked)} />
          我擁有的簡報
        </label>
        <label>
          <Checkbox name="personal" checked={personal} onChange={(e) => setPersonal(e.target.checked)} />
          提及我、指派給我或我參與的討論
        </label>
      </fieldset>
      <footer>
        {(!enabled || changed) && (
          <Button
            variant="primary"
            disabled={disabled || !projectId}
            onClick={() => run('configure', { id, projectId, owned, personal, enabled: true })}
          >
            {enabled ? '儲存' : '啟用同步'}
          </Button>
        )}
        {enabled && (
          <>
            <Button disabled={disabled || busy} onClick={() => run('sync', { id })}>
              {busy ? '同步中…' : '立即同步'}
            </Button>
            <Button disabled={disabled} onClick={() => run('configure', { id, enabled: false })}>
              暫停同步
            </Button>
          </>
        )}
        <Button
          disabled={disabled}
          onBlur={() => setRemoving(false)}
          onClick={() => (removing ? run('disconnect', { id }) : setRemoving(true))}
        >
          {removing ? '確認移除' : '移除連線'}
        </Button>
        {!enabled && !removing && <span>只同步啟用後的留言。</span>}
      </footer>
      {removing && (
        <span role="status">
          停止同步並清除讀取紀錄{saved ? '和先前輸入的授權。' : '。保管庫項目和'}已開的任務會保留。
        </span>
      )}
    </section>
  )
}

function App() {
  const [data, setData] = useState(null), [error, setError] = useState(''), [pending, setPending] = useState(false)
  const latest = useRef(0), failures = useRef(0)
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
      await call(op, input)
      await load()
    } catch (e) {
      setError(e.message || '請檢查連線。')
    } finally {
      setPending(false)
    }
  }
  if (!data) return error ? <p role="alert">{error}</p> : <LoadingSkeleton label="Google 簡報留言" />
  return (
    <main data-part="slides-settings">
      {error && <p role="alert">{error}</p>}
      {data.connections.map((c) => (
        <Connection
          key={[c.id, c.projectId, c.owned, c.personal, c.enabled].join(':')}
          data={c}
          projects={data.projects}
          disabled={pending}
          run={run}
          onError={setError}
        />
      ))}
      <CredentialButton
        title={pickTitle}
        variant={data.connections.length ? undefined : 'primary'}
        disabled={pending}
        onPick={(item) => run('connect', { credential: item.id })}
        onError={setError}
      >
        {pending ? '連線中…' : '新增連線'}
      </CredentialButton>
    </main>
  )
}
createRoot(document.getElementById('root')).render(<App />)
