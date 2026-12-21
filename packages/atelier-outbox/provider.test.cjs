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

const channel = 'https://sample-team.slack.com/archives/C0123456789'
const me = { ok: true, url: 'https://sample-team.slack.com/', user_id: 'U0000000001' }
const text = '*週一盤點* 請看 https://example.org/a?b=1&c=2 <@U0000000002>'
const stored = '*週一盤點* 請看 <https://example.org/a?b=1&amp;c=2> <@U0000000002>'
const slackRun = (draft, request, mode, externalId, since = '2026-12-01T00:00:00.500Z') =>
  providers.get('slack-outbox').execute({ draft: { action: 'slack.post', body: text, ...draft }, request, mode, externalId, since })
function slackApi(routes) {
  const calls = []
  const request = async (path, method, body) => {
    calls.push(method ? [path, method, body] : [path])
    if (method === undefined) assert.match(path, /^\/(?:auth\.test|conversations\.history|conversations\.replies|chat\.scheduledMessages\.list)(?:\?|$)/)
    const route = Object.keys(routes).find(prefix => path.startsWith(prefix))
    assert.ok(route, path)
    return typeof routes[route] === 'function' ? routes[route](path, body) : routes[route]
  }
  return { calls, request, writes: () => calls.filter(call => call.length > 1) }
}
async function at(seconds, action) {
  const original = Date.now
  Date.now = () => seconds * 1000
  try { return await action() } finally { Date.now = original }
}

test('slack.post posts once, reads back Slack-formatted text and detects an edit', async () => {
  let message = { ts: '1766112000.000100', user: me.user_id, text: stored }
  const api = slackApi({
    '/auth.test': me,
    '/chat.postMessage': { ok: true, channel: 'C0123456789', ts: '1766112000.000100' },
    '/conversations.history': () => ({ ok: true, messages: [message] })
  })
  assert.deepEqual(await slackRun({ target: channel }, api.request, 'send'),
    { id: '1766112000.000100', url: channel + '/p1766112000000100' })
  assert.deepEqual(await slackRun({ target: channel }, api.request, 'read', '1766112000.000100'),
    { id: '1766112000.000100', url: channel + '/p1766112000000100', match: true })
  message = { ...message, text: stored + ' (edited)' }
  assert.equal((await slackRun({ target: channel }, api.request, 'read', '1766112000.000100')).match, false)
  assert.deepEqual(api.writes(), [['/chat.postMessage', 'POST', { channel: 'C0123456789', text }]])
  assert.ok(api.calls.some(([path]) => path === '/conversations.history?channel=C0123456789&oldest=1766112000.000100&latest=1766112000.000100&inclusive=true&limit=200'))
})

test('slack.post replies in the parent thread of a reply permalink and recovers only its own matching reply', async () => {
  const target = channel + '/p1766112500000300?thread_ts=1766112000.000100&cid=C0123456789'
  const reply = { ts: '1766113000.000200', thread_ts: '1766112000.000100', user: me.user_id, text: stored }
  const api = slackApi({
    '/auth.test': me,
    '/chat.postMessage': { ok: true, channel: 'C0123456789', ts: reply.ts },
    '/conversations.replies': { ok: true, messages: [
      { ts: '1766112000.000100', thread_ts: '1766112000.000100', user: me.user_id, text: stored },
      { ...reply, ts: '1766112900.000001', user: 'U0000000009' },
      { ...reply, ts: '1766112950.000001', text: 'other' },
      reply
    ] }
  })
  const url = channel + '/p1766113000000200?thread_ts=1766112000.000100&cid=C0123456789'
  assert.deepEqual(await slackRun({ target }, api.request, 'send'), { id: reply.ts, url })
  assert.deepEqual(await slackRun({ target }, api.request, 'find'), { id: reply.ts, url, match: true })
  assert.deepEqual(api.writes(), [['/chat.postMessage', 'POST', { channel: 'C0123456789', text, thread_ts: '1766112000.000100' }]])
  assert.match(api.calls.at(-1)[0], /^\/conversations\.replies\?channel=C0123456789&ts=1766112000\.000100&oldest=/)
})

