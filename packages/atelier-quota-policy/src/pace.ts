// Typed host bridge for rust/pace.rs. The SDK supplies the gain algorithm.
import { automationCapPercent } from './shared/quota'
import type { BudgetProvider } from './shared/contracts/system'
import type { QuotaSample, QuotaReading, PaceReading } from './contracts'
import { wasm } from './pace-wasm.json'

type Gains = (readings: QuotaReading[]) => Array<{ gain: number; elapsedMs: number } | null>
type Verdict = { active: boolean; reading: PaceReading } | { active: false; reading: null; overCap: true }
type Frame = { samples: QuotaReading[]; usedGains: Gains; gains: ReturnType<Gains>; reading?: PaceReading }

// All calls are synchronous. Restore the previous frame on reentry or exception
// and never retain account history between calls.
let frame: Frame | undefined
const compiled = new WebAssembly.Module(Buffer.from(wasm, 'base64'))
type Event = { at: number; delta: number }
type Hour = { hour: number; peak: number }
const instantiate = (events?: Event[], hours?: Hour[]) => new WebAssembly.Instance(compiled, {
  env: {
    event_time: (i: number) => events![i].at,
    delta: (i: number) => events![i].delta,
    publish: (hour: number, peak: number) => hours!.push({ hour, peak }),
    at: (i: number) => frame!.samples[i].at,
    used: (i: number) => frame!.samples[i].usedPercent,
    has_reset: (i: number) => frame!.samples[i].resetAtMs != null,
    reset: (i: number) => frame!.samples[i].resetAtMs!,
    prepare: (n: number) => { const { samples, usedGains } = frame!; frame!.gains = usedGains(samples.slice(0, n)) },
    gain: (i: number) => frame!.gains[i]?.gain ?? 0,
    elapsed: (i: number) => frame!.gains[i]?.elapsedMs ?? 0,
    emit(at: number, usedPercent: number, recentPerHour: number, sustainablePerHour: number, ratio: number, coverageMs: number) {
      frame!.reading = { at, usedPercent, recentPerHour, sustainablePerHour, ratio, coverageMs }
    }
  }
}).exports as {
  peaks(from: number, count: number): void
  window(): number; minimum(): number; fire(): number; clear(): number
  accept(matches: boolean, connected: boolean, used: number, at: number, now: number): number
  decide(count: number, cap: number, latched: boolean, exact: boolean, now: number): -1 | 0 | 1 | 2
}
let pace = instantiate()
export const PACE_WINDOW_MS = pace.window()
export const PACE_MIN_COVERAGE_MS = pace.minimum()
export const PACE_FIRE_RATIO = pace.fire()
export const PACE_CLEAR_RATIO = pace.clear()

// A short-lived instance keeps alarm evidence outside the shared policy.
export function hourlyPeaks(from: number, events: Event[]) {
  const hours: Hour[] = []
  instantiate(events, hours).peaks(from, events.length)
  return hours
}

export function createPacePolicy(usedGains: Gains) {
  function evaluate(history: QuotaSample[], accountKey: string, now: number, cap: number, latched: boolean, exact: boolean): Verdict | undefined {
    const samples = history.filter((s): s is QuotaSample & QuotaReading =>
      !!pace.accept(s.accountKey === accountKey, s.connected, typeof s.usedPercent === 'number' ? s.usedPercent : NaN, s.at, now)
    ).sort((a, b) => a.at - b.at)
    const previous = frame
    // Reentrant callbacks must not share the suspended caller's linear stack.
    const instance = previous ? instantiate() : pace
    frame = { samples, usedGains, gains: [] }
    try {
      const status = instance.decide(samples.length, cap, latched, exact, now)
      if (status === -1) return undefined
      if (status === 2) return { active: false, reading: null, overCap: true }
      return { active: status === 1, reading: frame.reading! }
    } catch (error) {
      // A throwing host import skips the Rust stack-pointer restoration.
      // Discard that instance, retaining the compiled module for the retry.
      if (instance === pace) pace = instantiate()
      throw error
    } finally { frame = previous }
  }

  function paceAt(samples: QuotaSample[], providerId: BudgetProvider['id'], accountKey: string, at: number, cap = automationCapPercent(providerId)) {
    return evaluate(samples, accountKey, at, cap, false, true)?.reading ?? null
  }

  function paceVerdict(samples: QuotaSample[], providerId: BudgetProvider['id'], accountKey: string, now: number, latched: boolean, cap = automationCapPercent(providerId)) {
    return evaluate(samples, accountKey, now, cap, latched, false)
  }

  const paceKey = (providerId: string, accountKey: string) => `${providerId}:${accountKey}:pace`
  function paceMessage(reading: PaceReading): string {
    const rate = (value: number) => value >= 10 ? Math.round(value) : Math.round(value * 10) / 10
    return `近 3 小時每小時用掉 ${rate(reading.recentPerHour)}%，是可持續速度（每小時 ${rate(reading.sustainablePerHour)}%）的 ${rate(reading.ratio)} 倍。新的自動工作先暫停，執行中的不受影響。`
  }
  return { paceKey, paceAt, paceVerdict, paceMessage }
}
