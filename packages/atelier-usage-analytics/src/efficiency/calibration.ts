import { wasm } from '../policy-wasm.json'

interface DeliveryEngine {
  delivery_usage(task: number, lane: number, model: number, requests: number, input: number, write: number,
    cached: number, output: number, reasoning: number, headline: number): boolean
  delivery_task(task: number, points: number, tier: number, project: number): boolean
}
interface StepEngine {
  step_usage(record: number, model: number, subagent: number, retry: number, requests: number, input: number,
    write: number, cached: number, output: number, reasoning: number, headline: number): boolean
  step_attempt(record: number, step: number, cell: number, visit: number, task: number,
    redo: number, retained: number, known: number): boolean
}
interface WindowEngine {
  window_usage(kind: number, task: boolean, requests: number, input: number, write: number,
    cached: number, output: number, reasoning: number, headline: number): void
}
interface Engine extends StepEngine, DeliveryEngine, WindowEngine {
  memory: WebAssembly.Memory
  reserve(length: number): number
  evaluate(method: number): number
  output(): number
  fallback_total(total: number, from: number, to: number, at: number, input: number, cached: number, output: number): number
  rank_run(model: number, input: number, cache: number, output: number, at: number, account: number, group: number): number
}

const moduleBytes = new WebAssembly.Module(Buffer.from(wasm, 'base64'))
let instance: Engine | undefined

// No memory or mutable state is shared between ledger calls.
export function fallbackCounter() {
  return (new WebAssembly.Instance(moduleBytes).exports as unknown as Engine).fallback_total
}

// A ranking owns its aggregation state. Dropping the instance on success or
// error also releases the largest window and isolates reentrant host calls.
export function evaluateRanking<T>(feed: (push: Engine['rank_run']) => void): T {
  const guest = new WebAssembly.Instance(moduleBytes).exports as unknown as Engine
  feed(guest.rank_run)
  return result<T>(guest, 0)
}

// Report data lives in one instance even if a host classifier re-enters.
export function evaluateDelivery<T>(feed: (engine: DeliveryEngine) => void): T {
  const guest = new WebAssembly.Instance(moduleBytes).exports as unknown as Engine
  feed(guest)
  return result<T>(guest, 6)
}

export function evaluateSteps<T>(feed: (engine: StepEngine) => void): T {
  const guest = new WebAssembly.Instance(moduleBytes).exports as unknown as Engine
  feed(guest)
  return result<T>(guest, 7)
}

type WindowSummary = [number, Array<[number, boolean, number[], number]>]
export function evaluateWindow(feed: (engine: WindowEngine) => void): WindowSummary {
  const guest = new WebAssembly.Instance(moduleBytes).exports as unknown as Engine
  feed(guest)
  return result<WindowSummary>(guest, 8)
}

function result<T>(guest: Engine, method: number): T {
  const size = guest.evaluate(method)
  if (!size) throw new Error('Invalid usage records')
  return JSON.parse(Buffer.from(guest.memory.buffer, guest.output(), size).toString('utf8'))
}

export function evaluate<T>(method: number, capacity: number, write: (put: (n: number) => void) => void): T {
  // The writer can call a host labeler or classifier which itself needs the
  // module. Only idle instances may be reused during these nested calls.
  const guest = instance ?? new WebAssembly.Instance(moduleBytes).exports as unknown as Engine
  instance = undefined
  const bytes = capacity * 8
  if (bytes > 0x7fffffff) throw new RangeError('Usage history exceeds the Wasm address space')
  const pointer = guest.reserve(bytes)
  const data = new DataView(guest.memory.buffer, pointer, bytes)
  let offset = 0
  write(value => { data.setFloat64(offset, value, true); offset += 8 })
  if (offset < bytes) guest.reserve(offset)
  const value = result<T>(guest, method)
  if (guest.memory.buffer.byteLength <= 8 * 1024 * 1024) instance = guest
  return value
}

/** Reconstruct forecasts at intake, independently of delivery credit and retries. */
export const DAY_MS = 86_400_000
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

type Prediction = Pick<CalibrationRow, 'expected' | 'calibratedPoints' | 'samples'> & { baseline: number }
type RawRow = Pick<CalibrationRow, 'points' | 'calibratedPoints' | 'samples' | 'expected' | 'actual' | 'excess'> & { taskId: number }
type RawReport = Omit<Calibration, 'rows' | 'active' | 'trend' | 'eligible'> & { rows: RawRow[]; active: RawRow[] }

// Preserve the host locale for tie breaks without passing strings into Wasm.
function evaluateSamples<T>(method: number, samples: Sample[], from: number, to: number) {
  const names = [...new Set(samples.map(s => s.id))].sort((a, b) => a.localeCompare(b))
  const ids = new Map(names.map((name, i) => [name, i]))
  const keys = new Map<string | null, number>()
  function intern(key: string | null) {
    if (!keys.has(key)) keys.set(key, keys.size)
    return keys.get(key)!
  }
  const result = evaluate<T>(method, 2 + samples.length * 13, put => {
    put(from)
    put(to)
    for (const s of samples) {
      put(ids.get(s.id)!)
      put(intern(s.project))
      put(intern(s.workflow))
      put(s.points)
      put(s.created)
      put(s.assessed ?? NaN)
      put(s.credited ?? NaN)
      put(s.lastAt)
      put(s.actual)
      for (const key of dimensions) put(typeof s[key] === 'number' ? s[key] : NaN)
    }
  })
  return { result, names }
}

export function forecast(task: Sample, history: Sample[]) {
  return evaluateSamples<Prediction | null>(3, [task, ...history], 0, 0).result
}

export function calibrate(samples: Sample[], from: number, to: number, eligible: number): Calibration {
  const { result, names } = evaluateSamples<RawReport>(4, samples, from, to)
  const hydrate = ({ taskId, ...row }: RawRow): CalibrationRow => ({
    ...row, taskId: names[taskId], title: '', rework: 0, retry: 0, unclassified: 0, step: null, stepTokens: 0
  })
  return { ...result, eligible, rows: result.rows.map(hydrate), active: result.active.map(hydrate), trend: [] }
}

export interface LiveDelivery { at: number; points: number; tokens: number }
export function deliveryTrend(live: LiveDelivery[], days: number, to: number): DeliveryDay[] {
  return evaluate(5, 2 + live.length * 3, put => {
    put(days)
    put(to)
    for (const t of live) {
      put(t.at)
      put(t.points)
      put(t.tokens)
    }
  })
}
