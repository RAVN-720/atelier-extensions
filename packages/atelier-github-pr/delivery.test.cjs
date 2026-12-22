'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { install, createGitHub, people } = require('./fixture.cjs')
const { mei, kai } = people

const url = 'https://github.com/harbor/ship/pull/'
function world(t) {
  const github = createGitHub()
  const repo = github.repo(1, 'harbor/ship')
  github.pull(repo, 5, mei, { title: 'Dock timetable' })
  github.pull(repo, 6, kai)
  return { g: github, repo, h: install(t, { github }) }
}
const minutes = (n) => n * 60_000
const own = { own: true, mention: false, review: false }
const comment = (c) => 'github:1001:comment:' + c.id, inline = (c) => 'github:1001:review_comment:' + c.id

test('one item that cannot be handed over does not hold back the others; after its last try it is shown with its link', async (t) => {
  const { g, repo, h } = world(t)
  const id = await h.enabled()
  const bad = g.comment(repo, 5, kai, 'one')
  h.refuse = (input) => input.key === comment(bad)
  g.now += 1000
  const later = g.comment(repo, 5, kai, 'two')
  const review = g.review(repo, 5, kai, 'APPROVED', 'fine')
  await h.read()
  assert.deepEqual(h.keys(), [comment(later), 'github:1001:review:' + review.id])
  assert.deepEqual((await h.list())[0].unreadable, [])
  let tries = 0
  h.beforeRoute = (input) => { if (input.key === comment(bad)) tries++ }
  await h.read(60_000)
  assert.equal(tries, 0)
  for (let i = 0; i < 40; i++) await h.read(minutes(60))
  assert.ok(tries >= 3 && tries <= 10, String(tries))
  assert.deepEqual((await h.list())[0].undelivered, [{ key: comment(bad), kind: 'comment', name: 'harbor/ship#5', url: bad.html_url }])
  // Shown until the person acts: 立即同步 tries once more, and it can be put aside.
  h.restart()
  await h.settle()
  assert.equal((await h.list())[0].undelivered.length, 1)
  h.refuse = () => false
  await h.sync(id)
  assert.equal(h.keys().at(-1), comment(bad))
  assert.deepEqual((await h.list())[0].undelivered, [])
  await h.read(minutes(600))
  assert.equal(h.routed.length, 3)
})

test('an item that was given up can be put aside, and the person’s own answer settles one', async (t) => {
  const { g, repo, h } = world(t)
  const id = await h.enabled()
  h.refuse = () => true
  g.comment(repo, 5, kai, 'one')
  const thread = g.inline(repo, 5, kai, 'two')
  for (let i = 0; i < 40; i++) await h.read(minutes(60))
  let [{ undelivered }] = await h.list()
  assert.equal(undelivered.length, 2)
  await h.commands.dismiss({ id, key: undelivered.find((x) => x.kind === 'comment').key })
  ;[{ undelivered }] = await h.list()
  assert.deepEqual(undelivered.map((x) => x.key), [inline(thread)])
  g.inline(repo, 5, mei, 'done', thread.id)
  h.refuse = () => false
  await h.read()
  assert.deepEqual((await h.list())[0].undelivered, [])
  assert.deepEqual(h.keys(), [])
})

test('text the host refuses is left out, the file path too, and every later try sends the same content', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  const c = g.inline(repo, 5, kai, 'x')
  c.path = 'keys/hunter2.ts'
  const sent = []
  let down = 3
  h.beforeRoute = (input) => sent.push(input.content)
  h.refuse = (input) => (/hunter2/.test(input.content) ? 'intake_secret' : down-- > 0)
  for (let i = 0; i < 6; i++) await h.read(minutes(60))
  assert.deepEqual(h.keys(), [inline(c)])
  assert.match(sent[0], /hunter2/)
  assert.ok(sent.length > 3)
  assert.equal(new Set(sent.slice(1)).size, 1)
  assert.doesNotMatch(sent[1], /hunter2|Dock/)
})

test('an item the host will never take is shown at once', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  h.refuse = () => 'intake_secret'
  const c = g.comment(repo, 5, kai, 'one')
  await h.read()
  assert.deepEqual((await h.list())[0].undelivered.map((x) => x.key), [comment(c)])
})

test('an event the host has recorded keeps its content on the next try', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  const c = g.comment(repo, 5, kai, 'one')
  h.loseCapture = true
  await h.read()
  await h.read(minutes(60))
  assert.deepEqual(h.keys(), [comment(c)])
  assert.match(h.routed[0].content, /Dock timetable/)
  await h.read(minutes(600))
  assert.deepEqual((await h.list())[0].undelivered, [])
})

test('an event whose task the person canceled is settled, not tried again', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  g.comment(repo, 5, kai, 'one')
  h.loseCapture = true
  await h.read()
  h.tasks[0].status = 'canceled'
  let tries = 0
  h.beforeRoute = () => { tries++ }
  for (let i = 0; i < 30; i++) await h.read(minutes(60))
  assert.equal(tries, 1)
  assert.deepEqual((await h.list())[0].undelivered, [])
  // The next comment opens another task.
  const c = g.comment(repo, 5, kai, 'two')
  await h.read()
  assert.deepEqual([h.keys().at(-1), h.routed.at(-1).routedTo], [comment(c), 'task-2'])
})

