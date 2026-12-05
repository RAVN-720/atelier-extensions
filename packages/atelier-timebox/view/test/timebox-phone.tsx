import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { TimeboxPanel } from '../TimeboxPanel'
import { GOOGLE_STATES, TIMEBOX_SCENARIOS, type GoogleState, type TimeboxScenario } from '../client/timebox-mock'
import { ROUTINE_SCENARIOS, type RoutineScenario } from './routine/routine-mock'
import { timeboxTestClient, timeboxTestView } from './timebox-client'

/** Preview the standalone view against the sample day without a daemon connection. */
const params = new URLSearchParams(location.search)
const scenario = TIMEBOX_SCENARIOS.find(value => value === params.get('timebox')) ?? 'focus'
const routine = ROUTINE_SCENARIOS.find(value => value === params.get('routine')) ?? 'progress'
const fixture = timeboxTestClient(scenario, undefined, { routines: routine })
const { mock } = fixture
const google = GOOGLE_STATES.find(value => value === params.get('google'))
if (google) mock.setGoogle(google)

const preview = {
  __atelierTimebox: {
    set: (value: TimeboxScenario) => mock.setScenario(value),
    scenarios: TIMEBOX_SCENARIOS,
    current: () => mock.scenario(),
    arrive: () => mock.arriveFragment(),
    google: (value: GoogleState) => mock.setGoogle(value),
    googleStates: GOOGLE_STATES
  },
  __atelierRoutine: {
    set: (value: RoutineScenario) => mock.routines?.setScenario(value),
    scenarios: ROUTINE_SCENARIOS,
    current: () => mock.routines?.scenario()
  }
}
Object.assign(window, preview)

const view = timeboxTestView(fixture, { mode: params.get('mode') === 'desktop' ? 'desktop' : 'mobile', routines: 'true' })
createRoot(document.getElementById('root')!).render(<StrictMode><TimeboxPanel view={view}/></StrictMode>)
