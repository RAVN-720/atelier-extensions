import { describe, expect, it } from 'vitest'
import { completionComment, isCustomerReport, latestAcceptanceRecord, planWriteback, pullRequestUrls, taskPhase } from '../../lib/linear-writeback.mjs'

const STATES = [
  { id: 's-backlog', name: 'Backlog', type: 'backlog' },
  { id: 's-todo', name: 'Todo', type: 'unstarted' },
  { id: 's-progress', name: 'In Progress', type: 'started' },
  { id: 's-review', name: 'In Review', type: 'started' },
  { id: 's-done', name: 'Done', type: 'completed' }
]
const issue = (overrides = {}) => ({ title: 'TKT-1 thing', state: { type: 'unstarted' }, team: { states: STATES }, ...overrides })
const pr = 'https://github.com/example-co/shop_backend/pull/1720'
const reviewed = [{ status: 'done', output: { summary: 'ok', pullRequestUrl: pr } }]
const started = { type: 'started' }

describe('linear write-back', () => {
  it('collects PR urls only from finished stages, once each', () => {
    expect(pullRequestUrls([
      ...reviewed, ...reviewed,
      { status: 'failed', output: { prUrl: 'https://github.com/a/b/pull/9' } }
    ])).toEqual([pr])
  })

  it('derives the phase from task status and PR evidence', () => {
    expect(taskPhase({ status: 'backlog' }, [])).toBe('queued')
    expect(taskPhase({ status: 'in_progress' }, [])).toBe('started')
    // Held by its start time: not started until the time passes or a stage runs.
    expect(taskPhase({ status: 'in_progress', startAt: 2_000 }, [], 1_000)).toBe('queued')
    expect(taskPhase({ status: 'in_progress', startAt: 2_000 }, [], 3_000)).toBe('started')
    expect(taskPhase({ status: 'in_progress', startAt: 2_000 }, [{ status: 'running' }], 1_000)).toBe('started')
    expect(taskPhase({ status: 'in_progress' }, reviewed)).toBe('review')
    expect(taskPhase({ status: 'done' }, reviewed)).toBe('done')
  })

  it.each([
    ['moves a fresh issue to In Progress', null, 'in_progress', [], issue(), { stateId: 's-progress' }],
    ['does not pull an issue a human already advanced back to In Progress', null, 'in_progress', [], issue({ state: started }), { stateId: null }],
    ['posts PR links on review', 'started', 'in_progress', reviewed, issue({ state: started }), { phase: 'review', stateId: 's-review', comment: expect.stringContaining(pr) }],
    ['closes an internal issue', 'review', 'done', reviewed, issue(), { stateId: 's-done' }],
    ['leaves a customer report open for the user', 'review', 'done', reviewed, issue({ title: '[271] 出貨通知異常' }), { stateId: null }],
    ['never repeats a phase', 'started', 'in_progress', [], issue(), null],
    ['never regresses a phase', 'review', 'in_progress', [], issue(), null]
  ])('%s', (_name, lastPhase, status, records, target, expected) => {
    const plan = planWriteback({ lastPhase, task: { id: 'task-1', status }, records, issue: target })
    if (expected === null) expect(plan).toBeNull()
    else expect(plan).toMatchObject(expected)
  })

  it('recognizes a customer report only by a leading ticket number', () => {
    expect(isCustomerReport('[271] 出貨通知異常')).toBe(true)
    expect(isCustomerReport('TKT-3 [271]')).toBe(false)
  })

  it('never names the automation, its host or its ids in a comment', () => {
    const tasks = [{ id: 'task-1', status: 'in_progress' }, { id: 'task-1', status: 'done', closure: { summary: 'atelier stage x' } }, { id: 'task-1', status: 'canceled', closure: { summary: 'atelier' } }]
    for (const task of tasks) {
      const comment = planWriteback({ lastPhase: null, task, records: reviewed, issue: issue() }).comment
      expect(comment ?? '').not.toMatch(/atelier|mac[ -]?mini|task-1|agent|🤖/i)
    }
  })

  it('silently advances started/canceled phases without a boilerplate comment', () => {
    expect(planWriteback({ task: { status: 'in_progress' }, records: [], issue: issue() })).toMatchObject({ phase: 'started', stateId: 's-progress', comment: null })
    expect(planWriteback({ lastPhase: 'started', task: { status: 'canceled' }, records: [], issue: issue() })).toMatchObject({ phase: 'canceled', stateId: null, comment: null })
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
    expect(result.startsWith('已修正分頁漏列，預設 100 列。')).toBe(true)
    expect(result).toContain('相關測試 273 項：通過')
    expect(result).toContain('速度：未通過；未改善')
    expect(result).toContain('端到端：未執行')
    expect(result).toContain('[驗收紀錄]')
    expect(result).not.toMatch(/長篇|狀態已更新|已優化/)
    expect(result.length).toBeLessThan(800)
  })

  it('embeds existing uploaded screenshots instead of a table, with limitations', () => {
    const result = completionComment({ records: [acceptance, final], acceptanceCommentBody: '![page](https://uploads.linear.app/team/image.png)\n![local](/tmp/a.png)\n![unrelated](https://example.com/p.png)' })
    expect(result).toContain('![驗收截圖](https://uploads.linear.app/team/image.png)')
    expect(result).toContain('速度：未通過')
    expect(result).not.toMatch(/example.com|\/tmp\/|相關測試 273/)
  })

  it('uses recorded comparisons without inventing a baseline or dropping failed results', () => {
    const result = completionComment({ records: [{ status: 'done', output: { brief: {
      summary: '資料完整性修正完成。', metrics: [{ rows: [
        { label: '正確率', baseline: 0.78, value: 0.89, status: 'pass' },
        { label: '讀取次數', value: 15, status: 'fail', note: '未降低' }
      ] }]
    } } }] })
    expect(result).toContain('| 正確率 | 0.78 | 0.89 | 通過 |')
    expect(result).toContain('| 讀取次數 | — | 15 | 未通過：未降低 |')
  })

  it('does not manufacture verification from done, failed runs or private outputs', () => {
    const result = completionComment({ records: [
      { status: 'failed', output: { brief: { summary: 'wrong result' } } },
      { status: 'done', output: { summary: 'Internal raw output', brief: { summary: 'see /home/alice/private.md' } } }
    ] })
    expect(result).toBe('工作已結束。')
  })

  it('omits old outstanding-work lists while keeping structured checks and the UAT link', () => {
    const records = structuredClone([final, acceptance])
    records[0].output.brief.overview = '已修正分頁漏列。請在實體 iPhone 驗收連續截圖。\n\n技術細節。'
    records[0].output.brief.notDone = ['尚未推送']
    records[1].output.brief.notDone = ['尚未重新部署']
    const result = completionComment({ records })
    expect(result.startsWith('已修正分頁漏列。請在實體 iPhone 驗收連續截圖。')).toBe(true)
    expect(result).toContain('速度：未通過')
    expect(result).toContain('端到端：未執行')
    expect(result).toContain('[驗收紀錄]')
    expect(result).not.toMatch(/未涵蓋|尚未推送|尚未重新部署/)
  })

  it('does not reuse an approval behind a newer rejected or failed UAT attempt', () => {
    const prior = { ...acceptance, nodeId: 'uat' }
    expect(latestAcceptanceRecord([prior, { nodeId: 'uat', status: 'failed', completedAt: 15, output: null }])).toBeNull()
    expect(latestAcceptanceRecord([prior, { nodeId: 'uat', status: 'done', completedAt: 15, output: { condition: 'needs_changes' } }])).toBeNull()
    const result = completionComment({ records: [prior, final, { nodeId: 'uat', status: 'failed', completedAt: 15, output: null }] })
    expect(result).not.toMatch(/273|#comment-123/)
  })

  it('keeps late and secondary failed metrics visible even when showing screenshots', () => {
    const record = structuredClone(acceptance)
    record.output.brief.metrics = [
      { rows: [...Array.from({ length: 5 }, (_, i) => ({ label: `ok ${i}`, value: 1, status: 'pass' })), { label: 'Late failure', value: 0, status: 'fail' }] },
      { rows: [{ label: 'Other failure', value: 2, status: 'incomplete' }] }
    ]
    for (const acceptanceCommentBody of ['', '![page](https://uploads.linear.app/team/image.png)']) {
      const result = completionComment({ records: [record, final], acceptanceCommentBody })
      expect(result).toContain('Late failure')
      expect(result).toContain('Other failure')
    }
  })
})
