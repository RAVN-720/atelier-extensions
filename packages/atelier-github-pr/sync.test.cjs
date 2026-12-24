'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { moment, install, createGitHub, people, repository } = require('./fixture.cjs')
const { mei, kai, bot } = people

const url = 'https://github.com/harbor/ship/pull/'
function world(t, options) {
  const github = createGitHub()
  const repo = github.repo(1, 'harbor/ship')
  github.pull(repo, 5, mei, { title: 'Dock timetable' })
  github.pull(repo, 6, kai)
  return { g: github, repo, h: install(t, { github, ...options }) }
}

test('comments and reviews on my pull request open one task, whichever thread they are in', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled({ workflowId: 'flow' })
  const talk = g.comment(repo, 5, kai, 'secret words')
  g.now += 1000
  const inline = g.inline(repo, 5, kai, 'why this?')
  g.now += 1000
  const reply = g.inline(repo, 5, kai, 'and this', inline.id)
  const review = g.review(repo, 5, kai, 'CHANGES_REQUESTED', 'Two things')
  g.review(repo, 5, kai, 'COMMENTED')
  g.review(repo, 5, kai, 'PENDING', 'draft')
  g.comment(repo, 6, kai, 'not for me')
  await h.read()
  assert.deepEqual(h.keys().sort(), ['comment:' + talk.id, 'review_comment:' + inline.id, 'review_comment:' + reply.id, 'review:' + review.id].map((k) => 'github:1001:' + k).sort())
  assert.equal(h.tasks.length, 1)
  const thread = h.routed.find((e) => e.key.endsWith(reply.id))
  assert.equal(thread.scope, url + '5#discussion_r' + inline.id)
  assert.equal(thread.target, thread.scope)
  assert.equal(thread.resource, url + '5')
  const first = h.routed.find((e) => e.key.endsWith(talk.id))
  assert.deepEqual([first.scope, first.resource, first.projectId, first.workflowId, first.proposalCommand], [url + '5', url + '5', 'one', 'flow', 'atelier-outbox.agent.propose'])
  assert.equal(first.title, 'GitHub 留言：harbor/ship#5 Dock timetable')
  assert.equal('parents' in first, false)
  assert.doesNotMatch(first.content, /secret words/)
  await h.read()
  assert.equal(h.routed.length, 4)
})

test('a finished task is left alone: the next comment opens another', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  g.comment(repo, 5, kai, 'one')
  await h.read()
  h.tasks[0].status = 'done'
  g.comment(repo, 5, kai, 'two')
  await h.read()
  assert.deepEqual(h.routed.map((e) => e.routedTo), ['task-1', 'task-2'])
})

test('only pending direct review requests count before sync starts, including after a pause', async (t) => {
  const { g, repo, h } = world(t)
  g.comment(repo, 5, kai, 'old')
  g.review(repo, 5, kai, 'APPROVED', 'old')
  g.inline(repo, 6, kai, '@mei old')
  g.ask(repo, 6, mei, kai)
  const request = 'github:1001:review_request:' + repo.pulls.get(6).events[0].id
  g.now += 5 * 86_400_000
  const id = await h.enabled()
  await h.read()
  assert.deepEqual(h.keys(), [request])
  await h.configure(id, { enabled: false })
  g.comment(repo, 5, kai, 'while paused')
  g.now += 60_000
  await h.configure(id, { enabled: true })
  g.now += 60_000
  const fresh = g.comment(repo, 5, kai, 'after')
  // The request from before is still there and the pull request changed again.
  g.comment(repo, 6, kai, 'ping')
  await h.read()
  assert.deepEqual(h.keys(), [request, 'github:1001:comment:' + fresh.id])
})

test('turning on review requests checks all open pages and skips withdrawn, completed and unrelated invitations', async (t) => {
  const { g, repo, h } = world(t)
  g.perPage = 2
  for (const n of [7, 8, 9, 10, 11]) g.pull(repo, n, kai)
  for (const n of [6, 7, 8, 11]) g.ask(repo, n, mei, kai)
  repo.pulls.get(6).state = 'closed'
  repo.pulls.get(7).requested_reviewers = []
  g.review(repo, 8, mei, 'APPROVED')
  g.ask(repo, 9, kai, mei)
  repo.pulls.get(10).requested_teams = [{ id: 3, slug: 'crew' }]
  g.now += 86_400_000
  const triggers = { own: true, mention: true, joined: true, review: false }
  const id = await h.enabled({ triggers })
  await h.read()
  assert.deepEqual(h.keys(), [])
  await h.configure(id, { triggers: { ...triggers, review: true } })
  await h.read()
  assert.deepEqual(h.keys(), ['github:1001:review_request:' + repo.pulls.get(11).events[0].id])
})

