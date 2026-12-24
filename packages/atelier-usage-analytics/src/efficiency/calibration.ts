/** Reconstruct forecasts at intake, independently of delivery credit and retries. */
export const DAY_MS = 86_400_000
const MIN_HISTORY = 10
const NEIGHBORS = 8
const dimensions = ['effort', 'uncertainty', 'scope', 'verification'] as const
type Dimensions = Record<typeof dimensions[number], number>
export interface Sample extends Partial<Dimensions> {
  id: string
  project: string | null
  workflow: string | null
  points: number
  created: number
  assessed: number | null
  credited: number | null
  lastAt: number
  actual: number
}
export interface CalibrationRow {
  taskId: string
  title: string
  points: number
  calibratedPoints: number
  samples: number
  expected: number
  actual: number
  excess: number
  rework: number
  retry: number
  unclassified: number
  step: string | null
  stepTokens: number
}
export interface DeliveryDay { at: number; points: number; tokens: number; tasks: number; perPoint: number | null }
export interface Calibration {
  eligible: number
  evaluated: number
  actual: number
  expected: number
  baselineWape: number | null
  wape: number | null
  overruns: number
  activeOverruns: number
  activeEvaluated: number
  rows: CalibrationRow[]
  active: CalibrationRow[]
  trend: DeliveryDay[]
}

function valid(s: Sample): boolean {
  return s.points > 0 && s.points <= 9 && s.created > 0 && s.assessed != null && s.assessed >= s.created &&
    (s.credited == null || s.assessed < s.credited) &&
    dimensions.every(k => Number.isInteger(s[k]) && s[k]! >= 0 && s[k]! <= 2) &&
    dimensions.reduce((n,k) => n + s[k]!, 1) === s.points
}

function distance(s: Sample, t: Sample) {
  // A different workflow or project costs one full dimension. Total points
  // also matter: tasks of equal size can have quite different risk profiles.
  return Math.abs(s.points - t.points) + (s.workflow === t.workflow ? 0 : 2) +
    (s.project === t.project ? 0 : 2) +
    dimensions.reduce((n,k) => n + Math.abs(s[k]! - t[k]!), 0)
}

function medianRate(group: Sample[]) {
  const rates = group.map(t => t.actual / t.points).sort((a,b) => a-b)
  const mid = Math.floor(rates.length / 2)
  return rates.length % 2 ? rates[mid] : (rates[mid - 1] + rates[mid]) / 2
}

export function forecast(task: Sample, history: Sample[]) {
  if (!valid(task)) return null
  const prior = history.filter(s => s.id !== task.id && s.credited != null && s.credited < task.created &&
    s.credited >= task.created - 30 * DAY_MS && s.lastAt < task.created && s.actual > 0 && valid(s))
  if (prior.length < MIN_HISTORY) return null
  const globalRate = medianRate(prior)
  const peers = prior.map(s => ({s, d: distance(s,task)}))
    .sort((a,b) => a.d - b.d || b.s.credited! - a.s.credited! || a.s.id.localeCompare(b.s.id))
    .slice(0, NEIGHBORS).map(item => item.s)
  // Shrink the small local sample toward the workspace rate. Neither actual
  // consumption nor the final delivery score of this task is a predictor.
  const rate = (medianRate(peers) + globalRate) / 2
  return { baseline: Math.round(task.points * globalRate), expected: Math.round(task.points * rate),
    calibratedPoints: task.points * rate / globalRate, samples: peers.length }
}

export function calibrate(samples: Sample[], from: number, to: number, eligible: number): Calibration {
  const rows: CalibrationRow[] = [], active: CalibrationRow[] = []
  let actual = 0, expected = 0, error = 0, baselineError = 0, evaluated = 0, activeEvaluated = 0
  const history = samples.filter(s => s.credited != null && valid(s) && s.actual > 0)
  for (const s of samples) {
    if (s.created < to - 60*DAY_MS || (s.credited != null && (s.credited < from || s.credited > to)) ||
        s.actual <= 0 || s.lastAt > to || s.assessed == null || s.assessed > to) continue
    const prediction = forecast(s, history)
    if (!prediction) continue
    const {baseline, ...estimate} = prediction
    if (s.credited !== null) {
      evaluated++
      actual += s.actual
      expected += estimate.expected
      error += Math.abs(s.actual - estimate.expected)
      baselineError += Math.abs(s.actual - baseline)
    } else activeEvaluated++
    if (s.actual <= estimate.expected) continue
    const list = s.credited !== null ? rows : active
    list.push({taskId:s.id, title:'', points:s.points, ...estimate, actual:s.actual, excess:s.actual-estimate.expected,
      rework:0, retry:0, unclassified:0, step:null, stepTokens:0})
  }
  const top = (list: CalibrationRow[], n: number) =>
    list.sort((a,b) => b.excess-a.excess || a.taskId.localeCompare(b.taskId)).slice(0,n)
  return {eligible, evaluated, actual, expected, wape:evaluated >= 5 ? error/actual : null,
    baselineWape:evaluated >= 5 ? baselineError/actual : null, overruns:rows.length, activeOverruns:active.length,
    activeEvaluated, rows:top(rows,20), active:top(active,10), trend:[]}
}

export interface LiveDelivery { at:number; points:number; tokens:number }
/** Window ends one day apart. Count covered work's tokens, but never credit it twice. */
export function deliveryTrend(live: LiveDelivery[], days:number, to:number): DeliveryDay[] {
  return Array.from({length:days}, (_,i) => {
    const at = to - (days-1-i)*DAY_MS
    const batch = live.filter(t => t.at > at-7*DAY_MS && t.at <= at)
    const points = batch.reduce((n,t) => n+t.points,0)
    const tokens = batch.reduce((n,t) => n+t.tokens,0)
    const tasks = batch.filter(t => t.points > 0).length
    return {at,points,tokens,tasks,perPoint:tasks >= 5 && points > 0 && tokens > 0 ? tokens/points : null}
  })
}
