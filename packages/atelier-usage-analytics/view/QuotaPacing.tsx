import viewCatalog from '../messages.compiled.json'
import { compiledMessages, getLocale, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Button, Pressable } from '../../../view-ui/Controls'
import { EmptyState } from '../../../view-ui/Layout'
import { useCallback, useRef, useState } from 'react'
import { AlertTriangle, ChartNoAxesCombined, Rows3 } from 'lucide-react'
import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
import { AccountSelect, accountChoices, accountLabel, type ProviderAccountList } from './accounts'
import type { ViewBridge } from '../../../view-ui/bridge'
import type { QuotaPacing as Pacing, QuotaPacingHour, UsageAccount } from '@atelier-shared/contracts/system'
import { QuotaPacingChart, type PacingSeries } from './QuotaPacingChart'
import { formatTokens } from './UsageRanking'
import { useSustainedText } from '../../../view-ui/useSustainedText'
import { useViewResource } from '../../../tools/view-reads/resource'
import './quota-pacing.css'

const WINDOWS = [{ days: 1, get label() { return uiText('24 小時') } }, { days: 7, get label() { return uiText('7 天') } }] as const
const percentPerHour = (value: number) => msg`${value < 1 ? value.toFixed(2) : value < 10 ? value.toFixed(1) : Math.round(value)}%／時`
const count = (value: number) => `${Math.round(value * 10) / 10}`
const SERIES: PacingSeries[] = [
  { id: 'burn', get label() { return uiText('每小時用掉額度') }, value: hour => hour.burnPercent, format: percentPerHour },
  { id: 'tasks', get label() { return uiText('進行中任務') }, value: hour => hour.usedPercent === null && !hour.tasks ? null : hour.tasks, format: count },
  { id: 'points', get label() { return uiText('進行中點數') }, value: hour => hour.usedPercent === null && !hour.tasks ? null : hour.points, format: count },
  { id: 'tokens', get label() { return uiText('每小時任務 token') }, value: hour => !hour.tasks && hour.usedPercent === null ? null : hour.tokens, format: formatTokens }
]
const clockOptions = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const
const clock = new Intl.DateTimeFormat(getLocale(), clockOptions)
const datedClock = new Intl.DateTimeFormat(getLocale(), { month: 'numeric', day: 'numeric', ...clockOptions })
const hourTime = (at: number, withDay: boolean) => (withDay ? datedClock : clock).format(at)

/**
 * How fast one account's weekly quota went each hour against the rate that
 * lasts until the reset, next to the work running on it, so a runaway burn
 * shows which hour the load jumped. Shared by the overlay's 用量 section and
 * the phone's 用量與額度 page.
 */
