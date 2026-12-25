import { installEvaluation } from './install'
import { waitFor } from '@atelier-test/wait'
import { budgetSnapshot } from '@atelier-main/test-support/budget-fixture'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { eq } from 'drizzle-orm'
import { initDb, getDb } from '@atelier-main/db'
import { startModelTrial } from '@atelier-main/model-routing'
import { migrateModelRouting } from '@atelier-main/db/model-routing'
import { refreshLaneQuota, resetLaneQuotaCache } from '@atelier-main/lane-quota'
import { syncProviderAccounts } from '@atelier-main/execution-settings'
import { taskNodeVisits, taskStageRecords, tasks, tokenUsageEvents, workflowEdges, workflowNodes, workflows } from '@atelier-main/db/schema'
import { retryCurrentStage, runDueRetries, runPickup } from '@atelier-main/ticket-engine'
import * as retryState from '@atelier-main/workflow-retry-state'
import { startHoldReason } from '@atelier-main/start-holds'

/** The engine with the real trial rules: which model and session a retry of a trial's candidate gets. */
const script = vi.hoisted(() => ({ budget: null as unknown, spawns: [] as { model?: string; home?: string; resume?: string; effort?: string }[] }))
vi.mock('@atelier-main/stage-runner', async original => ({ ...await original<typeof import('@atelier-main/stage-runner')>(),
  spawnStageRunAsync: vi.fn(async (opts: { model?: string; resumeSessionId?: string; reasoningEffort?: string; environment?: Record<string, string> }) => {
    script.spawns.push({ model: opts.model, home: opts.environment?.CODEX_HOME, resume: opts.resumeSessionId, effort: opts.reasoningEffort })
    return { pid: 4242, outFile: '/tmp/none' }
  }),
  awaitStageRun: vi.fn(async () => ({ reply: '```json\n{"summary":"x"}\n```', sessionId: 'session', usage: null, failure: null })),
  pidAlive: vi.fn(() => false), isAgentProcess: vi.fn(() => false)
}))
vi.mock('@atelier-main/workflow-script-runner', async original => ({ ...await original<typeof import('@atelier-main/workflow-script-runner')>(), runWorkflowScript: async () => ({ summary: 'script' }) }))
vi.mock('@atelier-main/budget', () => ({ getCachedBudgetSnapshot: () => script.budget, getBudgetSnapshot: vi.fn(async () => script.budget ?? budgetSnapshot()) }))

const directory = mkdtempSync(join(tmpdir(), 'atelier-trial-engine-'))
const HOME_1 = join(directory, 'codex-atelier-1'), HOME_2 = join(directory, 'codex-atelier-2')
const cell = { category: 'extract', complexity: 1, workload: 1 }
let previousData: string | undefined

beforeAll(() => { installEvaluation();
  previousData = process.env.ATELIER_DATA
  process.env.ATELIER_DATA = directory; initDb(); migrateModelRouting(getDb().$client)
  writeFileSync(join(directory, 'execution-settings.json'), JSON.stringify({ defaultRuntime: 'codex', codexAccount: 'codex-primary', laneLimitPolicy: 'enforce' }))
  writeFileSync(join(directory, 'quota-settings.json'), JSON.stringify({ primaryHome: HOME_1, secondaryHome: HOME_2, lowUsageEnabled: false, lowUsagePercent: 20,
    lowRemainingEnabled: true, lowRemainingPercent: 20, surplusEnabled: false, surplusPercent: 20, leadHours: 24 }))
  mkdirSync(join(directory, 'agent-runs'), { recursive: true })
  syncProviderAccounts()
})
afterEach(() => { getDb().update(tasks).set({ status: 'done' }).run(); script.spawns.length = 0; script.budget = null; resetLaneQuotaCache() })
afterAll(async () => {
  await new Promise(resolve => setTimeout(resolve, 250))
  if (previousData === undefined) delete process.env.ATELIER_DATA; else process.env.ATELIER_DATA = previousData
  rmSync(directory, { recursive: true, force: true })
})

