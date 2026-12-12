const { test } = require('node:test')
const assert = require('node:assert/strict')
const providers = new Map()
require('./index.cjs').activate({ features: { register: (name, impl) => providers.set(name, impl) } })
const run = (draft, request, mode, externalId) => providers.get(draft.action.split('.')[0] + '-outbox')
  .execute({ draft, request, mode, externalId, since: '2026-12-01T00:00:00.500Z' })
const target = 'https://github.com/code/project/pull/6'
const reply = target + '#discussion_r5'
const task = 'https://app.asana.com/1/1/project/2/task/3?foo=bar'
const body = '<body>審核 \n  <strong>text &amp; links</strong></body>'
const pr = '/repos/code/project/pulls/6'
const anchor = { id: 5, pull_request_url: 'https://api.github.com' + pr, in_reply_to_id: 4 }
const review = { ...anchor, id: 7, body, user: { id: 8 }, created_at: '2026-12-01T00:00:00Z' }
const issue = { ...review, issue_url: 'https://api.github.com/repos/code/project/issues/6' }
const story = { gid: '7', html_text: body, target: { gid: '3' }, resource_subtype: 'comment_added',
  created_by: { gid: '8' }, created_at: review.created_at }
const taskUrl = 'https://app.asana.com/0/0/3'

for (const [draft, endpoint, method, payload, remote, url, key] of [
  [{ action: 'github.comment', target, body }, '/repos/code/project/issues/6/comments', 'POST', { body }, issue, target + '#issuecomment-7', '7'],
  [{ action: 'github.reply', target: reply, body }, pr + '/comments/4/replies', 'POST', { body }, review, target + '#discussion_r7', '7'],
  [{ action: 'github.description', target, body }, pr, 'PATCH', { body }, { id: 7, number: 6, body }, target, '7'],
  [{ action: 'asana.comment', target: task, body }, '/tasks/3/stories', 'POST', { data: { html_text: body } }, { data: story }, taskUrl + '/7', '7'],
  [{ action: 'asana.description', target: task, body }, '/tasks/3', 'PUT', { data: { html_notes: body } }, { data: { gid: '3', html_notes: body } }, taskUrl, '3'],
  [{ action: 'asana.complete', target: taskUrl, completed: false }, '/tasks/3', 'PUT', { data: { completed: false } }, { data: { gid: '3', completed: false } }, taskUrl, '3'],
  [{ action: 'asana.assign', target: taskUrl, assignee: '9' }, '/tasks/3', 'PUT', { data: { assignee: '9' } }, { data: { gid: '3', assignee: { gid: '9' } } }, taskUrl, '3']
]) {
  test(draft.action + ' writes approved value once, reads exact result and detects a change', async () => {
    const writes = []
    let response = remote
    const request = async (path, verb, data) => {
      if (verb) writes.push([path, verb, data])
      if (path.endsWith('/comments/5')) return anchor
      if (path === pr && draft.action === 'github.comment') return { number: 6 }
      return response
    }
    assert.deepEqual(await run(draft, request, 'send'), { id: key, url })
    assert.deepEqual(await run(draft, request, 'read', key), { id: key, url, match: true })
    const update = method !== 'POST'
    if (update) assert.equal((await run(draft, request, 'find')).match, true)
    response = remote.data
      ? { data: { ...remote.data, completed: true, assignee: null, html_notes: body + ' ', html_text: body + ' ' } }
      : { ...remote, body: body + ' ' }
    assert.equal((await run(draft, request, 'read', key)).match, false)
    if (update) assert.equal(await run(draft, request, 'find'), null)
    assert.deepEqual(writes, [[endpoint, method, payload]])
  })
}

for (const [action, link, event] of [['github.reply', reply, review], ['github.comment', target, issue]]) {
  test(action + ' recovery checks author, creation, target, thread and content across pages without writing', async () => {
    const request = async (path, method) => {
      assert.equal(method, undefined)
      if (path.endsWith('/comments/5')) return anchor
      if (path === '/user') return { id: 8 }
      if (path.includes('page=1&')) return Array(100).fill({ ...event, body: body.trim() + ' ' })
      assert.match(path, /page=2&/)
      return [
        { ...event, id: 21, created_at: '2025-12-01T00:00:00Z' },
        { ...event, id: 22, user: { id: 12 } },
        { ...event, id: 23, pull_request_url: 'wrong', issue_url: 'wrong' },
        ...(action === 'github.reply' ? [{ ...event, id: 24, in_reply_to_id: 9 }] : []), event]
    }
    assert.equal((await run({ action, target: link, body }, request, 'find')).id, '7')
  })
}

test('Asana recovery follows only the opaque cursor and rejects another author and task', async () => {
  const request = async (path, method) => {
    assert.equal(method, undefined)
    if (path === '/users/me') return { data: { gid: '8' } }
    assert.match(path, /^\/tasks\/3\/stories\?/)
    if (path.includes('&offset=a%2Fb')) return { data: [story] }
    return { data: [{ ...story, gid: '11', created_by: { gid: '22' } }, { ...story, gid: '12', target: { gid: '33' } }],
      next_page: { offset: 'a/b', uri: 'https://example.org/' } }
  }
  assert.equal((await run({ action: 'asana.comment', target: task, body }, request, 'find')).id, '7')
})

test('rejects cross-PR anchor, ordinary issue and malformed destinations before writing', async () => {
  const calls = []
  for (const draft of [
    { action: 'github.reply', target: reply }, { action: 'github.comment', target },
    { action: 'github.comment', target: target.replace('project', '..') },
    { action: 'asana.comment', target: task.replace('app.asana.com', 'app.asana.com.example.org') },
    { action: 'asana.comment', target: taskUrl + '/7' }
  ]) {
    await assert.rejects(run({ ...draft, body }, async (path, verb) => {
      calls.push([path, verb])
      return { ...anchor, pull_request_url: 'https://api.github.com/repos/code/project/pulls/4' }
    }, 'send'))
  }
  assert.deepEqual(calls, [['/repos/code/project/pulls/comments/5', undefined], [pr, undefined]])
})
