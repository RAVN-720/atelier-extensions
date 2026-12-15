import { Pressable } from '../../../view-ui/Controls'
import { List, ListItem } from '../../../view-ui/Layout'
import { useState } from 'react'
import { Activity, CircleCheck, ListChecks, SquareCheck, Timer } from 'lucide-react'
import type { Routine, RoutineStep } from '../src/contracts/routines'
import type { RoutineClient } from './bridge'
import { clock, repeatLabel } from './schedule-format'
import { progressionLines, scheduleLine, stepListLabel } from './routine-rules'
import { useRoutineAccept, useRoutineProposals } from './useRoutine'
import './routine.css'

const KIND_ICON: Record<RoutineStep['kind'], { icon: typeof SquareCheck; label: string }> = {
  check: { icon: SquareCheck, label: '勾選' },
  timer: { icon: Timer, label: '計時' },
  interval: { icon: Activity, label: '跟練' }
}

/** A chat agent's routine proposal (canvas board 1): what it is, its steps, how it grows each week, and one action, 加入例行.
 * Changes go back through the chat, so there is no edit button. */
export function RoutineProposalCard({ routine, pending, error, onAccept }: { routine: Routine; pending: boolean; error: string; onAccept: () => void }) {
  return <article className="rt-proposal" aria-label={`例行提案：${routine.title}`}>
    <div className="rt-proposal-head">
      <span className="rt-proposal-icon"><ListChecks size={18} aria-hidden="true"/></span>
      <div className="rt-proposal-title"><strong>{routine.title}</strong><span>{scheduleLine(routine)}</span></div>
    </div>
    <List ordered className="rt-proposal-steps">
      {routine.steps.map(step => {
        const { icon: Icon, label } = KIND_ICON[step.kind]
        return <ListItem key={step.id} data-kind={step.kind}><Icon size={16} role="img" aria-label={label}/><span>{stepListLabel(step)}</span><span>{step.minutes} 分</span></ListItem>
      })}
    </List>
    {progressionLines(routine).map(line => <p key={line} className="rt-proposal-note">{line}</p>)}
    <div className="rt-proposal-actions">
      <Pressable type="button" className="rt-primary" aria-disabled={pending || undefined} onClick={() => { if (!pending) onAccept() }}>加入例行</Pressable>
    </div>
    <p className="rt-proposal-hint">想改時間或動作，直接在這裡跟我說。</p>
    {error && <p className="rt-error" role="alert">沒有加入：{error}</p>}
  </article>
}

/** The proposals this chat made, at the end of the conversation. 加入例行 turns a card into a short confirmation line. */
export function RoutineProposals({ client, chatId }: { client: RoutineClient; chatId: string }) {
  const { routines, remove } = useRoutineProposals(client, chatId)
  const accept = useRoutineAccept(client, remove)
  const [accepted, setAccepted] = useState<Routine[]>([])
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set())
  const [errors, setErrors] = useState<Record<string, string>>({})
  const shown = (routines ?? []).filter(routine => !accepted.some(entry => entry.id === routine.id))
  if (!shown.length && !accepted.length) return null
  const run = async (routine: Routine) => {
    setPending(current => new Set(current).add(routine.id)); setErrors(current => ({ ...current, [routine.id]: '' }))
    const outcome = await accept(routine)
    setPending(current => { const next = new Set(current); next.delete(routine.id); return next })
    if (outcome.ok) setAccepted(current => [...current, outcome.routine])
    else if (!outcome.busy) setErrors(current => ({ ...current, [routine.id]: outcome.error }))
  }
  return <>
    {shown.map(routine => <RoutineProposalCard key={routine.id} routine={routine} pending={pending.has(routine.id)} error={errors[routine.id] ?? ''} onAccept={() => void run(routine)}/>)}
    {accepted.map(routine => <p key={routine.id} className="rt-accepted" role="status">
      <CircleCheck size={16} aria-hidden="true"/>已加入例行：{routine.title}，{repeatLabel(routine.repeat)} {clock(routine.startMinute)} 提醒你。
    </p>)}
  </>
}
