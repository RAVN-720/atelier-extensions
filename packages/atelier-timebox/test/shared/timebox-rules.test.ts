// @vitest-environment node
import { describe,expect,it } from 'vitest'
import type { FragmentItem } from '../../src/shared/contracts/timebox'
import { computeTimeboxNow, newPlanBlock } from '../../src/shared/timebox-placement'
import {
cachedFocus,blockingInteraction,fragmentDue,humanStageKind,classifyWork,focusLabels,learnedEstimate,splitFocusMinutes,type WorkFacts
} from '../../src/shared/timebox-rules'
import { instantAt } from '../../src/shared/timebox-time'

const facts = (overrides: Partial<WorkFacts> = {}): WorkFacts => ({
  itemId: 't', kindKey: 'task:p:w', title: 'x', hasWorkflow: false, workflowAutomated: false, userSteeringMessages: 0, hasAgentChat: false, ...overrides
})
const none = { focus: 0, fragment: 0 }

describe('classifyWork', () => {
  it.each([
    ["the user's focus override wins over regular workflow work", facts({ hasWorkflow: true, workflowAutomated: true }), 'focus', 'user', '你指定為專注工作'],
    ['keeps work without a workflow focus', facts(), null, 'rule', '沒有工作流程，要你親自做'],
    ['steering beats an automated workflow', facts({ hasWorkflow: true, workflowAutomated: true, userSteeringMessages: 5 }), null, 'rule', '要你跟 AI 邊做邊調'],
    ['new workflows need focus', facts({ hasWorkflow: true }), null, 'rule', 'Atelier 還沒自動做過這類工作']
  ] as const)('%s', (_name, work, override, source, reason) => {
    expect(focusLabels[classifyWork(work, override, none) - 1]).toEqual({ source, reason })
  })
  it('keeps fragments out and only asks for unresolved rows', () => {
    expect(classifyWork(facts(), 'fragment')).toBe(0)
    expect(classifyWork(facts({ hasWorkflow: true, workflowAutomated: true }), null)).toBe(0)
    expect(classifyWork(facts({ hasAgentChat: true }), null)).toBeLessThan(0)
    expect(focusLabels[classifyWork(facts(), null, { focus: 2, fragment: 0 }) - 1].reason).toBe('你把同類工作設為專注工作')
    expect(focusLabels[cachedFocus(true, 'focus', 0, 0, 10) - 1].source).toBe('jev')
    expect(cachedFocus(true, 'fragment', 0, 0, 0)).toBe(0)
    expect(cachedFocus(false, 'fragment', 0, 0, 0)).toBeLessThan(0)
  })
})

describe('learnedEstimate', () => {
  const record = (estimateMinutes: number, actualMinutes: number) => ({ estimateMinutes, actualMinutes })
  it('needs three records and a median at or under 0.85', () => {
    expect(learnedEstimate(60, [record(60, 30), record(60, 30)])).toEqual({ estimateMinutes: 60, note: null })
    expect(learnedEstimate(60, [record(60, 54), record(60, 54), record(60, 54)])).toEqual({ estimateMinutes: 60, note: null })
    expect(learnedEstimate(60, [record(60, 42), record(60, 45), record(60, 70)])).toEqual({ estimateMinutes: 45, note: '這類工作通常比預估快 25%' })
  })
})

describe('splitFocusMinutes', () => {
  it('splits focus work into parts of at most the threshold', () => {
    expect(splitFocusMinutes(120, 90)).toEqual([60, 60])
    expect(splitFocusMinutes(90, 90)).toEqual([90])
    expect(splitFocusMinutes(200, 90)).toEqual([65, 65, 70])
    expect(splitFocusMinutes(95, 90)).toEqual([45, 50])
  })
})

describe('computeTimeboxNow', () => {
  const date = '2026-11-09'
  const at = (minute: number) => instantAt(date, minute)
  const focus = newPlanBlock({ id: 'f', kind: 'focus', title: '設計', start: 640, end: 730, focusItemId: 'task' })
  const fragmentBlock = newPlanBlock({ id: 'g', kind: 'fragment', title: '零碎工作（1）', start: 790, end: 800, fragmentIds: ['interaction:1'] })
  const item = (id: string, waitingSince: number, blocking = false): FragmentItem => ({ id, sourceKind: 'interaction', sourceId: id, title: id, projectId: null, projectName: null, taskId: null, conversationId: null, estimateMinutes: 5, due: 'today', waitingSince, blocking })
  const read = (minute: number, blocks = [focus, fragmentBlock], fragments: FragmentItem[] = []) =>
    computeTimeboxNow({ at: at(minute), date, blocks, workEnd: 1110, fragments })

  it('walks focus → headsUp → timeUp → overrun without advancing', () => {
    expect(read(700)).toMatchObject({ state: 'focus', minutesLeft: 30, block: { id: 'f', status: 'current' }, next: { id: 'g' } })
    expect(read(726).state).toBe('headsUp')
    expect(read(730)).toMatchObject({ state: 'timeUp', overrunMinutes: 0 })
    expect(read(795)).toMatchObject({ state: 'overrun', overrunMinutes: 65, block: { id: 'f' } })
  })
  it('counts fragments that arrived during the focus block as held, blocking ones too; nothing breaks in', () => {
    expect(read(700, undefined, [item('old', at(600)), item('new', at(660))]).heldFragmentCount).toBe(1)
    expect(read(700, undefined, [item('ask', at(670), true)])).toMatchObject({ state: 'focus', heldFragmentCount: 1 })
  })
})

it('keeps stage precedence, blocking state and exact time boundaries across the Rust ABI', () => {
  expect(humanStageKind('review UAT')).toBe('uat')
  expect(humanStageKind('驗證')).toBe('uat')
  expect(humanStageKind('🚀'.repeat(4097) + 'ReVIEW')).toBe('review')
  expect(humanStageKind('')).toBe('approval')
  expect(blockingInteraction(true, false, true, true, true)).toBe(false)
  expect(blockingInteraction(false, false, false, true, true)).toBe(true)
  expect(fragmentDue({ blocking: false, waitingSince: 1 }, 86400001)).toBe('morning')
  expect(cachedFocus(true, null, 1800000, 1, 0)).toBeGreaterThan(0)
  expect(cachedFocus(true, null, 1800000, 0, 9)).toBeLessThan(0)
  expect(cachedFocus(true, null, 1800000, NaN, 10)).toBeGreaterThan(0)
  expect(cachedFocus(true, null, 1800000, NaN, 0)).toBeLessThan(0)
  const invalid = { estimateMinutes: 0, actualMinutes: 1 }
  const valid = { estimateMinutes: 10, actualMinutes: 5 }
  expect(learnedEstimate(60, [...Array(8).fill(invalid), valid, valid, valid])).toEqual({ estimateMinutes: 60, note: null })
})
