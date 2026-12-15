import { Pressable } from '../../../view-ui/Controls'
import { PageHeader } from '../../../view-ui/Layout'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronLeft } from 'lucide-react'
import type { RoutineStep } from '../src/contracts/routines'
import type { RoutineClient } from './bridge'
import { LoadingSkeleton } from './LoadingSkeleton'
import { useRoutineRun } from './useRoutine'
import { stepState } from './routine-rules'
import { RoutineChecklist } from './RoutineChecklist'
import { RoutineDone } from './RoutineDone'
import { RoutineTraining } from './RoutineTraining'
import './routine.css'

type View = { kind: 'list' } | { kind: 'train'; stepId: string } | { kind: 'done' }

type Props = {
  client: RoutineClient
  routineId: string
  date: string
  /** The day shown is today. */
  today: boolean
  /** Host clock, epoch ms. */
  at: number
  /** Back to the day (the calendar or the phone's timeline). */
  onClose: () => void
}

/**
 * One routine on one date: checklist → guided training → done screen, shared by the phone and the overlay day panel.
 * Every screen has an explicit way back; Esc goes back one screen (training → checklist → the day).
 * A finished run opens on the done screen.
 */
export function RoutineFlow({ client, routineId, date, today, at, onClose }: Props) {
  const routine = useRoutineRun(client, routineId, date)
  const { day } = routine
  const [view, setView] = useState<View | null>(null)
  // The first confirmed read decides where the flow opens; later reads never move the user.
  useEffect(() => { if (day && view === null) setView(day.run.finishedAt !== null ? { kind: 'done' } : { kind: 'list' }) }, [day, view])
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { root.current?.querySelector<HTMLElement>('.rt-head button')?.focus({ preventScroll: true }) }, [view?.kind])

  const back = useCallback(() => { if (view?.kind === 'train') setView({ kind: 'list' }); else onClose() }, [view, onClose])
  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
    event.preventDefault(); event.stopPropagation()
    back()
  }

  const finishStep = useCallback((step: RoutineStep) => {
    // A step already done (a second run-through after 重來) is not sent again.
    if (day && stepState(day.run, step.id) === 'done') return
    void routine.finishStep(step.id)
  }, [day, routine])
  const complete = useCallback(async () => {
    if (day && day.run.finishedAt === null) { const outcome = await routine.complete(); if (!outcome.ok) return }
    setView({ kind: 'done' })
  }, [day, routine])

  let body: ReactNode
  if (!day || !view) {
    body = <section className="rt-flow" aria-label="例行">
      <PageHeader className="rt-head">
        <Pressable type="button" className="rt-icon" aria-label="回到行事曆" title="回到行事曆" onClick={onClose}><ChevronLeft size={20} aria-hidden="true"/></Pressable>
        <div className="rt-head-text"/>
        </PageHeader>
      <div className="rt-body" aria-busy={!routine.error || undefined}>
        {routine.error && !day ? <p className="rt-error" role="alert">讀不到這個例行：{routine.error}</p> : <LoadingSkeleton label="例行清單"/>}
      </div>
    </section>
  } else if (view.kind === 'train' && day.run.steps.some(entry => entry.id === view.stepId)) {
    const step = day.run.steps.find(entry => entry.id === view.stepId)!
    body = <RoutineTraining routine={day.routine} run={day.run} step={step}
        onBack={() => setView({ kind: 'list' })} onFinished={() => finishStep(step)}
        onItemDone={itemId => { if (!day.run.checked.includes(itemId)) void routine.check(itemId, true) }}
        onContinue={() => {
          const left = day.run.steps.some(entry => entry.id !== step.id && stepState(day.run, entry.id) !== 'done' && stepState(day.run, entry.id) !== 'skipped')
          if (left) setView({ kind: 'list' }); else void complete()
        }}/>
  } else if (view.kind === 'done') {
    body = <RoutineDone day={day} today={today} writeError={routine.writeError} onBack={onClose} onRate={energy => void routine.rateEnergy(energy)}/>
  } else {
    body = <RoutineChecklist day={day} at={at} stale={Boolean(routine.error)} writeError={routine.writeError} onBack={onClose}
      onCheck={(itemId, done) => void routine.check(itemId, done)}
      onTrain={step => setView({ kind: 'train', stepId: step.id })}
      onSkip={step => void routine.skipStep(step.id)}
      onComplete={() => void complete()}/>
  }
  return <div ref={root} className="rt-host" onKeyDown={keyDown}>{body}</div>
}
