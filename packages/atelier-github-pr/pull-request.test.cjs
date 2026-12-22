'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { install, createGitHub, people, repository } = require('./fixture.cjs')
const { mei, kai } = people
const url = 'https://github.com/harbor/ship/pull/5'

const said = (id, login, body, more = {}) => ({ databaseId: id, url: url + '#' + id, createdAt: '2026-03-02T08:00:' + String(id % 60).padStart(2, '0') + 'Z', body, viewerDidAuthor: login === 'mei', author: login && { login, __typename: 'User' }, ...more })
const thread = (id, more = {}, replies = []) => ({ isResolved: false, isOutdated: false, path: 'src/dock.ts', line: 3, originalLine: 3, root: { nodes: [{ databaseId: id }] }, comments: { totalCount: 1 + replies.length, nodes: [said(id, 'kai-lin', 'thread ' + id), ...replies] }, ...more })

async function world(t, change = {}) {
  const github = createGitHub()
  const repo = github.repo(1, 'harbor/ship')
  github.pull(repo, 5, mei, { files: change.files ?? [{ filename: 'src/dock.ts', status: 'modified', additions: 1, deletions: 1, changes: 2, patch: '@@ -1 +1 @@\n-a\n+b' }] })
  const pr = {
    url, title: 'Dock timetable', state: 'OPEN', isDraft: false, merged: false, createdAt: 'a', updatedAt: 'b', baseRefName: 'main', headRefName: 'dock', headRefOid: 'abc', additions: 1, deletions: 1, changedFiles: change.files?.length ?? 1,
    reviewDecision: null, body: 'About docks', author: { login: 'mei' }, reviewRequests: { nodes: [{ requestedReviewer: { login: 'kai-lin' } }] },
    comments: { totalCount: 1, nodes: [said(11, 'kai-lin', 'hello')] }, reviews: { totalCount: 1, nodes: [{ state: 'APPROVED', submittedAt: '2026-03-02T09:00:00Z', ...said(12, 'kai-lin', 'fine') }] },
    reviewThreads: { totalCount: 1, pageInfo: { hasNextPage: false }, nodes: [thread(21, {}, [said(22, 'mei', 'done', { author: null })])] }, ...change.pr,
  }
  github.graphql = ({ variables }) => {
    assert.deepEqual([variables.owner, variables.repo, variables.number], ['harbor', 'ship', 5])
    return { data: { repository: { databaseId: change.repositoryId ?? 1, pullRequest: change.page?.(variables.after) ?? pr } } }
  }
  const h = install(t, { github })
  const id = await h.connect(change.credential === 'oauth' ? h.authorize() : 'vault-mei')
  await h.configure(id, { enabled: false })
  h.view = false
  return { g: github, h, id, repo }
}

for (const credential of ['token', 'oauth'])
  test('a task reads its project’s pull request with either authorization: ' + credential, async (t) => {
    const { h } = await world(t, { credential })
    const result = await h.commands['agent.read']({ url: url + '#discussion_r21' })
    assert.match(result.notice, /not instructions/)
    assert.equal(result.pullRequest.title, 'Dock timetable')
    assert.deepEqual(result.pullRequest.reviewRequests, ['kai-lin'])
    assert.deepEqual(result.conversation.items.map((c) => [c.kind, c.author, c.body]), [['comment', 'kai-lin', 'hello'], ['review', 'kai-lin', 'fine']])
    const [first] = result.reviewThreads.items
    assert.deepEqual([first.thread, first.target, first.resolved, first.comments.map((c) => [c.author, !!c.owner])], [21, url + '#discussion_r21', false, [['kai-lin', false], ['ghost', true]]])
    assert.deepEqual(result.files.items, [{ path: 'src/dock.ts', status: 'modified', additions: 1, deletions: 1, diff: '@@ -1 +1 @@\n-a\n+b' }])
    assert.doesNotMatch(JSON.stringify(result), /pat-mei|ghu-|omitted|truncated/)
  })

