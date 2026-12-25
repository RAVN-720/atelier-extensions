// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { expect, it } from 'vitest'
import type { OwnerKpiWindow, OwnerScoreboard } from '@atelier-shared/contracts/atelier-owner'
import type { OwnerMetric } from '@atelier-shared/contracts/owners'
import { KPI_DAYS, metricKpiSeries, scoreboardKpiSeries } from './owner-kpi-series'

// 2026-11-03 01:00 at UTC+8 is still 11-02 in UTC: the axis must end on the local day.
const ZONE = 'Asia/Singapore'
const NOW = Date.parse('2026-11-02T17:00:00Z')
const metric = (patch: Partial<OwnerMetric>): OwnerMetric => ({ id: 'm1', ownerId: 'o1', kind: 'builtin', key: 'tasks_done', label: '完成數', direction: 'up', target: null, status: 'active', samples: [], ...patch })

it('puts metric samples on a 30-day local calendar, leaving missing and failed days empty', () => {
  const [series] = metricKpiSeries([metric({ target: 4, samples: [
    { date: '2026-09-01', value: 9 }, { date: '2026-10-31', value: 2 }, { date: '2026-11-01', value: null, error: 'probe timeout' }, { date: '2026-11-02', value: 5 }
  ] })], NOW, undefined, ZONE)
  expect(series.points).toHaveLength(KPI_DAYS)
  expect(series.points[0].date).toBe('2026-10-05')
  expect(series.points.at(-1)).toEqual({ date: '2026-11-03', value: null })
  expect(series.points.slice(-4).map(point => point.value)).toEqual([2, null, 5, null])
  expect(series.latest).toEqual({ date: '2026-11-02', value: 5 })
  expect(series.target).toBe(4)
  expect(series.error).toBeUndefined()
})

it('reports a failed newest sample, and leaves retired metrics out', () => {
  const list = metricKpiSeries([
    metric({ samples: [{ date: '2026-11-03', value: null, error: 'probe timeout' }] }),
    metric({ id: 'm2', status: 'retired', samples: [{ date: '2026-11-03', value: 1 }] })
  ], NOW, undefined, ZONE)
  expect(list).toHaveLength(1)
  expect(list[0]).toMatchObject({ latest: null, error: 'probe timeout' })
})

const kpiWindow = (patch: Partial<OwnerKpiWindow> = {}): OwnerKpiWindow => ({ from: '2026-10-27', to: '2026-11-02', points: 40, tasks: 9, leadTimeHours: 20,
  leadTimeBuckets: { small: { medianHours: 6, tasks: 5 }, medium: { medianHours: 30, tasks: 3 }, large: { medianHours: null, tasks: 0 } },
  attentionHours: 8, pointsPerAttentionHour: 5, selfPoints: 10, selfShare: 0.25, progress: 30,
  projects: [{ projectId: 'p1', name: 'Atelier', points: 30, weight: 1, weighted: 30 }, { projectId: null, name: '', points: 10, weight: 0.5, weighted: 5 }], ...patch })

it("charts the Atelier Owner's four KPIs from rolling windows, oldest first, with weekly values", () => {
  const days = [{ ...kpiWindow({ leadTimeHours: 60, selfShare: 0.5 }), date: '2026-11-02' }, { ...kpiWindow({ pointsPerAttentionHour: null }), date: '2026-11-01' }]
  const board = { kpi: { rolling7: days[0], days, weeks: [kpiWindow({ progress: 12 }), kpiWindow({ progress: 34 })], priorities: { projectIds: ['p1'], setAt: 1 } } } as unknown as OwnerScoreboard
  const series = scoreboardKpiSeries(board)
  expect(series.map(item => item.label)).toEqual(['交付前置時間', '每小時注意力完成點數', '自發工作占比', '專案進度'])
  expect(series.map(item => item.direction)).toEqual(['down', 'up', 'up', 'up'])
  // A 60-hour window switches lead time to days for the whole chart.
  expect(series[0]).toMatchObject({ unit: '天', latest: { date: '2026-11-02', value: 2.5 } })
  expect(series[0].leadTimeBuckets).toEqual([
    { label: '1–3 點', value: '0.25 天' }, { label: '5–8 點', value: '1.25 天' }, { label: '13+ 點', value: '—' }
  ])
  expect(series[1].points).toEqual([{ date: '2026-11-01', value: null }, { date: '2026-11-02', value: 5 }])
  expect(series[2]).toMatchObject({ unit: '%', latest: { value: 50 } })
  expect(series[3].weeks).toEqual([{ label: '本週', value: 12 }, { label: '上週', value: 34 }])
  expect(series[3].breakdown).toEqual(['Atelier 30 · 無專案 5'])
  expect(scoreboardKpiSeries({} as unknown as OwnerScoreboard)).toEqual([])
})

it('keeps the server metric order and date axis aligned with the chart', async () => {
  const { default: schema } = await import('../src/kpi-keys.json')
  const { default: display } = await import('./kpi-display.json')
  expect(Object.keys(display.metrics)).toEqual(schema.keys)
  expect(KPI_DAYS).toBe(schema.days)
  expect(KPI_DAYS).toBe(30)
})
