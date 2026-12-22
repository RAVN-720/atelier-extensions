'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { install, createGitHub, people } = require('./fixture.cjs')
const { mei } = people

const url = 'https://github.com/harbor/ship/pull/5', elsewhere = 'https://github.com/studio/site/pull/9'
const target = (value) => {
  const [, owner, repo, number] = /com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(value)
  return { url: value, owner, repo, number: Number(number) }
}
/** A connection of project one that covers harbor/ship and does not sync, and Atelier's own `gh`. */
async function world(t, { kind = 'token' } = {}) {
  const github = createGitHub()
  const repo = github.repo(1, 'harbor/ship')
  github.pull(repo, 5, mei)
  github.repositoryId = 1
  const answer = (query, state) => ({
    data: {
      rateLimit: { remaining: 4000, resetAt: '2026-03-02T09:00:00Z' },
      ...(query.includes('p0:')
        ? Object.fromEntries([...query.matchAll(/(p\d+):repository/g)].map(([, key]) => [key, { databaseId: github.repositoryId, pullRequest: { state } }]))
        : { repository: { databaseId: github.repositoryId, pullRequest: { state, reviews: { nodes: [{ id: 'R1', state: 'APPROVED', submittedAt: '2026-03-02T08:00:00Z', author: { login: 'kai-lin' } }] } } } }),
    },
  })
  github.graphql = ({ query }) => (github.reply ?? answer)(query, 'MERGED')
  const h = install(t, { github })
  const id = await h.connect(kind === 'oauth' ? h.authorize() : 'vault-mei')
  await h.configure(id, { enabled: false })
  const gh = [], limits = []
  const tools = { readGraphql: async (query) => (gh.push(query), JSON.stringify(answer(query, 'OPEN'))), onRateLimit: (value) => limits.push(value) }
  const status = async (projectId, urls = [url]) => {
    const reads = await h.registered['status:github']({ projectId, targets: urls.map(target), trackPreviews: true, previewStatusKey: () => undefined, ...tools })
    return urls.map((value) => reads.get(value).state ?? reads.get(value))
  }
  const events = (projectId) => h.registered['feature:github-pr-events'].readEvents({ url, cursor: null, projectId, ...tools })
  github.calls.length = 0
  return { g: github, repo, h, id, gh, limits, status, events }
}
const own = (g) => g.calls.filter((path) => path === '/graphql').length

for (const kind of ['token', 'oauth'])
  test('a project’s pull requests are read with its own connection, also while sync is off: ' + kind, async (t) => {
    const w = await world(t, { kind })
    assert.deepEqual(await w.status('one'), ['merged'])
    assert.equal((await w.events('one')).events[0].id, 'R1')
    assert.equal(own(w.g), 2)
    // The connection's quota is not Atelier's.
    assert.deepEqual([w.gh, w.limits], [[], []])
  })

test('another project, no project and other repositories are read as before', async (t) => {
  const w = await world(t)
  assert.deepEqual(await w.status('two'), ['open'])
  assert.deepEqual(await w.status(null), ['open'])
  assert.deepEqual(await w.status(undefined), ['open'])
  await w.events('two')
  await w.events(null)
  assert.equal(own(w.g), 0)
  assert.ok(w.gh.every((query) => !query.includes('databaseId')))
  assert.equal(w.limits.length, 5)
  assert.deepEqual(await w.status('one', [elsewhere, url]), ['open', 'merged'])
  assert.equal(w.gh.length, 6)
  assert.doesNotMatch(w.gh.at(-1), /ship/)
})

test('a connection that may not read, or whose name leads elsewhere, leaves the read to Atelier’s credentials', async (t) => {
  const cases = {
    'token refused': (w) => w.g.tokens.delete('pat-mei'),
    'item gone': (w) => w.h.items.delete('vault-mei'),
    forbidden: (w) => { w.g.fail = (path) => path === '/graphql' && { status: 403 } },
    'not visible': (w) => { w.g.reply = () => ({ data: { p0: null, repository: null }, errors: [{ type: 'NOT_FOUND', path: ['p0'], message: 'Could not resolve' }] }) },
    'another repository': (w) => { w.g.repositoryId = 2 },
  }
  for (const [name, change] of Object.entries(cases)) {
    const w = await world(t)
    change(w)
    assert.deepEqual(await w.status('one'), ['open'], name)
    assert.equal((await w.events('one')).events.length, 1, name)
    assert.equal(w.gh.length, 2, name)
    assert.equal(w.limits.length, 2, name)
    t.mock.restoreAll()
  }
})

test('a connection out of quota or out of reach is reported, not replaced and not charged to Atelier', async (t) => {
  const w = await world(t)
  w.g.fail = (path) => path === '/graphql' && { status: 403, message: 'API rate limit exceeded', headers: { 'retry-after': '600' } }
  assert.deepEqual(await w.status('one'), [{ error: 'rate_limited' }])
  await assert.rejects(w.events('one'), /rate_limited/)
  assert.equal(own(w.g), 1)
  w.g.now += 601_000
  w.g.fail = () => null
  assert.deepEqual(await w.status('one'), ['merged'])
  assert.deepEqual([w.gh, w.limits], [[], []])
})
