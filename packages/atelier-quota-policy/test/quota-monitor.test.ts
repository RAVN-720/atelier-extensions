import { createObservationPolicy } from '../src/pace'
import { usedGains } from '@atelier-main/quota-pace'
const { quotaNotices, quotaObservations } = createObservationPolicy(usedGains)
const UNREADABLE_WARN_MS = 30 * 60_000
// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createQuotaMonitor, QUOTA_POLL_MS } from '@atelier-main/quota-monitor'
import { activePaceAlarms } from '@atelier-main/quota-pace'
import { DEFAULT_QUOTA_SETTINGS } from '@atelier-shared/quota'
import { getQuotaSettings, saveQuotaSettings } from '@atelier-main/quota-settings'
import type { BudgetSnapshot } from '@atelier-shared/types'

const storedHistory = vi.hoisted(() => ({ samples: [] as import('@atelier-main/quota-history').QuotaSample[] }))
vi.mock('@atelier-main/quota-history', () => ({ appendQuotaSamples: vi.fn(), pruneQuotaHistory: vi.fn(), recentQuotaSamples: () => storedHistory.samples }))

const now = Date.UTC(2026, 9, 4)
const reset = now + 24 * 3_600_000
const settings = { ...DEFAULT_QUOTA_SETTINGS, lowUsageEnabled: true, surplusEnabled: true }
const snapshot = (used: number, resetAtMs: number | null = reset): BudgetSnapshot => ({
  automationCapPercent: 90, reservedPercent: 10, checkedAt: now, schedulablePoints: 0,
  providers: [{ id: 'codex-secondary', name: 'Account 2', accountKey: 'account2', connected: true, status: 'healthy',
    weekly: { name: 'Weekly', usedPercent: used, resetsAt: null, resetAtMs }, session: null, extraLimits: [], schedulablePoints: 0, error: null }]
})
const rules = (used: number, resetAtMs: number | null = reset) => quotaNotices(snapshot(used, resetAtMs), settings, now).filter(n => n.rule !== 'poolLow').map(n => n.rule)
const dirs: string[] = []
const directory = () => { const path = mkdtempSync(join(tmpdir(), 'quota-test-')); dirs.push(path); return path }
afterEach(() => { storedHistory.samples = []; vi.unstubAllEnvs(); vi.useRealTimers(); dirs.forEach(d => rmSync(d, { recursive: true, force: true })); dirs.length = 0 })