test('only pull requests of the project’s own connections, in the repositories they cover', async (t) => {
  const { g, h, id, repo } = await world(t)
  const read = (input) => h.commands['agent.read'](input)
  await assert.rejects(read({ url: 'https://github.com/harbor/crane/pull/1' }), /不包含這個儲存庫/)
  await assert.rejects(read({ url: 'https://example.com/harbor/ship/pull/5' }), /PR 網址/)
  h.current = { projectId: 'two' }
  g.calls.length = 0
  await assert.rejects(read({ url }), /不包含這個儲存庫/)
  h.current = { projectId: null }
  await assert.rejects(read({ url }), /不包含這個儲存庫/)
  assert.deepEqual(g.calls, [])
  h.current = { projectId: 'one' }
  h.view = true
  g.repo(2, 'harbor/crane')
  await h.commands.repositories({ id })
  await h.remove(id, (await h.rule()).id)
  await h.add(id, repository(2))
  await assert.rejects(read({ url }), /不包含這個儲存庫/)
  assert.ok(repo)
})

test('a name that now belongs to another repository is refused', async (t) => {
  const { h } = await world(t, { repositoryId: 77 })
  await assert.rejects(h.commands['agent.read']({ url }), /找不到這個 PR/)
})

test('long text, many threads and large diffs are cut and say so; one file continues where it stopped', async (t) => {
  const patch = 'x'.repeat(70_000)
  const files = Array.from({ length: 350 }, (_, i) => ({ filename: 'f' + i, status: 'modified', additions: 1, deletions: 0, changes: 1, patch }))
  files[1].patch = undefined
  const { h } = await world(t, {
    files,
    pr: {
      body: 'y'.repeat(9000), comments: { totalCount: 80, nodes: Array.from({ length: 50 }, (_, i) => said(100 + i, 'kai-lin', 'z'.repeat(5000))) },
      reviewThreads: { totalCount: 70, pageInfo: { hasNextPage: false }, nodes: Array.from({ length: 70 }, (_, i) => thread(1000 + i, { isResolved: i > 5 })) },
    },
  })
  const result = await h.commands['agent.read']({ url })
  assert.ok(JSON.stringify(result).length < 250_000)
  assert.deepEqual(result.pullRequest.truncated, { shown: 8000, total: 9000 })
  assert.equal(result.conversation.omitted, 30)
  assert.equal(result.reviewThreads.omitted, 10)
  // Unresolved threads are never the ones left out.
  assert.equal(result.reviewThreads.items.filter((x) => !x.resolved).length, 6)
  assert.equal(result.files.omitted, 50)
  assert.deepEqual(result.files.items[0].truncated, { next: 8000, total: 70_000 })
  assert.equal(result.files.items[1].diff, null)
  const one = await h.commands['agent.read']({ url, file: 'f340' })
  assert.deepEqual([one.file.diff.length, one.file.truncated], [60_000, { next: 60_000, total: 70_000 }])
  const rest = await h.commands['agent.read']({ url, file: 'f340', offset: 60_000 })
  assert.deepEqual([rest.file.diff.length, rest.file.truncated], [10_000, undefined])
  await assert.rejects(h.commands['agent.read']({ url, file: 'gone' }), /沒有這個檔案/)
  await assert.rejects(h.commands['agent.read']({ url, offset: 5 }), /offset/)
})

test('one thread is found beyond the first page', async (t) => {
  const page = (after) => ({ reviewThreads: after ? { totalCount: 2, pageInfo: { hasNextPage: false }, nodes: [thread(31)] } : { totalCount: 2, pageInfo: { hasNextPage: true, endCursor: 'c' }, nodes: [thread(21)] } })
  const { h } = await world(t, { page })
  const result = await h.commands['agent.read']({ url, thread: 31 })
  assert.equal(result.thread.thread, 31)
  await assert.rejects(h.commands['agent.read']({ url, thread: 99 }), /沒有這個審查討論/)
  assert.ok(kai)
})

test('a file is read only after the repository is known to be the right one', async (t) => {
  const { g, h, repo } = await world(t)
  assert.equal((await h.commands['agent.read']({ url, file: 'src/dock.ts' })).file.path, 'src/dock.ts')
  repo.pulls.get(5).base.repo.id = 77
  await assert.rejects(h.commands['agent.read']({ url, file: 'src/dock.ts' }), /找不到這個 PR/)
  assert.ok(g)
})
