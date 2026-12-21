import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { applyWriteback, readAcceptanceComment } from '../lib/linear-writeback-io.mjs'

const commentLookup = (nodes = []) => ({ comments: { pageInfo: { hasNextPage: false }, nodes } })

function setup(comment = '已優化完成，本次成果：\n- 相關測試 273 項通過。') {
  const state = {}
  const remote = new Map()
  const snapshots = []
  const calls = []
  const overrides = []
  const issue = { id: 'issue', state: { id: 'started', type: 'started' } }
  let remoteState = { id: 'started', type: 'started' }

  const graphql = async (query, variables) => {
    calls.push([query, variables])
    if (overrides.length) return overrides.shift()(query, variables)
    if (query.startsWith('query') && query.includes('issue(id:')) return { issue: { id: issue.id, state: remoteState } }
    if (query.startsWith('query')) return commentLookup(remote.has(variables.id) ? [remote.get(variables.id)] : [])
    if (query.includes('commentCreate')) {
      const { id, issueId, body } = variables.input
      remote.set(id, { id, issue: { id: issueId }, body })
      return { commentCreate: { success: true, comment: { id } } }
    }
    remoteState = { id: variables.stateId, type: variables.stateId === 'done' ? 'completed' : 'started' }
    return { issueUpdate: { success: true } }
  }

  const input = {
    graphql, state, key: 'TKT-1', issue, taskId: 'task',
    plan: { phase: 'done', stateId: 'done', comment },
    save: () => snapshots.push(structuredClone(state))
  }
  return { input, remote, snapshots, calls, overrides, state, setRemoteState: value => { remoteState = value } }
}

