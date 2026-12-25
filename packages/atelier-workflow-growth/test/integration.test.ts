import { workflowGrowth } from '../rust/host.mjs'
import { registerExtension, resetExtensionsForTest } from '@atelier-main/extensions/registry'
// @vitest-environment node
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { getDb, initDb } from '@atelier-main/db'
import { agentInteractions, workflows, workflowNodes, tasks, taskStageRecords, taskNodeVisits, projects, workflowProjectLinks, workflowEdges } from '@atelier-main/db/schema'
import { bus } from '@atelier-main/bus'
import { migrateWorkflowGrowth } from '@atelier-main/db/workflow-growth'
import {
  cancelOptimization,
  optimizeWorkflow,
  optimizationReceipt,
  readWorkflowGrowth,
  readWorkflowSkills,
  readWorkflowSkillSummaries,
  setAttentionBudget
} from '@atelier-main/workflow-growth'
const dir = mkdtempSync(join(tmpdir(), 'atelier-workflow-growth-')),
  previous = process.env.ATELIER_DATA
let authority: string
beforeAll(() => {
  process.env.ATELIER_DATA = dir
  initDb()
  authority = readWorkflowSkills().authority
})
beforeEach(() => {
  resetExtensionsForTest()
  registerExtension({id: 'atelier-workflow-growth',version: '1.0.0',source: 'installed'}, hooks => hooks.feature('workflow-growth', () => workflowGrowth))
  const db = getDb(),
    s = db.$client
  for (const table of [
    'workflow_skill_evaluations',
    'workflow_optimization_receipts',
    'workflow_optimization_cancellations',
    'workflow_attention_budgets',
    'agent_interactions',
    'task_stage_records',
    'tasks',
    'workflows'
  ])
    s.exec(`DELETE FROM ${table}`)
  db.insert(workflows).values({ id: 'wf', name: 'Feature', status: 'active', createdAt: 1, updatedAt: 1 }).run()
  db.insert(workflowNodes)
    .values({ id: 'node', workflowId: 'wf', kind: 'stage', name: 'Develop', createdAt: 1, updatedAt: 1 })
    .run()
})
afterAll(() => {
  resetExtensionsForTest()
  vi.restoreAllMocks()
  getDb().$client.close()
  if (previous === undefined) delete process.env.ATELIER_DATA
  else process.env.ATELIER_DATA = previous
  rmSync(dir, { recursive: true, force: true })
})
const intent = () => ({ authority, requestId: crypto.randomUUID(), workflowId: 'wf', goal: 'Reduce rework' })
const optimizationTasks = () =>
  (getDb().$client.prepare('SELECT count(*) AS n FROM workflow_optimization_receipts').get() as { n: number }).n
function record(taskId: string, id: string, status: 'done' | 'failed', at: number, patch = {}) {
  const db = getDb()
  db.insert(tasks)
    .values({
      id: taskId,
      title: taskId,
      workflowId: 'wf',
      status: 'done',
      createdAt: at - 100,
      updatedAt: at,
      completedAt: at
    })
    .onConflictDoNothing()
    .run()
  db.insert(taskStageRecords)
    .values({
      id,
      taskId,
      nodeId: 'node',
      status,
      createdAt: at - 100,
      completedAt: at,
      visitId: `visit-${taskId}`,
      ...patch
    })
    .run()
}
it('counts only user answers as workflow interventions', () => {
  const now = Date.now() + 1000
  record('t', 'r', 'done', now)
  for (const answeredBy of [null, 'agent']) getDb().insert(agentInteractions).values({
    id: answeredBy ?? 'user', requestKey: answeredBy ?? 'user', scopeKind: 'workflow-stage', scopeId: 't',
    scopeVersion: 'node:1', taskId: 't', nodeId: 'node', title: 'Choice', html: '', status: 'answered',
    answeredBy, response: { choice: 'yes' }, createdAt: now - 50, updatedAt: now - 1, answeredAt: now - 1
  }).run()
  expect(readWorkflowGrowth({ id: 'wf' }).evaluations[0]).toMatchObject({ interventions: 1 })
})
it('records immutable evidence and missing coverage once per stage record', () => {
  record('t1', 'r1', 'done', 1000, { visitId: null })
  let d = readWorkflowGrowth({ id: 'wf' })
  expect(d.evaluations[0]).toMatchObject({ score: null, coverage: 0, interventions: null })
  expect(d.stages[0]).toMatchObject({ nodeId: 'node', score: null, samples: 0 })
  record('t1', 'r2', 'done', 2000, { attempt: 2 })
  d = readWorkflowGrowth({ id: 'wf' })
  expect(d.evaluations).toHaveLength(2)
  expect(d.evaluations[0]).toMatchObject({ recordId: 'r1', score: null })
  expect(d.progress).toEqual({ score: null, samples: 0 })
  expect(readWorkflowGrowth({ id: 'wf' }).evaluations).toEqual(d.evaluations)
})
it('does not count running attempts, includes failures and needs three distinct baselines', () => {
  for (let n = 1; n <= 3; n++) record(`t${n}`, `r${n}`, 'done', n * 1000)
  record('t4', 'r4', 'failed', 4000, { createdAt: 3800 })
  getDb()
    .insert(taskStageRecords)
    .values({ id: 'running', taskId: 't4', nodeId: 'node', status: 'running', createdAt: 5000 })
    .run()
  const d = readWorkflowGrowth({ id: 'wf' })
  expect(d.evaluations).toHaveLength(4)
  expect(d.evaluations[3]).toMatchObject({ efficiency: 50, smoothness: 0, success: false })
  // Three clean runs at 100 and one failure at 29 (efficiency 50, smoothness 0).
  expect(d.stages[0]).toMatchObject({ samples: 4, score: 82 })
})
it('saves budgets only for real stages and does not rewrite existing snapshots', () => {
  expect(() => setAttentionBudget({ nodeId: 'node', budget: -1 })).toThrow()
  expect(() => setAttentionBudget({ nodeId: 'missing', budget: 1 })).toThrow()
  record('t', 'r', 'done', Date.now() + 100)
  const before = readWorkflowGrowth({ id: 'wf' }).evaluations
  setAttentionBudget({ nodeId: 'node', budget: 4 })
  const after = readWorkflowGrowth({ id: 'wf' })
  expect(after.stages[0].budget).toBe(4)
  expect(after.evaluations).toEqual(before)
})
it('keeps prior evidence intact when batch synchronization is interrupted and recovers completely on retry', () => {
  const sqlite = getDb().$client
  const snapshots = () => (sqlite.prepare('SELECT snapshot FROM workflow_skill_evaluations ORDER BY completed_at, record_id')
    .all() as Array<{ snapshot: string }>).map(row => JSON.parse(row.snapshot))
  record('t1', 'r1', 'done', 1000)
  const prior = readWorkflowGrowth({ id: 'wf' }).evaluations
  for (let n = 2; n <= 4; n++) record(`t${n}`, `r${n}`, 'done', n * 1000)
  const expected = readWorkflowGrowth({ id: 'wf' })
  sqlite.exec("DELETE FROM workflow_skill_evaluations WHERE record_id <> 'r1'")
  sqlite.exec(`CREATE TRIGGER interrupt_catalogue BEFORE INSERT ON workflow_skill_evaluations
    WHEN NEW.record_id = 'r3' BEGIN SELECT RAISE(ABORT, 'interrupted snapshot write'); END`)
  try {
    expect(() => readWorkflowSkillSummaries()).toThrow('interrupted snapshot write')
    expect(snapshots()).toEqual(prior)
  } finally {
    sqlite.exec('DROP TRIGGER interrupt_catalogue')
  }
  const recovered = readWorkflowSkillSummaries()
  expect(recovered.skills[0]).toMatchObject(expected.progress)
  expect(snapshots()).toEqual(expected.evaluations)
  expect(readWorkflowSkillSummaries()).toEqual(recovered)
  expect(snapshots()).toEqual(expected.evaluations)
})

