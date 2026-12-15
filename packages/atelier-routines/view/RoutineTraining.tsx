import { Pressable } from '../../../view-ui/Controls'
import { PageHeader } from '../../../view-ui/Layout'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronLeft, Pause, Play, SkipForward, Square } from 'lucide-react'
import type { Routine, RoutineRun, RoutineStep } from '../src/contracts/routines'
import { countdownLabel, isGuidedCheck, segmentsFor, type Segment } from './routine-rules'
import { moveInfo } from './moves'
import { RoutineHologram } from './hologram/RoutineHologram'

const TICK_MS = 200

export interface SegmentClock {
  index: number
  /** Seconds left in the segment at `index`. */
  left: number
  paused: boolean
  finished: boolean
  togglePause(): void
  /** Ends the segment now. */
  skip(): void
  restart(): void
}

/** The guided countdown: runs on the device clock, segment after segment; `onFinish` fires once when the last one ends.
 * `onSegmentEnd` fires for each segment that ran out (not for one skipped). Pause, skip and restart are local. */
export function useSegmentClock(segments: readonly Segment[], onFinish: () => void, onSegmentEnd?: (segment: Segment, index: number) => void): SegmentClock {
  // Whole milliseconds, so the countdown never drifts on float sums.
  const span = (index: number) => index < segments.length ? segments[index].seconds * 1000 : 0
  const [state, setState] = useState(() => ({ index: 0, leftMs: span(0), paused: false }))
  const finish = useRef(onFinish); finish.current = onFinish
  const ended = useRef(onSegmentEnd); ended.current = onSegmentEnd
  const fired = useRef(false)
  // Segments before `seen` are reported; `skipped` ones were ended by 跳過.
  const seen = useRef(0)
  const skipped = useRef(new Set<number>())
  const finished = state.index >= segments.length
  useEffect(() => {
    if (state.paused || finished) return
    let last = Date.now()
    const timer = setInterval(() => {
      const now = Date.now()
      const elapsed = now - last
      last = now
      setState(current => {
        if (current.paused || current.index >= segments.length) return current
        let { index, leftMs } = current
        leftMs -= elapsed
        while (leftMs <= 0 && index < segments.length) {
          index += 1
          leftMs = index < segments.length ? leftMs + segments[index].seconds * 1000 : 0
        }
        return { ...current, index, leftMs: Math.max(0, leftMs) }
      })
    }, TICK_MS)
    return () => clearInterval(timer)
  }, [state.paused, finished, segments])
  useEffect(() => {
    if (state.index < seen.current) { seen.current = state.index; return }
    for (let i = seen.current; i < state.index && i < segments.length; i++) if (!skipped.current.has(i)) ended.current?.(segments[i], i)
    seen.current = state.index
  }, [state.index, segments])
  useEffect(() => {
    if (!finished || fired.current) return
    fired.current = true
    finish.current()
  }, [finished])
  const togglePause = useCallback(() => setState(current => ({ ...current, paused: !current.paused })), [])
  const skip = useCallback(() => setState(current => {
    skipped.current.add(current.index)
    const index = current.index + 1
    return { ...current, index, leftMs: index < segments.length ? segments[index].seconds * 1000 : 0 }
  }), [segments])
  const restart = useCallback(() => { fired.current = false; seen.current = 0; skipped.current.clear(); setState({ index: 0, leftMs: segments.length ? segments[0].seconds * 1000 : 0, paused: false }) }, [segments])
  return { index: state.index, left: state.leftMs / 1000, paused: state.paused, finished, togglePause, skip, restart }
}

type Props = {
  routine: Routine
  run: RoutineRun
  step: RoutineStep
  onBack: () => void
  /** The countdown reached its end (once per run-through); a guided check step only when no item was skipped. */
  onFinished: () => void
  /** A guided check step's item ran its full time. */
  onItemDone?: (itemId: string) => void
  /** 繼續：收操 — back to the checklist, or the done screen when nothing is left. */
  onContinue: () => void
}

/** Guided training (canvas board 4): 5 s ready, then work/rest per move and round, with the hologram showing the move
 * (rest previews the next one). A guided check step works its open items one after another; each one that runs out is ticked.
 * The timer runs here; finishing calls `routine.finishStep` through `onFinished`. */
