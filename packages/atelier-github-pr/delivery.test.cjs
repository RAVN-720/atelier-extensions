'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { install, createGitHub, people, repository } = require('./fixture.cjs')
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
const own = { own: true, mention: false, joined: false, review: false }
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
  assert.deepEqual((await h.rule()).unreadable, [])
  let tries = 0
  h.beforeRoute = (input) => { if (input.key === comment(bad)) tries++ }
  await h.read(60_000)
  assert.equal(tries, 0)
  for (let i = 0; i < 40; i++) await h.read(minutes(60))
  assert.ok(tries >= 3 && tries <= 10, String(tries))
  assert.deepEqual((await h.rule()).undelivered, [{ key: comment(bad), kind: 'comment', name: 'harbor/ship#5', url: bad.html_url }])
  // Shown until the person acts: 立即同步 tries once more, and it can be put aside.
  h.restart()
  await h.settle()
  assert.equal((await h.rule()).undelivered.length, 1)
  h.refuse = () => false
  await h.sync(id)
  assert.equal(h.keys().at(-1), comment(bad))
  assert.deepEqual((await h.rule()).undelivered, [])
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
  let { undelivered } = await h.rule()
  assert.equal(undelivered.length, 2)
  await h.commands.dismiss({ id, key: undelivered.find((x) => x.kind === 'comment').key })
  ;({ undelivered } = await h.rule())
  assert.deepEqual(undelivered.map((x) => x.key), [inline(thread)])
  g.inline(repo, 5, mei, 'done', thread.id)
  h.refuse = () => false
  await h.read()
  assert.deepEqual((await h.rule()).undelivered, [])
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
  assert.deepEqual((await h.rule()).undelivered.map((x) => x.key), [comment(c)])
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
  assert.deepEqual((await h.rule()).undelivered, [])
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
  assert.deepEqual((await h.rule()).undelivered, [])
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
  const id = await h.enabled({ scope: repository(1) })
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
  assert.deepEqual((await h.list()).map((x) => [x.id, x.rules[0].unreadable]), [[id, []]])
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
    assert.match((await h.rule()).error, gone === 'workflow' ? /工作流程.*重新選擇/ : /專案.*選擇/)
    // Its own timer cannot list workflows: it learns from the refusal, and then stops reading too.
    await h.read()
    g.calls.length = 0
    await h.read()
    assert.deepEqual(g.calls, [])
    for (let i = 0; i < 30; i++) await h.read(minutes(60))
    assert.deepEqual((await h.rule()).undelivered, [])
    h.projects = projects
    await h.read()
    await h.read()
    assert.deepEqual(h.keys(), [comment(c)])
    assert.equal((await h.rule()).error, null)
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

test('a pull request that cannot be read holds back neither the others nor what was collected, and is read again', async (t) => {
  for (const status of [422, 404]) {
    const { g, repo, h } = world(t)
    await h.enabled()
    const c = g.comment(repo, 5, kai, 'mine')
    g.now += 1000
    const review = g.review(repo, 6, kai, 'COMMENTED', '@mei what do you think?')
    const nit = g.inline(repo, 6, kai, '@mei and here?')
    g.pull(repo, 7, mei)
    g.now += 1000
    const other = g.review(repo, 7, kai, 'APPROVED', 'fine')
    g.fail = (path) => path.endsWith('/pulls/6/reviews') && { status, message: 'x' }
    await h.read()
    assert.deepEqual(h.keys(), [comment(c), 'github:1001:review:' + other.id], String(status))
    assert.deepEqual((await h.rule()).unreadable, [{ id: 1, name: 'harbor/ship', retry: true }])
    // Long after the listing has moved on.
    for (let i = 0; i < 20; i++) await h.read(minutes(30))
    g.fail = () => null
    for (let i = 0; i < 10; i++) await h.read(minutes(30))
    assert.deepEqual(h.keys().slice(2).sort(), ['github:1001:review:' + review.id, inline(nit)].sort())
    assert.deepEqual((await h.rule()).unreadable, [])
    g.calls.length = 0
    await h.read()
    assert.equal(g.calls.filter((path) => path.startsWith('/repos/')).length, 3)
    t.mock.restoreAll()
  }
})

test('a listing that keeps failing leaves the others at work', async (t) => {
  for (const listing of ['/pulls', '/issues/comments', '/pulls/comments']) {
    const { g, repo, h } = world(t)
    await h.enabled()
    const c = g.comment(repo, 5, kai, 'one'), nit = g.inline(repo, 5, kai, 'two')
    g.fail = (path) => path.endsWith('/ship' + listing) && { status: 403, message: 'Resource not accessible' }
    for (let i = 0; i < 4; i++) await h.read()
    const expected = { '/pulls': [comment(c), inline(nit)], '/issues/comments': [inline(nit)], '/pulls/comments': [comment(c), inline(nit)] }[listing]
    assert.deepEqual(h.keys(), expected, listing)
    assert.equal((await h.rule()).unreadable.length, 1)
    g.fail = () => null
    await h.read()
    assert.deepEqual(h.keys().sort(), [comment(c), inline(nit)].sort())
    t.mock.restoreAll()
  }
})

