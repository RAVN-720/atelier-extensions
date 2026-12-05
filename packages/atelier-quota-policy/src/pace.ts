import { automationCapPercent } from './shared/quota'
import type { BudgetProvider } from './shared/contracts/system'
import type { QuotaSample, QuotaReading, PaceReading } from './contracts'
export const PACE_WINDOW_MS = 3 * 3_600_000
export const PACE_MIN_COVERAGE_MS = 2 * 3_600_000
export const PACE_FIRE_RATIO = 3
export const PACE_CLEAR_RATIO = 1.5
export function createPacePolicy(usedGains: (readings: QuotaReading[]) => Array<{ gain: number; elapsedMs: number } | null>) {
const validUsed = (used: number | null | undefined): used is number => used != null && Number.isFinite(used) && used >= 0 && used <= 100
const accountSamples = (samples: QuotaSample[], accountKey: string) =>
  samples.filter(sample => sample.accountKey === accountKey && sample.connected && validUsed(sample.usedPercent)).sort((a, b) => a.at - b.at)

const paceKey = (providerId: string, accountKey: string) => `${providerId}:${accountKey}:pace`

/**
 * The pace at one sample: used % gained per hour over the window before it,
 * against what the remaining automation headroom allows until the weekly
 * reset. Null without enough coverage, a known reset, or headroom left.
 */
function paceAt(samples: QuotaSample[], providerId: BudgetProvider['id'], accountKey: string, at: number, cap = automationCapPercent(providerId)): PaceReading | null {
  const valid = accountSamples(samples, accountKey).filter(sample => sample.at <= at)
  const current = valid.at(-1)
  if (!current || current.at !== at || current.resetAtMs == null || current.resetAtMs <= at) return null
  // Readings before the window only set the high-water mark, so a flicker
  // point already reached is not counted again when the window slides.
  const gains = usedGains(valid as QuotaReading[])
  let burn = 0, coverageMs = 0
  for (let i = 1; i < valid.length; i++) {
    const step = gains[i]
    if (step && valid[i - 1].at > at - PACE_WINDOW_MS) { burn += step.gain; coverageMs += step.elapsedMs }
  }
  const headroom = cap - current.usedPercent!
  if (coverageMs < PACE_MIN_COVERAGE_MS || headroom <= 0) return null
  const recentPerHour = burn / coverageMs * 3_600_000
  const sustainablePerHour = headroom / ((current.resetAtMs - at) / 3_600_000)
  return { at, usedPercent: current.usedPercent!, recentPerHour, sustainablePerHour, ratio: recentPerHour / sustainablePerHour, coverageMs }
}

/**
 * Fires when the last two samples (two monitor ticks) both read at least 3x
 * the sustainable rate; once latched it holds until a reading drops below
 * 1.5x. Undefined: no confident reading either way, so a latch stays put.
 */
function paceVerdict(samples: QuotaSample[], providerId: BudgetProvider['id'], accountKey: string, now: number, latched: boolean, cap = automationCapPercent(providerId)):
  { active: boolean; reading: PaceReading } | { active: false; reading: null; overCap: true } | undefined {
  const valid = accountSamples(samples, accountKey).filter(sample => sample.at <= now)
  const last = valid.at(-1), previous = valid.at(-2)
  if (!last) return undefined
  if (last.usedPercent! >= cap) return { active: false, reading: null, overCap: true }
  const reading = paceAt(samples, providerId, accountKey, last.at, cap)
  if (!reading) return undefined
  if (latched) return { active: reading.ratio >= PACE_CLEAR_RATIO, reading }
  const before = previous ? paceAt(samples, providerId, accountKey, previous.at, cap) : null
  return { active: reading.ratio >= PACE_FIRE_RATIO && (before?.ratio ?? 0) >= PACE_FIRE_RATIO, reading }
}

function paceMessage(reading: PaceReading): string {
  const rate = (value: number) => value >= 10 ? Math.round(value) : Math.round(value * 10) / 10
  return `近 3 小時每小時用掉 ${rate(reading.recentPerHour)}%，是可持續速度（每小時 ${rate(reading.sustainablePerHour)}%）的 ${rate(reading.ratio)} 倍。新的自動工作先暫停，執行中的不受影響。`
}


return { paceKey, paceAt, paceVerdict, paceMessage }
}