export function RoutineTraining({ routine, run, step, onBack, onFinished, onItemDone, onContinue }: Props) {
  const guided = isGuidedCheck(step)
  // Items ticked when this run-through started; ticks made during it never reshape the segments.
  const startChecked = useRef<ReadonlySet<string>>(new Set(run.checked))
  const [attempt, setAttempt] = useState(0)
  const segments = useMemo(() => segmentsFor(step, startChecked.current), [attempt, step.id, step.kind, step.minutes, JSON.stringify(step.interval), JSON.stringify(step.items)]) // eslint-disable-line react-hooks/exhaustive-deps
  const [skippedItems, setSkippedItems] = useState<ReadonlySet<string>>(() => new Set())
  const clockState = useSegmentClock(segments,
    () => { if (!guided || !skippedItems.size) onFinished() },
    entry => { if (guided && entry.kind === 'work' && entry.itemId) onItemDone?.(entry.itemId) })
  const { index, left, paused, finished } = clockState
  const interval = step.kind === 'interval' ? step.interval : undefined
  const segment: Segment | undefined = segments[Math.min(index, segments.length - 1)]
  const remaining = finished ? 0 : left + segments.slice(index + 1).reduce((sum, entry) => sum + entry.seconds, 0)
  const works = segments.map((entry, i) => ({ entry, i })).filter(({ entry }) => entry.kind === 'work')
  const doneWorks = works.filter(({ i }) => finished || i < index).length
  const position = run.steps.findIndex(entry => entry.id === step.id)
  const next = run.steps.slice(position + 1).find(entry => run.stepStates[entry.id] !== 'done' && run.stepStates[entry.id] !== 'skipped') ?? null
  const fill = (entry: Segment, i: number) => finished || i < index ? 100 : i === index ? Math.round((1 - left / entry.seconds) * 100) : 0
  // One pill per item; items ticked before this run-through are not timed again and show full.
  const itemPills = guided ? step.items.map(item => {
    const at = works.find(({ entry }) => entry.itemId === item.id)
    return { id: item.id, pct: at ? fill(at.entry, at.i) : 100, current: Boolean(at && !finished && at.i === index) }
  }) : []
  const skip = () => {
    if (guided && segment?.kind === 'work' && segment.itemId) { const id = segment.itemId; setSkippedItems(current => new Set([...current, id])) }
    clockState.skip()
  }
  const restart = () => {
    startChecked.current = new Set(run.checked)
    setSkippedItems(new Set())
    setAttempt(current => current + 1)
    clockState.restart()
  }
  const summary = interval ? `${interval.rounds} 輪、${interval.rounds * interval.moves.length} 個動作。`
    : guided ? `${step.items.length} 個動作${skippedItems.size ? `，跳過 ${skippedItems.size} 個` : ''}。` : ''

  return <section className="rt-flow rt-train" aria-label={`${step.title}跟練`}>
    <PageHeader className="rt-head">
      <Pressable type="button" className="rt-icon" aria-label="回到清單" title="回到清單" onClick={onBack}><ChevronLeft size={20} aria-hidden="true"/></Pressable>
      <div className="rt-head-text">
        <h1>{step.title}</h1>
        <p>{routine.title} · 第 {run.week} 週{interval ? ` · ${interval.rounds} 輪` : ''}</p>
      </div>
      <span className="rt-head-end">剩 {countdownLabel(remaining)}</span>
    </PageHeader>
    {interval && <div className="rt-pills" role="img" aria-label={`已完成 ${doneWorks} / ${works.length} 個動作`}>
      {Array.from({ length: interval.rounds }, (_, round) => <div key={round} className="rt-pill-round">
        {works.filter(({ entry }) => entry.round === round).map(({ entry, i }) =>
          <div key={i} className="rt-pill" data-current={(!finished && i === index) || undefined}><i style={{ width: `${fill(entry, i)}%` }}/></div>)}
      </div>)}
    </div>}
    {guided && <div className="rt-pills" role="img" aria-label={`已完成 ${itemPills.filter(pill => pill.pct === 100).length} / ${itemPills.length} 個動作`}>
      <div className="rt-pill-round">
        {itemPills.map(pill => <div key={pill.id} className="rt-pill" data-current={pill.current || undefined}><i style={{ width: `${pill.pct}%` }}/></div>)}
      </div>
    </div>}
    {(interval || guided) && segment && <Stage segment={segment} name={guided ? itemTitle(step, segment) : moveInfo(segment.move).name} paused={paused} finished={finished}/>}
    {!finished && segment
      ? <>
        <Countdown segment={segment} left={left} interval={interval} guided={guided} step={step} segments={segments} index={index}/>
        <div className="rt-controls">
          <Pressable type="button" className="rt-secondary" onClick={skip}><SkipForward size={16} aria-hidden="true"/>跳過</Pressable>
          <Pressable type="button" className="rt-primary" onClick={clockState.togglePause}>
            {paused ? <Play size={18} fill="currentColor" aria-hidden="true"/> : <Pause size={18} fill="currentColor" aria-hidden="true"/>}{paused ? '繼續' : '暫停'}
          </Pressable>
          <Pressable type="button" className="rt-secondary" onClick={onBack}><Square size={14} aria-hidden="true"/>結束</Pressable>
        </div>
      </>
      : <section className="rt-finished" aria-live="polite">
        <span className="rt-badge"><Check size={20} strokeWidth={3} aria-hidden="true"/></span>
        <h2>{step.title}做完了</h2>
        <p>{summary}{next ? `下一步：${next.title} ${next.minutes} 分。` : skippedItems.size ? '' : '每一步都做了。'}</p>
        <div className="rt-finished-actions">
          <Pressable type="button" className="rt-secondary" onClick={restart}>重來</Pressable>
          {/* An item skipped leaves the step open: back to the list, where it can be ticked or the step skipped. */}
          {skippedItems.size
            ? <Pressable type="button" className="rt-primary" onClick={onBack}>回到清單</Pressable>
            : <Pressable type="button" className="rt-primary" onClick={onContinue}>{next ? `繼續：${next.title}` : '看今天的結果'}</Pressable>}
        </div>
      </section>}
  </section>
}