describe('quota reminders', () => {
  it('distinguishes used-low, remaining-low, and surplus with strict percent thresholds', () => {
    expect(rules(19)).toEqual(['lowUsage', 'surplus'])
    expect(rules(20)).toEqual(['surplus'])
    expect(rules(80)).toEqual([])
    expect(rules(81)).toEqual(['lowRemaining'])
    expect(rules(0)).toEqual(['lowUsage', 'surplus'])
    expect(rules(100)).toEqual(['lowRemaining'])
  })
  it('checks exact lead boundary and rejects expired, unknown, invalid and stale data', () => {
    expect(rules(50, reset + 1)).toEqual([])
    expect(rules(50, reset)).toEqual(['surplus'])
    for (const value of [null, now, now - 1, NaN]) expect(rules(0, value)).toEqual([])
    for (const value of [-1, 101, NaN]) expect(rules(value)).toEqual([])
    const unavailable = snapshot(0); unavailable.providers[0].connected = false
    expect(quotaNotices(unavailable, settings, now)).toEqual([])
    expect(quotaNotices(snapshot(0), settings, now + QUOTA_POLL_MS + 1)).toEqual([])
    expect(quotaNotices(snapshot(0), settings, now - 1)).toEqual([])
    expect(quotaNotices(snapshot(0), { ...settings, lowUsageEnabled: false, surplusEnabled: false }, now)).toEqual([])
    expect(quotaNotices(snapshot(99), { ...settings, lowRemainingEnabled: false }, now)).toEqual([])
  })
  it('defaults to low remaining quota, not low usage or surplus', () => {
    expect(quotaNotices(snapshot(0), DEFAULT_QUOTA_SETTINGS, now)).toEqual([])
    expect(quotaNotices(snapshot(100), DEFAULT_QUOTA_SETTINGS, now).filter(n => n.rule !== 'poolLow').map(n => n.rule)).toEqual(['lowRemaining'])
  })
  it('notifies once until measured recovery, across reset drift, missing data and restarts', async () => {
    let value = snapshot(90)
    const path = directory(), emit = vi.fn()
    const deps = { sample: async () => value, settings: () => DEFAULT_QUOTA_SETTINGS, emit, now: () => now, directory: () => path }
    const tick = createQuotaMonitor(deps)
    await tick(); await tick(); await createQuotaMonitor(deps)()
    expect(emit.mock.calls.filter(([notice]) => notice.rule !== 'poolLow')).toHaveLength(1)
    value = snapshot(95, reset + 300000)
    await tick()
    value.providers[0].connected = false
    await tick()
    value = snapshot(90, reset + 600000)
    await tick()
    expect(emit.mock.calls.filter(([notice]) => notice.rule !== 'poolLow')).toHaveLength(1)
    value = snapshot(80); await tick()
    value = snapshot(81); await createQuotaMonitor(deps)()
    expect(emit.mock.calls.filter(([notice]) => notice.rule !== 'poolLow')).toHaveLength(2)
    value.providers[0].accountKey = 'other-account'; await tick()
    expect(emit.mock.calls.filter(([notice]) => notice.rule !== 'poolLow')).toHaveLength(3)
  })
  it('migrates old reset-based receipts without repeating an active warning', async () => {
    const path = directory(), emit = vi.fn()
    writeFileSync(join(path, 'quota-notified.json'), JSON.stringify({ [`codex-secondary:account2:${reset}:lowRemaining`]: reset }))
    let value = snapshot(90, reset + 300000)
    const tick = createQuotaMonitor({ sample: async () => value, settings: () => DEFAULT_QUOTA_SETTINGS, emit, now: () => now, directory: () => path })
    await tick()
    expect(emit.mock.calls.filter(([notice]) => notice.rule !== 'poolLow')).toHaveLength(0)
    value = snapshot(80); value.checkedAt = now - QUOTA_POLL_MS - 1
    await tick()
    value = snapshot(90); await tick()
    expect(emit.mock.calls.filter(([notice]) => notice.rule !== 'poolLow')).toHaveLength(0)
    value = snapshot(80); await tick()
    value = snapshot(90); await tick()
    expect(emit.mock.calls.filter(([notice]) => notice.rule !== 'poolLow')).toHaveLength(1)
  })
  it('coalesces overlapping ticks and discards results sampled under changed settings', async () => {
    let resolve!: (value: BudgetSnapshot) => void
    let current = settings
    const sample = vi.fn(() => new Promise<BudgetSnapshot>(r => { resolve = r }))
    const emit = vi.fn(), path = directory()
    const tick = createQuotaMonitor({ sample, settings: () => current, emit, now: () => now, directory: () => path })
    const pending = tick(); await tick()
    expect(sample).toHaveBeenCalledTimes(1)
    current = { ...settings, secondaryHome: '/different' }
    resolve(snapshot(0)); await pending
    expect(emit.mock.calls.filter(([notice]) => notice.rule !== 'poolLow')).toHaveLength(0)
  })
  it('saves validated settings and reads them independently of any renderer', () => {
    vi.stubEnv('ATELIER_DATA', directory())
    expect(getQuotaSettings()).toEqual(DEFAULT_QUOTA_SETTINGS)
    const value = { ...settings, lowUsagePercent: 15, lowRemainingEnabled: false }
    saveQuotaSettings(value)
    expect(getQuotaSettings()).toEqual(value)
    expect(() => saveQuotaSettings({ ...value, leadHours: NaN })).toThrow()
    expect(() => saveQuotaSettings({ ...value, lowUsagePercent: -1 })).toThrow()
    expect(() => saveQuotaSettings({ ...value, secondaryHome: 'relative' })).toThrow()
    expect(getQuotaSettings()).toEqual(value)
  })
})

