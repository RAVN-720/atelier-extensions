// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { migratedMemoryDb } from '@atelier-test/migrated-db'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ orm: null as unknown as { $client: Database.Database }, dir: '' }))
vi.mock('@atelier-main/db', () => ({ getDb: () => mocks.orm }))
vi.mock('@atelier-main/paths', () => ({ agentDir: () => mocks.dir, dataDir: () => mocks.dir }))
vi.mock('@atelier-main/user-mood', () => ({ classifyUserMoods: vi.fn(), userMoodDone: () => true }))
vi.mock('@atelier-main/user-engagement', () => ({ computeUserMetric: vi.fn() }))
vi.mock('@atelier-main/jev-router', () => ({ jevApiKey: vi.fn(), decideWithJev: vi.fn() }))
vi.mock('@atelier-main/execution-settings', async importOriginal => ({ ...await importOriginal<typeof import('@atelier-main/execution-settings')>(), codexLaneOfHome: () => 'codex2', expandHomePath: (s: string) => s }))

const AT = Date.parse('2026-11-04T04:00:00Z'), NOW = AT + 86_400_000
const DATE = '2026-11-05'
const keys = ['eff_tokens_per_task', 'eff_points_per_mtok', 'eff_ledger_coverage'] as const
let db: Database.Database
let metrics: typeof import('@atelier-main/owner-metrics')
let ledger: typeof import('@atelier-main/model-request-ledger')
let efficiency: typeof import('@atelier-main/efficiency-metrics')
let roots: import('@atelier-main/model-request-ledger').LedgerRoots
const samples = () => db.prepare('SELECT m.key,s.value FROM owner_metric_samples s JOIN owner_metrics m ON m.id=s.metric_id ORDER BY m.created_at').all()
const sample = () => metrics.sampleOwnerMetrics(db, DATE, NOW)

beforeEach(async () => {
  vi.resetModules()
  const { registerAnalytics, registerReportDependencies } = await import('../../test/extension')
  registerReportDependencies(); registerAnalytics()
  mocks.dir = mkdtempSync(join(tmpdir(), 'efficiency-sampling-'))
  db = migratedMemoryDb(); mocks.orm = { $client: db }
  roots = { codexHomes: [join(mocks.dir, 'codex2')], claudeDir: null, dataDir: mocks.dir }
  metrics = await import('@atelier-main/owner-metrics'); ledger = await import('@atelier-main/model-request-ledger'); efficiency = await import('@atelier-main/efficiency-metrics')
  db.prepare("INSERT INTO conversations (id,title,created_at,updated_at) VALUES ('owner-chat','Owner',0,0)").run()
  db.prepare("INSERT INTO owners (id,handle,name,persona,loop,conversation_id,kind,status,created_at,updated_at) VALUES ('owner','dispatch','Dispatch','','loop','owner-chat','loop','active',0,0)").run()
  keys.forEach((key, i) => metrics.insertBuiltinMetric(db, 'owner', key, null, i))
  db.prepare("INSERT INTO tasks (id,title,status,created_at,updated_at,completed_at) VALUES ('delivered','Delivered','done',0,0,?)").run(AT)
  db.prepare("INSERT INTO work_units (task_id,points,origin,status,credited_points,credited_at,created_at,updated_at) VALUES ('delivered',6,'live','credited',6,?,0,0)").run(AT)
  db.prepare(`INSERT INTO token_usage_events (id,source,source_id,ref_id,runtime,model,account,input_tokens,cached_input_tokens,output_tokens,status,session_id,started_at,ended_at,created_at,updated_at)
    VALUES ('usage','task','delivered','stage','codex','test','codex2',100,0,0,'recorded','root',?,?,0,0)`).run(AT - 1000, AT)
  const dir = join(roots.codexHomes[0], 'sessions'); mkdirSync(dir, { recursive: true })
  const line = (type: string, payload: object) => JSON.stringify({ type, timestamp: new Date(AT).toISOString(), payload })
  writeFileSync(join(dir, 'rollout-root.jsonl'), [
    line('session_meta', { id: 'root', session_id: 'root', cwd: mocks.dir }),
    line('token_usage_record', { response_id: 'request', thread_id: 'root', session_id: 'root', usage: { input_tokens: 300, output_tokens: 0 } })
  ].join('\n') + '\n')
})
afterEach(() => { vi.restoreAllMocks(); delete process.env.ATELIER_MODEL_REQUEST_LEDGER; db.close(); rmSync(mocks.dir, { recursive: true, force: true }) })