test('a review written before sync was turned on and submitted after it counts, with all of its comments', async (t) => {
  const { g, repo, h } = world(t)
  const draft = g.draft(repo, 5, kai)
  const early = g.inline(repo, 5, kai, 'drafted before', undefined, draft)
  g.now += minutes(1)
  await h.enabled({ triggers: own })
  // Other work moves the listing on before the review is submitted.
  g.now += minutes(30)
  const between = g.comment(repo, 5, kai, 'meanwhile')
  await h.read()
  assert.deepEqual(h.keys(), [comment(between)])
  g.submit(repo, 5, draft)
  await h.read()
  await h.read()
  await h.read(minutes(60))
  assert.deepEqual(h.keys(), [comment(between), inline(early)])
  assert.equal(h.routed[1].at, Date.parse(draft.submitted_at))
})

test('a reply drafted before my answer and submitted after it still counts; one submitted before does not', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  const root = g.inline(repo, 5, kai, 'question')
  await h.read()
  const draft = g.draft(repo, 5, kai)
  const reply = g.inline(repo, 5, kai, 'one more thing', root.id, draft)
  g.now += minutes(1)
  g.inline(repo, 5, mei, 'done', root.id)
  await h.read()
  g.submit(repo, 5, draft)
  await h.read()
  assert.deepEqual(h.keys(), [inline(root), inline(reply)])
  const settled = g.inline(repo, 5, kai, 'nit', root.id)
  g.now += 1000
  g.inline(repo, 5, mei, 'fixed', root.id)
  await h.read()
  assert.ok(!h.keys().includes(inline(settled)))
})

test('a review that becomes visible late, or in the same second as one already read, is found', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  const pr = repo.pulls.get(5)
  const late = g.review(repo, 5, kai, 'CHANGES_REQUESTED', 'late')
  pr.reviews = []
  await h.read(1000)
  pr.reviews = [late]
  const second = g.review(repo, 5, kai, 'APPROVED', 'one')
  await h.read(0)
  const third = g.review(repo, 5, kai, 'APPROVED', 'two')
  await h.read()
  assert.deepEqual(h.keys().sort(), [late, second, third].map((r) => 'github:1001:review:' + r.id).sort())
  await h.read()
  g.calls.length = 0
  await h.read()
  assert.equal(g.calls.length, 4)
})

test('a repository is handed over oldest first, whichever listing an item came from, also when reading stops midway', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  const expected = []
  for (let i = 0; i < 4; i++) {
    g.now += 1000
    expected.push('github:1001:review:' + g.review(repo, 5, kai, 'COMMENTED', 'r' + i).id)
    g.now += 1000
    expected.push(comment(g.comment(repo, 5, kai, 'c' + i)))
  }
  g.fail = (path) => path.endsWith('/reviews') && { status: 403, message: 'rate limit', headers: { 'retry-after': '60' } }
  await h.read()
  assert.deepEqual(h.keys(), [])
  g.fail = () => null
  h.restart()
  await h.read()
  await h.read()
  assert.deepEqual(h.keys(), expected)
})

test('a name taken over by another repository delivers nothing from it and reads no file of it', async (t) => {
  const { g, repo, h } = world(t)
  const id = await h.enabled({ all: false, repositories: [1] })
  await h.read()
  repo.name = 'harbor/vessel'
  const other = g.repo(2, 'harbor/ship')
  g.pull(other, 5, mei, { files: [{ filename: 'plan.txt', status: 'added', patch: '+PRIVATE', changes: 1 }] })
  g.now += 1000
  g.comment(other, 5, kai, 'not chosen')
  await assert.rejects(h.commands['agent.read']({ url: url + 5, file: 'plan.txt' }), /找不到這個 PR/)
  const c = g.comment(repo, 5, kai, 'the chosen one')
  await h.read()
  await h.read()
  assert.deepEqual(h.keys(), [comment(c)])
  assert.equal(h.routed[0].resource, 'https://github.com/harbor/vessel/pull/5')
  assert.deepEqual((await h.list()).map((x) => [x.id, x.unreadable]), [[id, []]])
})

test('a workflow or project that is gone stops the round before it reads, says why, and nothing is lost', async (t) => {
  for (const gone of ['workflow', 'project']) {
    const { g, repo, h } = world(t)
    const id = await h.enabled({ workflowId: 'flow' })
    await h.read()
    const projects = h.projects
    h.projects = gone === 'workflow' ? [{ ...projects[0], workflows: [] }, projects[1]] : [projects[1]]
    const c = g.comment(repo, 5, kai, 'one')
    g.calls.length = 0
    await h.sync(id)
    assert.deepEqual(g.calls, [])
    assert.match((await h.list())[0].error, gone === 'workflow' ? /工作流程.*重新選擇/ : /專案.*選擇/)
    // Its own timer cannot list workflows: it learns from the refusal, and then stops reading too.
    await h.read()
    g.calls.length = 0
    await h.read()
    assert.deepEqual(g.calls, [])
    for (let i = 0; i < 30; i++) await h.read(minutes(60))
    assert.deepEqual((await h.list())[0].undelivered, [])
    h.projects = projects
    await h.read()
    await h.read()
    assert.deepEqual(h.keys(), [comment(c)])
    assert.equal((await h.list())[0].error, null)
    t.mock.restoreAll()
  }
})

test('two accounts in one project do not outdate each other’s events', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  await h.enabled({}, 'vault-kai')
  g.now += 1000
  const c = g.comment(repo, 5, mei, '@kai-lin please look')
  await h.read()
  assert.deepEqual(h.keys(), ['github:1002:comment:' + c.id])
  assert.equal(h.invalid[0].key, comment(c))
  assert.equal(h.answerable(h.keys()[0]), true)
  // Kai's own answer settles it for Kai.
  g.now += 1000
  g.comment(repo, 5, kai, 'looked')
  await h.read()
  assert.equal(h.answerable('github:1002:comment:' + c.id), false)
})
