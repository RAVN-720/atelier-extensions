import { describe, expect, it, vi } from 'vitest'
import { applyWriteback, readAcceptanceComment } from '../../lib/linear-writeback-io.mjs'

function setup(comment = '已優化完成，本次成果：\n- 相關測試 273 項通過。') {
  const state = {}, remote = new Map(), snapshots = []
  const issue = { id: 'issue', state: { id: 'started', type: 'started' } }
  let remoteState = { id: 'started', type: 'started' }
  const graphql = vi.fn(async (query, variables) => {
    if (query.startsWith('query') && query.includes('issue(id:')) return { issue: { id: issue.id, state: remoteState } }
    if (query.startsWith('query')) return { comments: { pageInfo: { hasNextPage: false }, nodes: remote.has(variables.id) ? [remote.get(variables.id)] : [] } }
    if (query.includes('commentCreate')) {
      const { id, issueId, body } = variables.input
      remote.set(id, { id, issue: { id: issueId }, body })
      return { commentCreate: { success: true, comment: { id } } }
    }
    remoteState = { id: variables.stateId, type: variables.stateId === 'done' ? 'completed' : 'started' }
    return { issueUpdate: { success: true } }
  })
  const input = {
    graphql, state, key: 'TKT-1', issue, taskId: 'task',
    plan: { phase: 'done', stateId: 'done', comment },
    save: () => snapshots.push(structuredClone(state))
  }
  return { input, remote, snapshots, graphql, state, setRemoteState: value => { remoteState = value } }
}

describe('durable Linear write-back', () => {
  it('saves the UUID and exact body before sending and confirms before completing the issue', async () => {
    const { input, snapshots, graphql, state } = setup()
    await applyWriteback(input)
    const intent = snapshots[0]['TKT-1'].pending.comment
    expect(intent).toMatchObject({ body: input.plan.comment, state: 'prepared' })
    expect(snapshots[1]['TKT-1'].pending.comment).toMatchObject({ id: intent.id, state: 'sending' })
    expect(graphql.mock.calls.map(([query]) => query.split('(')[0])).toEqual(['query', 'mutation', 'query', 'query', 'mutation', 'query'])
    expect(graphql.mock.calls[0][0]).toContain('comments(filter: {id: {eq: $id}}, first: 2)')
    expect(state['TKT-1']).toMatchObject({ phase: 'done', commentId: intent.id })
    expect(state['TKT-1'].pending).toBeUndefined()
  })

  it('recovers after a lost mutation response by reading the saved comment without creating another', async () => {
    const { input, remote, graphql, state } = setup()
    graphql.mockImplementationOnce(async () => ({ comments: { pageInfo: { hasNextPage: false }, nodes: [] } }))
      .mockImplementationOnce(async (_query, { input: intent }) => {
        remote.set(intent.id, { id: intent.id, body: intent.body, issue: { id: intent.issueId } })
        throw new Error('connection lost')
      })
    await expect(applyWriteback(input)).rejects.toThrow('connection lost')
    expect(state['TKT-1'].pending.comment.state).toBe('sending')
    await applyWriteback({ ...input, plan: { ...input.plan, comment: 'New text must not replace saved text' } })
    expect(graphql.mock.calls.filter(([query]) => query.includes('commentCreate'))).toHaveLength(1)
    expect(state['TKT-1'].phase).toBe('done')
  })

  it('keeps an uncertain absent comment pending instead of blindly retrying', async () => {
    const { input, graphql, state } = setup()
    graphql.mockImplementationOnce(async () => ({ comments: { pageInfo: { hasNextPage: false }, nodes: [] } }))
      .mockRejectedValueOnce(new Error('connection lost'))
    await expect(applyWriteback(input)).rejects.toThrow('connection lost')
    await expect(applyWriteback(input)).rejects.toThrow('uncertain')
    expect(graphql.mock.calls.filter(([query]) => query.includes('commentCreate'))).toHaveLength(1)
    expect(state['TKT-1'].phase).toBeUndefined()
  })

  it.each(['wrong issue', 'changed body'])('refuses %s during reconciliation', async (failure) => {
    const { input, remote, state } = setup()
    await applyWriteback(input)
    const id = state['TKT-1'].commentId
    state['TKT-1'] = { pending: { issueId: 'issue', taskId: 'task', phase: 'done', stateId: 'done', comment: { id, body: input.plan.comment, state: 'sending' } } }
    if (failure === 'wrong issue') remote.get(id).issue.id = 'other'
    else remote.get(id).body = 'edited'
    await expect(applyWriteback(input)).rejects.toThrow()
    expect(state['TKT-1'].pending).toBeDefined()
  })

  it('updates started state silently and acknowledges cancellation without a comment', async () => {
    const { input, graphql, state, setRemoteState } = setup(null)
    setRemoteState({ id: 'todo', type: 'unstarted' })
    input.plan = { phase: 'started', stateId: 'progress', comment: null }
    await applyWriteback(input)
    expect(state['TKT-1'].phase).toBe('started')
    expect(graphql).toHaveBeenCalledTimes(3)
    input.plan = { phase: 'canceled', stateId: null, comment: null }
    await applyWriteback(input)
    expect(state['TKT-1'].phase).toBe('canceled')
    expect(graphql).toHaveBeenCalledTimes(3)
  })

  it('does not save a completed phase when a status mutation reports failure', async () => {
    const { input, graphql, state } = setup(null)
    graphql.mockResolvedValueOnce({ issue: { id: 'issue', state: { id: 'started', type: 'started' } } })
      .mockResolvedValueOnce({ issueUpdate: { success: false } })
    await expect(applyWriteback(input)).rejects.toThrow('status update')
    expect(state['TKT-1'].phase).toBeUndefined()
    expect(state['TKT-1'].pending).toBeDefined()
  })

  it('does not overwrite a human-advanced issue while recovering a frozen intent', async () => {
    const { input, graphql, state, setRemoteState } = setup(null)
    state['TKT-1'] = { pending: { issueId: 'issue', taskId: 'task', phase: 'started', stateId: 'progress', comment: null } }
    setRemoteState({ id: 'done', type: 'completed' })
    await applyWriteback(input)
    expect(graphql.mock.calls.filter(([query]) => query.startsWith('mutation'))).toHaveLength(0)
    expect(state['TKT-1'].phase).toBe('started')
  })

  it('keeps the intent pending when status success cannot be read back', async () => {
    const { input, graphql, state } = setup(null)
    graphql.mockResolvedValueOnce({ issue: { id: 'issue', state: { id: 'started', type: 'started' } } })
      .mockResolvedValueOnce({ issueUpdate: { success: true } })
      .mockResolvedValueOnce({ issue: { id: 'issue', state: { id: 'started', type: 'started' } } })
    await expect(applyWriteback(input)).rejects.toThrow('readback did not match')
    expect(state['TKT-1'].phase).toBeUndefined()
  })
})

