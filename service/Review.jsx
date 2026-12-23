import { useEffect, useRef, useState } from 'react'
import { Button } from '../view-ui/Controls'
import { useLocale } from '../view-ui/i18n'
import './review.css'

/** Only present when a task needs a decision. Host refreshes don't replace the pending request. */
export function Review({ call }) {
  const en = useLocale() === 'en'
  const [rows, setRows] = useState([])
  const [busy, setBusy] = useState(null)
  const [notice, setNotice] = useState('')
  const action = useRef(call)
  action.current = call
  const refresh = useRef(() => {})
  useEffect(() => {
    let visible = false, stopped = false, sequence = 0, failures = 0
    const load = async () => {
      if (!visible || stopped) return
      const ticket = ++sequence
      try {
        const list = await action.current('requests', {})
        if (stopped || ticket !== sequence) return
        failures = 0
        if (Array.isArray(list)) setRows(list)
        setNotice(n => n === 'offline' ? '' : n)
      } catch {
        if (!stopped && ticket === sequence && ++failures >= 2) setNotice('offline')
      }
    }
    refresh.current = load
    const unsubscribe = globalThis.atelierView?.onState?.(state => {
      const first = !visible && state.active
      visible = state.active
      if (first) load()
    })
    const interval = setInterval(load, 15000)
    return () => { stopped = true; clearInterval(interval); unsubscribe?.() }
  }, [])
  async function decide(id, approve) {
    if (busy) return
    setBusy(id)
    try {
      const response = await call('review', { id, approve })
      setNotice(response.state)
      setRows(list => list.filter(row => row.id !== id))
    } catch { setNotice('unknown') }
    finally { setBusy(null); refresh.current() }
  }
  const messages = {
    offline: en ? 'Couldn’t refresh requests.' : '無法更新待確認的操作。',
    completed: en ? 'Completed.' : '已完成。',
    rejected: en ? 'Declined.' : '已拒絕。',
    refused: en ? 'The service refused this request. Check permissions and input.' : '服務拒絕了要求，請檢查權限與內容。',
    unknown: en ? 'Check the task and account before trying again.' : '請先確認任務與帳號再重試。',
    uncertain: en ? 'No confirmed result. Check the service before retrying.' : '結果尚未確認，重試前請先到服務確認。',
  }
  if (!rows.length && !notice) return null
  return <section className="service-requests">
    {notice && <p role="status">{messages[notice]}</p>}
    {rows.length > 0 && <h2>{en ? 'Requests for review' : '待確認的操作'} · {rows.length}</h2>}
    {rows.map(row => <article key={row.id}>
      <strong>{row.request.operation} · {row.account}</strong>
      <p>{row.project} / {row.task}</p>
      <pre dir="ltr">{JSON.stringify(row.request, null, 2).replace(/[\u202a-\u202e\u2066-\u2069]/g, c => '\\u' + c.charCodeAt(0).toString(16))}</pre>
      <p>{en ? 'This runs once and shares the result with the task. Changes may be irreversible.' : '執行一次並將結果提供給此任務。變更可能無法復原。'}</p>
      <div><Button disabled={!!busy} onClick={() => decide(row.id, false)}>{en ? 'Decline' : '拒絕'}</Button>
        <Button variant="primary" disabled={!!busy} onClick={() => decide(row.id, true)}>{en ? 'Run once' : '執行一次'}</Button></div>
    </article>)}
  </section>
}
