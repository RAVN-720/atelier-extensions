import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button } from '../../view-ui/Controls'
import { CredentialButton, credentialLabel } from '../../view-ui/CredentialButton'
import { LoadingSkeleton } from '../../view-ui/LoadingSkeleton'
import './view.css'

const call = (op, input = {}) => globalThis.atelierView.call('atelier-notion-sync.' + op, input)
const pickTitle = '選擇 Notion 權杖'

function Connection({ data, projects, disabled, run, onError }) {
  const { id, name, workspace, enabled, credential, status, busy } = data
  const [projectId, setProject] = useState(data.projectId || '')
  const [workflowId, setWorkflow] = useState(data.workflowId || '')
  const [removing, setRemoving] = useState(false)
  const workflows = projects.find((p) => p.id === projectId)?.workflows || []
  const changed = projectId !== (data.projectId || '') || workflowId !== (data.workflowId || '')
  const title = [name, workspace].filter(Boolean).join(' · ')
  return (
    <section aria-label={title}>
      <header>
        <strong>{title}</strong>
        <span>{enabled ? '同步中' : '已暫停'}</span>
      </header>
      {status?.at && (
        <span>
          {new Date(status.at).toLocaleString()} · {status.pages} 頁 · 接收 {status.delivered} 則
        </span>
      )}
      {status?.error && <p role="alert">{status.error}</p>}
      {status?.failures > 0 && <p role="alert">{status.failures} 頁讀取失敗，會自動重試。</p>}
      <div data-part="credential">
        <span>
          保管庫項目
          <strong>{credentialLabel(credential) || '已刪除'}</strong>
        </span>
        <CredentialButton
          title={pickTitle}
          disabled={disabled}
          onPick={(item) => run('connect', { id, credential: item.id })}
          onError={onError}
        >
          更換
        </CredentialButton>
      </div>
      <label>
        專案
        <select value={projectId} onChange={(e) => (setProject(e.target.value), setWorkflow(''))}>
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
      <footer>
        {(!enabled || changed) && (
          <Button
            variant="primary"
            disabled={disabled || !projectId}
            onClick={() => run('configure', { id, projectId, workflowId, enabled: true })}
          >
            {enabled ? '儲存' : '啟用同步'}
          </Button>
        )}
        {enabled && (
          <>
            <Button disabled={disabled || busy} onClick={() => run('sync', { id })}>
              {busy ? '同步中…' : '立即同步'}
            </Button>
            <Button
              disabled={disabled}
              onClick={() => run('configure', { id, projectId: data.projectId, workflowId: data.workflowId, enabled: false })}
            >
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
      </footer>
      {removing && <span role="status">停止同步並清除讀取紀錄。保管庫項目和已開的任務會保留。</span>}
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
  if (!data) return error ? <p role="alert">{error}</p> : <LoadingSkeleton label="Notion 同步" />
  return (
    <main data-part="notion-settings">
      {error && <p role="alert">{error}</p>}
      {data.connections.map((c) => (
        <Connection
          key={[c.id, c.projectId, c.workflowId, c.enabled].join(':')}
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