const sample = (at: number, usedPercent: number | null, accountKey = 'account2') => ({ at, providerId: 'codex-secondary', accountKey, connected: usedPercent !== null, usedPercent, resetAtMs: reset, sessionUsedPercent: null, sessionResetAtMs: null, error: usedPercent === null ? 'unreadable' : null })
it('warns at 30 unreadable minutes, rearms on a valid reading, and ignores future history', () => {
  const value = snapshot(20); value.providers[0].connected = false
  const observed = (history: ReturnType<typeof sample>[]) => quotaObservations(value, settings, now, history).find(n => n.rule === 'unreadable')!
  expect(observed([sample(now - UNREADABLE_WARN_MS + 60_000, null)]).active).toBe(false)
  expect(observed([sample(now - UNREADABLE_WARN_MS, null)])).toMatchObject({ active: true, episodeAtMs: now - UNREADABLE_WARN_MS })
  expect(observed([sample(now - UNREADABLE_WARN_MS, null), sample(now - 60_000, 20), sample(now, null)]).active).toBe(false)
  value.providers[0].connected = true
  expect(observed([sample(now - UNREADABLE_WARN_MS, null)]).active).toBe(false)
})
it.each([
  ['Claude 要求先信任額度檢查資料夾（/home/alice/.config/atelier/quota-probe/claude）；自動確認沒有成功。請在該資料夾執行一次 claude 並選擇信任。', '資料夾未完成信任'],
  ['Not logged in · Please run /login', '帳號尚未登入'],
  ['Codex 登入憑證已過期，自動更新未能恢復額度讀取；請重新登入此帳號。', '登入憑證已過期'],
  ['Claude /usage 沒有顯示本週額度。', '未取得用量'],
  [null, '未取得用量']
])('keeps unreadable notifications concise while preserving probe detail: %s', (error, reason) => {
  const value = snapshot(20)
  value.providers[0].connected = false
  value.providers[0].error = error
  const notice = quotaObservations(value, settings, now, [sample(now - UNREADABLE_WARN_MS, null)]).find(n => n.rule === 'unreadable')!
  expect(notice.message).toBe(`已連續 30 分鐘讀不到額度：${reason}。打開額度查看處理方式。`)
  expect(notice.message).not.toContain('quota-probe')
  expect(value.providers[0].error).toBe(error)
})
it('warns for low pooled automation quota with or without a burn estimate', () => {
  const value = snapshot(80, now + 48 * 3_600_000)
  const pool = quotaObservations(value, settings, now).find(n => n.rule === 'poolLow')!
  expect(pool).toMatchObject({ active: true, exhaustAtMs: null, remainingPercent: 15 / 95 * 100 })
  expect(pool.message).not.toContain('用量')
  const history = [sample(now - 2 * 3_600_000, 60), sample(now - 3_600_000, 70), sample(now, 80)]
  expect(quotaObservations(value, settings, now, history).find(n => n.rule === 'poolLow')).toMatchObject({ active: true, exhaustAtMs: now + 1.5 * 3_600_000 })
})
it('warns by ETA above the percentage threshold, excluding reset and account-change pairs', () => {
  const value = snapshot(50, now + 48 * 3_600_000)
  const pool = (history: ReturnType<typeof sample>[]) => quotaObservations(value, settings, now, history).find(n => n.rule === 'poolLow')!
  expect(pool([sample(now - 3_600_000, 40), sample(now, 50)])).toMatchObject({ active: true, exhaustAtMs: now + 4.5 * 3_600_000 })
  expect(pool([sample(now - 3_600_000, 90), sample(now, 50)])).toMatchObject({ active: false, exhaustAtMs: null })
  expect(pool([sample(now - 3_600_000, 40, 'old'), sample(now, 50)])).toMatchObject({ active: false, exhaustAtMs: null })
  expect(pool([sample(now - 30 * 60_000, 40), sample(now, 50)])).toMatchObject({ active: false, exhaustAtMs: null })
  value.providers[0].weekly!.resetAtMs = now + 3_600_000
  expect(pool([sample(now - 3_600_000, 40), sample(now, 50)])).toMatchObject({ active: false, exhaustAtMs: null })
})
it('latches pooled warnings once across restarts and preserves new receipt keys', async () => {
  let value = snapshot(85)
  const path = directory(), emit = vi.fn()
  writeFileSync(join(path, 'quota-notified.json'), JSON.stringify({ 'pool:poolLow': reset, 'codex-secondary:unreadable': now }))
  const deps = { sample: async () => value, settings: () => DEFAULT_QUOTA_SETTINGS, emit, now: () => now, directory: () => path }
  await createQuotaMonitor(deps)()
  expect(emit.mock.calls.filter(([notice]) => notice.rule === 'poolLow')).toHaveLength(0)
  value = snapshot(10); await createQuotaMonitor(deps)()
  value = snapshot(85); await createQuotaMonitor(deps)(); await createQuotaMonitor(deps)()
  expect(emit.mock.calls.filter(([notice]) => notice.rule === 'poolLow')).toHaveLength(1)
})
it('latches unreadable episodes across restarts and rearms after a readable sample', async () => {
  let value = snapshot(40); value.providers[0].connected = false
  storedHistory.samples = [sample(now - UNREADABLE_WARN_MS, null)]
  const path = directory(), emit = vi.fn()
  const deps = { sample: async () => value, settings: () => DEFAULT_QUOTA_SETTINGS, emit, now: () => now, directory: () => path }
  await createQuotaMonitor(deps)(); await createQuotaMonitor(deps)()
  expect(emit).toHaveBeenCalledTimes(1)
  value = snapshot(40); await createQuotaMonitor(deps)()
  value.providers[0].connected = false
  storedHistory.samples = [sample(now - 2 * UNREADABLE_WARN_MS, 40), sample(now - UNREADABLE_WARN_MS, null)]
  await createQuotaMonitor(deps)()
  expect(emit).toHaveBeenCalledTimes(2)
})

