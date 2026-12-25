// Typed host bridge for rust/pace.rs. The SDK supplies the gain algorithm.
import type { BudgetProvider, BudgetSnapshot, QuotaSettings, QuotaNotice } from './shared/quota'
import { wasm } from './pace-wasm.json'

export interface PaceReading { at: number; usedPercent: number; recentPerHour: number; sustainablePerHour: number; ratio: number; coverageMs: number }
export interface QuotaReading { at: number; usedPercent: number; resetAtMs: number | null; accountKey: string | null }
export interface QuotaSample {
  at: number; providerId: string; accountKey: string | null; connected: boolean
  usedPercent: number | null; resetAtMs: number | null; sessionUsedPercent: number | null; sessionResetAtMs: number | null; error: string | null
}

type Gains = (readings: QuotaReading[]) => Array<{ gain: number; elapsedMs: number } | null>
type Verdict = { active: boolean; reading: PaceReading } | { active: false; reading: null; overCap: true }
type Frame = { samples: QuotaReading[]; usedGains: Gains; gains: ReturnType<Gains>; reading?: PaceReading }

// All calls are synchronous. Restore the previous frame on reentry or exception
// and never retain account history between calls.
let frame: Frame | undefined
const compiled = new WebAssembly.Module(Buffer.from(wasm, 'base64'))
type Event = { at: number; delta: number }
type Hour = { hour: number; peak: number }
// Only observation instances may read the poll's providers and history.
const unavailable = () => { throw new Error('No quota poll in progress') }
const noPoll = { timestamp: unavailable, sorted: unavailable, select: unavailable, sample_time: unavailable, sample_usage: unavailable, same_account: unavailable,
  weekly_usage: unavailable, weekly_reset: unavailable, cap_percent: unavailable, has_account: unavailable,
  sprint: unavailable, report_account: unavailable, report_pool: unavailable }
function eventReader(events?: Iterator<Event>) {
  let current: Event | undefined
  return {
    next_event_time() {
      const step = events!.next()
      current = step.done ? undefined : step.value
      return current?.at ?? NaN
    },
    delta: () => current!.delta
  }
}
const noReport = { query: unavailable, advance: unavailable, read: unavailable, setting: unavailable, text: unavailable,
  field: unavailable, number: unavailable, bookmark: unavailable, count: unavailable }
const instantiate = (events?: Iterator<Event>, hours?: Hour[], poll: WebAssembly.ModuleImports = noPoll, report: WebAssembly.ModuleImports = noReport) => new WebAssembly.Instance(compiled, {
  report,
  env: {
    ...poll,
    ...eventReader(events),
    publish: (hour: number, peak: number) => hours!.push({ hour, peak }),
    at: (i: number) => frame!.samples[i].at,
    used: (i: number) => frame!.samples[i].usedPercent,
    has_reset: (i: number) => frame!.samples[i].resetAtMs != null,
    reset: (i: number) => frame!.samples[i].resetAtMs!,
    prepare(n: number) {
      const active = frame!
      // Release the prior result before asking for another prefix. Keep each
      // input private because the host callback may mutate it or reenter us.
      active.gains = []
      active.gains = active.usedGains(active.samples.slice(0, n))
    },
    gain: (i: number) => frame!.gains[i]?.gain ?? 0,
    elapsed: (i: number) => frame!.gains[i]?.elapsedMs ?? 0,
    emit(at: number, usedPercent: number, recentPerHour: number, sustainablePerHour: number, ratio: number, coverageMs: number) {
      frame!.reading = { at, usedPercent, recentPerHour, sustainablePerHour, ratio, coverageMs }
    }
  }
}).exports as {
  memory: WebAssembly.Memory
  titles(): number; titles_len(): number
  report(to: number, ratio: number, pending: boolean, unread: number, met: boolean): void
  observe(now: number, checked: number, providers: number, samples: number, lowUsage: number, lowRemaining: number, surplus: number, lead: number, enabled: boolean): void
  peaks(from: number): void
  auto_starts_at(reset: number): number
  changes_since(alarm: number): number
  window(): number; minimum(): number; fire(): number; clear(): number
  default_cap(claude: boolean): number
  sample(matches: boolean, connected: boolean, used: number, at: number, now: number, latest: boolean, cap: number): number
  decide(count: number, cap: number, latched: boolean, exact: boolean, now: number): -1 | 0 | 1 | 2
}
let pace = instantiate()
export const autoStartsAt = (reset: number) => pace.auto_starts_at(reset)
export const changesSince = (alarm: number) => pace.changes_since(alarm)
export const PACE_WINDOW_MS = pace.window()
export const PACE_MIN_COVERAGE_MS = pace.minimum()
export const PACE_FIRE_RATIO = pace.fire()
export const PACE_CLEAR_RATIO = pace.clear()

