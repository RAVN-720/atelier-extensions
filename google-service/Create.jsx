import { useRef, useState } from 'react'
import { Button, Input } from '../view-ui/Controls'
import { useLocale } from '../view-ui/i18n'
import './create.css'

/** Issued only by the person's click. Agent requests require approval in Outbox. */
export function Create({ event = false, disabled, submit }) {
  const en = useLocale() === 'en'
  const [title, setTitle] = useState('')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [receipt, setReceipt] = useState(null)
  const sending = useRef(false)
  const rangeError = event && start && end && Date.parse(start) >= Date.parse(end)
  const valid = title.trim() && (!event || Date.parse(start) < Date.parse(end))
  async function create(e) {
    e.preventDefault()
    if (disabled || !valid || sending.current) return
    sending.current = true
    try {
      const result = await submit({ title, ...(event && { start: Date.parse(start), end: Date.parse(end) }) })
      if (result?.url) {
        setReceipt({ url: result.url, title: title.trim() })
        setTitle('')
      }
    } finally { sending.current = false }
  }
  return <form data-part="google-create" className="google-create" onSubmit={create}>
    <label>
      {event ? (en ? 'Event name' : '活動名稱') : (en ? 'Presentation name' : '簡報名稱')}
      <Input required value={title} maxLength={512} onChange={e => setTitle(e.target.value)} disabled={disabled} />
    </label>
    {event && <div>
      <label>{en ? 'Starts' : '開始'}<Input type="datetime-local" required value={start} onChange={e => setStart(e.target.value)} disabled={disabled} /></label>
      <label>
        {en ? 'Ends' : '結束'}
        <Input
          type="datetime-local" required disabled={disabled}
          aria-invalid={rangeError ? true : undefined}
          aria-describedby={rangeError ? 'event-time-error' : undefined}
          value={end} onChange={e => setEnd(e.target.value)}
        />
      </label>
    </div>}
    {rangeError && <p id="event-time-error" role="alert">{en ? 'End time must be after the start time.' : '結束時間須晚於開始時間。'}</p>}
    <div>
      <Button type="submit" variant="primary" disabled={disabled || !valid}>
        {event ? (en ? 'Create event' : '新增活動') : (en ? 'Create presentation' : '新增簡報')}
      </Button>
      {receipt && <span role="status">{en ? 'Created ' : '已新增 '}<a href={receipt.url}>{receipt.title}</a></span>}
    </div>
  </form>
}