it('defers startup samples instead of freezing fallback values or null coverage, then samples exact requests once', async () => {
  await sample()
  expect(samples()).toEqual([])
  await ledger.scanModelRequests(NOW, { roots })
  // Discovery alone is insufficient: the first attribution pass is pending.
  await sample(); expect(samples()).toEqual([])
  ledger.attributeModelRequests(NOW)
  await sample()
  expect(samples()).toEqual(keys.map((key, i) => ({ key, value: [300, 20_000, 1][i] })))
  db.prepare('UPDATE model_requests SET input_tokens=999').run()
  await sample()
  expect(samples()).toEqual(keys.map((key, i) => ({ key, value: [300, 20_000, 1][i] })))
})

it.each([
  false
])('requires fresh discovery after a daemon restart (first scan interrupted: %s), then samples after recovery', async interrupted => {
  if (interrupted) {
    expect(await ledger.scanModelRequests(NOW, { roots, maxBytes: 64 })).toMatchObject({ more: true })
    await sample(); expect(samples()).toEqual([])
  } else {
    await ledger.scanModelRequests(NOW, { roots }); ledger.attributeModelRequests(NOW)
    expect(db.prepare("SELECT value FROM efficiency_meta WHERE key='ledger_discovery_pending'").get()).toEqual({ value: '0' })
  }
  vi.resetModules()
  const { registerAnalytics, registerReportDependencies } = await import('../../test/extension')
  registerReportDependencies(); registerAnalytics()
  metrics = await import('@atelier-main/owner-metrics'); ledger = await import('@atelier-main/model-request-ledger')
  await sample(); expect(samples()).toEqual([])
  await ledger.scanModelRequests(NOW, { roots }); ledger.attributeModelRequests(NOW)
  await sample()
  expect(samples()).toEqual(keys.map((key, i) => ({ key, value: [300, 20_000, 1][i] })))
})

it.each(['backlog', 'error', 'disabled ledger'] as const)('does not reserve daily samples while a recoverable %s remains', async mode => {
  await ledger.scanModelRequests(NOW, { roots }); ledger.attributeModelRequests(NOW)
  if (mode === 'backlog') db.prepare('UPDATE model_request_files SET offset=0,state=NULL').run()
  else if (mode === 'error') db.prepare("UPDATE model_request_files SET error='temporary read failure'").run()
  else process.env.ATELIER_MODEL_REQUEST_LEDGER = 'off'
  await sample(); expect(samples()).toEqual([])
  delete process.env.ATELIER_MODEL_REQUEST_LEDGER
  await ledger.scanModelRequests(NOW, { roots }); ledger.attributeModelRequests(NOW)
  await sample(); expect(samples()).toHaveLength(3)
})

it('records a completed historical attribution gap rather than waiting for invented evidence', async () => {
  db.prepare('DELETE FROM token_usage_events').run()
  await ledger.scanModelRequests(NOW, { roots }); ledger.attributeModelRequests(NOW)
  expect(db.prepare('SELECT attributed_at FROM model_requests').get()).toEqual({ attributed_at: NOW })
  await sample()
  expect(samples()).toHaveLength(3)
  expect(samples()).toContainEqual({ key: 'eff_ledger_coverage', value: 0 })
})