describe('acceptance comment evidence', () => {
  const record = (id, completedAt, status = 'done') => ({ nodeName: 'Agent UAT', status, completedAt, createdAt: completedAt, output: { condition: 'approved', linearEvidence: { status: 'posted', commentId: id } } })
  it('reads only the latest successful posted comment and checks its issue', async () => {
    const graphql = vi.fn(async (_query, { id }) => ({ comments: { pageInfo: { hasNextPage: false }, nodes: [{ id, issue: { id: 'issue' }, body: '![result](https://uploads.linear.app/result.png)' }] } }))
    expect(await readAcceptanceComment(graphql, [record('old', 1), record('new', 2)], 'issue')).toContain('result.png')
    expect(graphql).toHaveBeenCalledWith(expect.any(String), { id: 'new' })
    await expect(readAcceptanceComment(graphql, [record('new', 2)], 'other')).rejects.toThrow('linked issue')
  })

  it('does not use an old passing screenshot after a failed later UAT attempt', async () => {
    const graphql = vi.fn()
    expect(await readAcceptanceComment(graphql, [record('old', 1), record('failed', 2, 'failed')], 'issue')).toBeNull()
    expect(graphql).not.toHaveBeenCalled()
  })

  it('does not invent missing evidence or fall back to an older comment', async () => {
    const graphql = vi.fn(async () => ({ comments: { pageInfo: { hasNextPage: false }, nodes: [] } }))
    expect(await readAcceptanceComment(graphql, [], 'issue')).toBeNull()
    expect(graphql).not.toHaveBeenCalled()
    await expect(readAcceptanceComment(graphql, [record('old', 1), record('missing', 2)], 'issue')).rejects.toThrow('no longer readable')
    expect(graphql).toHaveBeenCalledTimes(1)
  })

  it.each([{}, { comments: { pageInfo: { hasNextPage: false }, nodes: [{ id: 'a' }, { id: 'b' }] } }])('rejects malformed or non-unique lookup results', async (response) => {
    await expect(readAcceptanceComment(async () => response, [record('new', 2)], 'issue')).rejects.toThrow('one scoped result')
  })
})
