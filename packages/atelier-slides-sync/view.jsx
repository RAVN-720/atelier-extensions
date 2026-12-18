import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, Checkbox, Input } from '../../view-ui/Controls'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import './view.css'

const call = (op, input = {}) => globalThis.atelierView.call('atelier-slides-sync.' + op, input)
function App() {
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [pending, setPending] = useState(false)
  const current = useRef(0),
    confirmed = useRef(false)
  async function load() {
    const id = ++current.current
    try {
      const next = await call('list')
      if (id === current.current) {
        confirmed.current = true
        setData(next)
      }
    } catch {
      if (id === current.current && !confirmed.current) setError('無法讀取設定。')
    }
  }
  useEffect(() => {
    load()
    const timer = setInterval(load, 15000)
    return () => clearInterval(timer)
  }, [])
  async function run(op, input, form) {
    setPending(true)
    setError('')
    try {
      await call(op, input)
      form?.reset()
      await load()
    } catch (e) {
      setError(e.message || '請檢查連線。')
    } finally {
      setPending(false)
    }
  }
  if (!data)
    return error ? (
      <Button
        onClick={() => {
          setError('')
          load()
        }}
      >
        重新讀取
      </Button>
    ) : (
      <LoadingSkeleton label="留言設定" />
    )
  const { email, projects, enabled, projectId, status } = data
  const disabled = pending || data.busy
  return (
    <main data-part="slides-settings">
      <h2>Google 簡報留言</h2>
      {error && <p role="alert">{error}</p>}
      {!data.supported && <p role="alert">請更新 Atelier 以啟用留言同步。</p>}
      {email && (
        <section>
          {status?.discoveryError && <p role="alert">無法完整列出簡報，已保留既有監看，將自動重試。</p>}
          <strong>
            {email} · {enabled ? '同步中' : '未啟用'}
          </strong>
          {status?.at && (
            <span>
              {new Date(status.at).toLocaleString()} · 掃描 {status.scanned} 份 · 接收 {status.delivered} 則
            </span>
          )}
          {status?.error ? (
            <p role="alert">同步失敗，請重新確認授權。</p>
          ) : (
            status?.failures > 0 && <p role="alert">{status.failures} 份簡報無法同步，將自動重試。</p>
          )}
          {enabled ? (
            <div>
              <Button disabled={disabled} onClick={() => run('sync')}>
                立即同步
              </Button>
              <Button
                disabled={disabled}
                onClick={() =>
                  run('configure', { projectId, enabled: false, owned: !!data.owned, personal: !!data.personal })
                }
              >
                暫停同步
              </Button>
            </div>
          ) : null}
          <form
            key={data.since}
            onSubmit={(e) => {
              e.preventDefault()
              const f = new FormData(e.currentTarget)
              run('configure', {
                projectId: projectId || f.get('project'),
                enabled: true,
                owned: f.has('owned'),
                personal: f.has('personal'),
              })
            }}
          >
            <label>
              接收任務的私人專案
              <select disabled={!!projectId} name="project" defaultValue={projectId || ''} required>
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
            <span>同步專案監看的簡報與留言串</span>
            <label>
              <Checkbox name="owned" disabled={enabled} defaultChecked={data.owned} /> 我擁有的所有簡報
            </label>
            <label>
              <Checkbox name="personal" disabled={enabled} defaultChecked={data.personal} />{' '}
              所有可讀簡報中提及我、指派給我或我參與的討論
            </label>
            {!enabled && (
              <>
                <small>帳號與專案綁定後無法切換。只同步啟用後的新事件，任務會包含來源連結。</small>
                <Button type="submit" variant="primary" disabled={disabled || !data.supported}>
                  啟用同步
                </Button>
              </>
            )}
          </form>
        </section>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          run('connect', Object.fromEntries(new FormData(e.currentTarget)), e.currentTarget)
        }}
      >
        <strong>{email ? '更新原帳號授權' : '連接 Google Drive'}</strong>
        <small>請使用已取得 Google Drive 唯讀權限的 OAuth 用戶端。</small>
        {Object.entries({ client_id: '用戶端 ID', client_secret: '用戶端密鑰', refresh_token: '更新權杖' }).map(
          ([name, label]) => (
            <label key={name}>
              {label}
              <Input type="password" name={name} autoComplete="off" required />
            </label>
          ),
        )}
        <Button type="submit" disabled={disabled}>
          驗證並儲存
        </Button>
      </form>
    </main>
  )
}
createRoot(document.getElementById('root')).render(<App />)
