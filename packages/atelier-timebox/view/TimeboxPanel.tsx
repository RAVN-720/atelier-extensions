import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../view-ui/Controls'
import { Dialog } from '../../../view-ui/Overlay'
import { PageHeader } from '../../../view-ui/Layout'
import { useEffect, useRef, type CSSProperties } from 'react'
import { RefreshCw, X } from 'lucide-react'
import type { ExternalViewBridge as ViewBridge, ViewState } from '../../../view-ui/bridge'
import { useViewClient, type WorkspaceClient } from './client/transport'
import { timeboxToday, useReplanFlow, useTimeboxCommands, useTimeboxNow } from './client/useTimebox'
import { useInputDraft } from './client/useInputDraft'
import { REPORT_DRAFT } from './screens/TimeboxReport'
import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
import { TimeboxDayPanel } from './desktop/TimeboxDayPanel'
import { TimeboxToday } from './screens/TimeboxToday'
import './controls/form-controls.css'
import './desktop/timebox-hud.css'
import './panel.css'

type Intent =
  | { id: string; kind: 'extend'; blockId: string; minutes: number }
  | { id: string; kind: 'report'; text: string }
  | { id: string; kind: 'openReport' }

function readIntent(raw: string | null | undefined): Intent | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw)
    if (!value || typeof value.id !== 'string' || !value.id) return null
    if (value.kind === 'openReport') return value
    if (value.kind === 'report' && typeof value.text === 'string' && value.text.trim()) return value
    if (value.kind === 'extend' && typeof value.blockId === 'string' && value.blockId && Number.isInteger(value.minutes) && value.minutes > 0) return value
  } catch { /* A malformed intent is left unhandled. */ }
  return null
}

function DesktopPanel({ active, client, params, view }: { active: boolean; client: WorkspaceClient; params: ViewState['params']; view: ViewBridge }) {
  useUiLocale()
  const { now, clock, error, reload } = useTimeboxNow(client)
  const commands = useTimeboxCommands(client)
  const flow = useReplanFlow(commands)
  const { setText } = useInputDraft(client, REPORT_DRAFT)
  const seen = useRef(new Set<string>())
  useEffect(() => {
    const intent = readIntent(params.replan)
    if (!active || !now || commands.busy || !intent || seen.current.has(intent.id)) return
    seen.current.add(intent.id)
    if (intent.kind === 'extend') { flow.openReport(); void flow.extend(intent.blockId, intent.minutes) }
    else if (intent.kind === 'report') { setText(intent.text); flow.openReport(); void flow.report(intent.text) }
    else flow.openReport()
  }, [active, now, commands.busy, params.replan, flow.extend, flow.openReport, flow.report, setText])

  const close = () => view.emit('close')
  const height = Math.max(260, Math.min(760, Number(params.height) || 640))
  return <main className="timebox-desktop" style={{ '--timebox-panel-height': `${height}px` } as CSSProperties}>
    {now ? <TimeboxDayPanel client={client} now={now} at={clock} today={timeboxToday(now, clock)} commands={commands} flow={flow}
      onClose={close} onOpenCalendarAuth={url => view.openExternal(url)}/>
      : <Dialog as="section" className="tbh-panel" aria-label={uiText("今天的行事曆")} onKeyDown={event => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); close() }
      }}>
        <PageHeader className="tbh-panel-head tbh-waiting-head">
          <strong>{uiText("今天的行事曆")}</strong>
          <Pressable type="button" className="tbh-panel-icon" aria-label={uiText("關閉行事曆")} onClick={close}><X size={18} aria-hidden="true"/></Pressable>
        </PageHeader>
        <div className="tbh-panel-screen tbh-waiting">
          {!error ? <LoadingSkeleton label={uiText("行事曆")}/> : <>
            <p className="tb-error" role="alert">{uiText("連不上主機，連線恢復後會自動顯示行事曆。")}</p>
            <p className="tb-quiet">{error}</p>
            <Pressable type="button" className="tb-button" onClick={reload}><RefreshCw size={16} aria-hidden="true"/>{uiText("重試")}</Pressable>
          </>}
        </div>
      </Dialog>}
  </main>
}

export function TimeboxPanel({ view }: { view: ViewBridge }) {
  const { client, state } = useViewClient(view)
  const { active, params } = state
  return <div inert={!active || undefined}>
    {params.mode === 'desktop'
      ? <DesktopPanel active={active} client={client} params={params} view={view}/>
      : <main className="timebox-mobile"><TimeboxToday client={client}/></main>}
  </div>
}