test('upgrading an existing rule finds an unchanged pending invitation behind its saved cursor just once', async (t) => {
  const { g, repo, h } = world(t)
  g.ask(repo, 6, mei, kai)
  const request = repo.pulls.get(6).events[0]
  g.now += 86_400_000
  const id = await h.enabled({ triggers: { own: true, mention: true, joined: false, review: false } })
  g.pull(repo, 7, kai)
  await h.read()
  // Recreate the old version's persisted rule with review on but no record of checking pending invitations.
  const stored = JSON.parse(h.db.prepare('SELECT data FROM connections').get().data)
  stored.rules[0].triggers.review = true
  h.db.prepare('UPDATE connections SET data=?').run(JSON.stringify(stored))
  h.db.prepare("UPDATE repositories SET switches=json_set(switches, '$.review', since)").run()
  const { pulls } = JSON.parse(h.db.prepare('SELECT marks FROM repositories').get().marks)
  assert.ok(pulls.etag && pulls.at > Date.parse(request.created_at))
  h.restart()
  // The host accepts background reads only once activate() returns. No timer tick is needed.
  await h.settle()
  assert.equal((await h.list())[0].error, null)
  assert.deepEqual(h.keys(), ['github:1001:review_request:' + request.id])
  h.restart()
  await h.sync(id)
  await h.read()
  assert.equal(h.routed.length, 1)
  assert.equal(h.tasks.length, 1)
})

test('switches: each trigger counts from when it was turned on; mentions reach any pull request but not issues', async (t) => {
  const { g, repo, h } = world(t)
  const id = await h.enabled({ triggers: { own: false, mention: true, joined: false, review: false } })
  g.comment(repo, 5, kai, 'no mention')
  const mention = g.comment(repo, 6, kai, '@Mei look')
  const inReview = g.review(repo, 6, kai, 'COMMENTED', 'ask @mei')
  g.comment(repo, 9, kai, '@mei issue', 'issues')
  g.ask(repo, 6, mei, kai)
  await h.read()
  assert.deepEqual(h.keys().sort(), ['github:1001:comment:' + mention.id, 'github:1001:review:' + inReview.id].sort())
  await h.configure(id, { triggers: { own: true, mention: false, joined: false, review: false } })
  g.now += 60_000
  g.comment(repo, 6, kai, '@mei again')
  const own = g.comment(repo, 5, kai, 'now it counts')
  await h.read()
  assert.deepEqual(h.keys().slice(2), ['github:1001:comment:' + own.id])
})

test('a mention added by an edit counts once; editing a delivered comment repeats nothing', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  const c = g.comment(repo, 6, kai, 'first words')
  await h.read()
  g.edit(c, 'first words @mei')
  await h.read()
  g.edit(c, '@mei last words')
  await h.read()
  assert.deepEqual(h.keys(), ['github:1001:comment:' + c.id])
})

test('my own words open nothing, withdraw drafts of that thread and settle what came before them', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  g.comment(repo, 5, kai, 'question')
  const review = g.review(repo, 5, kai, 'COMMENTED', 'answered too')
  g.now += 1000
  const mine = g.comment(repo, 5, mei, 'answer to @mei')
  const root = g.inline(repo, 5, kai, 'thread question')
  await h.read()
  assert.deepEqual(h.keys(), ['github:1001:review_comment:' + root.id])
  assert.deepEqual(h.invalid.map((e) => [e.key, e.scope]), [['github:1001:comment:' + mine.id, url + '5']])
  const reply = g.inline(repo, 5, mei, 'done', root.id)
  await h.read()
  assert.deepEqual(h.invalid.map((e) => e.scope), [url + '5', url + '5#discussion_r' + root.id])
  assert.equal(h.invalid[1].at, Date.parse(reply.created_at))
  assert.ok(review.id)
  assert.equal(h.tasks.length, 1)
})