it('weights pooled capacity by each provider automation cap', () => {
  const value = snapshot(94)
  value.providers.push({ ...value.providers[0], id: 'claude', weekly: { ...value.providers[0].weekly!, usedPercent: 89 } })
  const pool = quotaObservations(value, settings, now).find(n => n.rule === 'poolLow')!
  expect(pool.remainingPercent).toBe(2 / (95 + 90) * 100)
})

// Codex 2 on 2026-11-12 (Taipei): the weekly quota went from 13% to 73% in 24 hours.
// Real 5-minute samples: minutes after 00:03 Taipei and the used % at each.
const INCIDENT_START = 1794412993779, INCIDENT_RESET = 1794990015000
const incidentMinutes = (
  '0 5 10 15 20 25 30 35 40 44 49 54 59 64 69 74 79 84 89 94 99 104 109 114 119 124 129 134 139 144 149 154 159 164 169 174 179 184 189 194 199 204 209 ' +
  '214 219 224 229 234 239 244 249 254 259 264 269 274 279 284 289 294 299 304 309 314 319 324 329 334 339 344 349 354 359 364 369 374 379 384 389 394 ' +
  '399 404 409 414 419 424 429 434 439 444 449 454 459 464 469 474 479 484 489 494 499 504 509 514 519 524 529 534 539 544 549 554 559 564 569 574 579 ' +
  '584 589 594 599 604 609 614 619 624 629 634 639 644 649 654 659 664 669 674 679 684 689 694 699 704 709 714 719 724 729 734 739 744 747 757 762 767 ' +
  '772 777 782 787 792 797 802 807 812 817 822 827 832 837 842 847 852 857 862 866 871 876 881 886 891 896 901 906 911 916 921 926 931 936 941 946 951 ' +
  '956 961 966 971 976 981 986 991 996 1001 1006 1011 1016 1021 1026 1031 1036 1041 1046 1051 1056 1061 1066 1071 1076 1081 1086 1091 1094 1099 1104 1109 ' +
  '1114 1119 1124 1129 1134 1139 1144 1149 1154 1159 1164 1169 1174 1179 1184 1189 1194 1199 1204 1205 1210 1215 1220 1225 1230 1231 1236 1241 1243 1248 ' +
  '1253 1258 1263 1268 1273 1278 1283 1288 1293 1298 1303 1308 1313 1318 1323 1324 1329 1334 1339 1344 1349 1354 1359 1364 1369 1374 1379 1384 1389 1394 ' +
  '1399 1404 1409 1414 1419 1424 1429 1434').split(' ').map(Number)
