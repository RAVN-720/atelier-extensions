import { describe,expect,it } from 'vitest'
import { evaluationScore, skillScore, workflowGrowth } from '../rust/host.mjs'
import type { GrowthInput } from '@atelier-main/workflow-growth-feature'
import type { SkillEvaluation } from '@atelier-shared/workflow-growth'

describe('workflow scoring', () => {
  it('averages the latest 20 scored evaluations and ignores unscored ones', () => {
    const evaluation = (score: number | null) => ({ score }) as SkillEvaluation
    expect(skillScore([])).toEqual({ score: null, samples: 0 })
    expect(skillScore([evaluation(null), evaluation(60), evaluation(71)])).toEqual({ score: 66, samples: 2 })
    expect(skillScore([...Array(5)].map(() => evaluation(0)).concat([...Array(20)].map(() => evaluation(90))))).toEqual({
      score: 90,
      samples: 20
    })
  })
  it('scores median efficiency, budget excess and retry friction', () => {
    expect(
      evaluationScore({
        durationMs: 400,
        baselines: [100, 200, 300],
        interventions: 2,
        budget: 1,
        retries: 0,
        reworks: 0,
        success: true,
        visitsKnown: true
      })
    ).toMatchObject({ efficiency: 50, attention: 50, smoothness: 100, score: 65, coverage: 100 })
  })
})


it('preserves callback order, repeated visits, eligibility and partial coverage', () => {
  const row = { nodeId: 's', taskId: 't', createdAt: 100, visitId: 'visit', attempt: 1, decidedBy: null, model: null }
  const inserted: SkillEvaluation[] = []
  const input: GrowthInput = {
    nodes: [{ id: 's', name: 'Stage', kind: 'stage' }], workflowTasks: [{ id: 't', title: '工作' }],
    records: [
      { ...row, id: '1', status: 'failed', completedAt: 110, decidedBy: 'human' },
      { ...row, id: '2', status: 'done', completedAt: 120, attempt: 3 },
      { ...row, id: '3', status: 'done', completedAt: 130, visitId: 'second' },
      { ...row, id: '4', status: 'running', completedAt: null },
      { ...row, id: '5', status: 'done', completedAt: 140, nodeId: 'unrelated' }
    ],
    interactions: [{ taskId: 't', nodeId: 's', answeredAt: 120 }, { taskId: 't', nodeId: 's', answeredAt: 140 }],
    observedSince: 99, existing: [], budgetMap: new Map([['s', 1]]), insert: s => inserted.push(s)
  }
  workflowGrowth.syncGrowthEvidence(input)
  expect(inserted.map(s => s.recordId)).toEqual(['1', '2', '3'])
  expect(inserted[2]).toMatchObject({ taskTitle: '工作', retries: 2, reworks: 1, interventions: 2, efficiency: null,
    smoothness: 25, attention: 50, coverage: 60, ruleVersion: 1 })
  workflowGrowth.syncGrowthEvidence(input)
  expect(inserted).toHaveLength(3)
  expect(input.existing).toEqual(inserted)
})

it('isolates nested backfills and stops on insert errors across page boundaries', () => {
  const generate = (size: number, insert: GrowthInput['insert']): GrowthInput => ({
    nodes: [{ id: 's', name: 'Stage', kind: 'stage' }], workflowTasks: [{ id: 't', title: '工作' }],
    records: Array.from({ length: size }, (_, i) => ({
      id: String(i), nodeId: 's', taskId: 't', createdAt: 100, visitId: 'v', attempt: 1,
      decidedBy: null, model: null, completedAt: 200 + i, status: 'done'
    })),
    interactions: [], observedSince: 99, existing: [], budgetMap: new Map(), insert
  })
  const nested = generate(64, () => {})
  const outer = generate(131, row => {
    if (row.recordId === '63') workflowGrowth.syncGrowthEvidence(nested)
    if (row.recordId === '64') throw new Error('insert failed')
  })
  expect(() => workflowGrowth.syncGrowthEvidence(outer)).toThrow('insert failed')
  expect(nested.existing).toHaveLength(64)
  expect(outer.existing).toHaveLength(64)
  workflowGrowth.syncGrowthEvidence({ ...outer, insert: () => {} })
  expect(outer.existing.map(r => r.recordId)).toEqual(outer.records.map(r => r.id))
})

it('proposes the latest twenty matching evaluations in chronological order', () => {
  const evaluations = Array.from({ length: 101 }, (_, i) =>
    ({ recordId: String(i), nodeId: i % 2 ? 'other' : 's', taskId: i % 5 ? 't' : 'skip' }) as SkillEvaluation)
  const result = workflowGrowth.proposal({
    source: { id: 'w', name: 'workflow' }, node: { id: 's', name: 'stage' }, targetTask: { id: 't', title: 'work' },
    goal: 'fewer retries', evaluations
  })
  expect(result.notes.endsWith(JSON.stringify(evaluations.filter(e => e.nodeId === 's' && e.taskId === 't').slice(-20)))).toBe(true)
})

it('keeps proposal defaults, approval requirements and fresh output schemas', () => {
  const input = { source: { name: 'A', id: 'workflow' }, targetTask: null, node: null, goal: '  trim  ', evaluations: [] }
  const first = workflowGrowth.proposal(input)
  expect(first.title).toBe('優化 A')
  expect(first.notes).toContain('來源 step: 全部\n來源 task: 全部\n改善目標：trim\n')
  expect(first.stage.goal).toContain('requires explicit user approval')
  first.stage.outputSchema.required.length = 0
  expect(workflowGrowth.proposal(input).stage.outputSchema.required).toEqual(['summary', 'proposalPath'])
  expect(workflowGrowth.proposal({ ...input, targetTask: { id: '', title: '' } }).title).toBe('優化 ')
})

it('captures the last matching title before a callback can rename the next task', () => {
  const row = { nodeId: 's', createdAt: 100, visitId: 'v', attempt: 1, decidedBy: null, model: null, completedAt: 101, status: 'done' as const }
  const workflowTasks = [{ id: 'a', title: 'first' }, { id: 'b', title: 'old' }, { id: 'b', title: 'second' }]
  const titles: string[] = []
  const input: GrowthInput = {
    nodes: [{ id: 's', name: 'Stage', kind: 'stage' }], workflowTasks,
    records: ['a','b','missing'].map(id => ({ ...row, id, taskId: id })),
    interactions: [], observedSince: 99, existing: [], budgetMap: new Map(),
    insert(snapshot) { titles.push(snapshot.taskTitle); workflowTasks[2].title = 'renamed' }
  }
  expect(() => workflowGrowth.syncGrowthEvidence(input)).toThrow('Unknown workflow record')
  expect(titles).toEqual(['first', 'second'])
})
