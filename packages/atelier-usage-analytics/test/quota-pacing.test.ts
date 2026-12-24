// @vitest-environment node
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initDb, getDb } from '@atelier-main/db'
import { getQuotaPacing } from '@atelier-main/usage-analytics'
import { resetExtensionsForTest } from '@atelier-main/extensions/registry'
import { registerAnalytics } from './extension'
import { QUOTA_RECEIPTS_FILE } from '@atelier-main/quota-pace'

const directory = mkdtempSync(join(tmpdir(), 'atelier-quota-pacing-')), previous = process.env.ATELIER_DATA
const HOUR = 3_600_000
// 2026-11-12 21:00 UTC+8, on the hour.
const NOW = Date.UTC(2026, 10, 12, 13)
const RESET = Date.UTC(2026, 10, 18, 8, 20)
beforeAll(() => { process.env.ATELIER_DATA = directory; initDb(); registerAnalytics() })
afterAll(() => { resetExtensionsForTest(); getDb().$client.close(); if (previous === undefined) delete process.env.ATELIER_DATA; else process.env.ATELIER_DATA = previous; rmSync(directory, { recursive: true, force: true }) })
beforeEach(() => {
  getDb().$client.exec('DELETE FROM quota_samples; DELETE FROM model_requests; DELETE FROM work_units')
  rmSync(join(directory, QUOTA_RECEIPTS_FILE), { force: true })
})

const sample = (at: number, used: number, providerId = 'codex-secondary', accountKey = 'account-b') => getDb().$client.prepare(`INSERT INTO quota_samples (at,provider_id,account_key,connected,used_percent,reset_at_ms,error)
  VALUES (?,?,?,1,?,?,NULL)`).run(at, providerId, accountKey, used, RESET)
let seq = 0
const request = (at: number, taskId: string, tokens: number, lane = 'codex2', kind = 'stage') => getDb().$client.prepare(`INSERT INTO model_requests (id, runtime, at, home, lane, root_session_id, thread_id,
  input_tokens, cached_input_tokens, cache_write_tokens, output_tokens, reasoning_tokens, kind, task_id, created_at)
  VALUES (?, 'codex', ?, 'h', ?, 'root', 'thread', ?, ?, 0, 0, 0, ?, ?, 0)`).run(`r${++seq}`, at, lane, tokens, tokens / 2, kind, taskId)
const points = (taskId: string, value: number) => getDb().$client.prepare("INSERT INTO work_units (task_id, points, origin, status, created_at, updated_at) VALUES (?, ?, 'live', 'open', 0, 0)").run(taskId, value)

it('reads each hour of the 11-12 burn against the sustainable rate', () => {
  // 20:00–21:00 UTC+8: four readings, 80% → 91%, plus one reading in the hour before.
  sample(NOW - 2 * HOUR + 30 * 60_000, 78)
  for (const [minute, used] of [[0, 80], [15, 83], [30, 87], [55, 91]] as const) sample(NOW - HOUR + minute * 60_000, used)
  const pacing = getQuotaPacing({ days: 1, account: 'codex2' }, NOW)
  expect(pacing.hours).toHaveLength(24)
  expect(pacing.rangeEnd).toBe(NOW)
  const last = pacing.hours.at(-1)!
  // 78 → 80 crosses into the hour, so the hour gained 13 points.
  expect(last).toMatchObject({ at: NOW - HOUR, usedPercent: 91, burnPercent: 13 })
  expect(last.sustainablePercent).toBeCloseTo(4 / ((RESET - (NOW - 5 * 60_000)) / HOUR), 5)
  expect(pacing.hours[pacing.hours.length - 2]).toMatchObject({ usedPercent: 78, burnPercent: 0 })
  expect(pacing.hours[0]).toMatchObject({ usedPercent: null, burnPercent: null, sustainablePercent: null })
})

