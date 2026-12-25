import {beforeEach as beforeMetrics} from 'vitest'
import {registerOwnerMetrics} from './extension'
beforeMetrics(registerOwnerMetrics)
import type Database from 'better-sqlite3'
import { afterEach, expect, it, vi } from 'vitest'
import { efficiencyReportFixture } from '@atelier-main/test-support/efficiency-report-fixture'
import { dayEnd } from './modules/atelier-owner-scoreboard'

const mocks = vi.hoisted(() => ({ build: vi.fn(), available: true }))
vi.mock('@atelier-main/efficiency-report', () => ({ buildOwnerEfficiencyReport: mocks.build, buildTokenEfficiencyReport: mocks.build }))
vi.mock('@atelier-main/usage-analytics', () => ({ hasEfficiencyAnalytics: () => mocks.available }))
import { computeEfficiencyMetric, EFFICIENCY_METRICS, efficiencyMetricsReady, RETIRED_EFFICIENCY_METRICS, withEfficiencyMetricCache } from './modules/efficiency-metrics'
import { computeBuiltinMetric, BUILTIN_METRICS, isBuiltinMetric } from './modules/owner-metrics'

const db = {} as Database.Database
const DATE = '2026-11-05'
afterEach(async () => { await Promise.resolve(); mocks.available = true; vi.clearAllMocks() })

it('leaves metric dates available to sample when Usage Analytics is absent', () => {
  mocks.available = false
  expect(efficiencyMetricsReady(db)).toBe(false)
  expect(computeEfficiencyMetric(db, 'eff_ledger_coverage', DATE)).toBeNull()
  expect(mocks.build).not.toHaveBeenCalled()
})

it('routes all five token metrics, with one report for the seven-day window', async () => {
  const report = efficiencyReportFixture(7)
  mocks.build.mockReturnValue(report)
  const values = await withEfficiencyMetricCache(async () => EFFICIENCY_METRICS.map(key => computeBuiltinMetric(db, 'owner', key, DATE)))
  expect(values).toEqual([report.totals.headlinePerTask, report.totals.pointsV2PerMTok, report.totals.reworkTokenShare, report.totals.overheadTokenShare, report.coverage.coverage])
  expect(mocks.build).toHaveBeenCalledExactlyOnceWith({ days: 7 }, dayEnd(DATE))
  expect([BUILTIN_METRICS.eff_tokens_per_task.direction, BUILTIN_METRICS.eff_points_v2_per_mtok.direction]).toEqual(['down', 'up'])
  // The retired v1 points metric keeps its meaning for any owner still sampling it.
  expect(computeBuiltinMetric(db, 'owner', 'eff_points_per_mtok', DATE)).toBe(report.totals.pointsPerMTok)
  for (const key of RETIRED_EFFICIENCY_METRICS) expect(isBuiltinMetric(key)).toBe(false)
})

it('memoizes by date through asynchronous sampling and clears after it, including on failure', async () => {
  mocks.build.mockReturnValue(efficiencyReportFixture(7))
  await withEfficiencyMetricCache(async () => {
    computeEfficiencyMetric(db, 'eff_tokens_per_task', DATE)
    await Promise.resolve()
    computeEfficiencyMetric(db, 'eff_points_per_mtok', DATE)
    computeEfficiencyMetric(db, 'eff_tokens_per_task', '2026-11-04')
  })
  expect(mocks.build).toHaveBeenCalledTimes(2)
  await expect(withEfficiencyMetricCache(async () => {
    computeEfficiencyMetric(db, 'eff_tokens_per_task', DATE)
    throw new Error('interrupted')
  })).rejects.toThrow('interrupted')
  computeEfficiencyMetric(db, 'eff_tokens_per_task', DATE)
  expect(mocks.build).toHaveBeenCalledTimes(4)
})

it.each([
  ['undefined denominators', { tasksDelivered: 0, headlinePerTask: null, pointsPerMTok: null, pointsV2PerMTok: null, reworkTokenShare: 0, overheadTokenShare: null }, true, EFFICIENCY_METRICS]
])('keeps %s null rather than inventing quota, price or rework estimates', (_name, totals, noCoverage, keys) => {
  const fixture = efficiencyReportFixture(7)
  mocks.build.mockReturnValue({ ...fixture, totals: { ...fixture.totals, ...totals }, coverage: { ...fixture.coverage, ...(noCoverage ? { coverage: null } : {}) } })
  expect(keys.map(key => computeEfficiencyMetric(db, key, DATE))).toEqual(keys.map(() => null))
})

it('takes a numeric snapshot and never reads the full report again during a pass', async () => {
  const report = efficiencyReportFixture(7)
  const original = report.totals.pointsV2PerMTok
  mocks.build.mockReturnValue(report)
  await withEfficiencyMetricCache(async () => {
    computeEfficiencyMetric(db, 'eff_tokens_per_task', DATE)
    await Promise.resolve()
    Object.defineProperty(report, 'totals', { get() { throw new Error('full report accessed twice') } })
    expect(computeEfficiencyMetric(db, 'eff_points_v2_per_mtok', DATE)).toBe(original)
  })
  expect(mocks.build).toHaveBeenCalledOnce()
})

it('checks provisional dates across whole pages in order and includes the exact change boundary', async () => {
  const { createEfficiencyMetrics } = await import('../src/owner-metrics')
  const { default: Sqlite } = await import('better-sqlite3')
  const db = new Sqlite(':memory:')
  try {
    db.exec('CREATE TABLE owner_metric_samples (metric_id TEXT, date TEXT, measured_at INTEGER, error TEXT, PRIMARY KEY(metric_id,date))')
    const recover = vi.fn(() => true)
    const service = createEfficiencyMetrics({
      __efficiency_report: {}, __usage_analytics: {}, __model_request_ledger: {}
    } as never, {
      'atelier-owner-scoreboard': { dayEnd: Number },
      'work-points-v2': { workPointsRecoverable: recover, workPointsChangedAt: () => 10 }
    } as never)
    const insert = db.prepare('INSERT INTO owner_metric_samples VALUES(?,?,?,?)')
    const dates = Array.from({ length: 512 }, (_, i) => String(1000 + i))
    for (const date of [...dates].reverse()) insert.run('fixture', date, Number(date) % 2 ? 10 : 11, service.POINTS_PROVISIONAL)
    const read = () => service.revisableEfficiencyDates(db, 'fixture', 'eff_points_v2_per_mtok', 100)
    expect(read()).toEqual(dates.filter(d => Number(d) % 2))
    expect(recover).toHaveBeenCalledTimes(256)
    recover.mockReturnValue(false)
    expect(read()).toEqual(dates)
  } finally { db.close() }
})
