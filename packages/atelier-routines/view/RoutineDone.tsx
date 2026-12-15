import { Pressable } from '../../../view-ui/Controls'
import { List, ListItem, PageHeader } from '../../../view-ui/Layout'
import { Check, X } from 'lucide-react'
import type { RoutineDay } from '../src/contracts/routines'
import { longDate } from './schedule-format'
import { finishLine, weekdayChar } from './routine-rules'

type Props = {
  day: RoutineDay
  /** The day shown is today (「今天的晨間例行做完了」). */
  today: boolean
  writeError: string
  onRate: (energy: number) => void
  onBack: () => void
}

const SCORES = [1, 2, 3, 4, 5]
const LOW = 2

/** Done screen (canvas board 5): summary, this Monday–Sunday week, 現在精神如何？ 1–5, and next week's change. */
export function RoutineDone({ day, today, writeError, onRate, onBack }: Props) {
  const { routine, run, week, streak, energy, nextWeekNote } = day
  const answered = energy.filter((entry): entry is { date: string; energy: number } => entry.energy !== null)
  const twoWeeks = energy.length >= 14 && answered.length >= 14
  const low = twoWeeks && answered.every(entry => entry.energy <= LOW)
  const note = low ? `兩週都在 ${LOW} 分以下，可以調整這個例行的內容或時間。`
    : twoWeeks ? '這兩週每天完成後的精神。'
      : run.energy !== null ? `記下了。滿兩週後這裡會畫出每天的精神變化；兩週都在 ${LOW} 分以下時會提醒你。`
        : '每天按一下，兩週後看完成後的精神有沒有變好。'
  return <section className="rt-flow rt-done" aria-label={`${routine.title}完成`}>
    <PageHeader className="rt-head" data-plain>
      <div className="rt-head-text"><h1>{routine.title}</h1></div>
      <Pressable type="button" className="rt-icon" aria-label="關閉" title="關閉" onClick={onBack}><X size={18} aria-hidden="true"/></Pressable>
    </PageHeader>
    <div className="rt-body rt-done-body">
      <section className="rt-summary">
        <span className="rt-badge" data-size="large"><Check size={24} strokeWidth={3} aria-hidden="true"/></span>
        <h2>{today ? '今天' : longDate(run.date)}的{routine.title}做完了</h2>
        <p>{finishLine(run)}</p>
      </section>
      <section className="rt-section" aria-label="這週">
        <div className="rt-section-head"><h3>這週</h3>{streak > 0 && <span>連續 {streak} 天</span>}</div>
        <List ordered className="rt-week">
          {week.map(entry => {
            const isToday = entry.date === run.date
            const name = isToday ? '今天' : `週${weekdayChar(entry.date)}`
            const kind = !entry.occurs ? 'off' : entry.done === true ? 'done' : entry.done === false ? 'missed' : 'future'
            const said = kind === 'done' ? '做完' : kind === 'missed' ? '沒做' : kind === 'off' ? '不用做' : '還沒到'
            return <ListItem key={entry.date} data-today={isToday || undefined}>
              {weekdayChar(entry.date)}<span role="img" aria-label={`${name} ${said}`} data-day={kind}/>
            </ListItem>
          })}
        </List>
      </section>
      <section className="rt-section" aria-label="精神紀錄">
        <h3>現在精神如何？</h3>
        <div className="rt-energy" role="group" aria-label="精神分數 1 到 5">
          {SCORES.map(score => <Pressable key={score} type="button" aria-pressed={run.energy === score} onClick={() => onRate(score)}>{score}</Pressable>)}
        </div>
        <div className="rt-energy-scale"><span>很累</span><span>很有精神</span></div>
        {twoWeeks && <EnergyLine values={answered.slice(-14).map(entry => entry.energy)}/>}
        <p role={low ? 'alert' : undefined}>{note}</p>
        {writeError && <p className="rt-error" role="alert">沒有存到：{writeError}</p>}
      </section>
      {nextWeekNote && <section className="rt-section" aria-label="下週">
        <h3>下週</h3>
        <p>{nextWeekNote}</p>
      </section>}
    </div>
    <footer className="rt-foot">
      <Pressable type="button" className="rt-primary" onClick={onBack}>回到今天的行事曆</Pressable>
    </footer>
  </section>
}

/** Fourteen answers, 1–5, as one line. */
function EnergyLine({ values }: { values: number[] }) {
  const width = 280, height = 56, pad = 4
  const x = (i: number) => pad + (i * (width - 2 * pad)) / Math.max(1, values.length - 1)
  const y = (value: number) => height - pad - ((value - 1) / 4) * (height - 2 * pad)
  return <svg className="rt-energy-line" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label={`兩週的精神分數：${values.join('、')}`}>
    <line x1={pad} x2={width - pad} y1={y(LOW)} y2={y(LOW)} strokeDasharray="3 3" strokeWidth="1"/>
    <polyline points={values.map((value, i) => `${x(i)},${y(value)}`).join(' ')} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"/>
  </svg>
}