it('defers sampling when an excluded unchanged Claude transcript becomes known after discovery', async () => {
  roots.claudeDir = join(mocks.dir, 'claude')
  const dir = join(roots.claudeDir, 'projects/project'); mkdirSync(dir, { recursive: true })
  for (const id of ['late', 'private']) writeFileSync(join(dir, `${id}.jsonl`), JSON.stringify({
    type: 'assistant', sessionId: id, cwd: '/personal', entrypoint: 'cli', requestId: id,
    timestamp: new Date(AT).toISOString(), message: { model: 'claude-opus-5-5', usage: { input_tokens: 80, output_tokens: 20 } }
  }) + '\n')
  await ledger.scanModelRequests(NOW, { roots }); ledger.attributeModelRequests(NOW)
  const { efficiencyMetricsReady } = await import('@atelier-main/efficiency-metrics')
  // Personal outside cursors do not block a completed scan.
  expect(efficiencyMetricsReady(db)).toBe(true)
  db.prepare(`INSERT INTO token_usage_events (id,source,source_id,ref_id,runtime,model,account,status,session_id,started_at,created_at,updated_at)
    VALUES ('late-helper','unknown','helper','helper:late','claude','claude-opus-5-5','claude','started','late',?,0,0)`).run(AT - 1000)
  await sample(); expect(samples()).toEqual([])
  expect(ledger.ledgerCoverage(AT - 1000, NOW)).toMatchObject({ scanPending: true, met: false })
  await ledger.scanModelRequests(NOW, { roots }); ledger.attributeModelRequests(NOW)
  await sample()
  expect(samples()).toEqual(keys.map((key, i) => ({ key, value: [300, 20_000, 1][i] })))
  expect(ledger.ledgerCoverage(AT - 1000, NOW)).toMatchObject({ sessionTokens: 400, coverage: 1, scanPending: false })
  expect(db.prepare("SELECT scope,offset FROM model_request_files WHERE path LIKE '%private.jsonl'").get()).toEqual({ scope: 'outside', offset: 0 })
  expect(db.prepare("SELECT 1 FROM model_requests WHERE id='claude:private'").get()).toBeUndefined()
})

it.each(['directory', 'stat'] as const)('defers sampling on a pre-cursor %s read failure until a successful traversal', async mode => {
  const failure = Object.assign(new Error('temporary filesystem failure'), { code: 'EACCES' })
  const spy = mode === 'directory'
    ? vi.spyOn(fs, 'readdir').mockRejectedValueOnce(failure)
    : vi.spyOn(fs, 'stat').mockRejectedValueOnce(failure)
  await ledger.scanModelRequests(NOW, { roots })
  await sample(); expect(samples()).toEqual([])
  expect(ledger.ledgerCoverage(AT - 1000, NOW)).toMatchObject({ scanPending: true, met: false })
  spy.mockRestore()
  await ledger.scanModelRequests(NOW, { roots }); ledger.attributeModelRequests(NOW)
  await sample()
  expect(samples()).toEqual(keys.map((key, i) => ({ key, value: [300, 20_000, 1][i] })))
})
it('allows absent retired homes without treating a missing directory as a read failure', async () => {
  roots.codexHomes.push(join(mocks.dir, 'retired-missing'))
  await ledger.scanModelRequests(NOW, { roots }); ledger.attributeModelRequests(NOW)
  await sample(); expect(samples()).toHaveLength(3)
})

const v2 = () => db.prepare("SELECT s.value, s.error FROM owner_metric_samples s JOIN owner_metrics m ON m.id=s.metric_id WHERE m.key='eff_points_v2_per_mtok'").get()

it('keeps usage waits across days and finishes each window after discovery', async () => {
  metrics.insertBuiltinMetric(db, 'owner', 'eff_points_v2_per_mtok', null, keys.length)
  await Promise.all([sample(), sample()])
  expect(samples()).toEqual([{ key: 'eff_points_v2_per_mtok', value: null }])
  expect(v2()).toMatchObject({ error: '用量資料尚未就緒，備妥後自動重測' })
  const next = () => metrics.sampleOwnerMetrics(db, '2026-11-06', NOW + 86_400_000)
  await next()
  expect(samples()).toHaveLength(2)
  await ledger.scanModelRequests(NOW, { roots }); ledger.attributeModelRequests(NOW)
  const points = await import('@atelier-main/work-points-v2')
  points.syncWorkPoints(db, NOW)
  db.prepare("UPDATE work_points_v2 SET state='credited', points=6, judged_key=evidence_key").run()
  points.attributeWorkPoints(db, NOW)
  await next()
  expect(samples().filter(row => (row as { key: string }).key === 'eff_points_v2_per_mtok'))
    .toEqual(Array(2).fill({ key: 'eff_points_v2_per_mtok', value: 20_000 }))
})

