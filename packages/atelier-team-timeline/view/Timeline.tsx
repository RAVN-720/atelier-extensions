import viewCatalog from '../messages.compiled.json'
import { compiledMessages, getLocale, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable, Input, Button } from '../../../view-ui/Controls'
import { EmptyState } from '../../../view-ui/Layout'
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { ChartLine, CalendarDays, Check, ChevronDown, ChevronRight, CircleCheckBig, Diamond, Layers, Minus, Plus, Search, UserRound } from 'lucide-react'
import { DAY_MS, textWidth } from '../../atelier-project-timeline/view/project-timeline'
import { SelectField } from '../../../view-ui/SelectField'
import './timeline.css'

export type Sprint = { gid: string; name: string; start: string; end: string }
export type Task = {
  gid: string; name: string; parentGid?: string | null; assignee: { gid: string; name: string } | null
  start: string | null; due: string | null; sprints: string[]; team: string
  cost: number | null; estimate: number | null; url: string; completed: boolean; section: string
}
type Props = { showMetrics: () => void; sprints: Sprint[]; tasks: Task[]; open: (url: string) => void }
const day = (iso: string) => Date.parse(iso.slice(0, 10)) / DAY_MS
const dateLabel = (n: number) => {
  const date = new Date(n * DAY_MS)
  return `${date.getUTCMonth() + 1}/${date.getUTCDate()}`
}
const css = (values: Record<string, number | string>) => values as CSSProperties
const person = (t: Task) => t.assignee?.name || uiText('未指派')
const teamName = (t: Task) => t.team || uiText('未分類')
const tones = ['active', 'waiting', 'done', 'review', 'blocked']
const count = (n: number) => String(Math.round(n * 100) / 100)

// Only explicit workflow states establish demand. Review is team work,
// not an estimate of time remaining for the author.
function workStage(task: Task) {
  if (task.completed) return ''
  switch (task.section.trim().toLowerCase()) {
    case 'developing': return 'dev'
    case 'ready for review':
    case 'in review': return 'review'
    case 'estimation':
    case 'bugs': return 'potential'
    default: return ''
  }
}

function effort(tasks: Task[]) {
  const fields = (['cost', 'estimate'] as const).map(key => {
    const values = tasks.flatMap(t => t[key] == null ? [] : [t[key]])
    return values.length ? `${key === 'cost' ? 'Cost' : 'estimate'} ${count(values.reduce((a, b) => a + b, 0))}` : ''
  })
  const unknown = tasks.filter(t => t.cost == null && t.estimate == null).length
  return [...fields, unknown ? msg`未估 ${unknown}` : ''].filter(Boolean).join(' · ')
}

// Count each task once, even when it belongs to several sprint projects.
// A single date is a milestone. Sprint membership never implies a duration.
function place(task: Task, sprints: Sprint[]) {
  const date = task.due || task.start
  const sprint = sprints.filter(s => task.sprints.includes(s.gid)).at(-1)
    ?? sprints.find(s => date && s.start <= date && date <= s.end)
  const range = task.start && task.due && task.start <= task.due
  const outside = Boolean(sprint && date && (date < sprints[0].start || (range ? task.start! : date) > sprints.at(-1)!.end))
  const kind = outside ? 'sprint' : range ? 'range' : date ? 'marker' : sprint ? 'sprint' : 'backlog'
  const start = outside ? sprint?.start : range ? task.start : date || sprint?.start
  const end = outside ? sprint?.end : date || sprint?.end
  const when = range ? `${task.start} – ${task.due}` : task.due ? msg`${task.due} 截止` : task.start ? msg`${task.start} 開始` : sprint ? uiText('日期未定') : uiText('未排程')
  const tip = [task.name, [person(task), teamName(task), task.section, task.completed && uiText('已完成')].filter(Boolean).join(' · '),
    sprints.filter(s => task.sprints.includes(s.gid)).map(s => s.name).join(' → '), when, workStage(task) === 'review' ? uiText('待審或審查中') : effort([task])].filter(Boolean).join('\n')
  return { task, sprint, kind, tip, when, outside, from: start ? day(start) : NaN, to: end ? day(end) + 1 : NaN }
}
type Entry = ReturnType<typeof place>

