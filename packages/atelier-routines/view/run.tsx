import { mountView } from './bridge'
import { RoutineFlow } from './RoutineFlow'
import './theme.css'

mountView(({ params }, client, bridge) => {
  const { routineId, date, today, at } = params
  if (!routineId || !date) return null
  const clock = at ? Number(at) : Date.now()
  return <RoutineFlow key={JSON.stringify([routineId, date])} client={client} routineId={routineId} date={date}
    today={today === 'true'} at={Number.isFinite(clock) ? clock : Date.now()} onClose={() => bridge.emit('back')}/>
})
