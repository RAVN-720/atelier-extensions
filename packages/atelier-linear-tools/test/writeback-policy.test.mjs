import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { completionComment,latestAcceptanceRecord,planWriteback,pullRequestUrls,taskPhase } from '../lib/linear-writeback.mjs'

const STATES = [
  { id: 's-backlog', name: 'Backlog', type: 'backlog' },
  { id: 's-todo', name: 'Todo', type: 'unstarted' },
  { id: 's-progress', name: 'In Progress', type: 'started' },
  { id: 's-review', name: 'In Review', type: 'started' },
  { id: 's-done', name: 'Done', type: 'completed' }
]
const issue = (overrides = {}) => ({ title: 'TKT-1 thing', state: { type: 'unstarted' }, team: { states: STATES }, ...overrides })
const pr = 'https://github.com/example-co/shop_backend/pull/1720'
const reviewed = [{ status: 'done', output: { summary: 'ok', pr: `opened ${pr}` } }]
const started = { type: 'started' }

describe('linear write-back', () => {
  it('collects PR urls only from finished stages, once each', () => {
    assert.deepEqual(pullRequestUrls([
      ...reviewed, ...reviewed,
      { status: 'failed', output: { pr: 'https://github.com/a/b/pull/9' } }
    ]), [pr])
  })

  it('derives the phase from task status and PR evidence', () => {
    assert.equal(taskPhase({ status: 'backlog' }, []), 'queued')
    assert.equal(taskPhase({ status: 'in_progress' }, []), 'started')
    // Held by its start time: not started until the time passes or a stage runs.
    assert.equal(taskPhase({ status: 'in_progress', startAt: 2_000 }, [], 1_000), 'queued')
    assert.equal(taskPhase({ status: 'in_progress', startAt: 2_000 }, [], 3_000), 'started')
    assert.equal(taskPhase({ status: 'in_progress', startAt: 2_000 }, [{ status: 'running' }], 1_000), 'started')
    assert.equal(taskPhase({ status: 'in_progress' }, reviewed), 'review')
    assert.equal(taskPhase({ status: 'done' }, reviewed), 'done')
  })

  it('does not pull an issue a human already advanced back to In Progress', () => {
    const plan = planWriteback({
      lastPhase: null,
      task: { id: 'task-1', status: 'in_progress' },
      records: [],
      issue: issue({ state: started })
    })
    assert.equal(plan.stateId, null)
  })

  it('never names the automation, its host or its ids in a comment', () => {
    const tasks = [{ id: 'task-1', status: 'in_progress' }, { id: 'task-1', status: 'done', closure: { summary: 'atelier stage x' } }, { id: 'task-1', status: 'canceled', closure: { summary: 'atelier' } }]
    for (const task of tasks) {
      const comment = planWriteback({ lastPhase: null, task, records: reviewed, issue: issue() }).comment
      assert.doesNotMatch(comment ?? '', /atelier|mac[ -]?mini|task-1|agent|🤖/i)
    }
  })

  const acceptance = { status: 'done', completedAt: 10, output: {
    condition: 'approved',
    linearEvidence: { status: 'posted', commentId: '123', commentUrl: 'https://linear.app/team/issue/TKT-1#comment-123' },
    brief: { summary: '驗收完成', checks: [
      { label: '相關測試 273 項', result: 'pass', detail: '合併版本重跑' },
      { label: '速度', result: 'fail', detail: '未改善，已接受以正確性修正收尾' },
      { label: '端到端', result: 'not_run' }
    ] }
  } }
  const final = { status: 'done', completedAt: 20, output: { brief: {
    summary: '狀態已更新', overview: '已修正分頁漏列，預設 100 列。\n\n### 長篇技術細節\n不應轉貼。', checks: [{ label: '狀態更新', result: 'pass' }]
  } } }

  it('combines final product outcome with UAT evidence and preserves exceptions', () => {
    const result = completionComment({ records: [final, acceptance] })
    assert.equal(result.startsWith('已修正分頁漏列，預設 100 列。'), true)
    assert.ok(result.includes('相關測試 273 項：通過'))
    assert.ok(result.includes('速度：未通過；未改善'))
    assert.ok(result.includes('端到端：未執行'))
    assert.ok(result.includes('[驗收紀錄]'))
    assert.doesNotMatch(result, /長篇|狀態已更新|已優化/)
    assert.ok(result.length < 800)
  })

  it('uses recorded comparisons without inventing a baseline or dropping failed results', () => {
    const result = completionComment({ records: [{ status: 'done', output: { brief: {
      summary: '資料完整性修正完成。', metrics: [{ rows: [
        { label: '正確率', baseline: 0.78, value: 0.89, status: 'pass' },
        { label: '讀取次數', value: 15, status: 'fail', note: '未降低' }
      ] }]
    } } }] })
    assert.ok(result.includes('| 正確率 | 0.78 | 0.89 | 通過 |'))
    assert.ok(result.includes('| 讀取次數 | — | 15 | 未通過：未降低 |'))
  })

  it('does not manufacture verification from done, failed runs or private outputs', () => {
    const result = completionComment({ records: [
      { status: 'failed', output: { brief: { summary: 'wrong result' } } },
      { status: 'done', output: { summary: 'Internal raw output', brief: { summary: 'see /home/alice/private.md' } } }
    ] })
    assert.equal(result, '工作已結束。')
  })

  it('does not reuse an approval behind a newer rejected or failed UAT attempt', () => {
    const prior = { ...acceptance, nodeId: 'uat' }
    assert.equal(latestAcceptanceRecord([prior, { nodeId: 'uat', status: 'failed', completedAt: 15, output: null }]), null)
    assert.equal(latestAcceptanceRecord([prior, { nodeId: 'uat', status: 'done', completedAt: 15, output: { condition: 'needs_changes' } }]), null)
    const result = completionComment({ records: [prior, final, { nodeId: 'uat', status: 'failed', completedAt: 15, output: null }] })
    assert.doesNotMatch(result, /273|#comment-123/)
  })

  it('keeps late and secondary failed metrics visible even when showing screenshots', () => {
    const record = structuredClone(acceptance)
    record.output.brief.metrics = [
      { rows: [...Array.from({ length: 5 }, (_, i) => ({ label: `ok ${i}`, value: 1, status: 'pass' })), { label: 'Late failure', value: 0, status: 'fail' }] },
      { rows: [{ label: 'Other failure', value: 2, status: 'incomplete' }] }
    ]
    for (const acceptanceCommentBody of ['', '![page](https://uploads.linear.app/team/image.png)']) {
      const result = completionComment({ records: [record, final], acceptanceCommentBody })
      assert.ok(result.includes('Late failure'))
      assert.ok(result.includes('Other failure'))
    }
  })
})