test('a comment whose pull request cannot be read yet waits by itself', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  g.pull(repo, 8, mei)
  g.pull(repo, 9, kai)
  const named = g.comment(repo, 9, kai, '@mei look')
  const mine = g.comment(repo, 8, kai, 'on mine'), theirs = g.comment(repo, 9, kai, 'on theirs'), c = g.comment(repo, 5, kai, 'one')
  g.fail = (path) => /\/ship\/pulls(\/[89])?$/.test(path) && { status: 422 }
  await h.read()
  // A mention counts whoever opened the pull request.
  assert.deepEqual(h.keys(), [comment(named), comment(c)])
  g.fail = (path) => path.endsWith('/ship/pulls') && { status: 422 }
  await h.read()
  assert.deepEqual(h.keys(), [comment(named), comment(c), comment(mine)])
  g.edit(theirs, '@mei on theirs')
  await h.read()
  assert.deepEqual(h.keys(), [comment(named), comment(c), comment(mine), comment(theirs)])
})

test('a review comment whose review is not listed yet waits for it instead of counting from its draft', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  const root = g.inline(repo, 5, kai, 'question')
  await h.read()
  const draft = g.draft(repo, 5, kai)
  const reply = g.inline(repo, 5, kai, 'one more thing', root.id, draft)
  g.now += minutes(1)
  g.inline(repo, 5, mei, 'done', root.id)
  await h.read()
  g.now += minutes(10)
  g.submit(repo, 5, draft)
  reply.updated_at = draft.submitted_at
  const pr = repo.pulls.get(5), listed = pr.reviews
  pr.reviews = listed.filter((r) => r !== draft)
  for (let i = 0; i < 4; i++) await h.read()
  assert.deepEqual(h.keys(), [inline(root)])
  pr.reviews = listed
  await h.read()
  await h.read()
  assert.deepEqual(h.keys(), [inline(root), inline(reply)])
  assert.equal(h.routed[1].at, Date.parse(draft.submitted_at))
  await h.read(minutes(10))
  g.calls.length = 0
  await h.read()
  assert.equal(g.calls.filter((path) => path.startsWith('/repos/')).length, 3)
})

test('立即同步 tries a given-up item every time, also while a round runs', async (t) => {
  const { g, repo, h } = world(t)
  const id = await h.enabled()
  h.refuse = () => 'intake_secret'
  const c = g.comment(repo, 5, kai, 'one')
  await h.read()
  h.refuse = () => true
  for (let i = 0; i < 3; i++) {
    let tries = 0
    h.beforeRoute = () => { tries++ }
    await h.sync(id)
    assert.equal(tries, 1)
  }
  h.refuse = () => false
  g.before = async (path) => {
    if (!path.endsWith('/user')) return
    g.before = async () => {}
    await h.commands.sync({ id })
  }
  await h.read()
  assert.deepEqual(h.keys(), [comment(c)])
})

test('what waited before a pause is delivered after it, to the destination chosen meanwhile; alerts stay', async (t) => {
  const { g, repo, h } = world(t)
  const id = await h.enabled({ workflowId: 'flow' })
  const lost = g.comment(repo, 5, kai, 'one')
  h.refuse = () => 'intake_invalid'
  await h.read()
  const waiting = g.comment(repo, 5, kai, 'two')
  h.refuse = () => true
  await h.read()
  const alert = [comment(lost)]
  const shown = async () => (await h.rule()).undelivered.map((x) => x.key)
  assert.deepEqual(await shown(), alert)
  await h.configure(id, { enabled: false })
  assert.deepEqual(await shown(), alert)
  h.refuse = () => false
  g.now += minutes(1)
  g.comment(repo, 5, kai, 'while paused')
  g.now += minutes(1)
  await h.configure(id, { enabled: true, projectId: 'two', workflowId: null })
  await h.read()
  assert.deepEqual(h.routed.map((e) => [e.key, e.projectId]), [[comment(waiting), 'two']])
  assert.deepEqual(await shown(), alert)
  await h.sync(id)
  assert.deepEqual(h.keys(), [comment(waiting), comment(lost)])
})

test('reading again what could not be read costs less the longer it lasts', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  g.review(repo, 5, kai, 'APPROVED', 'x')
  g.fail = (path) => path.endsWith('/reviews') && { status: 422 }
  await h.read()
  await h.read(minutes(60 * 24 * 10))
  g.calls.length = 0
  for (let i = 0; i < 100; i++) await h.read()
  assert.ok(g.calls.filter((path) => path.includes('/reviews')).length <= 1)
})