const incidentUsed = (
  '13 14 14 14 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 ' +
  '15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 ' +
  '15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 15 16 16 16 16 16 16 16 16 16 16 16 16 17 17 17 17 17 17 17 18 18 18 19 19 19 19 19 19 19 19 19 19 ' +
  '19 20 21 21 21 21 22 23 23 23 23 23 24 25 25 26 26 26 26 27 27 27 27 27 28 28 28 29 29 29 29 29 29 29 29 29 29 30 30 30 31 31 31 31 32 32 32 32 33 33 ' +
  '33 33 33 33 34 35 36 37 37 38 38 39 40 41 43 44 46 47 48 48 49 49 50 50 51 51 52 53 53 54 54 54 55 56 56 56 57 57 58 58 58 59 59 59 59 59 60 60 60 60 ' +
  '60 60 60 61 61 62 62 62 63 63 63 64 64 65 65 66 66 66 66 67 67 67 68 68 68 69 69 69 69 70 70 71 71 72 72 72 72 73 73 73 73').split(' ').map(Number)
const incident = incidentMinutes.map((minute, index) => ({ at: INCIDENT_START + minute * 60_000, used: incidentUsed[index] }))
const taipei = (at: number) => new Date(at).toLocaleString('en-GB', { timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })

describe('pace alarm', () => {
  const paceSample = (at: number, usedPercent: number, accountKey = 'account2', resetAtMs = INCIDENT_RESET) => ({ ...sample(at, usedPercent, accountKey), resetAtMs })
  it('recovers from repeated host errors and isolates nested Wasm calls', () => {
    const history = [0, 1, 2, 3].map(hour => paceSample(INCIDENT_START + hour * 3_600_000, hour * 5))
    const check = (policy: ReturnType<typeof createObservationPolicy>) =>
      policy.quotaObservations(paceSnapshot(history[3].at, 15), settings, history[3].at, history).find(row => row.rule === 'pace')
    const error = new Error('gain provider failed')
    const failed = createObservationPolicy(() => { throw error })
    const healthy = createObservationPolicy(usedGains)
    const expected = check(healthy)
    expect(expected?.active).toBe(true)
    for (let i = 0; i < 300; i++) expect(() => check(failed)).toThrow(error)
    expect(check(healthy)).toEqual(expected)
    const nested = createObservationPolicy(readings => {
      expect(() => check(failed)).toThrow(error)
      expect(check(healthy)).toEqual(expected)
      return usedGains(readings)
    })
    expect(check(nested)).toEqual(expected)
    expect(check(healthy)).toEqual(expected)
  })

  const paceSnapshot = (at: number, used: number, accountKey = 'account2', resetAtMs = INCIDENT_RESET): BudgetSnapshot => {
    const value = snapshot(used, resetAtMs)
    value.checkedAt = at; value.providers[0].accountKey = accountKey
    return value
  }
  // Replays readings through the monitor the way the 5-minute tick sees them.
  function monitor(path = directory()) {
    let clock = 0, value = paceSnapshot(0, 0)
    const emit = vi.fn(), released = vi.fn()
    const deps = { sample: async () => value, settings: () => DEFAULT_QUOTA_SETTINGS, emit, released, now: () => clock, directory: () => path }
    let tick = createQuotaMonitor(deps)
    const read = async (at: number, used: number, accountKey = 'account2', resetAtMs = INCIDENT_RESET, sprint = false) => {
      storedHistory.samples.push(paceSample(at, used, accountKey, resetAtMs))
      clock = at; value = paceSnapshot(at, used, accountKey, resetAtMs)
      if (sprint) value.providers[0].sprint = { active: true, source: 'manual', until: resetAtMs, autoStartsAt: null, blocked: null }
      await tick()
    }
    const paceNotices = () => emit.mock.calls.map(([notice]) => notice).filter(notice => notice.rule === 'pace')
    return { path, emit, released, read, paceNotices, restart: () => { tick = createQuotaMonitor(deps) } }
  }

  it('fires around 13:00 Taipei on the 11-12 replay, once, and keeps the brake on', async () => {
    const run = monitor()
    let firedAt: number | null = null
    for (const reading of incident) {
      await run.read(reading.at, reading.used)
      if (firedAt == null && run.paceNotices().length) firedAt = reading.at
    }
    expect(taipei(firedAt!)).toBe('12/11, 12:45')
    expect(run.paceNotices()).toHaveLength(1)
    expect(run.paceNotices()[0].message).toMatch(/^近 3 小時每小時用掉 .+%，是可持續速度（每小時 .+%）的 .+ 倍。/)
    expect(activePaceAlarms(run.path)).toEqual([{ key: 'codex-secondary:account2:pace', providerId: 'codex-secondary', accountKey: 'account2', since: firedAt }])
    expect(run.released).not.toHaveBeenCalled()
  })

  it('needs two consecutive fast ticks and two hours of readings', async () => {
    const run = monitor()
    const start = INCIDENT_START
    // 3% an hour is above 3x, but only 1.5 hours of readings exist.
    for (let minute = 0; minute <= 90; minute += 5) await run.read(start + minute * 60_000, 20 + Math.floor(minute / 20))
    expect(run.paceNotices()).toHaveLength(0)
    for (let minute = 95; minute <= 125; minute += 5) await run.read(start + minute * 60_000, 20 + Math.floor(minute / 20))
    expect(run.paceNotices()).toHaveLength(1)
  })

  const minutes = Array.from({ length: 43 }, (_, index) => index * 5)
  const weekLater = INCIDENT_START + 90 * 60_000 + 7 * 86_400_000
  it.each([
    // Claude 11-19 02:22–05:52 Taipei: 3 ↔ 4 on one reset window (Codex-style seconds of reset jitter) is no use.
    ['rounding flicker is not use', minutes.map(minute => [minute, minute % 30 ? 4 : 3, INCIDENT_RESET + (minute % 10 ? 1000 : 0)]), 0],
    // 6% an hour on both sides of a weekly reset: the drop to 0 is not negative use.
    ['a weekly reset is not negative use', minutes.map(minute => minute < 90
      ? [minute, 60 + Math.floor(minute / 10), INCIDENT_START + 90 * 60_000]
      : [minute, Math.floor((minute - 90) / 10), weekLater]), 1]
  ])('counts used gained within one reset window: %s', async (_case, readings, notices) => {
    const run = monitor()
    for (const [minute, used, resetAtMs] of readings) await run.read(INCIDENT_START + minute * 60_000, used, 'account2', resetAtMs)
    expect(run.paceNotices()).toHaveLength(notices)
  })

  it('clears below 1.5x and releases held starts, then fires again on a new episode', async () => {
    const run = monitor()
    const fast = (minute: number) => 20 + Math.floor(minute / 15)
    let minute = 0
    for (; minute <= 180; minute += 5) await run.read(INCIDENT_START + minute * 60_000, fast(minute))
    expect(run.paceNotices()).toHaveLength(1)
    const plateau = fast(minute - 5)
    for (; minute <= 360; minute += 5) await run.read(INCIDENT_START + minute * 60_000, plateau)
    expect(activePaceAlarms(run.path)).toEqual([])
    expect(run.released).toHaveBeenCalledTimes(1)
    for (let step = 0; step <= 36; step++, minute += 5) await run.read(INCIDENT_START + minute * 60_000, plateau + Math.floor(step / 3))
    expect(run.paceNotices()).toHaveLength(2)
  })

  it('suppresses pace notices during sprint and releases a persisted latch on the next sample', async () => {
    const run = monitor()
    for (let minute = 0; minute <= 180; minute += 5) {
      await run.read(INCIDENT_START + minute * 60_000, 20 + Math.floor(minute / 15))
    }
    expect(activePaceAlarms(run.path)).toHaveLength(1)
    expect(run.paceNotices()).toHaveLength(1)
    run.restart()
    await run.read(INCIDENT_START + 185 * 60_000, 34, 'account2', INCIDENT_RESET, true)
    expect(activePaceAlarms(run.path)).toEqual([])
    expect(run.released).toHaveBeenCalledTimes(1)
    await run.read(INCIDENT_START + 190 * 60_000, 35, 'account2', INCIDENT_RESET, true)
    expect(run.paceNotices()).toHaveLength(1)
    await run.read(INCIDENT_START + 195 * 60_000, 36)
    expect(activePaceAlarms(run.path)).toHaveLength(1)
    expect(run.paceNotices()).toHaveLength(2)
  })

  it('keeps the latch across a restart and releases it when the account changes', async () => {
    const run = monitor()
    let minute = 0
    for (; minute <= 180; minute += 5) await run.read(INCIDENT_START + minute * 60_000, 20 + Math.floor(minute / 15))
    run.restart()
    await run.read(INCIDENT_START + minute * 60_000, 33)
    expect(run.paceNotices()).toHaveLength(1)
    expect(activePaceAlarms(run.path)).toHaveLength(1)
    await run.read(INCIDENT_START + (minute + 5) * 60_000, 5, 'account3')
    expect(activePaceAlarms(run.path)).toEqual([])
    expect(run.released).toHaveBeenCalledTimes(1)
  })
})