/** A task whose stage failed on codex1 while it ran a trial's candidate. */
function failedTrial(id: string, failure: object) {
  const db = getDb(), sql = db.$client, now = Date.now(), workflow = `wf-${id}`, stage = `${id}-stage`, visitId = `${id}-visit`
  db.insert(workflows).values({ id: workflow, name: id, status: 'active', createdAt: now, updatedAt: now }).run()
  db.insert(workflowNodes).values([
    { id: stage, workflowId: workflow, name: 'Dev', kind: 'stage', assigneeType: 'codex', model: 'gpt-6-astra', posX: 0, posY: 0, createdAt: now, updatedAt: now },
    { id: `${id}-review`, workflowId: workflow, name: 'Review', kind: 'stage', assigneeType: 'codex', model: 'gpt-6-judge', outputSchema: { properties: { decision: { enum: ['approved', 'rejected'] } } } as never, posX: 0, posY: 0, createdAt: now, updatedAt: now },
    { id: `${id}-end`, workflowId: workflow, name: 'End', kind: 'end', assigneeType: 'codex', posX: 0, posY: 0, createdAt: now, updatedAt: now }
  ]).run()
  db.insert(workflowEdges).values([{ id: `${id}-e1`, workflowId: workflow, fromNodeId: stage, toNodeId: `${id}-review`, createdAt: now }]).run()
  for (const [benchmark, model] of [['candidate', 'gpt-6-candidate'], ['incumbent', 'gpt-6-astra']]) sql.prepare("INSERT INTO model_benchmarks (id,request_id,input_json,status,result_json,created_at) VALUES (?,?,'{}','done',?,?)")
    .run(id + benchmark, id + benchmark, JSON.stringify({ presetId: 'p', presetHash: 'h', cell, runtime: 'codex', model, passed: true }), now)
  const { trialId } = startModelTrial(sql, { requestId: id, nodeId: stage, candidateBenchmarkId: `${id}candidate`, incumbentBenchmarkId: `${id}incumbent`, objective: 'cost', rationale: 'x',
    acceptance: { nodeId: `${id}-review`, field: 'decision', pass: 'approved', fail: ['rejected'] } } as never, [{ id: 'p', presetHash: 'h' }], now - 1000) as { trialId: string }
  db.insert(tasks).values({ id, title: id, status: 'in_progress', priority: 'high', sortOrder: 0, workflowId: workflow, currentNodeId: stage, arrivedAt: now, createdAt: now, updatedAt: now }).run()
  db.insert(taskNodeVisits).values({ id: visitId, taskId: id, nodeId: stage, status: 'active', arrivedAt: now, createdAt: now }).run()
  db.insert(taskStageRecords).values({ id: `${id}-record`, taskId: id, nodeId: stage, visitId, status: 'failed', lane: 'codex1', model: 'gpt-6-candidate', sessionId: 'session', attempt: 1, retryable: 1,
    errorCode: 'transport', error: 'stream disconnected', nextRetryAt: now - 1, createdAt: now - 5, completedAt: now, ...failure }).run()
  db.insert(tokenUsageEvents).values({ id: `${id}-usage`, source: 'task', sourceId: id, refId: `${id}-record`, reasoningEffort: 'low', startedAt: 1, createdAt: 1, updatedAt: 1 }).run()
  sql.prepare('INSERT INTO model_routing_assignments (id,trial_id,task_id,node_id,visit_id,record_id,cell_json,classifier_version,task_fingerprint,model,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, trialId, id, stage, visitId, `${id}-record`, JSON.stringify(cell), 'v', 'f', 'gpt-6-candidate', 'pending', now)
  writeFileSync(join(directory, 'agent-runs', `${id}-record.codex-home`), HOME_1)
}
const started = async () => {
  await runDueRetries(); await runPickup()
  await waitFor(() => expect(script.spawns.length).toBeGreaterThan(0), { timeout: 4000 })
  return script.spawns[0]
}

it('an ordinary retry goes back to the incumbent in a new session', async () => {
  failedTrial('ordinary', {})
  expect(await started()).toMatchObject({ model: 'gpt-6-astra', home: HOME_1, resume: undefined, effort: 'high' })
})
it('a switch of account after a refused login carries the candidate', async () => {
  failedTrial('switch', { attempt: 3, retryable: 0, errorCode: 'authentication_error', error: '401 Unauthorized' })
  expect(await started()).toMatchObject({ model: 'gpt-6-candidate', home: HOME_2, resume: undefined })
})
it('a series that began on another account keeps its model and session', async () => {
  failedTrial('routed', { fallbackReason: 'lane-route-start: {"preferred":"codex2","lane":"codex1","skipped":[{"lane":"codex2","why":"over_cap","usedPercent":99}],"checkedAtMs":1}' })
  expect(await started()).toMatchObject({ model: 'gpt-6-candidate', home: HOME_1, resume: 'session', effort: 'low' })
})
it('a series that was switched to its account keeps its model and session', async () => {
  failedTrial('switched', { fallbackReason: 'codex2 → codex1 · 登入失效: 401' })
  expect(await started()).toMatchObject({ model: 'gpt-6-candidate', home: HOME_1, resume: 'session', effort: 'low' })
})
it('the extra attempt on an account nothing else can take over from keeps the candidate and its session', async () => {
  script.budget = budgetSnapshot({ codex1: 10, codex2: 100, claude: 100 }); resetLaneQuotaCache(); await refreshLaneQuota()
  failedTrial('extra', { attempt: 3, errorCode: 'server_overloaded', error: 'Selected model is at capacity' })
  expect(await started()).toMatchObject({ model: 'gpt-6-candidate', home: HOME_1, resume: 'session', effort: 'low' })
})
/** A stage that has not run yet. */
function freshStage(id: string) {
  failedTrial(id, {})
  getDb().delete(taskStageRecords).where(eq(taskStageRecords.taskId, id)).run()
}
describe('a start that throws before its record exists', () => {
  const broken = (reason: string) => { getDb().$client.exec(`CREATE TRIGGER no_record BEFORE INSERT ON task_stage_records BEGIN SELECT RAISE(ABORT, '${reason}'); END`) }
  const repaired = () => { getDb().$client.exec('DROP TRIGGER IF EXISTS no_record') }
  const errors = () => vi.mocked(console.error).mock.calls.filter(([text]) => String(text).includes('could not start'))
  /** The nth try comes no sooner than 1 + 2 + 4 + … seconds after the first, however slow the machine is. */
  const atMost = (begun: number) => 1 + Math.floor(Math.log2((Date.now() - begun) / 1000 + 1))
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
  afterEach(() => { repaired(); vi.mocked(console.error).mockRestore() })

  it('is not tried again at once, says so, and starts by itself once it can', async () => {
    freshStage('throws'); broken('no record')
    const begun = Date.now()
    for (let round = 0; round < 5; round++) await runPickup()
    await new Promise(resolve => setTimeout(resolve, 400))
    expect(errors().length).toBeGreaterThan(0)
    expect(errors().length).toBeLessThanOrEqual(atMost(begun))
    expect(script.spawns).toEqual([])
    expect(startHoldReason('throws-visit')).toContain('no record')
    repaired()
    await waitFor(() => expect(script.spawns.length).toBeGreaterThan(0), { timeout: 5000 })
    expect(getDb().$client.prepare("SELECT count(*) AS n FROM dispatch_gate_waits WHERE task_id = 'throws' AND ended_at IS NULL").get()).toEqual({ n: 0 })
  })
  it('waits longer each time, and not at all for the person\'s own Retry', async () => {
    freshStage('backoff'); broken('still broken')
    const begun = Date.now()
    await runPickup(); await waitFor(() => expect(errors()).toHaveLength(1))
    await waitFor(() => expect(errors()).toHaveLength(2), { timeout: 4000 })
    expect(errors().map(([text]) => /next try in (\d+)s/.exec(String(text))![1])).toEqual(['1', '2'])
    await new Promise(resolve => setTimeout(resolve, 1300))
    expect(errors().length).toBeLessThanOrEqual(atMost(begun))
    const before = errors().length
    retryCurrentStage('backoff')
    await waitFor(() => expect(errors().length).toBeGreaterThan(before), { timeout: 600 })
    repaired(); retryCurrentStage('backoff')
    await waitFor(() => expect(script.spawns.length).toBeGreaterThan(0), { timeout: 2500 })
  })
  it('whatever threw: a step before the record, and an intent that is replayed', async () => {
    const begun = Date.now()
    freshStage('plan'); vi.spyOn(retryState, 'planAttempt').mockImplementation(() => { throw new Error('no plan') })
    retryCurrentStage('plan')
    await waitFor(() => expect(errors().length).toBeGreaterThan(0))
    vi.mocked(retryState.planAttempt).mockRestore()
    for (let round = 0; round < 10; round++) await runPickup()
    if (Date.now() - begun < 1000) expect(script.spawns).toEqual([])
    await waitFor(() => expect(script.spawns.length).toBeGreaterThan(0), { timeout: 4000 })
  })
  const planFails = (...ids: string[]) => {
    const real = retryState.planAttempt
    return vi.spyOn(retryState, 'planAttempt').mockImplementation((...args) => { if (ids.includes(args[0].taskId!)) throw new Error('no plan'); return real(...args) })
  }
  it('one that cannot even be planned waits, and the sweep starts the others', async () => {
    freshStage('unplanned'); freshStage('planned')
    const plan = planFails('unplanned'), begun = Date.now(), tries = () => plan.mock.calls.filter(([input]) => input.taskId === 'unplanned').length
    for (let round = 0; round < 5; round++) await runPickup()
    await waitFor(() => expect(getDb().select().from(taskStageRecords).where(eq(taskStageRecords.taskId, 'planned')).all().length).toBeGreaterThan(0), { timeout: 2500 })
    expect(tries()).toBeGreaterThan(0)
    expect(tries()).toBeLessThanOrEqual(atMost(begun))
    expect(errors().length).toBe(tries())
    plan.mockRestore()
    await waitFor(() => expect(getDb().select().from(taskStageRecords).where(eq(taskStageRecords.taskId, 'unplanned')).all().length).toBeGreaterThan(0), { timeout: 5000 })
  })
  it('nor does it keep the other due retries, and it is looked at again later', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const id of ['stuck-retry', 'due-retry']) { failedTrial(id, {}); getDb().update(taskStageRecords).set({ nextRetryAt: Date.now() - 1 }).where(eq(taskStageRecords.taskId, id)).run() }
    const plan = planFails('stuck-retry')
    await runDueRetries()
    await waitFor(() => expect(getDb().select().from(taskStageRecords).where(eq(taskStageRecords.taskId, 'due-retry')).all().length).toBeGreaterThan(1), { timeout: 2500 })
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/stuck-retry deferred.*no plan/))
    plan.mockRestore(); warn.mockRestore()
  })
  describe('nor one that ends without a record and changes nothing', () => {
    const attempts = () => vi.mocked(console.warn).mock.calls.filter(([text]) => String(text).includes('lost its fallback')).length
    /** The sweep and start both plan without a timestamp. For an unstable
     * destination, let each sweep through and park the following start. */
    const planPark = (inSweep: boolean) => {
      const real = retryState.planAttempt
      let calls = 0
      return vi.spyOn(retryState, 'planAttempt').mockImplementation((...args) => {
        const planned = real(...args)
        return inSweep || ++calls % 2 === 0 ? { ...planned, park: true } : planned
      })
    }
    beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}) })
    afterEach(() => { vi.mocked(console.warn).mockRestore() })
    it('the sweep does not start what its plan parks', async () => {
      freshStage('parked')
      const plan = planPark(true)
      for (let round = 0; round < 5; round++) await runPickup()
      await new Promise(resolve => setTimeout(resolve, 300))
      plan.mockRestore()
      expect([attempts(), script.spawns]).toEqual([0, []])
    })
    it('and whoever starts it, it is not started again and again', async () => {
      freshStage('restless')
      const plan = planPark(false)
      const begun = Date.now()
      for (let round = 0; round < 5; round++) await runPickup()
      await new Promise(resolve => setTimeout(resolve, 500))
      expect(attempts()).toBeGreaterThan(0)
      // Three at once, then no sooner than 1 + 2 + … seconds.
      expect(attempts()).toBeLessThanOrEqual(2 + atMost(begun))
      expect(plan.mock.calls.length).toBeLessThan(40)
      plan.mockRestore()
      retryCurrentStage('restless')
      await waitFor(() => expect(script.spawns.length).toBeGreaterThan(0), { timeout: 2500 })
    })
  })
  it('a script stage too', async () => {
    freshStage('script-throws'); broken('no script record')
    getDb().update(workflowNodes).set({ assigneeType: 'script', scriptLanguage: 'shell', scriptSource: 'true' }).where(eq(workflowNodes.id, 'script-throws-stage')).run()
    const begun = Date.now()
    for (let round = 0; round < 3; round++) await runPickup()
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(errors().length).toBeGreaterThan(0)
    expect(errors().length).toBeLessThanOrEqual(atMost(begun))
    repaired()
    await waitFor(() => expect(getDb().select().from(taskStageRecords).where(eq(taskStageRecords.taskId, 'script-throws')).all().length).toBeGreaterThan(0), { timeout: 5000 })
    expect(getDb().$client.prepare("SELECT count(*) AS n FROM dispatch_gate_waits WHERE task_id = 'script-throws' AND ended_at IS NULL").get()).toEqual({ n: 0 })
  })
  it('a broken trial does not keep other stages from starting', async () => {
    freshStage('others'); getDb().$client.prepare("UPDATE model_routing_trials SET input_json = '{' WHERE request_id = 'others'").run()
    expect(await started()).toMatchObject({ model: 'gpt-6-astra' })
    getDb().$client.prepare("DELETE FROM model_routing_trials WHERE request_id = 'others'").run()
  })
})
