import { readConfirmed, saveConfirmed, trackRead } from '../../../view-ui/confirmed'
import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../view-ui/Controls'
import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import Timeline, { type Sprint, type Task } from './Timeline'
import Monthly, { type Report } from './Monthly'
import './shell.css'

type Snapshot = { sprints: Sprint[]; tasks: Task[] }
type Host = {
  onState(cb: (state: { active: boolean; params: { height?: string } }) => void): () => void
  call(path: 'atelier-team-timeline.read'): Promise<Snapshot>
  call(path: 'atelier-team-timeline.monthly'): Promise<Report>
  call(path: 'atelier-team-timeline.record', input: unknown): Promise<Report['values']>
  emit(name: string, url: string): void
}

export function App({ host }: { host: Host }) {
  useUiLocale()
  const [monthly, setMonthly] = useState(false)
  const [activeView, setActive] = useState(false)
  const [data, setData] = useState<Snapshot>()
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let active = false, disposed = false, busy = false, failures = 0
    let timer: ReturnType<typeof setTimeout>
    void readConfirmed<Snapshot>('timeline').then(saved => {
      if (!disposed && saved) setData(current => current ?? saved)
    })
    async function read() {
      if (!active || busy || disposed) return
      busy = true
      try {
        const next = await trackRead(host.call('atelier-team-timeline.read'), 'timeline')
        if (disposed) return
        setData(old => JSON.stringify(old) === JSON.stringify(next) ? old : next)
        saveConfirmed('timeline', next)
        failures = 0
        setError('')
      } catch (e) {
        if (disposed) return
        const message = e instanceof Error && e.message.startsWith('團隊時間軸') ? e.message : uiText('無法更新 Asana 資料。')
        failures++
        if ((e as { definitive?: boolean })?.definitive) setError(message)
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
      setActive(active)
      clearTimeout(timer)
      if (active) void read()
    })
    return () => { disposed = true; clearTimeout(timer); unsubscribe() }
  }, [host, attempt])
  return <>
    {monthly && <Monthly host={host} active={activeView} back={() => setMonthly(false)}/>}
    <div style={{display:monthly ? "none" : "contents"}}>
    {error && <div className="team-warning" role="status">{error}{data && uiText(' 顯示上次讀取的資料。')} <Pressable onClick={() => retry(n => n + 1)}>{uiText("重試")}</Pressable></div>}
    {data ? <Timeline showMetrics={() => setMonthly(true)} {...data} open={url => host.emit('openAsana', url)}/> : !error && <LoadingSkeleton className="team-first" label={uiText("讀取團隊時間軸")}/>}
    </div>
  </>
}
const root = document.getElementById('root')
const host = (globalThis as typeof globalThis & { atelierView?: Host }).atelierView
if (root && host) createRoot(root).render(<App host={host}/>)
