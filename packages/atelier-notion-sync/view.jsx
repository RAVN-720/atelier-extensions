import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, Input } from '../../view-ui/Controls'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import './view.css'

const call = (op, input = {}) => globalThis.atelierView.call('atelier-notion-sync.' + op, input)

function Rule({ data, disabled, run }) {
  const [projectId, setProject] = useState(data.projectId || '')
  const [workflowId, setWorkflow] = useState(data.workflowId || '')
  const workflows = data.projects.find((p) => p.id === projectId)?.workflows || []
  const changed = projectId !== (data.projectId || '') || workflowId !== (data.workflowId || '')
  const save = (enabled) => run('configure', { projectId, workflowId, enabled })
  return (
    <section>
      <label>
        專案
        <select value={projectId} onChange={(e) => (setProject(e.target.value), setWorkflow(''))}>
          <option value="" disabled>
            選擇專案
          </option>
          {data.projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        新任務的工作流程
        <select value={workflowId} onChange={(e) => setWorkflow(e.target.value)}>
          <option value="">預設</option>
          {workflows.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
      </label>
      <div>
        {(!data.enabled || changed) && (
          <Button variant="primary" disabled={disabled || !projectId} onClick={() => save(true)}>
            {data.enabled ? '儲存' : '啟用同步'}
          </Button>
        )}
        {data.enabled && (
          <>
            <Button disabled={disabled || data.busy} onClick={() => run('sync')}>
              立即同步
            </Button>
            <Button
              disabled={disabled}
              onClick={() => run('configure', { projectId: data.projectId, workflowId: data.workflowId, enabled: false })}
            >
              暫停同步
            </Button>
          </>
        )}
      </div>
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
  if (!data) return error ? <p role="alert">{error}</p> : <LoadingSkeleton label="Notion 同步" />
  const { name, workspace, enabled, status } = data
  return (
    <main data-part="notion-settings">
      <h2>Notion 同步</h2>
      {error && <p role="alert">{error}</p>}
      {name && (
        <section>
          <strong>
            {[name, workspace].filter(Boolean).join(' · ')} · {enabled ? '同步中' : '已暫停'}
          </strong>
          {status?.at && (
            <span>
              {new Date(status.at).toLocaleString()} · {status.pages} 頁 · 接收 {status.delivered} 則
            </span>
          )}
          {status?.error && <p role="alert">{status.error}</p>}
          {status?.failures > 0 && <p role="alert">{status.failures} 頁讀取失敗，會自動重試。</p>}
        </section>
      )}
      {name && <Rule key={data.projectId + ':' + data.workflowId + ':' + enabled} data={data} disabled={pending} run={run} />}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          run('connect', Object.fromEntries(new FormData(e.currentTarget)), e.currentTarget)
        }}
      >
        <label>
          {name ? '更新 Notion 權杖' : 'Notion 權杖'}
          <Input type="password" name="token" autoComplete="off" required />
        </label>
        <div>
          <Button type="submit" disabled={pending}>
            驗證並儲存
          </Button>
        </div>
      </form>
    </main>
  )
}
createRoot(document.getElementById('root')).render(<App />)