// A short-lived instance keeps alarm evidence outside the shared policy.
export function hourlyPeaks(from: number, events: Iterable<Event>) {
  const hours: Hour[] = []
  const iterator = events[Symbol.iterator]()
  try {
    instantiate(iterator, hours).peaks(from)
    return hours
  } finally { iterator.return?.() }
}

const automationCapPercent = (id: string) => pace.default_cap(id.startsWith('claude'))
const providerCap = (provider: BudgetProvider) => provider.automationCapPercent ?? automationCapPercent(provider.id)

export function createPacePolicy(usedGains: Gains) {
  function evaluate(history: QuotaSample[], accountKey: string, now: number, cap: number, latched: boolean, exact: boolean, provider?: BudgetProvider['id'], order?: Uint32Array): Verdict | undefined {
    const samples: QuotaReading[] = []
    const count = order?.length ?? history.length
    // The poll supplies chronological order. Its last valid reading can settle
    // a capped account without allocating a history array or computing gains.
    const ordered = provider != null
    for (let i = 0; i < count; i++) {
      const index = ordered ? count - 1 - i : i
      const s = history[order ? order[index] : index]
      if ((ordered && s.providerId !== provider) || typeof s.usedPercent !== 'number') continue
      const action = pace.sample(s.accountKey === accountKey, s.connected, s.usedPercent, s.at, now,
        ordered && !samples.length && !exact, cap)
      if (action === 2) return { active: false, reading: null, overCap: true }
      if (action) samples.push(s as QuotaReading)
    }
    if (ordered) samples.reverse()
    else samples.sort((a, b) => a.at - b.at)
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

  function paceVerdict(samples: QuotaSample[], providerId: BudgetProvider['id'], accountKey: string, now: number, latched: boolean, cap = automationCapPercent(providerId), orderedPoll = false, order?: Uint32Array) {
    return evaluate(samples, accountKey, now, cap, latched, false, orderedPoll ? providerId : undefined, order)
  }

  const paceKey = (providerId: string, accountKey: string) => `${providerId}:${accountKey}:pace`
  function paceMessage(reading: PaceReading): string {
    const rate = (value: number) => value >= 10 ? Math.round(value) : Math.round(value * 10) / 10
    return `近 3 小時每小時用掉 ${rate(reading.recentPerHour)}%，是可持續速度（每小時 ${rate(reading.sustainablePerHour)}%）的 ${rate(reading.ratio)} 倍。新的自動工作先暫停，執行中的不受影響。`
  }
  return { paceKey, paceAt, paceVerdict, paceMessage }
}

type QuotaObservation = QuotaNotice & { active: boolean; episodeAtMs?: number }
const timeLabel = (at: number) => new Date(at).toLocaleString('zh-TW', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })

function unreadableMessage(error: string | null, minutes: number): string {
  // Keep native notifications compact; the budget view retains the complete probe error.
  const reason = /憑證已過期|token_expired/i.test(error ?? '') ? '登入憑證已過期'
    : /信任|trust this folder|Quick safety check/i.test(error ?? '') ? '資料夾未完成信任'
    : /尚未登入|not logged in|\/login/i.test(error ?? '') ? '帳號尚未登入' : '未取得用量'
  return `已連續 ${minutes} 分鐘讀不到額度：${reason}。打開額度查看處理方式。`
}

