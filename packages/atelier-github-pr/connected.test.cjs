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
    assert.equal(own(w.g), 1)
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
    assert.equal(w.gh.length, 1, name)
    assert.equal(w.limits.length, 1, name)
    t.mock.restoreAll()
  }
})

test('a connection out of quota or out of reach is reported, not replaced and not charged to Atelier', async (t) => {
  const w = await world(t)
  w.g.fail = (path) => path === '/graphql' && { status: 403, message: 'API rate limit exceeded', headers: { 'retry-after': '600' } }
  assert.deepEqual(await w.status('one'), [{ error: 'rate_limited' }])
  assert.equal(own(w.g), 1)
  w.g.now += 601_000
  w.g.fail = () => null
  assert.deepEqual(await w.status('one'), ['merged'])
  assert.deepEqual([w.gh, w.limits], [[], []])
})

/** One pull request as two people see it: the owner, whose connection it is, and the account Atelier's agents use. */
function twoViewers(w) {
  const said = [['C1', 'mei', 'please fix'], ['C2', 'harbor-agent', 'pushed']]
  const comments = said.map(([id, login, body], i) => ({ id, login, body, createdAt: `2026-03-02T08:0${i}:00Z` }))
  const seen = (viewer) => ({ data: { repository: { databaseId: 1, pullRequest: { state: 'OPEN', comments: { nodes: comments.map(({ login, ...c }) => ({ ...c, author: { login }, viewerDidAuthor: login === viewer })) } } } } })
  w.g.reply = () => seen('mei')
  w.fails = null
  const limits = []
  const read = (cursor = null) =>
    w.h.registered['feature:github-pr-events'].readEvents({
      url, cursor, projectId: 'one', onRateLimit: (value) => limits.push(value),
      readGraphql: async () => {
        if (w.fails) return w.fails()
        return JSON.stringify(seen('harbor-agent'))
      },
    })
  return { read, comments, limits }
}
const refuse = (stderr, more) => () => { throw Object.assign(new Error('Command failed: gh api graphql'), { stderr, ...more }) }

test('events are read as the account Atelier works with, so the owner’s words reach a waiting stage and its own do not', async (t) => {
  const w = await world(t)
  const { read } = twoViewers(w)
  const { events } = await read()
  assert.deepEqual(events.filter((e) => !e.byViewer).map((e) => e.id), ['C1'])
  assert.equal(own(w.g), 0)
})

test('events come through the connection only where Atelier’s account is missing, refused or cannot see the pull request', async (t) => {
  const w = await world(t)
  const { read, limits } = twoViewers(w)
  const barred = {
    'not signed in': refuse('To get started with GitHub CLI, please run:  gh auth login'),
    'no gh': refuse('', { code: 'ENOENT' }),
    refused: refuse('gh: Bad credentials (HTTP 401)'),
    forbidden: refuse('gh: Resource not accessible by personal access token (HTTP 403)'),
    'cannot see': refuse("gh: Could not resolve to a Repository with the name 'harbor/ship'."),
    'cannot see, as an answer': async () => JSON.stringify({ data: { repository: null }, errors: [{ type: 'NOT_FOUND', path: ['repository'], message: 'Could not resolve' }] }),
    'no pull request': async () => JSON.stringify({ data: { repository: { pullRequest: null } } }),
  }
  for (const [name, fails] of Object.entries(barred)) {
    w.fails = fails
    const before = own(w.g)
    assert.deepEqual((await read()).events.map((e) => e.id), ['C1', 'C2'], name)
    assert.equal(own(w.g), before + 1, name)
  }
  assert.ok(limits.every((value) => value === null))
  const other = {
    offline: refuse('error connecting to api.github.com: Could not resolve host'),
    quota: refuse('gh: API rate limit exceeded (HTTP 403)'),
    'server error': refuse('gh: Something went wrong (HTTP 502)'),
    'failed answer': async () => JSON.stringify({ data: null, errors: [{ message: 'Something went wrong' }] }),
  }
  const before = own(w.g)
  for (const [name, fails] of Object.entries(other)) {
    w.fails = fails
    await assert.rejects(read(), undefined, name)
  }
  assert.equal(own(w.g), before)
  // Neither account can read: the caller hears about its own.
  w.fails = barred.refused
  w.g.tokens.delete('pat-mei')
  await assert.rejects(read(), /gh api graphql/)
})

test('an event cursor stays valid when the source changes between reads', async (t) => {
  const w = await world(t)
  const { read, comments } = twoViewers(w)
  const add = (id, at) => comments.push({ id, login: 'kai-lin', body: id, createdAt: at })
  const ids = ({ events }) => events.map((e) => e.id)
  let result = await read()
  assert.deepEqual(ids(result), ['C1', 'C2'])
  w.fails = refuse('gh: Bad credentials (HTTP 401)')
  result = await read(result.cursor)
  assert.deepEqual(ids(result), [])
  // In the same second as the newest one read.
  add('C3', '2026-03-02T08:01:00Z')
  add('C4', '2026-03-02T08:02:00Z')
  result = await read(result.cursor)
  assert.deepEqual(ids(result), ['C3', 'C4'])
  w.fails = null
  assert.deepEqual(ids(await read(result.cursor)), [])
  add('C5', '2026-03-02T08:02:00Z')
  result = await read(result.cursor)
  assert.deepEqual(ids(result), ['C5'])
})