describe('durable Linear writeback', () => {
  it('saves the UUID and exact body before sending and confirms before completing the issue', async () => {
    const { input, snapshots, calls, state } = setup()
    await applyWriteback(input)

    const intent = snapshots[0]['TKT-1'].pending.comment
    assert.equal(intent.body, input.plan.comment)
    assert.equal(intent.state, 'prepared')
    assert.deepEqual(snapshots[1]['TKT-1'].pending.comment, { ...intent, state: 'sending' })
    assert.deepEqual(calls.map(([query]) => query.split('(')[0]), ['query', 'mutation', 'query', 'query', 'mutation', 'query'])
    assert.ok(calls[0][0].includes('comments(filter: {id: {eq: $id}}, first: 2)'))
    assert.deepEqual(calls[1][1].input, { id: intent.id, issueId: 'issue', body: intent.body })
    assert.equal(state['TKT-1'].phase, 'done')
    assert.equal(state['TKT-1'].commentId, intent.id)
    assert.equal(state['TKT-1'].pending, undefined)
  })

  it('sends the current PR list when an interrupted review was prepared with extra links', async () => {
    const { input, remote, state } = setup()
    const own = 'https://github.com/example-co/shop_backend/pull/1720'
    input.plan = { phase: 'review', stateId: 'review', comment: own }
    state[input.key] = { phase: 'started', pending: {
      issueId: input.issue.id, taskId: input.taskId, phase: 'review', stateId: 'review',
      comment: { id: 'reserved', body: `${own}\nhttps://github.com/example-co/shop_backend/pull/1719`, state: 'prepared' }
    } }

    await applyWriteback(input)
    assert.deepEqual([...remote.values()].map(comment => comment.body), [own])
    assert.equal(state[input.key].phase, 'review')
  })

  it('recovers after a lost mutation response by reading the saved comment without creating another', async () => {
    const { input, remote, calls, overrides, state } = setup()
    overrides.push(() => commentLookup(), (_query, { input: intent }) => {
      remote.set(intent.id, { id: intent.id, body: intent.body, issue: { id: intent.issueId } })
      throw new Error('connection lost')
    })

    await assert.rejects(applyWriteback(input), /connection lost/)
    assert.equal(state['TKT-1'].pending.comment.state, 'sending')
    await applyWriteback({ ...input, plan: { ...input.plan, comment: 'New text must not replace saved text' } })
    assert.equal(calls.filter(([query]) => query.includes('commentCreate')).length, 1)
    assert.equal(state['TKT-1'].phase, 'done')
  })

  it('keeps an uncertain absent comment pending instead of blindly retrying', async () => {
    const { input, calls, overrides, state } = setup()
    overrides.push(() => commentLookup(), () => { throw new Error('connection lost') })

    await assert.rejects(applyWriteback(input), /connection lost/)
    await assert.rejects(applyWriteback(input), /uncertain/)
    assert.equal(calls.filter(([query]) => query.includes('commentCreate')).length, 1)
    assert.equal(state['TKT-1'].phase, undefined)
  })

  it('refuses a changed body during reconciliation', async () => {
    const { input, remote, state } = setup()
    await applyWriteback(input)
    const id = state['TKT-1'].commentId
    const pending = { issueId: 'issue', taskId: 'task', phase: 'done', stateId: 'done', comment: { id, body: input.plan.comment, state: 'sending' } }
    state['TKT-1'] = { pending }
    remote.get(id).body = 'edited'

    await assert.rejects(applyWriteback(input), /outcome comment changed/)
    assert.equal(state['TKT-1'].pending, pending)
  })

  it('updates started state silently and acknowledges cancellation without a comment', async () => {
    const { input, calls, state, setRemoteState } = setup(null)
    setRemoteState({ id: 'todo', type: 'unstarted' })
    input.plan = { phase: 'started', stateId: 'progress', comment: null }

    await applyWriteback(input)
    assert.equal(state['TKT-1'].phase, 'started')
    assert.equal(calls.length, 3)
    input.plan = { phase: 'canceled', stateId: null, comment: null }
    await applyWriteback(input)
    assert.equal(state['TKT-1'].phase, 'canceled')
    assert.equal(calls.length, 3)
  })

  it('does not save a completed phase when a status mutation reports failure', async () => {
    const { input, overrides, state } = setup(null)
    overrides.push(
      () => ({ issue: { id: 'issue', state: { id: 'started', type: 'started' } } }),
      () => ({ issueUpdate: { success: false } })
    )

    await assert.rejects(applyWriteback(input), /status update/)
    assert.equal(state['TKT-1'].phase, undefined)
    assert.ok(state['TKT-1'].pending)
  })

  it('does not overwrite a human-advanced issue while recovering a frozen intent', async () => {
    const { input, calls, state, setRemoteState } = setup(null)
    state['TKT-1'] = { pending: { issueId: 'issue', taskId: 'task', phase: 'started', stateId: 'progress', comment: null } }
    setRemoteState({ id: 'done', type: 'completed' })

    await applyWriteback(input)
    assert.equal(calls.filter(([query]) => query.startsWith('mutation')).length, 0)
    assert.equal(state['TKT-1'].phase, 'started')
  })
})

describe('acceptance comment evidence', () => {
  const record = (id, completedAt, status = 'done') => ({
    nodeName: 'Agent UAT',
    status, completedAt, createdAt: completedAt,
    output: { condition: 'approved', linearEvidence: { status: 'posted', commentId: id } }
  })

  it('does not use an old passing screenshot after a failed later UAT attempt', async () => {
    const graphql = async () => assert.fail('should not ask Linear for an old attempt')
    assert.equal(await readAcceptanceComment(graphql, [record('old', 1), record('failed', 2, 'failed')], 'issue'), null)
  })

  it('does not invent missing evidence or fall back to an older comment', async () => {
    const ids = []
    const graphql = async (_query, { id }) => {
      ids.push(id)
      return commentLookup()
    }
    assert.equal(await readAcceptanceComment(graphql, [], 'issue'), null)
    assert.deepEqual(ids, [])
    await assert.rejects(readAcceptanceComment(graphql, [record('old', 1), record('missing', 2)], 'issue'), /no longer readable/)
    assert.deepEqual(ids, ['missing'])
  })

  it('rejects malformed or non-unique lookup results', async () => {
    await assert.rejects(readAcceptanceComment(async () => ({}), [record('new', 2)], 'issue'), /one scoped result/)
  })
})