it.each([false, true])('independently batch-synchronizes detail-equivalent evidence (existing baselines: %s)', (existingBaselines) => {
  const sqlite = getDb().$client
  for (let n = 1; n <= 3; n++) record(`t${n}`, `r${n}`, 'done', n * 1000)
  if (existingBaselines) readWorkflowGrowth({ id: 'wf' })
  const baselineIds = (sqlite.prepare('SELECT record_id AS id FROM workflow_skill_evaluations').all() as Array<{ id: string }>).map(row => row.id)
  record('t4', 'r4', 'failed', 4000, { createdAt: 3800 })
  record('t4', 'retry-record', 'done', 4500, { createdAt: 4300, attempt: 2 })
  record('legacy', 'legacy-record', 'done', 5000, { visitId: null })
  getDb().insert(workflows).values({ id: 'previous', name: 'Previous workflow', createdAt: 1, updatedAt: 1 }).run()
  getDb().insert(workflowNodes).values({ id: 'previous-node', workflowId: 'previous', kind: 'stage', name: 'Previous stage', createdAt: 1, updatedAt: 1 }).run()
  getDb().insert(tasks).values({ id: 'previous-task', title: 'Previous task', workflowId: 'previous', status: 'done', createdAt: 1, updatedAt: 2 }).run()
  getDb().insert(taskStageRecords).values([
    { id: 'previous-record', taskId: 'previous-task', nodeId: 'previous-node', status: 'done', createdAt: 1, completedAt: 2 },
    { id: 'reassigned-record', taskId: 't1', nodeId: 'previous-node', status: 'done', createdAt: 1, completedAt: 2 }
  ]).run()
  // Build the oracle through the detail entry point, then discard only its new
  // snapshots. The batch reader must reconstruct them from the unchanged source.
  const expected = ['wf', 'previous'].map(id => readWorkflowGrowth({ id }))
  sqlite.prepare('DELETE FROM workflow_skill_evaluations WHERE record_id NOT IN (SELECT value FROM json_each(?))').run(JSON.stringify(baselineIds))
  const first = readWorkflowSkillSummaries(), second = readWorkflowSkillSummaries()
  expect(first).toEqual(second)
  for (const detail of expected) {
    expect(first.skills.find(item => item.workflow.id === detail.workflowId)).toMatchObject(detail.progress)
    const actual = (sqlite.prepare('SELECT snapshot FROM workflow_skill_evaluations WHERE workflow_id = ? ORDER BY completed_at, record_id')
      .all(detail.workflowId) as Array<{ snapshot: string }>).map(row => JSON.parse(row.snapshot))
    expect(actual).toEqual(detail.evaluations)
  }
  expect(expected[0].evaluations.find(item => item.recordId === 'retry-record')).toMatchObject({ retries: 1, efficiency: 50 })
  expect(first.skills[0].samples).toBe(6)
  expect(expected[0].evaluations).toHaveLength(6)
})

