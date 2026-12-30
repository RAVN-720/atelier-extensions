import {beforeEach as beforeMetrics} from 'vitest'
import {fixtureIdentity, host, metrics, registerOwnerMetrics} from './extension'
beforeMetrics(registerOwnerMetrics)
// @vitest-environment node
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { migratedMemoryDb } from '@atelier-test/migrated-db'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as schema from '@atelier-main/db/schema'
import { migrateOwnerDialogueSessions, migrateOwners } from '@atelier-main/db/owners'

const mocks = vi.hoisted(() => ({ orm: null as unknown as { $client: import('better-sqlite3').Database }, dir: '' }))
vi.mock('@atelier-main/db', () => ({ getDb: () => mocks.orm }))
vi.mock('@atelier-main/jev-router', () => ({ decideWithJev: vi.fn(), jevApiKey: vi.fn(() => 'test-key') }))
vi.mock('@atelier-main/paths', () => ({ agentDir: () => mocks.dir, dataDir: () => mocks.dir }))
vi.mock('@atelier-main/chat-turn', () => ({ runChatTurn: vi.fn(() => Promise.resolve({ reply: '' })), pendingChatMessages: () => [] }))
vi.mock('@atelier-main/owner-avatar', async original => ({
  ...await original<typeof import('@atelier-main/owner-avatar')>(), startOwnerAvatar: vi.fn()
}))
vi.mock('@atelier-main/bus', () => ({ bus: { broadcast: vi.fn() } }))
import { createOwnerMetrics } from '../src/owner-metrics'
const classifyUserMoods = vi.fn<typeof metrics['user-mood']['classifyUserMoods']>(async () => ({ requests: 0, classified: 0, failed: false }))
const { BUILTIN_METRICS, computeBuiltinMetric, defaultMetricsFor, USER_BUILTIN_METRICS, insertBuiltinMetric, listOwnerMetrics, runProbe, sampleOwnerMetrics, sha256Hex } =
  createOwnerMetrics(host, { ...metrics, 'user-mood': { ...metrics['user-mood'], classifyUserMoods } })
import { jevApiKey } from '@atelier-main/jev-router'
const { dayStart } = metrics['atelier-owner-scoreboard']
import { COUNTER_PATHS, MEASUREMENT_PATHS, OWNER_METRIC_PATHS } from '@atelier-main/measurement-commit'
import { ownersHandlers } from '@atelier-main/owners-handlers'
import { ValidationError } from '@atelier-main/validation'
import { readOwnerState } from '@atelier-main/atelier-owner-store'

const HOUR = 3_600_000
const D = '2026-10-20'
const at = (date: string, hour = 12) => dayStart(date) + hour * HOUR
let db: Database.Database, seq = 0

