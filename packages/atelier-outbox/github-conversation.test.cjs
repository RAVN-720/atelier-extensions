'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { githubPlace, readGithub } = require('./github-conversation.cjs')

const target = 'https://github.com/harbor/ship/pull/6'
const api = 'https://api.github.com'
const pull = '/repos/harbor/ship/pulls/6'
const issue = '/repos/harbor/ship/issues/6'
const viewer = { id: 41, login: 'kai' }
const date = s => '2025-03-10T12:00:0' + s + 'Z'
const row = (id, s, extra) => ({ id, created_at: date(s), body: 'Comment ' + id, user: viewer, ...extra })
function reader(pages) {
  const calls = []
  const fetch = async (url, init) => {
    calls.push({ url, init })
    const path = url.slice(api.length)
    if (path === '/user') return { ok: true, json: () => viewer }
    const page = pages[path.replace('?per_page=100&page=', ':')]
    return { ok: !!page, json: () => page }
  }
  return {
    calls,
    read: (url = target, extra) => readGithub({ target: url, token: 'test', fetch, ...extra })
  }
}

test('PR history merges original bodies, submitted reviews and inline replies in time order across pages', async () => {
  const body = '  First line\n' + 'z'.repeat(5000) + '  '
  const h = reader({
    [issue + '/comments:1']: Array.from({ length: 100 }, (_, i) => row(i + 10, 5)),
    [issue + '/comments:2']: [row(110, 6, { body, updated_at: date(7), user: { id: 53, login: 'mei' } })],
    [pull + '/reviews:1']: [
      { id: 1, body: 'Review', submitted_at: date(2), user: viewer },
      { id: 2, state: 'PENDING', body: 'Draft' }, { id: 3, submitted_at: date(4), body: '' }
    ],
    [pull + '/comments:1']: [row(3, 3), row(4, 1), row(5, 5, { pull_request_review_id: 2 })]
  })
  const result = await h.read(target + '#issuecomment-110', { userId: '41' })
  assert.equal(result.kind, 'github')
  assert.equal(result.more, false)
  assert.equal(result.messages.length, 104)
  assert.deepEqual(result.messages.slice(0, 3).map(m => m.id), ['discussion_r4', 'pullrequestreview-1', 'discussion_r3'])
  assert.equal(result.messages[1].mine, true)
  assert.deepEqual(result.messages.at(-1), {
    id: 'issuecomment-110', url: target + '#issuecomment-110', ts: Date.parse(date(6)) / 1000 + '.000000',
    user: 'mei', mine: false, text: body, edited: true
  })
  assert.ok(h.calls.every(({ url, init }) => url.startsWith(api + '/') && init.method === 'GET' && init.redirect === 'manual'))
})

test('a linked inline reply selects its parent and siblings only, never falling back to the PR', async () => {
  const h = reader({
    [pull + '/reviews:1']: [],
    [pull + '/comments:1']: [row(7, 1), row(9, 3, { in_reply_to_id: 7 }), row(8, 2, { in_reply_to_id: 7 }), row(6, 4)]
  })
  const result = await h.read(target + '#discussion_r8')
  assert.deepEqual(result.messages.map(m => m.id), ['discussion_r7', 'discussion_r8', 'discussion_r9'])
  await assert.rejects(h.read(target + '#discussion_r1'))
  assert.ok(!h.calls.some(({ url }) => url.includes('/issues/')))
})

test('issue links read only that issue and reject a mismatched API location', async () => {
  const pages = { [issue + '/comments:1']: [row(7, 1, { user: null, issue_url: api + issue })] }
  const h = reader(pages)
  const url = target.replace('/pull/', '/issues/')
  const result = await h.read(url)
  assert.equal(result.messages[0].user, 'ghost')
  assert.equal(result.messages[0].url, url + '#issuecomment-7')
  pages[issue + '/comments:1'][0].issue_url += '3'
  await assert.rejects(h.read(url))
})

test('invalid links, mismatched users and failed reads do not expose credentials or partial history', async () => {
  const h = reader({})
  for (const bad of [target.replace('/ship/', '/../'), target.replace('github.com', 'github.com.invalid'), target + '?x', target + '#discussion_r0', target + '/../../']) {
    assert.equal(githubPlace(bad), null)
    await assert.rejects(h.read(bad))
  }
  assert.equal(h.calls.length, 0)
  await assert.rejects(h.read(target, { userId: 52 }))
  assert.equal(h.calls.length, 1)
  await assert.rejects(h.read(target, { fetch() { throw Error('test') } }), err => !String(err).includes('test'))
  await assert.rejects(h.read(target, { fetch: async () => ({ ok: false, status: 401 }) }), { status: 401 })
  await assert.rejects(h.read())
})
