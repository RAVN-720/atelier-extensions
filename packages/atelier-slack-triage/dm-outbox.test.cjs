'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { createDirectMessages } = require('./dm.cjs')
const { createQueue } = require('../atelier-outbox/queue.cjs')

test('a source-bound DM proposal learns across tasks, but an approval request remains manual', async (t) => {
  let at = 1780000000000
  const now = () => at
  const db = new DatabaseSync(':memory:'),
    store = new DatabaseSync(':memory:')
  const notices = [],
    attempts = []
  const queue = createQueue({
    db: store,
    now,
    dispatch: async (item, claim) => {
      claim()
      attempts.push(item)
      return { receipt: 'fixture-receipt' }
    },
  })
  const account = { teamId: 'TDEMO', userId: 'USELF', userToken: 'fixture', url: 'https://example.slack.com' }
  const projectId = 'sample'
  let messages = []
  const inbox = createDirectMessages({
    ...account,
    db,
    now,
    projectId,
    since: at,
    queue: { directTask: () => null },
    intake: {
      submit: () => ({ taskId: 'task-' + notices.length }),
      notify: (notice) => notices.push(notice),
    },
    fetch: async (url) => {
      const path = new URL(url).pathname
      if (path === '/api/search.messages') return Response.json({ ok: true, messages: { matches: messages } })
      assert.equal(path, '/api/conversations.history')
      return Response.json({ ok: true, messages })
    },
  })
  t.after(() => {
    inbox.stop()
    db.close()
    store.close()
  })
  async function incoming(text) {
    at += 120000
    messages = [
      { user: 'UOTHER', type: 'message', channel: { id: 'D123456' }, text, ts: ((at - 70000) / 1000).toFixed(6) },
    ]
    await inbox.poll()
    assert.equal(inbox.status().error, null)
    const { taskId, key, content, proposalTarget } = notices.at(-1)
    const source = JSON.parse(content.split('\n')[1].slice('Source metadata: '.length))
    assert.equal(source.key, key)
    assert.equal(source.url, proposalTarget)
    assert.match(key, text.includes('time off') ? /^slack-review-/ : /^slack-dm-/)
    // Mirror the host's intake origin and simulate an agent that always chooses low risk.
    const origin = {
      projectId,
      taskId,
      project: 'Notes',
      task: 'Message',
      conversationId: 'chat-' + taskId,
      ...(proposalTarget
        ? { intakeProposal: { packageId: 'atelier-slack-triage', key, target: proposalTarget } }
        : {}),
    }
    return queue.propose(
      origin,
      {
        key,
        service: 'Slack',
        mode: 'agent',
        target: source.url,
        recipient: 'Colleague',
        title: 'Schedule update',
        body: '好，沒問題，保重～',
        category: 'availability',
        risk: 'low',
      },
      'fixture-connection',
    )
  }
  for (let i = 0; i < 3; i++) {
    const draft = await incoming('Joining a few minutes later')
    assert.equal(draft.state, 'pending')
    if (!i) queue.learning({ projectId, workspace: draft.workspace, enabled: true })
    queue.decide({ items: [{ ...draft, connectionId: 'fixture-connection' }], action: 'send' })
    await queue.tick()
    assert.equal(attempts.at(-1).connectionId, 'fixture-connection')
  }
  const learned = await incoming('Joining the call remotely')
  assert.equal(learned.automatic, true)
  assert.equal(learned.sendAt, at + 60000)
  const review = await incoming('Please approve my time off')
  assert.equal(review.state, 'pending')
  assert.equal(review.eligible, false)
  assert.equal(queue.list().learning[0].streaks.availability, 0)
  assert.equal(attempts.length, 3)
})