it.each([
  ['a weekly reset as negative use', [[10, 94], [20, 2], [40, 3]], 1],
  ['an account switch as use', [[10, 94], [20, 97, 'account-c'], [40, 98, 'account-c']], 1],
  ['rounding flicker as use', [[10, 3], [20, 4], [30, 3], [40, 4], [50, 3]], 1]
] as Array<[string, Array<[number, number, string?]>, number]>)('does not count %s', (_case, readings, burn) => {
  for (const [minute, used, accountKey] of readings) sample(NOW - HOUR + minute * 60_000, used, 'codex-secondary', accountKey)
  expect(getQuotaPacing({ days: 1, account: 'codex2' }, NOW).hours.at(-1)!.burnPercent).toBe(burn)
})

it('counts tasks, points and tokens per point on the account each hour', () => {
  points('t-a', 5); points('t-b', 3)
  request(NOW - HOUR + 60_000, 't-a', 2_000_000)
  request(NOW - HOUR + 120_000, 't-a', 1_000_000, 'codex2', 'subagent')
  request(NOW - HOUR + 180_000, 't-b', 1_000_000)
  request(NOW - HOUR + 240_000, 't-c', 500_000)
  request(NOW - HOUR + 300_000, 't-a', 9_000_000, 'claude')
  request(NOW - HOUR + 360_000, 't-a', 9_000_000, 'codex2', 'helper')
  const last = getQuotaPacing({ days: 1, account: 'codex2' }, NOW).hours.at(-1)!
  // Headline is fresh input (half of each fixture's input) + output (none). The parentless subagent row and the helper are not task work.
  expect(last).toMatchObject({ tasks: 3, points: 8, tokens: 1_000_000 + 500_000 + 250_000 })
  // Task C has no score, so only its raw usage is displayed.
  expect(last.tokensPerPoint).toBeCloseTo(1_500_000 / 8)
})

it('covers seven days hourly and marks the current pace alarm', () => {
  writeFileSync(join(directory, QUOTA_RECEIPTS_FILE), JSON.stringify({ 'codex-secondary:account-b:pace': NOW - 8 * HOUR, 'claude:claude-a:pace': NOW - HOUR }))
  sample(NOW - 20 * 60_000, 60)
  const pacing = getQuotaPacing({ account: 'codex2' }, NOW - 10 * 60_000)
  expect(pacing).toMatchObject({ rangeStart: NOW - 168 * HOUR, rangeEnd: NOW, alarmSince: NOW - 8 * HOUR, cap: 95 })
  expect(pacing.hours).toHaveLength(168)
  expect(getQuotaPacing({ account: 'codex1' }, NOW).alarmSince).toBeNull()
  // The alarm belongs to the account that raised it, not to whoever signs in next.
  sample(NOW - 5 * 60_000, 10, 'codex-secondary', 'account-c')
  expect(getQuotaPacing({ account: 'codex2' }, NOW).alarmSince).toBeNull()
})

it('serves an empty hourly range without reading or changing the existing alarm and samples', () => {
  writeFileSync(join(directory, QUOTA_RECEIPTS_FILE), JSON.stringify({ 'codex-secondary:account-b:pace': NOW - HOUR }))
  sample(NOW - 20 * 60_000, 60)
  resetExtensionsForTest()
  try {
    const empty = getQuotaPacing({ days: 1 }, NOW)
    expect(empty).toMatchObject({ account: 'codex2', cap: 95, rangeStart: NOW - 24 * HOUR, rangeEnd: NOW, alarmSince: null })
    expect(empty.hours).toHaveLength(24)
    expect(empty.hours.at(-1)).toEqual({
      at: NOW - HOUR, usedPercent: null, burnPercent: null, sustainablePercent: null,
      tasks: 0, points: 0, tokens: 0, tokensPerPoint: null
    })
  } finally { registerAnalytics() }
  const restored = getQuotaPacing({ days: 1 }, NOW)
  expect(restored.alarmSince).toBe(NOW - HOUR)
  expect(restored.hours.at(-1)?.usedPercent).toBe(60)
})