test('a brief failure keeps the order within its pull request', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  const review = g.review(repo, 5, kai, 'CHANGES_REQUESTED', 'first')
  g.now += 1000
  const c = g.comment(repo, 5, kai, 'second')
  g.fail = (path) => path.endsWith('/reviews') && { status: 422 }
  await h.read()
  g.fail = () => null
  await h.read()
  assert.deepEqual(h.keys(), ['github:1001:review:' + review.id, comment(c)])
})

test('a pull request that stays unreadable is shown in every round until it is read', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  g.review(repo, 6, kai, 'COMMENTED', '@mei hi')
  g.fail = (path) => path.endsWith('/pulls/6/reviews') && { status: 422 }
  const failing = async () => (await h.rule()).unreadable.length
  for (let i = 0; i < 100; i++) {
    await h.read()
    assert.equal(await failing(), 1, 'round ' + i)
  }
  g.fail = () => null
  for (let i = 0; i < 12; i++) await h.read()
  assert.equal(await failing(), 0)
  assert.equal(h.keys().length, 1)
  // Waiting for a review that is not listed is no failure.
  g.inline(repo, 5, kai, 'here')
  repo.pulls.get(5).reviews.pop()
  for (let i = 0; i < 3; i++) await h.read()
  assert.equal(await failing(), 0)
})

test('many unreadable pull requests do not keep the rest of their repository waiting', async (t) => {
  // Changed within one overlap window, or spread over time.
  for (const step of [100, 1000]) {
    const { g, repo, h } = world(t)
    await h.enabled()
    for (let i = 100; i < 450; i++) (g.now += step), g.pull(repo, i, mei)
    g.fail = (path) => /\/pulls\/\d{3}\/reviews$/.test(path) && { status: 422 }
    for (let i = 0; i < 3; i++) await h.read()
    const c = g.comment(repo, 5, kai, 'urgent')
    g.calls.length = 0
    await h.read()
    assert.deepEqual(h.keys(), [comment(c)])
    // Each gets its turn.
    const tried = new Set()
    for (let i = 0; i < 12; i++) {
      g.calls.length = 0
      await h.read()
      const now = g.calls.filter((path) => /\/\d{3}\/reviews/.test(path))
      assert.ok(now.length <= 50, String(now.length))
      for (const path of now) tried.add(path)
    }
    assert.equal(tried.size, 350)
    t.mock.restoreAll()
  }
})

test('立即同步 reads what could not be read at once, however long it has failed, also while a round runs', async (t) => {
  for (const during of [false, true]) {
    const { g, repo, h } = world(t)
    const id = await h.enabled()
    const review = g.review(repo, 5, kai, 'APPROVED', 'x')
    g.fail = (path) => path.endsWith('/reviews') && { status: 422 }
    await h.read()
    await h.read(minutes(60 * 24 * 10))
    await h.read()
    g.fail = () => null
    if (during) {
      g.before = async (path) => {
        if (!path.endsWith('/pulls/comments')) return
        g.before = async () => {}
        await h.commands.sync({ id })
      }
      await h.read()
    } else await h.sync(id)
    assert.deepEqual(h.keys(), ['github:1001:review:' + review.id])
    assert.deepEqual((await h.rule()).unreadable, [])
    t.mock.restoreAll()
  }
})

test('立即同步 keeps to the limit of pull requests read again', async (t) => {
  const { g, repo, h } = world(t)
  const id = await h.enabled()
  for (let i = 100; i < 200; i++) (g.now += 1000), g.pull(repo, i, mei)
  g.fail = (path) => path.endsWith('/reviews') && { status: 422 }
  await h.read()
  g.calls.length = 0
  await h.sync(id)
  assert.equal(g.calls.filter((path) => path.includes('/reviews')).length, 50)
})

test('a pull request that is gone while its repository can be read is given up; one that is there is not', async (t) => {
  const { g, repo, h } = world(t)
  await h.enabled()
  g.review(repo, 6, kai, 'COMMENTED', '@mei hi')
  g.fail = (path) => path.endsWith('/pulls/6/reviews') && { status: 404 }
  const failing = async () => (await h.rule()).unreadable.length
  for (let i = 0; i < 6; i++) await h.read()
  assert.equal(await failing(), 1)
  // The repository itself cannot be read: nothing is known about the pull request.
  g.fail = (path) => /\/pulls(\/6.*)?$/.test(path) && { status: 404 }
  for (let i = 0; i < 6; i++) await h.read()
  g.fail = (path) => path.endsWith('/pulls/6/reviews') && { status: 404 }
  await h.read()
  assert.equal(await failing(), 1)
  repo.pulls.delete(6)
  for (let i = 0; i < 6; i++) await h.read()
  assert.equal(await failing(), 0)
  g.calls.length = 0
  await h.read(minutes(600))
  assert.ok(!g.calls.some((path) => path.includes('/pulls/6')))
})