test('bots count only when asked for, from then on', async (t) => {
  const { g, repo, h } = world(t)
  const id = await h.enabled()
  g.comment(repo, 5, bot, 'coverage')
  await h.read()
  await h.configure(id, { bots: true })
  g.now += 60_000
  const c = g.comment(repo, 5, bot, 'coverage again')
  await h.read()
  assert.deepEqual(h.keys(), ['github:1001:comment:' + c.id])
})

test('review requests: once per request, again after a review; a team request or my own opens nothing', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  const pr = repo.pulls.get(6)
  g.ask(repo, 6, mei, kai)
  await h.read()
  g.comment(repo, 6, kai, 'pushed')
  await h.read()
  assert.equal(h.routed.length, 1)
  assert.equal(h.routed[0].key, 'github:1001:review_request:' + pr.events[0].id)
  assert.equal(h.routed[0].title, 'GitHub 審查：harbor/ship#6 Change 6')
  g.review(repo, 6, mei, 'APPROVED')
  g.ask(repo, 6, mei, kai)
  await h.read()
  assert.equal(h.routed.length, 2)
  assert.equal(h.tasks.length, 1)
  g.pull(repo, 7, kai, { requested_teams: [{ id: 3, slug: 'crew' }] })
  g.pull(repo, 8, kai)
  g.ask(repo, 8, mei, mei)
  await h.read()
  assert.equal(h.routed.length, 2)
})

test('the latest request is found on the last pages of a long history', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  g.perPage = 2
  g.ask(repo, 6, mei, kai)
  const pr = repo.pulls.get(6)
  pr.events.unshift(...[1, 2, 3, 4].map((id) => ({ id, event: 'labeled' })))
  pr.events.push(...[5, 6, 7].map((id) => ({ id, event: 'labeled' })))
  await h.read()
  assert.equal(h.routed.length, 1)
})

test('more than a page of new comments arrives in full and in order, also when more keep coming', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  for (let i = 0; i < 350; i++) {
    g.now += i % 3 ? 0 : 1000
    g.comment(repo, 5, kai, 'n' + i)
  }
  let late = 0
  g.before = async (path, q) => {
    // An edit moves an old comment to the end of the listing between two pages.
    if (path.endsWith('issues/comments') && q.get('direction') === 'asc' && late < 3) g.edit(repo.comments[late++], 'edited')
  }
  await h.read()
  assert.equal(new Set(h.keys()).size, 350)
  assert.equal(h.routed.length, 350)
  assert.equal(h.tasks.length, 1)
})

test('unchanged repositories cost three conditional requests', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  g.comment(repo, 5, kai, 'one')
  await h.read()
  g.calls.length = 0
  await h.read()
  assert.deepEqual(g.calls.map((c) => c.replace(/\?.*/, '')), ['/user', '/repos/harbor/ship/pulls', '/repos/harbor/ship/issues/comments', '/repos/harbor/ship/pulls/comments'])
})

test('a round that fails midway, a lost answer or a restart loses and repeats nothing', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  const said = [1, 2, 3].map((n) => ((g.now += 1000), g.comment(repo, 5, kai, 'n' + n)))
  const inline = g.inline(repo, 5, kai, 'inline')
  // The second delivery fails and only it waits, then the next round delivers but the answer is lost.
  let n = 0
  h.beforeRoute = () => { if (++n === 2) h.failRoute = 1 }
  await h.read()
  assert.equal(h.routed.length, 3)
  h.loseReply = true
  h.restart()
  await h.read()
  await h.read()
  const expected = [...said.map((c) => 'github:1001:comment:' + c.id), 'github:1001:review_comment:' + inline.id]
  assert.deepEqual(h.keys().sort(), expected.sort())
  assert.equal(h.tasks.length, 1)
  assert.deepEqual((await h.rule()).unreadable, [])
})

test('a title the host refuses is left out', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  h.refuse = (input) => input.title.includes('Dock') && 'intake_secret'
  g.comment(repo, 5, kai, 'one')
  await h.read()
  assert.equal(h.routed[0].title, 'GitHub 留言：harbor/ship#5')
  assert.doesNotMatch(h.routed[0].content, /Dock/)
})