export function createObservationPolicy(usedGains: Gains) {
  const { paceKey, paceMessage, paceVerdict } = createPacePolicy(usedGains)
  function quotaObservations(snapshot: BudgetSnapshot, settings: QuotaSettings, now = Date.now(), history: QuotaSample[] = [],
    latched: ReadonlySet<string> = new Set()): QuotaObservation[] {
    const out: QuotaObservation[] = []
    let provider: BudgetProvider
    let order: Uint32Array | undefined
    const usage = (connected: boolean, used?: number | null) => connected && typeof used === 'number' ? used : NaN
    const instance = instantiate(undefined, undefined, {
      timestamp: (i: number) => history[i].at,
      sorted(ptr: number, count: number) { order = new Uint32Array(instance.memory.buffer, ptr, count) },
      select(i: number) { provider = snapshot.providers[i]; return !provider.closing },
      sample_time: (i: number) => history[i].providerId === provider.id ? history[i].at : NaN,
      sample_usage: (i: number) => usage(history[i].connected, history[i].usedPercent),
      same_account: (i: number) => !!history[i].accountKey && history[i].accountKey === provider.accountKey,
      weekly_usage: () => usage(provider.connected, provider.weekly?.usedPercent),
      weekly_reset: () => typeof provider.weekly?.resetAtMs === 'number' ? provider.weekly.resetAtMs : NaN,
      cap_percent: () => providerCap(provider),
      has_account: () => !!provider.accountKey,
      sprint: () => !!provider.sprint?.active,
      report_account(since: number, unreadable: number, releaseAll: number, releaseOther: number, eligible: number, pace: number, lowUsage: number, lowRemaining: number, surplus: number) {
        const { id, name: accountName, accountKey, error } = provider
        const episodeAtMs = Number.isNaN(since) ? undefined : since
        const empty = { accountName, usedPercent: null, remainingPercent: null, resetAtMs: null }
        out.push({ ...empty, key: id + ':unreadable', rule: 'unreadable', active: !!unreadable, episodeAtMs,
          message: unreadableMessage(error, Math.floor((now - (episodeAtMs ?? now)) / 60_000)) })
        const key = paceKey(id, accountKey!)
        for (const latch of latched) {
          if (latch.startsWith(id + ':') && latch.endsWith(':pace') && (releaseAll || (releaseOther && latch !== key)))
            out.push({ ...empty, key: latch, rule: 'pace', active: false })
        }
        if (!eligible) return
        const { usedPercent, resetAtMs } = provider.weekly!
        const details = { accountName, usedPercent, remainingPercent: 100 - usedPercent, resetAtMs: resetAtMs! }
        if (pace) {
          const verdict = paceVerdict(history, id, accountKey!, now, latched.has(key), providerCap(provider), true, order)
          if (verdict) out.push({ ...details, key, rule: 'pace', active: verdict.active, episodeAtMs: now,
            ...(verdict.reading ? { message: paceMessage(verdict.reading) } : {}) })
        }
        const flags = { lowUsage, lowRemaining, surplus }
        for (const rule of Object.keys(flags) as (keyof typeof flags)[])
          out.push({ ...details, key: id + ':' + accountKey + ':' + rule, rule, active: !!flags[rule] })
      },
      report_pool(percent: number, reset: number, exhaust: number, coverageMs: number, active: number) {
        const nextReset = Number.isNaN(reset) ? null : reset
        const exhaustAt = Number.isNaN(exhaust) ? null : exhaust
        out.push({ key: 'pool:poolLow', accountName: '所有帳號', rule: 'poolLow', active: !!active,
          usedPercent: null, remainingPercent: percent, resetAtMs: nextReset, exhaustAtMs: exhaustAt, episodeAtMs: nextReset ?? now,
          message: `可用自動化額度剩 ${Math.round(percent)}%` + (exhaustAt == null ? '。' : `；照近 ${Math.round(coverageMs / 3_600_000 * 10) / 10} 小時的用量，約 ${timeLabel(exhaustAt)} 用完。`) + (nextReset == null ? '' : `最早 ${timeLabel(nextReset)} 重設。`) })

      }
    })
    instance.observe(now, snapshot.checkedAt, snapshot.providers.length, history.length,
      settings.lowUsageEnabled ? settings.lowUsagePercent : NaN, settings.lowRemainingEnabled ? settings.lowRemainingPercent : NaN,
      settings.surplusEnabled ? settings.surplusPercent : NaN, settings.leadHours, settings.lowRemainingEnabled)
    return out
  }
  function quotaNotices(snapshot: BudgetSnapshot, settings: QuotaSettings, now = Date.now(), history: QuotaSample[] = []): QuotaNotice[] {
    return quotaObservations(snapshot, settings, now, history).filter(item => item.active).map(({ active: _, episodeAtMs: __, ...notice }) => notice)
  }


  return { quotaObservations, quotaNotices }
}

