import viewCatalog from '../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { useEffect, type ReactNode } from 'react'
import { LoadingSkeleton } from '../../../../view-ui/LoadingSkeleton'
import type { WorkspaceClient } from '../client/transport'
import { timeboxToday, useReplanFlow, useTimeboxCommands, useTimeboxDay, useTimeboxNow } from '../client/useTimebox'
import { TimeboxPlanning } from './TimeboxPlanning'
import { TimeboxReplan } from './TimeboxReplan'
import { TimeboxReport } from './TimeboxReport'
import { TimeboxTimeline } from './TimeboxTimeline'
import './timebox.css'

/** The phone's 今天 tab: planning until today has a plan, then the timeline with report → replan. */
export function TimeboxToday({ client, headerEnd }: {
  client: WorkspaceClient; headerEnd?: ReactNode
}) {
  useUiLocale()
  const { now, clock, error: nowError } = useTimeboxNow(client)
  const date = timeboxToday(now, clock)
  const { plan, error } = useTimeboxDay(client, date)
  const commands = useTimeboxCommands(client)
  const flow = useReplanFlow(commands)
  // A proposal belongs to the plan it was built on; once the day has no plan there is nothing to replan.
  const { view, close } = flow
  useEffect(() => { if (plan === null && view !== 'main') close() }, [plan, view, close])
  if (plan === undefined) {
    const failed = error || nowError
    return <section className="tb-screen" aria-label={uiText("今天")}>
      {failed ? <p className="tb-error" role="alert">{uiText("讀不到今天的行程：")}{failed}</p> : <LoadingSkeleton label={uiText("今天的時間")}/>}
    </section>
  }
  if (plan === null) return <TimeboxPlanning client={client} date={date} commands={commands} at={clock} headerEnd={headerEnd}/>
  if (flow.view === 'replan' && flow.proposal) return <TimeboxReplan client={client} proposal={flow.proposal} plan={plan} at={clock} commands={commands} flow={flow} headerEnd={headerEnd}/>
  if (flow.view === 'report') return <TimeboxReport client={client} plan={plan} now={now} at={clock} commands={commands} flow={flow} onBack={flow.close} headerEnd={headerEnd}/>
  return <>
    {error && <p className="tb-note" role="status">{uiText("最新行程讀取失敗，顯示的是上次結果。")}</p>}
    <TimeboxTimeline plan={plan} now={now} at={clock} today={plan.date === date} onReport={flow.openReport} headerEnd={headerEnd}/>
  </>
}
