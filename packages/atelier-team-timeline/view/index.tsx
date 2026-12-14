import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import Timeline, { type Sprint, type Task } from './Timeline'
import './shell.css'

type Snapshot = { sprints: Sprint[]; tasks: Task[] }
type Host = {
  onState(cb: (state: { active: boolean; params: { height?: string } }) => void): () => void
  call(path: string): Promise<Snapshot>
  emit(name: string, url: string): void
}

export function App({ host }: { host: Host }) {
  const [data, setData] = useState<Snapshot>()
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let active = false, disposed = false, busy = false, failures = 0, confirmed = Boolean(data)
    let timer: ReturnType<typeof setTimeout>
    async function read() {
      if (!active || busy || disposed) return
      busy = true
      try {
        const next = await host.call('atelier-team-timeline.read')
        if (disposed) return
        setData(old => JSON.stringify(old) === JSON.stringify(next) ? old : next)
        confirmed = true
        failures = 0
        setError('')
      } catch (e) {
        if (disposed) return
        const message = e instanceof Error && e.message.startsWith('團隊時間軸') ? e.message : '無法更新 Asana 資料。'
        if (++failures >= 2 || !confirmed) setError(message)
      } finally {
        busy = false
        if (active && !disposed) timer = setTimeout(read, failures ? 30000 : 300000)
      }
    }
    const unsubscribe = host.onState(state => {
      const html = document.documentElement
      html.dataset.theme = getComputedStyle(html).getPropertyValue('--atelier-color-scheme').trim() === 'dark' ? 'dark' : 'light'
      const height = Number(state.params?.height)
      html.style.setProperty('--team-height', height > 0 ? height + 'px' : '100vh')
      if (active === state.active) return
      active = state.active
      clearTimeout(timer)
      if (active) void read()
    })
    return () => { disposed = true; clearTimeout(timer); unsubscribe() }
  }, [host, attempt])
  return <>
    {error && <div className="team-warning" role="status">{error}{data && ' 顯示上次讀取的資料。'} <button onClick={() => retry(n => n + 1)}>重試</button></div>}
    {data ? <Timeline {...data} open={url => host.emit('openAsana', url)}/> : !error && <div className="team-first" role="status" aria-label="讀取團隊時間軸"/>}
  </>
}
const root = document.getElementById('root')
const host = (globalThis as typeof globalThis & { atelierView?: Host }).atelierView
if (root && host) createRoot(root).render(<App host={host}/>)