type Evidence = {
  alarm: { providerId: string; accountKey: string; since: number }
  db: { prepare(sql: string): { all(...params: number[]): unknown[]; iterate?(...params: number[]): Iterable<unknown> } }
  timeZone: string
  settingModifiedAt(file: string): number
  ledgerCoverage(from: number, to: number): { coverage: number | null; scanPending: boolean; scanBacklogBytes: number; met: boolean }
}

// Report instances own their cursor and output. Keep strings on the host to
// preserve JS UTF-16, Intl dates and exact decimal rounding at ties.
export function renderSnapshot({ alarm, db, timeZone, settingModifiedAt, ledgerCoverage }: Evidence): string {
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const formats = [String, (n: number) => n.toFixed(1), Math.round, Math.ceil, clock.format]
  const ledger = ledgerCoverage(alarm.since - PACE_WINDOW_MS, alarm.since)
  let cursor: Iterator<unknown> | undefined, row: Record<string, unknown> = alarm
  function close() {
    const current = cursor
    cursor = undefined
    current?.return?.()
  }
  const chunks: string[] = [], parts: string[] = []
  function flush() {
    chunks.push(parts.join(''))
    parts.length = 0
  }
  function append(text: string) {
    if (parts.push(text) >= 512) flush()
  }
  let bookmark = 0
  // Only static literals and SQL cross from Rust. Discard this cache with the report.
  const literals = new Map<number, string>()
  function literal(ptr: number, size: number): string {
    const id = ptr + size * 0x100000000
    let value = literals.get(id)
    if (value === undefined) {
      value = Buffer.from(instance.memory.buffer, ptr, size).toString('utf8')
      literals.set(id, value)
    }
    return value
  }
  const instance = instantiate(undefined, undefined, noPoll, {
    query(ptr: number, size: number, args: number, count: number) {
      close()
      const statement = db.prepare(literal(ptr, size))
      const params = new Float64Array(instance.memory.buffer, args, count)
      // Old hosts expose only all(). Never retry a partially consumed cursor.
      cursor = (statement.iterate ? statement.iterate(...params) : statement.all(...params))[Symbol.iterator]()
    },
    advance() {
      const step = cursor!.next()
      row = step.value
      return !step.done
    },
    read: (ptr: number, size: number) => row[literal(ptr, size)],
    setting(ptr: number, size: number) {
      try { return settingModifiedAt(literal(ptr, size)) } catch { return NaN }
    },
    text: (ptr: number, size: number) => append(literal(ptr, size)),
    field: (ptr: number, size: number, fallback: number, length: number) =>
      append(String(row[literal(ptr, size)] ?? literal(fallback, length))),
    number: (value: number, format: number) => append(String(formats[format](value))),
    bookmark() { flush(); bookmark = chunks.length; chunks.push('') },
    count: (n: number) => { chunks[bookmark] = String(n) }
  })
  try {
    instance.report(alarm.since, ledger.coverage ?? NaN, ledger.scanPending, ledger.scanBacklogBytes, ledger.met)
    flush()
    return chunks.join('')
  } finally { close() }
}


export const titles = JSON.parse(Buffer.from(pace.memory.buffer, pace.titles(), pace.titles_len()).toString()) as Record<QuotaNotice['rule'], string>