export function QuotaPacing({ view, active, revision, list, listError }: {
  view: ViewBridge
  active: boolean
  list: ProviderAccountList | null
  listError: string | null
  /** Workspace sample time; a new one revalidates in the background. */
  revision?: number
}) {
  useUiLocale()
  const [focus, setFocus] = useState<PacingSeries['id']>('burn')
  const [compare, setCompare] = useState(false)
  const [days, setDays] = useState<1 | 7>(1)
  const [picked, setPicked] = useState<UsageAccount | null>(null)
  // Until one is picked: the Codex account in use when the page opened. Routing moves on; the chart being read does not.
  const opened = useRef<UsageAccount | null>(null)
  if (!opened.current && list) opened.current = list.accounts.find(item => item.vendor === 'codex' && item.inUse)?.id ?? list.accounts.find(item => item.status !== 'removed')?.id ?? 'codex2'
  // A host that has no list to give is read as it always was.
  else if (!opened.current && listError) opened.current = 'codex2'
  const account = picked ?? opened.current
  const [hovered, setHovered] = useState<number | null>(null)
  const read = useCallback(() => view.call('system.quotaPacing', { days, account }).then(value => value as Pacing), [view, days, account])
  const { value, error } = useViewResource(read, active && account !== null, revision, { scope: view, key: `quotaPacing:${days}:${account}` })
  // Another account or range replaces what is shown once it is read. One that could not be read shows nobody else's numbers, nor does what is read after it.
  const last = useRef<Pacing | null>(null)
  if (value) last.current = value
  else if (error) last.current = null
  const pacing = value ?? last.current
  const shownError = useSustainedText(pacing ? error : null)
  const withDay = (pacing?.hours.length ?? 0) > 24
  const hours = pacing?.hours ?? []
  let latest = hours.length - 1
  while (latest >= 0 && hours[latest].usedPercent === null && hours[latest].tasks === 0) latest--
  const shown = hovered ?? (latest >= 0 ? latest : null)
  const shownHour = shown === null ? null : hours[shown]
  const sustainable = shownHour?.sustainablePercent ?? [...hours].reverse().find(hour => hour.sustainablePercent !== null)?.sustainablePercent ?? null
  const shownValue = (series: PacingSeries, hour: QuotaPacingHour | null) => { const v = hour ? series.value(hour) : null; return v === null ? '—' : series.format(v) }
  return <section className="mobile-stack quota-pacing" aria-label={uiText("額度消耗節奏")} aria-busy={!pacing && !error}>
    <div className="usage-ranking-controls">
      <h2 className="section-label"><ChartNoAxesCombined size={17} aria-hidden="true"/>{uiText("額度消耗")}</h2>
      <div className="usage-ranking-segment" role="group" aria-label={uiText("節奏時間範圍")}>{WINDOWS.map(window => <Button key={window.days} type="button" aria-pressed={days === window.days} onClick={() => { setDays(window.days); setHovered(null) }}>{window.label}</Button>)}</div>
      <AccountSelect label={uiText("節奏帳號")} value={account ?? ''} onChange={next => { setPicked(next as UsageAccount); setHovered(null) }} options={accountChoices(list)}/>
    </div>
    {!pacing && error && <p className="mobile-error" role="alert">{uiText("讀不到額度節奏：")}{error}</p>}
    {!pacing && !error && <LoadingSkeleton label={uiText("額度消耗節奏")}/>}
    {pacing && <>
      {shownError && <p className="mobile-error" role="alert">{uiText("最新節奏讀取失敗，顯示的是上次結果：")}{shownError}</p>}
      {pacing.alarmSince !== null && <p className="quota-pacing-alarm" role="status"><AlertTriangle size={16} aria-hidden="true"/>{hourTime(pacing.alarmSince, withDay)} {uiText("起消耗過快，新的自動工作暫停中")}</p>}
      {latest < 0
        ? <EmptyState className="empty">{uiText("這段時間沒有")} {accountLabel(list, pacing.account).name} {uiText("的額度紀錄。")}</EmptyState>
        : <div className="quota-pacing-charts">
          <div className="quota-pacing-bar">
            <p className="quota-pacing-hour">{shownHour ? hourTime(shownHour.at, withDay) : ''}{hovered === null ? uiText(' · 最近一小時') : ''}</p>
            <Pressable className="quota-pacing-compare" aria-pressed={compare} onClick={() => setCompare(on => !on)}>
              <Rows3 size={14} aria-hidden="true"/>{uiText("比較全部")}
            </Pressable>
          </div>
          {!compare && <div className="quota-pacing-values" role="group" aria-label={uiText("圖表指標")}>
            {SERIES.map(series => <Pressable key={series.id} className="quota-pacing-title" data-series={series.id}
              aria-pressed={focus === series.id} onClick={() => setFocus(series.id)}>
              <span>{series.label}</span><strong>{shownValue(series, shownHour)}</strong>
            </Pressable>)}
          </div>}
          {SERIES.filter(series => compare || series.id === focus).map(series =>
            <div key={series.id} className="quota-pacing-panel" data-series={series.id}>
              {compare && <div className="quota-pacing-title"><span>{series.label}</span><strong>{shownValue(series, shownHour)}</strong></div>}
              <QuotaPacingChart series={series} hours={hours} hovered={hovered} onHover={setHovered} axis={!compare || series === SERIES.at(-1)} compact={compare}
                {...series.id === 'burn' ? { reference: (hour: QuotaPacingHour) => hour.sustainablePercent, alarmSince: pacing.alarmSince } : {}}/>
              {series.id === 'tokens' && <p className="page-subtitle">{uiText('未快取輸入＋輸出。每點用量請看「效率」的交付趨勢。')}</p>}
              {series.id === 'burn' && sustainable !== null && <p className="quota-pacing-legend"><span aria-hidden="true"/>{uiText("虛線：可持續速度")} {percentPerHour(sustainable)}{uiText("（上限")} {pacing.cap}{uiText("% 前用到重置）")}</p>}
            </div>)}
        </div>}
      <div className="quota-pacing-table"><table aria-label={uiText("每小時額度節奏")}>
        <thead><tr><th scope="col">{uiText("時間")}</th><th scope="col">{uiText("已用額度")}</th>{SERIES.map(series => <th key={series.id} scope="col">{series.label}</th>)}<th scope="col">{uiText("可持續速度")}</th></tr></thead>
        <tbody>{hours.filter(hour => hour.usedPercent !== null || hour.tasks > 0).map(hour => <tr key={hour.at}>
          <th scope="row">{hourTime(hour.at, true)}</th><td>{hour.usedPercent === null ? '—' : `${hour.usedPercent}%`}</td>{SERIES.map(series => <td key={series.id}>{shownValue(series, hour)}</td>)}<td>{hour.sustainablePercent === null ? '—' : percentPerHour(hour.sustainablePercent)}</td>
        </tr>)}</tbody>
      </table></div>
    </>}
  </section>
}
