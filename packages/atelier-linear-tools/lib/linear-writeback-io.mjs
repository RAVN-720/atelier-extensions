import { randomUUID } from 'node:crypto'
import { latestAcceptanceRecord } from './linear-writeback.mjs'

// Linear's singular comment(id) throws INPUT_ERROR for a reserved, unsent UUID.
// The filtered connection represents that absence as an empty list.
const COMMENT = 'query($id: ID!) { comments(filter: {id: {eq: $id}}, first: 2) { nodes { id body issue { id } } pageInfo { hasNextPage } } }'

async function readComment(graphql, id, issueId) {
  const { comments } = await graphql(COMMENT, { id })
  if (!Array.isArray(comments?.nodes) || comments.nodes.length > 1 || comments.pageInfo?.hasNextPage !== false)
    throw new Error('Linear comment lookup did not return one scoped result')
  const comment = comments.nodes[0] ?? null
  if (comment && (comment.id !== id || comment.issue?.id !== issueId))
    throw new Error('Linear comment does not belong to the linked issue')
  return comment
}

/** Read the latest accepted evidence, never arbitrary URLs or local attachments. */
export async function readAcceptanceComment(graphql, records, issueId) {
  const record = latestAcceptanceRecord(records)
  const id = record?.output?.linearEvidence?.commentId
  if (typeof id !== 'string' || !id) return null
  const comment = await readComment(graphql, id, issueId)
  if (!comment) throw new Error('Linear acceptance comment is no longer readable')
  return comment.body
}

/** Persist the exact intent before sending. A possibly-sent comment is only read back. */
export async function applyWriteback({ graphql, state, key, issue, taskId, plan, save }) {
  let pending = state[key]?.pending
  if (pending && (pending.issueId !== issue.id || pending.taskId !== taskId))
    throw new Error('Linear write-back intent belongs to a different task or issue')
  // A prepared comment has never been sent. Replace stale PR lists before the first send.
  if (pending?.phase === 'review' && pending.comment?.state === 'prepared' &&
      (plan?.phase !== 'review' || pending.comment.body !== plan.comment)) {
    delete state[key].pending
    pending = null
    if (!plan) save()
  }
  if (!pending) {
    if (!plan) return
    pending = {
      issueId: issue.id, taskId, phase: plan.phase, stateId: plan.stateId,
      comment: plan.comment ? { id: randomUUID(), body: plan.comment, state: 'prepared' } : null
    }
    state[key] = { ...state[key], pending }
    save()
  }
  if (pending.comment) {
    const intent = pending.comment
    const existing = await readComment(graphql, intent.id, issue.id)
    if (existing && existing.body !== intent.body) throw new Error('Linear outcome comment changed; review the saved intent')
    if (!existing) {
      if (intent.state !== 'prepared') throw new Error('Linear comment delivery is uncertain; waiting for readback')
      intent.state = 'sending'
      save()
      const response = await graphql(
        'mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id } } }',
        { input: { id: intent.id, issueId: issue.id, body: intent.body } }
      )
      if (response.commentCreate?.success !== true || response.commentCreate?.comment?.id !== intent.id)
        throw new Error('Linear did not confirm the outcome comment')
      const confirmed = await readComment(graphql, intent.id, issue.id)
      if (!confirmed || confirmed.body !== intent.body) throw new Error('Linear outcome comment readback did not match')
    }
  }
  // After readback, leave an already posted comment alone and skip a stale status change.
  if (pending.phase === 'review' && plan?.phase !== 'review') {
    delete state[key].pending
    save()
    return
  }
  if (pending.stateId) {
    const readState = async () => {
      const response = await graphql('query($id: String!) { issue(id: $id) { id state { id type } } }', { id: issue.id })
      if (response.issue?.id !== issue.id || !response.issue.state?.id)
        throw new Error('Linear linked issue status is no longer readable')
      return response.issue.state
    }
    const current = await readState()
    const advanced = ['completed', 'canceled'].includes(current.type) ||
      (pending.phase === 'started' && !['backlog', 'unstarted', 'triage'].includes(current.type))
    if (current.id !== pending.stateId && !advanced) {
      const response = await graphql(
        'mutation($id: String!, $stateId: String!) { issueUpdate(id: $id, input: { stateId: $stateId }) { success } }',
        { id: issue.id, stateId: pending.stateId }
      )
      if (response.issueUpdate?.success !== true) throw new Error('Linear did not confirm the status update')
      if ((await readState()).id !== pending.stateId) throw new Error('Linear status readback did not match')
    }
  }
  state[key] = {
    phase: pending.phase, taskId, at: new Date().toISOString(),
    ...(pending.comment ? { commentId: pending.comment.id } : {})
  }
  save()
}