const itemTitle = (step: RoutineStep, segment: Segment) => step.items.find(item => item.id === segment.itemId)?.title ?? moveInfo(segment.move).name

function Stage({ segment, name, paused, finished }: { segment: Segment; name: string; paused: boolean; finished: boolean }) {
  const mode = paused || finished ? 'paused' : segment.kind === 'work' ? 'work' : 'preview'
  const chip = finished ? '做完了' : paused ? '已暫停' : segment.kind === 'work' ? '跟著做' : '下一個動作預覽'
  return <div className="rt-stage">
    <RoutineHologram move={segment.move} mode={mode} label={`全息示範：${name}`}/>
    <span className="rt-stage-chip">{chip}</span>
  </div>
}

function Countdown({ segment, left, interval, guided, step, segments, index }: {
  segment: Segment; left: number; interval: RoutineStep['interval']; guided: boolean; step: RoutineStep; segments: readonly Segment[]; index: number
}) {
  const work = segment.kind === 'work', rest = segment.kind === 'rest'
  let kicker: string, title: string, cue: string, nextLine = ''
  if (guided) {
    const name = itemTitle(step, segment)
    kicker = work ? `動作 ${segment.index + 1} / ${step.items.length}` : '準備'
    title = work ? name : `第一個：${name}`
    cue = (segment.move ? moveInfo(segment.move).cue : '') || step.note || ''
    const following = segments.slice(index + 1).find(entry => entry.kind === 'work')
    nextLine = work ? following ? `下一個：${itemTitle(step, following)}` : '最後一個動作' : `${segments.filter(entry => entry.kind === 'work').length} 個動作接著做，中間不休息`
  } else if (interval) {
    const name = moveInfo(segment.move).name
    kicker = work ? `第 ${segment.round + 1} 輪 · 動作 ${segment.index + 1} / ${interval.moves.length}` : rest ? '休息' : '準備'
    title = work ? name : rest ? `下一個：${name}` : `第一個：${name}`
    cue = moveInfo(segment.move).cue
    if (work) {
      const following = segments.slice(index + 1).find(entry => entry.kind === 'work')
      nextLine = following ? `下一個：${moveInfo(following.move).name}${following.round !== segment.round ? `（第 ${following.round + 1} 輪）` : ''}` : '最後一個動作'
    } else if (rest) nextLine = `休息完接著做 ${interval.workSeconds} 秒`
    else nextLine = `每個動作 ${interval.workSeconds} 秒，中間休息 ${interval.restSeconds} 秒`
  } else {
    kicker = segment.kind === 'ready' ? '準備' : '計時'
    title = step.title
    cue = step.note ?? ''
  }
  const seconds = Math.max(0, Math.ceil(left))
  return <section className="rt-count" data-kind={segment.kind}>
    <span className="rt-kicker" aria-live="polite">{kicker}</span>
    <span className="rt-number" role="timer" aria-label={`剩 ${seconds} 秒`}>{seconds > 99 ? countdownLabel(seconds) : seconds}</span>
    <h2 aria-live="polite">{title}</h2>
    <p className="rt-cue">{cue}</p>
    <p className="rt-next">{nextLine}</p>
  </section>
}