test('slack.post with sendAt schedules natively, stays findable before its time and resolves to the posted message', async () => {
  const sendAt = '2026-12-21T10:00:00+08:00'
  const postAt = Date.parse(sendAt) / 1000
  let scheduled = [{ id: 'Q1298393284', channel_id: 'C0123456789', post_at: postAt, date_created: 1766100000, text }]
  let history = []
  const api = slackApi({
    '/auth.test': me,
    '/chat.scheduleMessage': { ok: true, channel: 'C0123456789', scheduled_message_id: 'Q1298393284', post_at: postAt },
    '/chat.scheduledMessages.list': () => ({ ok: true, scheduled_messages: scheduled }),
    '/conversations.history': () => ({ ok: true, messages: history })
  })
  const draft = { target: channel, sendAt }
  const since = new Date(1766100000 * 1000).toISOString()
  assert.deepEqual(await slackRun(draft, api.request, 'send'), { id: 'Q1298393284', url: channel })
  await at(1766100010, async () => {
    assert.deepEqual(await slackRun(draft, api.request, 'read', 'Q1298393284', since), { id: 'Q1298393284', url: channel, match: true })
    assert.deepEqual(await slackRun(draft, api.request, 'find', undefined, since), { id: 'Q1298393284', url: channel, match: true })
    assert.equal(await slackRun(draft, api.request, 'find', undefined, new Date(1766100100 * 1000).toISOString()), null)
    scheduled = []
    await assert.rejects(slackRun(draft, api.request, 'read', 'Q1298393284', since))
  })
  await at(1766100500, async () => {
    assert.equal((await slackRun(draft, api.request, 'read', 'Q1298393284', since)).match, false)
  })
  await at(postAt + 60, async () => {
    await assert.rejects(slackRun(draft, api.request, 'read', 'Q1298393284', since))
    history = [{ ts: postAt + '.000300', user: me.user_id, text: stored }]
    assert.deepEqual(await slackRun(draft, api.request, 'read', 'Q1298393284', since),
      { id: postAt + '.000300', url: channel + '/p' + postAt + '000300', match: true })
    assert.equal((await slackRun(draft, api.request, 'find', undefined, since)).id, postAt + '.000300')
  })
  await at(postAt + 1000, async () => {
    history = []
    assert.equal((await slackRun(draft, api.request, 'read', 'Q1298393284', since)).match, false)
  })
  assert.deepEqual(api.writes(), [['/chat.scheduleMessage', 'POST', { channel: 'C0123456789', text, post_at: postAt }]])
})

test('slack.post refuses another workspace, a DM and malformed targets before writing', async () => {
  for (const [target, who] of [
    [channel, { ...me, url: 'https://other-team.slack.com/' }],
    ['https://sample-team.slack.com/archives/D0123456789', me],
    ['https://app.slack.com/archives/C0123456789', me],
    [channel + '/p1766112000000100?thread_ts=1766112999.000000&cid=C0123456789', me]
  ]) {
    const api = slackApi({ '/auth.test': who, '/chat.postMessage': { ok: true, channel: 'C0123456789', ts: '1766112000.000100' } })
    await assert.rejects(slackRun({ target }, api.request, 'send'))
    assert.deepEqual(api.writes(), [])
  }
})

test('an Asana mention that came back as a named link still matches what was approved', async () => {
  const wrote = '<body>Hi <a data-asana-gid="12"/>, see <a href="https://example.org">this</a></body>'
  const stored = (gid, text = 'this') => `<body>Hi <a href="https://app.asana.com/0/5/" data-asana-gid="${gid}" data-asana-accessible="true" data-asana-type="user" data-asana-dynamic="true">@Sample Person</a>, see <a href="https://example.org">${text}</a></body>`
  const read = async html => (await run({ action: 'asana.comment', target: task, body: wrote }, async () => ({ data: { ...story, html_text: html } }), 'read', '7')).match
  assert.equal(await read(stored('12')), true)
  assert.equal(await read(stored('13')), false)
  assert.equal(await read(stored('12', 'that')), false)
})