function addOwner(id = 'o1', kind = 'loop') {
  db.prepare('INSERT INTO conversations (id, title, runtime, created_at, updated_at) VALUES (?, ?, ?, 0, 0)').run(`conv-${id}`, id, 'claude')
  db.prepare("INSERT INTO owners (id, handle, name, persona, loop, conversation_id, kind, status, created_at, updated_at) VALUES (?, ?, ?, '', 'loop', ?, ?, 'active', 0, 0)").run(id, id, id, `conv-${id}`, kind)
  return id
}
function task(id: string, owner: string | null, patch: { status?: string; createdAt?: number; completedAt?: number | null } = {}) {
  db.prepare('INSERT INTO tasks (id, title, status, created_at, updated_at, completed_at) VALUES (?, ?, ?, ?, 0, ?)').run(id, id, patch.status ?? 'in_progress', patch.createdAt ?? 0, patch.completedAt ?? null)
  if (owner) db.prepare("INSERT INTO owner_loop_tasks VALUES (?, ?, 'dispatch', 0)").run(owner, id)
}
function record(taskId: string, completedAt: number, patch: { status?: string; attempt?: number; errorCode?: string | null; visitId?: string | null; nodeId?: string; decidedBy?: string } = {}) {
  db.prepare(`INSERT INTO task_stage_records (id, task_id, node_id, status, attempt, error_code, visit_id, decided_by, created_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(`rec-${++seq}`, taskId, patch.nodeId ?? 'node', patch.status ?? 'done', patch.attempt ?? 1, patch.errorCode ?? null, patch.visitId ?? null, patch.decidedBy ?? null, completedAt - 1000, completedAt)
}
function ask(createdAt: number, patch: { taskId?: string | null; conversationId?: string | null; scope?: string } = {}) {
  const id = `ask-${++seq}`
  db.prepare(`INSERT INTO agent_interactions (id, request_key, scope_kind, scope_id, scope_version, task_id, conversation_id, title, html, created_at, updated_at) VALUES (?, ?, ?, 's', 'v', ?, ?, 'Q', '<form></form>', ?, ?)`)
    .run(id, id, patch.scope ?? 'workflow-stage', patch.taskId ?? null, patch.conversationId ?? null, createdAt, createdAt)
}

beforeEach(() => {
  seq = 0
  db = migratedMemoryDb()
  mocks.orm = drizzle(db, { schema }) as unknown as typeof mocks.orm
  mocks.dir = mkdtempSync(join(tmpdir(), 'owner-probes-'))
})
afterEach(async () => {
  // Owner creation starts a lazy-loaded persona run; let its mocked turn and
  // durable completion settle before disposing of this test's database.
  await vi.dynamicImportSettled()
  expect(db.prepare("SELECT count(*) AS n FROM owner_runs WHERE status='running'").get()).toEqual({ n: 0 })
  db.close()
  rmSync(mocks.dir, { recursive: true, force: true })
})

describe('builtin metrics', () => {
  it('counts only the owner\'s linked tasks on the owner day', () => {
    addOwner(); addOwner('o2')
    task('done1', 'o1', { status: 'done', createdAt: at(D, 6), completedAt: at(D, 10) })
    task('done2', 'o1', { status: 'done', createdAt: at(D, 0), completedAt: at(D, 3) })
    task('late', 'o1', { status: 'done', createdAt: 0, completedAt: at('2026-10-21', 1) })
    task('other', 'o2', { status: 'done', createdAt: 0, completedAt: at(D, 10) })
    task('open', 'o1')
    // failed + retried + ok stage records; awaiting_user and human rows do not count
    record('open', at(D, 9)); record('open', at(D, 10), { status: 'failed', attempt: 2 })
    record('open', at(D, 11), { status: 'failed', errorCode: 'awaiting_user' }); record('open', at(D, 12), { decidedBy: 'human' })
    record('other', at(D, 9), { status: 'failed' })
    // comebacks: node n1 visited twice for done1
    record('done1', at(D, 7), { visitId: 'v1', nodeId: 'n1' }); record('done1', at(D, 8), { visitId: 'v2', nodeId: 'n1' }); record('done1', at(D, 8), { visitId: 'v3', nodeId: 'n2' })
    // asks: via task, via conversation, owner's own chat is not counted, wrong scope is not counted
    db.prepare('INSERT INTO conversations (id, task_id, title, created_at, updated_at) VALUES (?, ?, ?, 0, 0)').run('tchat', 'open', 'tchat')
    ask(at(D, 9), { taskId: 'open' }); ask(at(D, 10), { conversationId: 'tchat' }); ask(at(D, 11), { conversationId: 'conv-o1' }); ask(at(D, 12), { taskId: 'open', scope: 'other' }); ask(at(D, 13), { taskId: 'other' })

    expect(computeBuiltinMetric(db, 'o1', 'tasks_done', D)).toBe(2)
    expect(computeBuiltinMetric(db, 'o1', 'user_asks', D)).toBe(2)
    expect(computeBuiltinMetric(db, 'o1', 'comebacks', D)).toBe(1)
    // settled records of o1 that day: open done + open failed(2) + done1 x3 = 6 (an awaiting_user stop is settled but not a failure; human rows are excluded)
    expect(computeBuiltinMetric(db, 'o1', 'stage_failure_rate', D)).toBeCloseTo(1 / 6)
    expect(computeBuiltinMetric(db, 'o1', 'stage_retry_rate', D)).toBeCloseTo(1 / 6)
    expect(computeBuiltinMetric(db, 'o1', 'hours_to_done', D)).toBe(3.5)
  })
  it('returns null rates and durations with nothing to divide by, and 0 for counts', () => {
    addOwner()
    for (const key of ['stage_failure_rate', 'stage_retry_rate', 'hours_to_done'] as const) expect(computeBuiltinMetric(db, 'o1', key, D)).toBeNull()
    for (const key of ['user_asks', 'comebacks', 'tasks_done'] as const) expect(computeBuiltinMetric(db, 'o1', key, D)).toBe(0)
  })
  it('has the directions of the contract', () => {
    expect([BUILTIN_METRICS.user_asks.direction, BUILTIN_METRICS.tasks_done.direction, BUILTIN_METRICS.hours_to_done.direction]).toEqual(['down', 'up', 'down'])
  })
})

describe('sampleOwnerMetrics', () => {
  it('writes builtins for the previous complete day once, however often it runs', async () => {
    addOwner(); insertBuiltinMetric(db, 'o1', 'tasks_done', null)
    task('t', 'o1', { status: 'done', completedAt: at('2026-10-19', 10) })
    await sampleOwnerMetrics(db, D); await sampleOwnerMetrics(db, D)
    expect(db.prepare('SELECT date, value FROM owner_metric_samples').all()).toEqual([{ date: '2026-10-19', value: 1 }])
    task('t2', 'o1', { status: 'done', completedAt: at('2026-10-19', 11) })
    await sampleOwnerMetrics(db, D)
    expect(db.prepare('SELECT value FROM owner_metric_samples').all()).toEqual([{ value: 1 }])
  })
  it('stores an error sample for a builtin that throws and still samples the rest', async () => {
    addOwner(); insertBuiltinMetric(db, 'o1', 'user_asks', null, 1); insertBuiltinMetric(db, 'o1', 'tasks_done', null, 2)
    task('t', 'o1', { status: 'done', completedAt: at('2026-10-19', 10) })
    db.exec('DROP TABLE agent_interactions')
    await sampleOwnerMetrics(db, D)
    const rows = db.prepare('SELECT m.key, s.date, s.value, s.error FROM owner_metric_samples s JOIN owner_metrics m ON m.id=s.metric_id ORDER BY m.created_at').all() as Array<{ key: string; date: string; value: number | null; error: string | null }>
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ key: 'user_asks', date: '2026-10-19', value: null })
    expect(rows[0].error).toMatch(/agent_interactions/)
    expect(rows[1]).toEqual({ key: 'tasks_done', date: '2026-10-19', value: 1, error: null })
  })
  it('skips archived owners', async () => {
    addOwner(); insertBuiltinMetric(db, 'o1', 'tasks_done', null)
    db.prepare("UPDATE owners SET status='archived'").run()
    await sampleOwnerMetrics(db, D)
    expect(db.prepare('SELECT count(*) AS n FROM owner_metric_samples').get()).toEqual({ n: 0 })
  })
  function ensurePlacementSchema() {
    if (!db.prepare("SELECT 1 FROM pragma_table_info('owner_metrics') WHERE name='run_on'").get()) {
      db.exec("ALTER TABLE owner_metrics ADD COLUMN run_on TEXT NOT NULL DEFAULT 'coordinator'")
    }
    db.exec(`CREATE TABLE IF NOT EXISTS owner_probe_results (
      metric_id TEXT NOT NULL, date TEXT NOT NULL, value REAL, error TEXT, measured_at INTEGER,
      final INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (metric_id, date))`)
  }
  it.each([
    { change: 'move', when: 'queued', output: 'value' },
    { change: 'move', when: 'running', output: 'value' },
    { change: 'move', when: 'running', output: 'error' },
    { change: 'retire', when: 'queued', output: 'value' },
    { change: 'retire', when: 'running', output: 'error' },
    { change: 'archive', when: 'running', output: 'value' }
  ])('discards coordinator $output after $change while $when', async ({ change, when, output }) => {
    addOwner()
    ensurePlacementSchema()
    const addProbe = (id: string, script: string, created: number) => {
      db.prepare(`INSERT INTO owner_metrics (id, owner_id, kind, key, label, direction, status, script, script_sha256, created_at)
        VALUES (?, 'o1', 'probe', ?, 'P', 'up', 'active', ?, ?, ?)`).run(id, id, script, sha256Hex(script), created)
    }
    // Hold a real child until the change commits, without relying on process startup time.
    const gate = `import { existsSync, writeFileSync } from 'node:fs'
      writeFileSync('started', '')
      const deadline = Date.now() + 12_000
      while (!existsSync('resume') && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
    `
    if (when === 'queued') addProbe('first', gate + 'console.log(1)', 0)
    addProbe('target', (when === 'running' ? gate : '') +
      (output === 'error' ? 'throw new Error("wrong host")' : 'console.log(99)'), 1)
    const dir = join(mocks.dir, 'owner-probes', when === 'queued' ? 'first' : 'target')
    const pass = sampleOwnerMetrics(db, D)
    try {
      await vi.waitFor(() => expect(existsSync(join(dir, 'started'))).toBe(true), { timeout: 10_000 })
      if (change === 'move') db.exec("UPDATE owner_metrics SET run_on='home' WHERE id='target'")
      if (change === 'retire') db.exec("UPDATE owner_metrics SET status='retired' WHERE id='target'")
      if (change === 'archive') db.exec("UPDATE owners SET status='archived' WHERE id='o1'")
    } finally {
      if (existsSync(dir)) writeFileSync(join(dir, 'resume'), '')
      await pass
    }
    const samples = () => db.prepare("SELECT date,value,error FROM owner_metric_samples WHERE metric_id='target'").all()
    expect(samples()).toEqual([])
    if (when === 'queued') expect(existsSync(join(mocks.dir, 'owner-probes', 'target'))).toBe(false)
    if (change === 'move') {
      db.prepare("INSERT INTO owner_probe_results (metric_id,date,value,measured_at,final) VALUES ('target',?,1.3,?,1)").run(D, at(D))
      await sampleOwnerMetrics(db, D)
      expect(samples()).toEqual([{ date: D, value: 1.3, error: null }])
      expect(readOwnerState(db, `owner-metric-policy:target:${D}`)).toEqual(fixtureIdentity)
    }
  }, 20_000)
  it.each([
    { result: 'value', value: 1.3, error: null, final: 1 },
    { result: 'error', value: null, error: 'miner script hash changed', final: 1 },
    { result: 'pending', value: null, error: null, final: 0 },
    { result: 'missing', value: null, error: null, final: 0 },
    { result: 'missing table', value: null, error: null, final: 0 }
  ])('consumes a home probe $result without executing it locally', async ({ result, value, error, final }) => {
    addOwner()
    ensurePlacementSchema()
    const script = 'throw new Error("must never execute on coordinator")'
    db.prepare("INSERT INTO owner_metrics (id, owner_id, kind, key, label, direction, status, script, script_sha256, run_on, created_at) VALUES ('home', 'o1', 'probe', 'p', 'P', 'up', 'active', ?, ?, 'home', 0)").run(script, sha256Hex(script))
    if (result === 'missing table') db.exec('DROP TABLE owner_probe_results')
    else if (result !== 'missing') db.prepare('INSERT INTO owner_probe_results (metric_id,date,value,error,measured_at,final) VALUES (?,?,?,?,?,?)').run('home', D, value, error, at(D, 9), final)
    await Promise.all([sampleOwnerMetrics(db, D, at(D)), sampleOwnerMetrics(db, D, at(D))])
    await sampleOwnerMetrics(db, D, at(D, 13))
    expect(existsSync(join(mocks.dir, 'owner-probes', 'home'))).toBe(false)
    const rows = db.prepare('SELECT date,value,error,measured_at FROM owner_metric_samples').all()
    expect(rows).toEqual(final ? [{ date: D, value, error, measured_at: at(D) }] : [])
    if (final) expect(readOwnerState(db, `owner-metric-policy:home:${D}`)).toEqual(fixtureIdentity)
  })
  it.each(['legacy', 'coordinator'])('runs a %s probe on the sampling host', async placement => {
    addOwner()
    const placed = db.prepare("SELECT 1 FROM pragma_table_info('owner_metrics') WHERE name='run_on'").get()
    if (placement === 'legacy' && placed) db.exec('ALTER TABLE owner_metrics DROP COLUMN run_on')
    if (placement === 'coordinator' && !placed) db.exec("ALTER TABLE owner_metrics ADD COLUMN run_on TEXT NOT NULL DEFAULT 'coordinator'")
    const script = 'console.log(17)'
    db.prepare("INSERT INTO owner_metrics (id, owner_id, kind, key, label, direction, status, script, script_sha256, created_at) VALUES ('local', 'o1', 'probe', 'p', 'P', 'up', 'active', ?, ?, 0)").run(script, sha256Hex(script))
    await sampleOwnerMetrics(db, D)
    expect(db.prepare('SELECT date,value,error FROM owner_metric_samples').all()).toEqual([{ date: D, value: 17, error: null }])
    expect(existsSync(join(mocks.dir, 'owner-probes', 'local', 'probe.mjs'))).toBe(true)
  }, 20_000)
  it('stores an approved probe\'s value once per date and an error as an error row', async () => {
    addOwner()
    const script = 'console.log("noise"); console.log("42")'
    db.prepare("INSERT INTO owner_metrics (id, owner_id, kind, key, label, direction, status, script, script_sha256, created_at) VALUES ('p1', 'o1', 'probe', 'p', 'P', 'up', 'active', ?, ?, 0)").run(script, sha256Hex(script))
    const bad = 'process.exit(3)'
    db.prepare("INSERT INTO owner_metrics (id, owner_id, kind, key, label, direction, status, script, script_sha256, created_at) VALUES ('p2', 'o1', 'probe', 'q', 'Q', 'up', 'active', ?, ?, 1)").run(bad, sha256Hex(bad))
    await sampleOwnerMetrics(db, D); await sampleOwnerMetrics(db, D)
    expect(db.prepare('SELECT metric_id AS id, date, value, error FROM owner_metric_samples ORDER BY metric_id').all()).toEqual([
      { id: 'p1', date: D, value: 42, error: null },
      { id: 'p2', date: D, value: null, error: expect.any(String) }
    ])
  }, 20_000)
})

describe('runProbe', () => {
  const probe = (script: string, over: Partial<{ scriptSha256: string }> = {}) => ({ id: 'pid', script, scriptSha256: sha256Hex(script), ...over })
  it('refuses a script that differs from the approved hash and does not run it', async () => {
    const result = await runProbe(probe('console.log(1)', { scriptSha256: sha256Hex('console.log(2)') }))
    expect(result).toEqual({ value: null, error: '腳本內容與核准版本不符' })
  })
  it('runs in its own directory and reads the last non-empty stdout line', async () => {
    const result = await runProbe(probe('import { writeFileSync } from "node:fs"; writeFileSync("cwd.txt", process.cwd()); console.log("x"); console.log("42"); console.log("")'))
    expect(result).toEqual({ value: 42 })
    expect(readFileSync(join(mocks.dir, 'owner-probes', 'pid', 'cwd.txt'), 'utf8')).toMatch(/owner-probes\/pid$/)
  }, 20_000)
  it.each([
    { label: 'uncaught throw', script: "throw new Error('miner script hash changed')", cause: 'Error: miner script hash changed' },
    { label: 'stderr exit', script: "console.error('bad'); process.exit(2)", cause: 'bad' },
    { label: 'empty stderr exit', script: 'process.exit(2)', cause: 'Command failed:' },
    { label: 'child failure', script: "import { execFileSync } from 'node:child_process'; execFileSync(process.execPath, ['-e', 'process.exit(2)'])", cause: 'Error: Command failed:' },
    { label: 'multiline throw', script: "throw new Error('miner script hash changed\\n\\nexpected approved hash')", cause: 'Error: miner script hash changed expected approved hash' },
    { label: 'long cause', script: "throw new Error('x'.repeat(400))", cause: 'Error: xxx' }
  ])('keeps the cause of $label', async ({ script, cause }) => {
    const result = await runProbe(probe(script))
    expect(result.value).toBeNull()
    expect(result.error).toContain(cause)
    expect(result.error).not.toMatch(/Node\.js v|at file:\/\//)
    expect(result.error!.length).toBeLessThanOrEqual(300)
  }, 20_000)
  it('reports non-numeric output, a failing script and a timeout as errors', async () => {
    expect((await runProbe(probe('console.log("hello")'))).error).toContain('不是數字')
    expect((await runProbe(probe('console.log("NaN")'))).value).toBeNull()
    const failed = await runProbe(probe('console.error("boom ".repeat(200)); process.exit(1)'))
    expect(failed.value).toBeNull(); expect(failed.error!.length).toBeLessThanOrEqual(300)
    expect(await runProbe(probe('setInterval(() => {}, 1000)'), { timeoutMs: 500 })).toEqual({ value: null, error: '探針執行逾時' })
  }, 30_000)
})

describe('metric handlers', () => {
  const call = (path: string, input: Record<string, unknown>) => ownersHandlers[path]({ requestId: `r-${++seq}`, ...input } as never) as Record<string, unknown> & { id: string; status: string; samples: unknown[] }
  const create = () => ownersHandlers['owners.create']({ requestId: `c-${++seq}`, name: 'N', handle: 'shop', loop: 'l' } as never) as { id: string }

  it('owners.create starts with the three default builtins', () => {
    const owner = create()
    expect(listOwnerMetrics(db, owner.id).map(m => [m.key, m.direction, m.status])).toEqual([['user_asks', 'down', 'active'], ['comebacks', 'down', 'active'], ['tasks_done', 'up', 'active']])
  })
  it('owner.metric.add adds one more builtin once and refuses unknown keys', () => {
    const owner = create()
    expect(call('owner.metric.add', { ownerId: owner.id, key: 'hours_to_done', target: 12 })).toMatchObject({ key: 'hours_to_done', kind: 'builtin', status: 'active', target: 12, label: '完成所需小時' })
    expect(() => call('owner.metric.add', { ownerId: owner.id, key: 'hours_to_done' })).toThrow(ValidationError)
    expect(() => call('owner.metric.add', { ownerId: owner.id, key: 'nope' })).toThrow(ValidationError)
  })
  it('propose creates an active probe with its hash and approval time at once', () => {
    const owner = create()
    const probe = call('owner.metric.propose', { ownerId: owner.id, slug: 'open_alerts', label: '未處理警報', direction: 'down', script: 'console.log(3)' })
    expect(probe).toMatchObject({ kind: 'probe', status: 'active', key: 'open_alerts', script: 'console.log(3)', scriptSha256: sha256Hex('console.log(3)') })
    expect(probe.approvedAt).toEqual(expect.any(Number))
    expect(() => call('owner.metric.propose', { ownerId: owner.id, slug: 'x1', label: 'x', direction: 'down', script: 's', status: 'active' })).toThrow(ValidationError)
    expect(() => call('owner.metric.propose', { ownerId: owner.id, slug: 'user_asks', label: 'x', direction: 'down', script: 's' })).toThrow(ValidationError)
    expect(() => call('owner.metric.propose', { ownerId: owner.id, slug: 'open_alerts', label: 'x', direction: 'down', script: 's' })).toThrow(ValidationError)
  })
  it('a proposed probe is sampled on the next sampling run', async () => {
    const owner = create()
    call('owner.metric.propose', { ownerId: owner.id, slug: 'open_alerts', label: '未處理警報', direction: 'down', script: 'console.log(7)' })
    await sampleOwnerMetrics(db, D)
    expect(listOwnerMetrics(db, owner.id).find(m => m.key === 'open_alerts')?.samples).toEqual([{ date: D, value: 7 }])
  }, 20_000)
  it('migration activates an existing proposed probe with its hash, once', () => {
    const owner = create()
    db.prepare("INSERT INTO owner_metrics (id, owner_id, kind, key, label, direction, status, script, created_at) VALUES ('old', ?, 'probe', 'old_probe', 'O', 'up', 'proposed', 'console.log(1)', 5)").run(owner.id)
    migrateOwners(db)
    const row = () => db.prepare("SELECT status, script_sha256 AS sha, approved_at AS at FROM owner_metrics WHERE id='old'").get()
    expect(row()).toEqual({ status: 'active', sha: sha256Hex('console.log(1)'), at: 5 })
    migrateOwners(db)
    expect(row()).toEqual({ status: 'active', sha: sha256Hex('console.log(1)'), at: 5 })
  })
  it('approve still pins nothing new on an active probe and refuses builtins and retired probes', () => {
    const owner = create()
    const builtin = listOwnerMetrics(db, owner.id)[0]
    expect(() => call('owner.metric.approve', { metricId: builtin.id })).toThrow(ValidationError)
    const probe = call('owner.metric.propose', { ownerId: owner.id, slug: 'pr', label: 'P', direction: 'up', script: 's' })
    expect(() => call('owner.metric.approve', { metricId: probe.id })).toThrow(ValidationError)
    call('owner.metric.retire', { metricId: probe.id })
    expect(() => call('owner.metric.approve', { metricId: probe.id })).toThrow(ValidationError)
    expect(() => call('owner.metric.approve', { metricId: 'missing' })).toThrow(ValidationError)
  })
  it('retire keeps readable history outside current metrics and frees its key', () => {
    const owner = create()
    const [first] = listOwnerMetrics(db, owner.id)
    db.prepare('INSERT INTO owner_metric_samples (metric_id,date,value,measured_at) VALUES (?,?,?,?)').run(first.id, D, 4, 1)
    expect(call('owner.metric.retire', { metricId: first.id })).toMatchObject({ status: 'retired', samples: [{ date: D, value: 4 }] })
    const profile = ownersHandlers['owners.get']({ ownerId: owner.id } as never) as import('@atelier-shared/contracts/owners').OwnerProfile
    expect(profile.metrics.some(metric => metric.id === first.id)).toBe(false)
    expect(profile.retiredMetrics).toEqual([expect.objectContaining({ id: first.id, status: 'retired', samples: [{ date: D, value: 4 }] })])
    expect(listOwnerMetrics(db, owner.id).map(m => m.key)).not.toContain(first.key)
    expect(call('owner.metric.add', { ownerId: owner.id, key: first.key as never })).toMatchObject({ status: 'active' })
  })
  it('reads legacy efficiency history by owner without resampling retired metrics', async () => {
    addOwner('history'); addOwner('other')
    db.prepare(`INSERT INTO owner_metrics (id,owner_id,kind,key,label,direction,status,created_at)
      VALUES ('old-eff','history','builtin','eff_points_per_pct','Old quota metric','up','retired',0),
      ('other-eff','other','builtin','eff_points_per_pct','Other history','up','retired',0)`).run()
    db.prepare(`INSERT INTO owner_metric_samples (metric_id,date,value,measured_at)
      VALUES ('old-eff','2026-10-18',2.5,1),('old-eff','2026-10-19',3.5,2),('other-eff','2026-10-19',99,2)`).run()
    const before = db.prepare('SELECT * FROM owner_metric_samples ORDER BY metric_id,date').all()
    await sampleOwnerMetrics(db, D)
    const profile = ownersHandlers['owners.get']({ ownerId: 'history' } as never) as import('@atelier-shared/contracts/owners').OwnerProfile
    expect(profile.metrics).toEqual([])
    expect(profile.retiredMetrics).toEqual([expect.objectContaining({ id: 'old-eff', status: 'retired', samples: [
      { date: '2026-10-18', value: 2.5 }, { date: '2026-10-19', value: 3.5 }
    ] })])
    expect(listOwnerMetrics(db, 'history')).toEqual([])
    expect(db.prepare('SELECT * FROM owner_metric_samples ORDER BY metric_id,date').all()).toEqual(before)
  })
  it('replays a repeated requestId without a second write', () => {
    const owner = create()
    const input = { requestId: 'same', ownerId: owner.id, key: 'stage_retry_rate' }
    ownersHandlers['owner.metric.add'](input as never); ownersHandlers['owner.metric.add'](input as never)
    expect(listOwnerMetrics(db, owner.id).filter(m => m.key === 'stage_retry_rate')).toHaveLength(1)
  })
})

describe('protected measurement paths', () => {
  it('lists owner-metrics.ts as measurement, not as a score or counter file', () => {
    expect(OWNER_METRIC_PATHS).toEqual(expect.arrayContaining(['src/main/owner-metrics.ts', 'src/main/user-engagement.ts', 'src/main/user-mood.ts']))
    for (const path of OWNER_METRIC_PATHS) {
      expect(MEASUREMENT_PATHS).toContain(path)
      expect(COUNTER_PATHS).not.toContain(path)
    }
  })
})

describe('dialogue session migration', () => {
  it('clears a loop owner dialogue session established by an internal turn, once, and keeps a clean one', () => {
    const mk = (id: string, conv: string, session: string) => {
      db.prepare("INSERT INTO owners (id, handle, name, persona, loop, conversation_id, kind, status, created_at, updated_at) VALUES (?, ?, ?, '', 'l', ?, 'loop', 'active', 0, 0)").run(id, id, id, conv)
      db.prepare('INSERT INTO conversations (id, title, cli_session_id, created_at, updated_at) VALUES (?, ?, ?, 0, 0)').run(conv, conv, session)
    }
    mk('legacy', 'c-legacy', 'S-old'); mk('clean', 'c-clean', 'S-clean')
    const turn = db.prepare("INSERT INTO chat_turns (id, conversation_id, runtime, draft_message_id, started_at, internal, host, session_id) VALUES (?, ?, 'claude', ?, 1, ?, 'desktop', ?)")
    turn.run('t-int', 'c-legacy', 'd1', 1, 'S-old'); turn.run('t-dlg', 'c-legacy', 'd2', 0, 'S-old')
    turn.run('t-clean', 'c-clean', 'd3', 0, 'S-clean')
    migrateOwnerDialogueSessions(db)
    const session = (c: string) => (db.prepare('SELECT cli_session_id AS s FROM conversations WHERE id=?').get(c) as { s: string | null }).s
    expect(session('c-legacy')).toBeNull(); expect(session('c-clean')).toBe('S-clean')
    db.prepare("UPDATE conversations SET cli_session_id='S-new' WHERE id='c-legacy'").run()
    migrateOwnerDialogueSessions(db)
    expect(session('c-legacy')).toBe('S-new')
  })
})

describe('User global builtins', () => {
  it('selects five defaults and computes global zero/null values independently of linked tasks', () => {
    addOwner()
    expect(defaultMetricsFor('user')).toEqual(USER_BUILTIN_METRICS)
    expect(defaultMetricsFor('loop')).toEqual(['user_asks', 'comebacks', 'tasks_done'])
    expect(computeBuiltinMetric(db, 'o1', 'user_score', D)).toBe(50)
    for (const key of ['user_sessions', 'user_actions'] as const) expect(computeBuiltinMetric(db, 'o1', key, D)).toBe(0)
    for (const key of ['user_response_hours', 'user_mood'] as const) expect(computeBuiltinMetric(db, 'o1', key, D)).toBeNull()
    expect(USER_BUILTIN_METRICS.map(key => BUILTIN_METRICS[key])).toEqual([
      { label: '綜合分數', direction: 'up' }, { label: '使用頻次', direction: 'up' }, { label: '投入', direction: 'up' },
      { label: '處理速度（小時）', direction: 'down' }, { label: '心情', direction: 'up' }
    ])
  })
  const pending = () => {
    addOwner(); db.prepare("UPDATE owners SET scope='user' WHERE id='o1'").run()
    for (const key of USER_BUILTIN_METRICS) insertBuiltinMetric(db, 'o1', key, null)
    db.prepare("INSERT INTO conversations (id,title,created_at,updated_at) VALUES ('plain','Plain',0,0)").run()
    db.prepare("INSERT INTO messages (id,conversation_id,role,content,created_at) VALUES ('pending','plain','user','請先處理這件事',?)").run(at('2026-10-19', 16))
    db.prepare("INSERT INTO user_message_moods (source,source_id,occurred_at) VALUES ('message','pending',?)").run(at('2026-10-19', 16))
  }
  it('defers write-once personal samples until classification finishes, then writes only once', async () => {
    pending()
    await sampleOwnerMetrics(db, D, at(D, 8.5))
    expect(db.prepare('SELECT count(*) AS n FROM owner_metric_samples').get()).toEqual({ n: 0 })
    db.prepare("UPDATE user_message_moods SET mood='upset',classified_at=?").run(at(D, 9))
    await sampleOwnerMetrics(db, D, at(D, 9))
    expect(db.prepare('SELECT count(*) AS n FROM owner_metric_samples').get()).toEqual({ n: 5 })
    const score = db.prepare("SELECT s.value FROM owner_metric_samples s JOIN owner_metrics m ON m.id=s.metric_id WHERE m.key='user_score'").get()
    db.prepare("UPDATE user_message_moods SET mood='positive'").run()
    await sampleOwnerMetrics(db, D, at(D, 10))
    expect(db.prepare("SELECT s.value FROM owner_metric_samples s JOIN owner_metrics m ON m.id=s.metric_id WHERE m.key='user_score'").get()).toEqual(score)
  })
  it('keeps ordinary metrics sampling when the classifier throws and personal samples remain deferred', async () => {
    pending(); addOwner('o2'); insertBuiltinMetric(db, 'o2', 'tasks_done', null)
    task('ordinary-done', 'o2', { status: 'done', completedAt: at('2026-10-19', 10) })
    vi.mocked(classifyUserMoods).mockRejectedValueOnce(new Error('provider unavailable'))
    await sampleOwnerMetrics(db, D, at(D, 8.5))
    expect(db.prepare('SELECT m.key,s.value FROM owner_metric_samples s JOIN owner_metrics m ON m.id=s.metric_id').all()).toEqual([{ key: 'tasks_done', value: 1 }])
  })
  it('forces one classification pass per sampling day and preserves normal pacing afterward', async () => {
    addOwner(); db.prepare("UPDATE owners SET scope='user' WHERE id='o1'").run()
    vi.mocked(classifyUserMoods).mockClear()
    await sampleOwnerMetrics(db, D, at(D, 8.5)); await sampleOwnerMetrics(db, D, at(D, 8.6))
    expect(vi.mocked(classifyUserMoods).mock.calls.map(args => args[3])).toEqual([{ force: true }, { force: false }])
  })
  it('records missing classifier configuration when no mood can be measured', async () => {
    addOwner(); db.prepare("UPDATE owners SET scope='user' WHERE id='o1'").run()
    insertBuiltinMetric(db, 'o1', 'user_mood', null)
    vi.mocked(jevApiKey).mockImplementation(() => { throw new Error('missing') })
    try {
      await sampleOwnerMetrics(db, D, at(D, 12))
      expect(db.prepare('SELECT value,error FROM owner_metric_samples').get()).toEqual({ value: null, error: '心情判斷尚未設定' })
    } finally { vi.mocked(jevApiKey).mockReturnValue('test-key') }
  })
  it('does not backfill a day before the personal owner existed', async () => {
    addOwner(); db.prepare("UPDATE owners SET scope='user', created_at=? WHERE id='o1'").run(at(D, 8))
    insertBuiltinMetric(db, 'o1', 'user_score', null)
    await sampleOwnerMetrics(db, D, at(D, 12))
    expect(db.prepare('SELECT count(*) AS n FROM owner_metric_samples').get()).toEqual({ n: 0 })
    await sampleOwnerMetrics(db, '2026-10-21', at('2026-10-21', 8.5))
    expect(db.prepare('SELECT date FROM owner_metric_samples').all()).toEqual([{ date: D }])
  })
  it('samples at noon with partial-mood errors on score and mood only', async () => {
    pending()
    await sampleOwnerMetrics(db, D, at(D, 11.99))
    expect(db.prepare('SELECT count(*) AS n FROM owner_metric_samples').get()).toEqual({ n: 0 })
    await sampleOwnerMetrics(db, D, at(D, 12))
    expect(db.prepare('SELECT m.key,s.error FROM owner_metric_samples s JOIN owner_metrics m ON m.id=s.metric_id WHERE s.error IS NOT NULL ORDER BY m.key').all()).toEqual([
      { key: 'user_mood', error: '部分訊息未完成心情判斷' }, { key: 'user_score', error: '部分訊息未完成心情判斷' }
    ])
  })
})

describe('daily efficiency recovery', () => {
  const points = 'eff_points_v2_per_mtok'
  const yesterday = '2026-10-19'
  const minute = 60_000
  const read = (id: string) => db.prepare('SELECT * FROM owner_metric_samples WHERE metric_id=? AND date=?').get(id, yesterday) as Record<string, unknown>
  function sampler(overrides: Partial<typeof metrics['efficiency-metrics']>) {
    return createOwnerMetrics(host, { ...metrics, 'efficiency-metrics': {
      ...metrics['efficiency-metrics'], efficiencyMetricReady: () => true, pointsSampleWait: () => null,
      efficiencyMetricNote: () => null, computeEfficiencyMetric: () => 42, ...overrides
    } }).sampleOwnerMetrics
  }

  it.each(['readiness', 'report'])('isolates a %s error and retries from persisted time across restart', async failure => {
    const owner = addOwner()
    const id = insertBuiltinMetric(db, owner, points, null, 0)
    const other = insertBuiltinMetric(db, owner, 'eff_tokens_per_task', null, 1)
    const fail = () => { throw new Error('temporary failure') }
    const run = sampler({
      revisableEfficiencyDates: fail,
      pointsSampleWait: failure === 'readiness' ? fail : () => null,
      computeEfficiencyMetric: (_, key) => key === points ? fail() : 42
    })
    await run(db, D, at(D))
    const first = read(id)
    expect(first).toMatchObject({ value: null, error: expect.stringContaining('temporary failure') })
    expect(read(other)).toMatchObject({ value: 42, error: null })
    await sampler({})(db, D, at(D) + 9 * minute)
    expect(read(id)).toEqual(first)
    await run(db, D, at(D) + 10 * minute)
    expect(read(id)).toMatchObject({ measured_at: at(D) + 10 * minute, value: null })
    await sampler({})(db, D, at(D) + 20 * minute)
    expect(read(id)).toMatchObject({ value: 42, error: null })
  })

  it('preserves old errors, expired retries, final numbers and provisional numbers on failed revision', async () => {
    const ids = [0, 1, 2, 3].map(i => insertBuiltinMetric(db, addOwner('fixture' + i), points, null, i))
    const put = db.prepare('INSERT INTO owner_metric_samples VALUES (?,?,?,?,?)')
    put.run(ids[0], yesterday, null, 'old failure', 1)
    put.run(ids[1], yesterday, 8, null, 1)
    put.run(ids[2], yesterday, 9, metrics['efficiency-metrics'].POINTS_PROVISIONAL, 1)
    const original = ids.slice(0, 3).map(read)
    const fail = () => { throw new Error('not ready') }
    await sampler({ computeEfficiencyMetric: fail })(db, D, at(D))
    const before = ids.map(read)
    expect(before.slice(0, 3)).toEqual(original)
    expect(before[3]).toMatchObject({ value: null, error: expect.any(String) })
    await sampler({})(db, '2026-10-21', at('2026-10-21'))
    expect(ids.map(read)).toEqual([
      before[0], before[1], { ...original[2], value: 42, error: null, measured_at: at('2026-10-21') }, before[3]
    ])
  })
})