function pack(entries: Entry[], x: (day: number) => number, first: number, last: number) {
  const ends: number[] = []
  const pills = entries.map(entry => {
    const { task, kind, from, to } = entry
    const marker = kind === 'marker'
    const left = marker ? x(from + 0.5) - 12 : x(Math.max(first, from)) + 4
    const bar = marker ? 24 : Math.max(24, x(Math.min(last, to)) - left - 4)
    const reach = kind === 'sprint' ? bar : Math.max(bar, Math.min(306, 54 + textWidth(teamName(task) + task.name, 13) + (task.sprints.length > 1 ? 52 : 0)))
    const boundary = Math.min(last, entry.sprint ? day(entry.sprint.end) + 1 : last)
    const reverse = marker && left + reach > x(boundary) && left + bar >= reach
    return { ...entry, left: reverse ? left + bar - reach : left, reverse, bar, reach }
  }).sort((a,b) => a.left - b.left || b.reach - a.reach).map(pill => {
    const { left, reach } = pill
    let row = 0
    while (ends[row] > left) row++
    ends[row] = left + reach + 8
    return { ...pill, row }
  })
  return { pills, rows: ends.length }
}

export default function Timeline({ sprints: input, tasks, open, showMetrics }: Props) {
  useUiLocale()
  const [query, setQuery] = useState('')
  const [team, setTeam] = useState('')
  const [work, setWork] = useState('')
  const [done, setDone] = useState(false)
  const [carry, setCarry] = useState(false)
  const [unassigned, setUnassigned] = useState(false)
  const [list, setList] = useState(false)
  const [folded, setFolded] = useState<Set<string>>(() => {
    const ids = new Set(tasks.map(t => t.assignee?.gid || ''))
    return ids.size > 4 ? ids : new Set<string>()
  })
  const [zoom, setZoom] = useState(1)
  const [width, setWidth] = useState(0)
  const chart = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const target = chart.current
    if (!target || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setWidth(target.clientWidth))
    observer.observe(target)
    return () => observer.disconnect()
  }, [])

  const sprints = [...input].sort((a,b) => a.start.localeCompare(b.start))
  const today = day(new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(new Date()))
  const first = sprints.length ? day(sprints[0].start) : today - 14
  const last = sprints.length ? Math.max(...sprints.map(s => day(s.end))) + 1 : today + 42
  const col = width < 460 ? 104 : width < 760 ? 126 : width < 1180 ? 160 : 200
  const px = Math.max(8, Math.max(11.5, (width - col - 41) / (last - first)) * zoom)
  const x = (d: number) => (d - first) * px + 20
  function centerToday() {
    if (!chart.current) return
    const space = chart.current.clientWidth - col
    const current = sprints.find(s => day(s.start) <= today && today <= day(s.end))
    // On narrow screens keep the sprint name, summary and leading labels in view.
    chart.current.scrollLeft = current && x(today + .5) - x(day(current.start)) < space - 24
      ? x(day(current.start)) - 8 : x(today + .5) - space * .4
  }
  useLayoutEffect(() => {
    if (width && today >= first && today < last) centerToday()
  }, [zoom, first, today, !!width, list])
  const ticks: number[] = []
  for (let d = first; d < last; d += px >= 48 ? 1 : 7) ticks.push(d)
  const teams = [...new Set(tasks.map(teamName))].sort()
  const tone = (task: Task) => task.team ? tones[teams.indexOf(task.team) % tones.length] : 'idle'
  const needle = query.trim().toLowerCase()
  const parents = new Set(tasks.map(t => t.parentGid).filter(Boolean))
  const results = tasks.filter(t => {
    if (!work) return done || !t.completed
    if (parents.has(t.gid)) return false
    const stage = workStage(t)
    return work === 'engineering' ? stage === 'dev' || stage === 'review' : stage === work
  }).filter(t => (!team || teamName(t) === team)
    && (!unassigned || !t.assignee) && (!carry || t.sprints.length > 1)
    && [t.name, person(t), t.section, teamName(t)].some(v => v?.toLowerCase().includes(needle))).map(t => place(t, sprints))
  const onChart = (e: Entry) => e.to > first && e.from < last
  const backlog = results.filter(e => !onChart(e))
  const groups = new Map<string, Entry[]>()
  for (const entry of results.filter(onChart)) {
    const id = entry.task.assignee?.gid || ''
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id)!.push(entry)
  }
  const people = [...groups].map(([id, entries]) => ({
    id, name: person(entries[0].task), entries, ...pack(entries, x, first, last)
  })).sort((a,b) => Number(!a.id) - Number(!b.id) || a.name.localeCompare(b.name,getLocale()))
  const chartWidth = people.reduce((w, p) => p.pills.reduce((m, pill) => Math.max(m, pill.left + pill.reach + 12), w), x(last) + 20)
  const foldedAll = people.length > 0 && people.every(p => folded.has(p.id))
  const todayX = x(today + .5)
  const inRange = today >= first && today < last
  return <div className="projects-page team-timeline" data-append-scope={JSON.stringify([query,team,work,done,carry,unassigned,list,...folded])}>
    <div className="projects-toolbar">
      <Pressable className="projects-icon-btn" onClick={showMetrics}><ChartLine size={15}/>{uiText("每月 KPI")}</Pressable>
      <label className="team-search"><Search size={15}/><Input type="search" aria-label={uiText("搜尋成員或任務")} placeholder={uiText("搜尋成員或任務")} value={query} onChange={e => setQuery(e.target.value)}/></label>
      <SelectField size="compact" variant="quiet" aria-label={uiText("團隊")} value={team} onChange={setTeam}
        options={[{ value: '', label: uiText('所有團隊') }, ...teams.map(value => ({ value, label: value }))]}/>
      <SelectField size="compact" variant="quiet" aria-label={uiText("工程投入")} value={work} onChange={setWork} options={[
        { value: '', label: uiText('全部工作') },
        { value: 'engineering', label: uiText('需工程投入') },
        { value: 'dev', label: uiText('開發中') },
        { value: 'review', label: uiText('程式碼審查') },
        { value: 'potential', label: uiText('估算與 Bug') }
      ]}/>
      <Pressable className="projects-icon-btn" aria-pressed={unassigned} onClick={() => setUnassigned(!unassigned)}><UserRound size={15}/>{uiText("未指派")}</Pressable>
      <Pressable className="projects-icon-btn" aria-pressed={carry} onClick={() => setCarry(!carry)}><Layers size={15}/>{uiText("跨 Sprint")}</Pressable>
      {!work && <Pressable className="projects-icon-btn" aria-pressed={done} onClick={() => setDone(!done)}><CircleCheckBig size={15}/>{uiText("含已完成")}</Pressable>}
      <Pressable className="projects-icon-btn" aria-pressed={list} onClick={() => setList(!list)}>{list ? uiText('返回時間軸') : msg`未排程與期間外 · ${backlog.length}`}</Pressable>
      <span className="projects-toolbar-gap"/>
      {!list && <>
        {inRange && <Pressable className="projects-icon-btn" onClick={centerToday}><CalendarDays size={15}/>{uiText("今天")}</Pressable>}
        <Pressable className="projects-icon-btn" aria-label={uiText("縮小")} disabled={zoom <= .5} onClick={() => setZoom(zoom / 2)}><Minus size={15}/></Pressable>
        <Pressable className="projects-icon-btn projects-zoom" title={uiText("重設縮放")} onClick={() => setZoom(1)}>{zoom * 100}%</Pressable>
        <Pressable className="projects-icon-btn" aria-label={uiText("放大")} disabled={zoom >= 4} onClick={() => setZoom(zoom * 2)}><Plus size={15}/></Pressable>
      </>}
    </div>
    <div className="projects-chart" ref={chart} tabIndex={0} aria-label={list ? uiText('未排程與期間外') : uiText('團隊時間軸')}
      onScroll={e => e.currentTarget.style.setProperty('--scroll-x', e.currentTarget.scrollLeft + 'px')}>
      {list ? <div className="team-backlog">
        {!backlog.length && <EmptyState as="div" className="projects-empty">{uiText("沒有未排程或期間外的任務")}</EmptyState>}
        {backlog.map(({task, tip, when}) => <Pressable key={task.gid} data-append-key={task.gid} title={tip} data-status={tone(task)} onClick={() => open(task.url)}>
          <span>{person(task)}</span><strong>{teamName(task)}</strong><span>{task.completed && '✓ '}{task.name}</span><span>{when}</span>
        </Pressable>)}
      </div> : !people.length ? <EmptyState as="div" className="projects-empty">{uiText("這段期間沒有符合條件的任務")}
        {!!backlog.length && <Button onClick={() => setList(true)}>{uiText("查看未排程與期間外的")} {backlog.length} {uiText("件任務")}</Button>}
      </EmptyState> : <div className="projects-grid" style={css({'--label-w': col + 'px', '--chart-w': chartWidth + 'px'})}>
        <div className="projects-time">
          <div className="projects-time-corner">
            <Pressable className="projects-icon-btn" onClick={() => setFolded(foldedAll ? new Set() : new Set(people.map(p => p.id)))}>
              {foldedAll ? <ChevronRight size={15}/> : <ChevronDown size={15}/>}{foldedAll ? uiText('全部展開') : uiText('全部收合')}
            </Pressable>
            <span>{people.filter(p => p.id).length} {uiText("人 ·")} {results.length - backlog.length} {uiText("件")}</span>
          </div>
          <div className="projects-time-scale">
            {sprints.map(s => <span className="projects-month" key={s.gid} title={s.name}
              style={css({'--at': x(day(s.start)) + 'px', '--next': x(day(s.end)+1) + 'px', '--title-w': Math.min(188,(day(s.end)+1-day(s.start))*px - 6)+'px'})}>{s.name}</span>)}
            {ticks.filter(d => !inRange || Math.abs(x(d)-todayX) > 44).map(d => <span className="projects-week" key={d} style={{left:x(d)}}>{dateLabel(d)}</span>)}
            {inRange && <span className="projects-today-label" style={{left:todayX}} title={dateLabel(today)}>{uiText("今日")}</span>}
          </div>
        </div>
        <div className="projects-blocks">
          <div className="projects-gridlines">
            {ticks.map(d => <span key={d} style={{left:x(d)}}/>)}
            {inRange && <span className="projects-today-line" style={{left:todayX}}/>}
          </div>
          {people.map(({id, name, entries, pills, rows}) => {
            const closed = folded.has(id)
            return <div key={id} data-append-key={'team:'+id} className="projects-block" style={css({'--rows': closed ? 1 : rows + 1})}>
              <div className="projects-block-label">
                <Pressable className="team-person" aria-expanded={!closed} title={name} onClick={() => {
                  const next = new Set(folded)
                  if (closed) next.delete(id)
                  else next.add(id)
                  setFolded(next)
                }}>
                  {closed ? <ChevronRight size={14}/> : <ChevronDown size={14}/>}
                  <span className="projects-block-name">{name}</span>
                  <span className="projects-block-count">{entries.length}</span>
                </Pressable>
              </div>
              <div className="projects-track">
                {sprints.map(s => {
                  const active = entries.filter(e => e.sprint?.gid === s.gid && !e.task.completed).map(e => e.task)
                  if (!active.length) return null
                  const reviews = work ? active.filter(t => workStage(t) === 'review').length : 0
                  const summary = [msg`${active.length} 件`, reviews && msg`審查 ${reviews}`, effort(reviews ? active.filter(t => workStage(t) !== 'review') : active)].filter(Boolean).join(' · ')
                  return <span className="team-effort" key={s.gid} title={summary} style={{ left:x(day(s.start))+4, width:(day(s.end)+1-day(s.start))*px-8 }}>{summary}</span>
                })}
                {!closed && pills.map(({task, kind, tip, outside, left, row, bar, reach, reverse}) =>
                  <div key={task.gid} data-append-key={task.gid} className="projects-slot" style={{ left, top:46+34*row, width:reach }}>
                    <div className="projects-pill" data-status={tone(task)} data-kind={kind} data-reverse={reverse || undefined} data-label={bar < reach ? 'overflow' : 'inside'}
                      style={css({'--bar-w':bar+'px','--pill-x':left+'px','--shift-max':Math.max(0,bar-400)+'px'})}>
                      <span className="projects-pill-bar"/>
                      <Pressable className="projects-pill-main" title={tip} aria-label={tip} onClick={() => open(task.url)}>
                        <span className="projects-pill-label">
                          <span className="projects-pill-glyph">{task.completed ? <Check/> : kind === 'marker' ? <Diamond/> : <CalendarDays/>}</span>
                          {outside && <small>{task.due ? uiText('到期') : uiText('開始')} {dateLabel(day((task.due || task.start)!))}</small>}
                          <strong>{teamName(task)}</strong>
                          {task.sprints.length > 1 && <small>{uiText("跨 Sprint")}</small>}
                          <span className="projects-pill-title">{task.completed ? <s>{task.name}</s> : task.name}</span>
                        </span>
                      </Pressable>
                    </div>
                  </div>)}
              </div>
            </div>
          })}
        </div>
      </div>}
    </div>
    {!list && <div className="team-key"><span><i/>{uiText("依 Sprint 顯示")}</span><span><Diamond size={12}/>{uiText("單一日期")}</span>{uiText("工作量只計未完成任務，跨 Sprint 只計入最後一個 Sprint。")}</div>}
  </div>
}