it('ignores retired-account history when the current snapshot excludes that identity', () => {
  const value = snapshot(20)
  const history = [{ at: now - UNREADABLE_WARN_MS, providerId: 'codex-primary', accountKey: null, connected: false, usedPercent: null, resetAtMs: null, sessionUsedPercent: null, sessionResetAtMs: null, error: 'expired login' }]
  expect(quotaObservations(value, settings, now, history).some(item => item.key.startsWith('codex-primary:'))).toBe(false)
})

it('orders mixed histories without mutating the caller and excludes disconnected gaps from the pool', () => {
  const hour = 3_600_000
  const sample = (hours: number, usedPercent: number, connected = true) => ({
    providerId: 'codex-secondary', accountKey: 'account2', at: now - hours * hour,
    usedPercent, connected, resetAtMs: reset, sessionUsedPercent: null, sessionResetAtMs: null, error: null
  })
  const history = [sample(0, 75), sample(3, 10), sample(2, 45, false), sample(1, 70)]
  const before = history.slice()
  const pool = quotaObservations(snapshot(75), settings, now, history).find(row => row.rule === 'poolLow')
  expect(pool?.exhaustAtMs).toBe(now + 4 * hour)
  expect(history).toEqual(before)
})

it('uses the final eligible poll sample with stable ties and respects custom account caps', () => {
  const gains = vi.fn(() => [])
  const { quotaObservations } = createObservationPolicy(gains)
  const rows = [
    sample(now, 72), sample(now, 95), sample(now, 40, 'other'),
    { ...sample(now, 30), providerId: 'claude' },
    sample(now, null), sample(now + 1, 12)
  ]
  const check = (cap?: number, order = [0, 1, 2, 3, 4, 5]) => {
    const value = snapshot(72)
    value.providers[0].automationCapPercent = cap
    return quotaObservations(value, settings, now, order.map(i => rows[i])).find(row => row.rule === 'pace')
  }
  expect(check()).toMatchObject({ active: false })
  expect(check(72, [1, 0, 2, 3, 4, 5])).toMatchObject({ active: false })
  expect(gains).not.toHaveBeenCalled()
  expect(check(73, [1, 0, 2, 3, 4, 5])).toBeUndefined()
  expect(gains).toHaveBeenCalledWith([rows[1], rows[0]])
})