test('quota: Retry-After and an empty quota stop reading until then, across a restart, and nothing is lost', async (t) => {
  const { g, repo, h } = world(t)
  const id = await h.enabled()
  const c = g.comment(repo, 5, kai, 'one')
  g.fail = (path) => path.endsWith('issues/comments') && { status: 403, message: 'You have exceeded a secondary rate limit', headers: { 'retry-after': '900' } }
  await h.read()
  let [row] = await h.list()
  assert.equal(row.retryAt, g.now + 900_000)
  assert.equal(row.error, null)
  g.fail = () => null
  g.calls.length = 0
  h.restart()
  await h.read()
  assert.deepEqual(g.calls, [])
  await h.read(700_000)
  assert.deepEqual(h.keys(), ['github:1001:comment:' + c.id])
  // The account's other tools keep the last tenth of the hourly quota.
  g.headers = { 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '300', 'x-ratelimit-reset': String(g.now / 1000 + 1200) }
  g.calls.length = 0
  await h.read()
  assert.equal(g.calls.length, 1)
  ;[row] = await h.list()
  assert.ok(row.retryAt > g.now)
  assert.equal(row.id, id)
})

test('a repository with a rule starts at its own moment; one without a rule any more is not read', async (t) => {
  const { g, h } = world(t)
  const other = g.repo(2, 'harbor/crane')
  g.pull(other, 1, mei)
  const id = await h.enabled({ scope: repository(1) })
  g.comment(other, 1, kai, 'before it had one')
  await h.read()
  assert.ok(!g.calls.some((c) => c.includes('crane')))
  const rule = await h.add(id, repository(2))
  g.now += 60_000
  const c = g.comment(other, 1, kai, 'after')
  await h.read()
  assert.deepEqual(h.keys(), ['github:1001:comment:' + c.id])
  await h.remove(id, rule)
  g.comment(other, 1, kai, 'no rule')
  g.calls.length = 0
  await h.read()
  assert.ok(!g.calls.some((c) => c.includes('crane')))
})

test('under an owner’s rule a new repository starts when it is first seen', async (t) => {
  const { g, h } = world(t)
  await h.enabled()
  const later = g.repo(2, 'harbor/new')
  g.pull(later, 1, mei)
  g.comment(later, 1, kai, 'before')
  g.now += 120_000
  await h.read(31 * 60_000)
  g.now += 1000
  const c = g.comment(later, 1, kai, 'after')
  await h.read()
  assert.deepEqual(h.keys(), ['github:1001:comment:' + c.id])
})

test('a renamed repository goes on at its new name without losing its place or its task', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  g.comment(repo, 5, kai, 'one')
  await h.read()
  Object.assign(repo, { formerly: 'harbor/ship', name: 'harbor/vessel' })
  const c = g.comment(repo, 5, kai, 'two')
  await h.read()
  await h.read()
  assert.equal(h.routed.at(-1).key, 'github:1001:comment:' + c.id)
  assert.equal(h.routed.at(-1).resource, 'https://github.com/harbor/vessel/pull/5')
  assert.equal(h.tasks.length, 1)
  assert.deepEqual((await h.rule()).unreadable, [])
})

test('a repository that loses access is named, does not stop the others and continues when it returns', async (t) => {
  const { g, repo, h } = world(t)
  const other = g.repo(2, 'harbor/crane')
  g.pull(other, 1, mei)
  await h.enabled()
  await h.read()
  repo.hidden = true
  const c = g.comment(other, 1, kai, 'still here')
  await h.read()
  assert.deepEqual((await h.rule()).unreadable, [{ id: 1, name: 'harbor/ship', retry: false }])
  assert.deepEqual(h.keys(), ['github:1001:comment:' + c.id])
  const missed = g.comment(repo, 5, kai, 'meanwhile')
  repo.hidden = false
  await h.read(31 * 60_000)
  await h.read()
  assert.ok(h.keys().includes('github:1001:comment:' + missed.id))
  assert.deepEqual((await h.rule()).unreadable, [])
})