async function skipFixture(t) {
  const { g, repo, h } = world(t)
  const other = g.repo(2, 'harbor/boat')
  g.pull(other, 5, mei)
  g.pull(repo, 7, mei)
  const id = await h.enabled()
  g.comment(repo, 5, kai, 'first')
  await h.read()
  const { projectId, routedTo: taskId, target, key } = h.routed[0]
  const source = { projectId, taskId, target, key }
  const request = input => h.commands.skipRules(input)
  const [choices] = await request({ op: 'options', sources: [source] })
  return { g, repo, other, h, id, source, request, choices }
}

test('GitHub skip rules verify the exact inbound comment and task before accepting a sender', async t => {
  const { h, source, request, choices } = await skipFixture(t)
  assert.deepEqual(choices.map(c => c.kind), ['sender', 'pull', 'pullSender', 'repository', 'repositorySender'])
  assert.match(choices[0].label, /@kai-lin/)
  assert.equal(choices[2].label, 'PR harbor/ship#5 中的 @kai-lin')
  assert.equal(choices[4].label, '儲存庫 harbor/ship 中的 @kai-lin')
  assert.equal(choices[4].labelEn, '@kai-lin in repository harbor/ship')
  const [core] = await request({ op: 'options', sources: [{ ...source, key: undefined }] })
  assert.deepEqual(core.map(c => c.kind), ['pull', 'repository'])
  const sources = [{ projectId: 'two' }, { taskId: 'different' }, { target: url + '7' }, { key: 'github:1001:comment:0' }]
    .map(patch => ({ ...source, ...patch }))
  assert.deepEqual(await request({ op: 'options', sources }), [[], [], [], []])
  await assert.rejects(request({ op: 'add', source, ...choices[0], subject: 'other' }))
  h.view = false
  await assert.rejects(request({ op: 'add', source, ...choices[0] }))
})

for (const [kind, expected] of [['sender', [1]], ['pull', [2, 3]], ['pullSender', [1, 2, 3]], ['repository', [3]], ['repositorySender', [1, 3]]]) {
  test('GitHub auto-skip by ' + kind + ' survives restart, preserves the owner’s answers and is reversible', async t => {
    const { g, repo, other, h, source, request, choices } = await skipFixture(t)
    const input = { op: 'add', source, ...choices.find(c => c.kind === kind) }
    const { id, created } = await request(input)
    assert.equal(created, true)
    assert.deepEqual(await request(input), { id, created: false })
    h.restart()
    await h.settle()
    const [rule] = await request({ op: 'list' })
    assert.equal(rule.id, id)
    assert.equal(rule.service, 'GitHub')
    const renamed = { ...kai, login: 'new-name' }
    const events = [
      g.comment(repo, 5, renamed, 'same ID'),
      g.comment(repo, 5, { ...kai, id: 1099 }, 'same name, different ID'),
      g.comment(repo, 7, renamed, 'another PR'),
      g.comment(other, 5, renamed, 'same PR number elsewhere')
    ]
    await h.read()
    assert.deepEqual(h.keys().slice(1).sort(), expected.map(i => comment(events[i])).sort())
    const mine = g.comment(repo, 5, mei, 'done')
    await h.read()
    assert.ok(h.invalid.some(e => e.key === comment(mine)))
    await request({ op: 'remove', id })
    assert.deepEqual(await request({ op: 'list' }), [])
    const fresh = g.comment(repo, 5, renamed, 'new reply')
    await h.read()
    assert.equal(h.keys().at(-1), comment(fresh))
  })
}

test('a GitHub review thread keeps its sender separate and skip rules stay in the original project', async t => {
  const { g, repo, h, id, request, source, choices } = await skipFixture(t)
  const author = { id: 1099, login: 'luna' }
  g.inline(repo, 5, author, 'please check this line')
  await h.read()
  const { projectId, routedTo: taskId, target, key } = h.routed.at(-1)
  const [discussion, general] = await request({ op: 'options', sources: [{ projectId, taskId, target, key }, source] })
  assert.equal(discussion[0].subject, String(author.id))
  assert.deepEqual(general, choices)
  await request({ op: 'add', source, ...choices[0] })
  await h.configure(id, { projectId: 'two', workflowId: null })
  const fresh = g.comment(repo, 5, kai, 'another destination')
  await h.read()
  assert.equal(h.keys().at(-1), comment(fresh))
  assert.equal(h.routed.at(-1).projectId, 'two')
})