it('records pending deliveries and replaces the waiting sample when points settle', async () => {
  metrics.insertBuiltinMetric(db, 'owner', 'eff_points_v2_per_mtok', null, keys.length)
  await ledger.scanModelRequests(NOW, { roots }); ledger.attributeModelRequests(NOW)
  // No work points row exists yet: sampling brings the delivery in and finds it waiting for its judgment.
  await sample()
  expect(samples()).toHaveLength(4)
  expect(v2()).toEqual({ value: null, error: '有交付尚未評點數，評完後自動重測' })
  expect(db.prepare("SELECT state FROM work_points_v2 WHERE task_id='delivered'").get()).toEqual({ state: 'pending' })
  db.prepare("UPDATE work_points_v2 SET state='credited', points=6, credited_points=6, judged_key=evidence_key").run()
  // Simulate the next report refresh after changing the ledger directly.
  ;(await import('@atelier-main/efficiency-report')).clearEfficiencyReportCache()
  await sample()
  expect(samples()).toContainEqual({ key: 'eff_points_v2_per_mtok', value: 20_000 })
})

it.each([false, true])('finalizes the live points after credit lands (warm cache: %s)', async warm => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW)
  metrics.insertBuiltinMetric(db, 'owner', 'eff_points_v2_per_mtok', null, keys.length)
  await ledger.scanModelRequests(NOW, { roots }); ledger.attributeModelRequests(NOW)
  const points = await import('@atelier-main/work-points-v2')
  points.syncWorkPoints(db, NOW)
  db.prepare("UPDATE work_points_v2 SET state='failed'").run()
  await sample()
  expect(v2()).toEqual({ value: null, error: efficiency.efficiencyMetricRules().POINTS_PROVISIONAL })
  // A later sweep without a credit change leaves it alone.
  await metrics.sampleOwnerMetrics(db, DATE, NOW + 1)
  expect(v2()).toMatchObject({ value: null })
  // The daily retry succeeds: the credit lands and the next sweep measures the date again.
  db.prepare("UPDATE work_points_v2 SET state='credited', points=6, judged_key=evidence_key").run()
  points.attributeWorkPoints(db, NOW + 2)
  const reports = await import('@atelier-main/efficiency-report')
  if (!warm) reports.clearEfficiencyReportCache()
  await metrics.sampleOwnerMetrics(db, DATE, NOW + 3)
  expect(v2()).toEqual({ value: warm ? null : 20_000, error: efficiency.efficiencyMetricRules().POINTS_PROVISIONAL })
  const end = NOW + 2 + 31 * 60_000
  clock.mockReturnValue(end)
  await metrics.sampleOwnerMetrics(db, DATE, end)
  expect(v2()).toEqual({ value: 20_000, error: null })
})

it('keeps ready owner metrics unreserved until the report extension returns', async () => {
  await ledger.scanModelRequests(NOW, { roots }); ledger.attributeModelRequests(NOW)
  const { resetExtensionsForTest } = await import('@atelier-main/extensions/registry')
  const { registerAnalytics, registerReportDependencies } = await import('../../test/extension')
  resetExtensionsForTest(); registerReportDependencies()
  await sample()
  expect(samples()).toEqual([])
  expect(efficiency.computeEfficiencyMetric(db, 'eff_tokens_per_task', DATE)).toBeNull()
  registerAnalytics()
  await sample()
  expect(samples()).toEqual(keys.map((key, i) => ({ key, value: [300, 20_000, 1][i] })))
})