test('pausing, changing or removing a connection ends its running round before the next delivery', async (t) => {
  for (const act of ['pause', 'move', 'remove']) {
    const { g, repo, h } = world(t)
    const id = await h.enabled()
    for (const n of [1, 2, 3]) (g.now += 1000), g.comment(repo, 5, kai, 'n' + n)
    let changed
    h.beforeRoute = () => {
      changed ??= act === 'pause' ? h.configure(id, { enabled: false }) : act === 'move' ? h.configure(id, { projectId: 'two' }) : h.commands.disconnect({ id })
      return moment()
    }
    // Atelier authorizes projects per package; keep the first open so that only our own checks stop the round.
    await h.read()
    await changed
    await h.settle()
    assert.equal(h.routed.filter((e) => e.projectId === 'one').length <= 1, true, act)
    if (act === 'move') assert.equal(new Set(h.keys()).size, 3)
    if (act === 'remove') {
      assert.deepEqual(h.db.prepare('SELECT count(*) n FROM repositories').get().n, 0)
      assert.deepEqual(h.db.prepare('SELECT count(*) n FROM handled').get().n, 0)
    }
    t.mock.restoreAll()
  }
})

test('work per round is bounded and the rest follows', async (t) => {
  const { g, repo, h } = world(t)
  for (let i = 10; i < 140; i++) g.pull(g.repo(i, 'harbor/r' + i), 1, mei)
  await h.enabled()
  g.calls.length = 0
  await h.read()
  assert.ok(new Set(g.calls.filter((c) => c.startsWith('/repos/')).map((c) => c.split('/')[3])).size <= 100)
  const c = g.comment(repo, 5, kai, 'one')
  await h.read()
  await h.read()
  assert.deepEqual(h.keys(), ['github:1001:comment:' + c.id])
  // One repository needing more requests than a round allows makes progress every round.
  for (let i = 1000; i < 1900; i++) g.review(repo, g.pull(repo, i, mei).number, kai, 'COMMENTED', 'x')
  for (let i = 0; i < 16; i++) {
    const before = g.calls.length
    await h.read()
    assert.ok(g.calls.length - before <= 601)
  }
  assert.equal(new Set(h.keys()).size, 901)
})

test('a partial invitation scan resumes after restart, even if the reviewer left an ordinary comment', async (t) => {
  const { g, repo, h } = world(t)
  g.ask(repo, 6, mei, kai)
  g.now += 86_400_000
  g.perPage = 1
  g.fail = (path, q) => q.get('state') === 'open' && q.get('page') === '2' && { status: 403 }
  await h.enabled()
  assert.deepEqual(h.keys(), [])
  g.comment(repo, 6, mei, 'I will review this later')
  g.fail = () => null
  h.restart()
  await h.read()
  assert.deepEqual(h.keys(), ['github:1001:review_request:' + repo.pulls.get(6).events[0].id])
  assert.equal(g.calls.filter(c => c.includes('state=open') && c.endsWith('&page=1')).length, 1)
})

test('only the latest still-pending invitation survives a failed handoff', async (t) => {
  const { g, repo, h } = world(t)
  g.ask(repo, 6, mei, kai)
  g.now += 86_400_000
  h.failRoute = 1
  await h.enabled()
  assert.equal(h.db.prepare('SELECT count(*) n FROM queue').get().n, 1)
  repo.pulls.get(6).requested_reviewers = []
  g.ask(repo, 6, mei, kai)
  await h.read()
  assert.deepEqual(h.keys(), ['github:1001:review_request:' + repo.pulls.get(6).events[1].id])
})

test('ignored discussions and short comments are consumed once, keeping actionable reviews', async t => {
  const { g, repo, h } = world(t)
  await h.enabled()
  h.messageCategory = text => text === 'thanks' ? '致謝' : null
  h.ignored = input => input.category === '致謝' || input.url.includes('#discussion_r')
  g.comment(repo, 5, kai, 'thanks')
  g.inline(repo, 5, kai, 'muted')
  g.review(repo, 5, kai, 'CHANGES_REQUESTED', 'thanks')
  await h.read()
  assert.equal(h.routed.length, 1)
  assert.match(h.routed[0].key, /:review:/)
  h.ignored = () => false
  await h.read()
  assert.equal(h.routed.length, 1)
})
