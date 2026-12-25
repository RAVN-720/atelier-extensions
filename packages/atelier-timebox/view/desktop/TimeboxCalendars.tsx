import viewCatalog from '../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { Checkbox, Pressable } from '../../../../view-ui/Controls'
import { EmptyState, List, ListItem } from '../../../../view-ui/Layout'
import { useId, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import { ExternalLink } from 'lucide-react'
import type { CalendarOption, CalendarSources } from '../../src/shared/contracts/timebox'
import type { WorkspaceClient } from '../client/transport'
import { useCalendarSources, type CalendarSourcesRead } from '../client/useTimebox'
import { ScreenHeader } from '../screens/TimeboxParts'
import { LoadingSkeleton } from '../../../../view-ui/LoadingSkeleton'
import { TextField } from '../../../../view-ui/TextField'

type Props = { client: WorkspaceClient; onBack: () => void; headerEnd?: ReactNode; onOpenAuth?: (url: string) => void }

/** Screen 12: which Google calendars the meetings come from, or the two steps that reconnect Google. */
export function TimeboxCalendars({ client, onBack, headerEnd, onOpenAuth }: Props) {
  useUiLocale()
  const read = useCalendarSources(client)
  const { sources, error } = read
  return <section className="tb-screen tbh-calendars" aria-label={uiText("日曆")}>
    <ScreenHeader title={uiText("日曆")} backLabel={uiText("回到行事曆")} onBack={onBack} end={headerEnd}/>
    {!sources ? error ? <p className="tb-error" role="alert">{uiText("讀不到日曆：")}{error}</p> : <LoadingSkeleton label={uiText("日曆")}/>
      : <>
        {error && <p className="tb-note" role="status">{uiText("最新的日曆讀取失敗，顯示的是上次結果。")}</p>}
        {sources.googleExtensionInstalled === false ? <p className="tb-summary">{uiText("這台主機未安裝 Google 日曆擴充套件。")}</p>
          : sources.google === 'connected' ? <CalendarList read={read} calendars={sources.calendars}/>
            : sources.google === 'not_configured' ? <p className="tb-summary">{uiText("這台主機還沒設定 Google 用戶端，沒辦法連 Google 日曆。")}</p>
              : <Reconnect read={read} sources={sources} onOpenAuth={onOpenAuth}/>}
      </>}
  </section>
}

function CalendarList({ read, calendars }: { read: CalendarSourcesRead; calendars: CalendarOption[] }) {
  useUiLocale()
  const base = useId()
  return <>
    <p className="tb-quiet">{uiText("會議從勾選的日曆讀取")}</p>
    {calendars.length === 0 ? <EmptyState className="tb-empty">{uiText("Google 上沒有可以選的日曆。")}</EmptyState>
      : <List className="tb-list tbh-cal-list" aria-label={uiText("Google 日曆")}>
        {calendars.map(entry => {
          const id = `${base}-${entry.id}`
          return <ListItem key={entry.id} className="tb-row tbh-cal-row">
            <Checkbox id={id} checked={read.checked(entry.id)} onChange={event => read.toggle(entry.id, event.target.checked)}/>
            <label htmlFor={id} className="tbh-cal-label">
              <i className="tbh-cal-dot" style={entry.color ? { '--tbh-cal-color': entry.color } as CSSProperties : undefined} aria-hidden="true"/>
              <span className="tb-row-main">
                <span className="tbh-cal-name"><span>{entry.name}</span>{entry.primary && <span className="tbh-cal-tag">{uiText("主要")}</span>}</span>
                {entry.busyOnly && <span className="tb-row-note">{uiText("只看得到忙碌時段")}</span>}
              </span>
            </label>
          </ListItem>
        })}
      </List>}
    {read.saveError && <p className="tb-error" role="alert">{uiText("沒有存到：")}{read.saveError}</p>}
  </>
}

const DEFAULT_LINE: Record<'disconnected' | 'needs_reauth', string> = {
  get disconnected() { return uiText('還沒連上 Google 日曆。') },
  get needs_reauth() { return uiText('Google 授權已失效，請重新連線。') }
}

/** Not connected or lapsed: open the consent page in the browser, then paste the address it stops at. */
function Reconnect({ read, sources, onOpenAuth }: { read: CalendarSourcesRead; sources: CalendarSources; onOpenAuth?: (url: string) => void }) {
  useUiLocale()
  const [url, setUrl] = useState<string | null>(null)
  const [address, setAddress] = useState('')
  const [failure, setFailure] = useState('')
  const working = useRef(false)
  const [finishing, setFinishing] = useState(false)
  const line = sources.error ?? DEFAULT_LINE[sources.google === 'needs_reauth' ? 'needs_reauth' : 'disconnected']

  const start = async () => {
    if (working.current) return
    working.current = true; setFailure('')
    try {
      const outcome = await read.startAuth()
      if (!outcome.ok) { setFailure(outcome.error); return }
      setUrl(outcome.url)
      onOpenAuth?.(outcome.url)
    } finally { working.current = false }
  }
  const finish = async (event: FormEvent) => {
    event.preventDefault()
    const pasted = address.trim()
    if (!pasted || working.current) return
    working.current = true; setFinishing(true); setFailure('')
    try {
      const outcome = await read.finishAuth(pasted)
      if (!outcome.ok) setFailure(outcome.error)
    } finally { working.current = false; setFinishing(false) }
  }

  return <>
    <p className="tb-summary">{line}</p>
    <List ordered className="tbh-cal-steps">
      <ListItem>
        <span className="tbh-cal-step" aria-hidden="true">1</span>
        <div className="tbh-cal-step-body">
          <Pressable type="button" className="tb-button" onClick={() => void start()}><ExternalLink size={16} aria-hidden="true"/>{uiText("在瀏覽器打開授權頁")}</Pressable>
          {url && <Pressable type="button" className="tbh-cal-link" onClick={() => onOpenAuth?.(url)}>{uiText("瀏覽器沒有打開的話，按這裡")}</Pressable>}
        </div>
      </ListItem>
      <ListItem>
        <span className="tbh-cal-step" aria-hidden="true">2</span>
        <form className="tbh-cal-step-body" onSubmit={event => void finish(event)}>
          <p className="tb-quiet">{uiText("授權後瀏覽器會停在打不開的頁面，這是正常的；複製網址列的整串網址。")}</p>
          <div className="tbh-cal-paste">
            <TextField className="tbh-cal-field" label={uiText("貼上瀏覽器停住的網址")} placeholder="http://127.0.0.1:8765/?…" value={address} onChange={setAddress}/>
            <Pressable type="submit" className="tb-button" data-primary aria-disabled={!address.trim() || finishing || undefined}>{uiText("連線")}</Pressable>
          </div>
        </form>
      </ListItem>
    </List>
    {failure && <p className="tb-error" role="alert">{failure}</p>}
  </>
}
