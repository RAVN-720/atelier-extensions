'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { moment, install, createGitHub, people, start, owner, repository } = require('./fixture.cjs')
const { mei, kai, bot } = people

const minutes = (n) => n * 60_000
const comment = (c) => 'github:1001:comment:' + c.id
const harbor = owner(501), studio = owner(502)
const only = (...names) => ({ own: names.includes('own'), mention: names.includes('mention'), joined: names.includes('joined'), review: names.includes('review') })
/** Two repositories of harbor and one of studio, each with a pull request by the owner. */
function world(t, options) {
  const g = createGitHub()
  const [ship, crane, site] = [g.repo(1, 'harbor/ship'), g.repo(2, 'harbor/crane'), g.repo(3, 'studio/site')]
  for (const repo of [ship, crane, site]) g.pull(repo, 1, mei), g.pull(repo, 2, kai)
  return { g, ship, crane, site, h: install(t, { github: g, ...options }) }
}
const sent = (h) => h.routed.map((e) => [e.key, e.projectId])
const read = (g, name) => g.calls.some((path) => path.startsWith('/repos/' + name + '/'))
const ruleOf = async (h, id) => (await h.list())[0].rules.find((r) => r.id === id)

test('one account follows a rule per owner and per repository, each with its own project, workflow and triggers', async (t) => {
  const { g, ship, crane, site, h } = world(t)
  const id = await h.connect()
  await h.add(id, harbor, { projectId: 'two', triggers: only('mention') })
  await h.add(id, repository(1), { workflowId: 'flow', triggers: only('own'), bots: true })
  g.now += minutes(1)
  const mention = g.comment(crane, 1, kai, '@mei hi')
  g.comment(crane, 1, kai, 'no mention')
  g.comment(crane, 1, bot, '@mei automatic')
  const own = g.comment(ship, 1, kai, 'hi'), automatic = g.comment(ship, 1, bot, 'built')
  g.comment(ship, 2, kai, '@mei mentions are off here')
  g.comment(site, 1, kai, '@mei no rule')
  await h.read()
  assert.deepEqual(h.routed.map((e) => [e.key, e.projectId, e.workflowId]).sort(), [
    [comment(mention), 'two', undefined], [comment(own), 'one', 'flow'], [comment(automatic), 'one', 'flow'],
  ].sort())
  assert.ok(!read(g, 'studio/site'))
  const [{ rules }] = await h.list()
  assert.deepEqual(rules.map((r) => [r.scope, r.replaces, r.delivered]), [[{ ...harbor, name: 'harbor' }, null, 1], [{ ...repository(1), name: 'harbor/ship' }, 'harbor', 2]])
})

test('rules for several scopes are added together, each its own, or none when one cannot be', async (t) => {
  const h = install(t)
  const ship = h.github.repo(1, 'harbor/ship'), site = h.github.repo(3, 'studio/site')
  for (const [repo, number] of [[ship, 6], [site, 7]]) h.github.pull(repo, number, people.mei)
  const id = await h.connect()
  const rules = async () => (await h.list())[0].rules
  for (const scopes of [undefined, [], [repository(1), repository(99)], [repository(1), null]]) {
    await assert.rejects(h.commands.configure({ id, scopes, projectId: 'one', enabled: true, triggers: only('own'), bots: false }), /請選擇同步對象/)
    assert.deepEqual(await rules(), [])
  }
  // The same one twice is one rule.
  await h.add(id, [repository(1), owner(502), repository(1)])
  assert.deepEqual((await rules()).map((r) => [r.scope.name, r.projectId, r.enabled]), [['harbor/ship', 'one', true], ['studio', 'one', true]])
  await assert.rejects(h.add(id, [owner(501), repository(1)]), /已經有規則/)
  assert.equal((await rules()).length, 2)
  h.github.now += 60_000
  const first = h.github.comment(ship, 6, people.kai, 'one'), second = h.github.comment(site, 7, people.kai, 'two')
  await h.read()
  assert.deepEqual(h.keys().sort(), [first, second].map((c) => 'github:1001:comment:' + c.id).sort())
  // Changing one leaves the other.
  await h.configure(id, { enabled: false }, (await rules())[0].id)
  assert.deepEqual((await rules()).map((r) => r.enabled), [false, true])
})

test('a paused rule of a repository keeps it out of its owner’s rule', async (t) => {
  const { g, ship, crane, h } = world(t)
  const id = await h.connect()
  await h.add(id, harbor)
  const paused = await h.add(id, repository(1), { enabled: false })
  g.now += minutes(1)
  g.calls.length = 0
  g.comment(ship, 1, kai, 'kept out')
  const c = g.comment(crane, 1, kai, 'one')
  await h.read()
  assert.deepEqual(h.keys(), [comment(c)])
  assert.ok(!read(g, 'harbor/ship'))
  // Back under its owner's rule it starts at that moment.
  await h.remove(id, paused)
  g.now += minutes(1)
  const later = g.comment(ship, 1, kai, 'counts again')
  await h.read()
  assert.deepEqual(h.keys(), [comment(c), comment(later)])
})

test('a comment not read yet reaches the rule its repository moved to, once: under a new rule and back again', async (t) => {
  const { g, ship, h } = world(t)
  const id = await h.connect()
  await h.add(id, harbor)
  g.now += minutes(3)
  const first = g.comment(ship, 1, kai, 'before the repository had its own rule')
  g.now += minutes(1)
  const rule = await h.add(id, repository(1), { projectId: 'two' })
  assert.deepEqual(sent(h), [[comment(first), 'two']])
  g.now += minutes(3)
  const second = g.comment(ship, 1, kai, 'before its rule was removed')
  g.now += minutes(1)
  await h.remove(id, rule)
  await h.read()
  await h.read()
  assert.deepEqual(sent(h), [[comment(first), 'two'], [comment(second), 'one']])
})

test('a switch only the new rule has on counts from the move, and one that was off meanwhile brings nothing back', async (t) => {
  const { g, ship, h } = world(t)
  const id = await h.connect()
  await h.add(id, harbor, { triggers: only('own') })
  g.now += minutes(1)
  g.comment(ship, 2, kai, '@mei mentions were off')
  const own = g.comment(ship, 1, kai, 'own was on')
  g.now += minutes(1)
  const rule = await h.add(id, repository(1), { triggers: only('own', 'mention') })
  assert.deepEqual(h.keys(), [comment(own)])
  await h.configure(id, { triggers: only('review') }, rule)
  g.now += minutes(1)
  g.comment(ship, 1, kai, 'own is off for this repository')
  await h.read()
  g.now += minutes(1)
  await h.remove(id, rule)
  await h.read()
  assert.deepEqual(h.keys(), [comment(own)])
  g.now += minutes(1)
  const later = g.comment(ship, 1, kai, 'own again')
  await h.read()
  assert.deepEqual(h.keys(), [comment(own), comment(later)])
})

test('what waits for its next try moves with the repository, and goes where the new rule says', async (t) => {
  const { g, ship, h } = world(t)
  const id = await h.connect()
  await h.add(id, harbor)
  g.now += minutes(1)
  const c = g.comment(ship, 1, kai, 'one')
  h.refuse = () => true
  await h.read()
  h.refuse = () => false
  await h.add(id, repository(1), { projectId: 'two' })
  await h.read()
  await h.read()
  assert.deepEqual(sent(h), [[comment(c), 'two']])
})

test('an event Atelier recorded under the earlier rule is finished there, not opened a second time', async (t) => {
  const { g, ship, h } = world(t)
  const id = await h.connect()
  await h.add(id, harbor)
  g.now += minutes(1)
  const c = g.comment(ship, 1, kai, 'one')
  h.loseCapture = true
  await h.read()
  // Project one is still in use by the owner's rule.
  await h.add(id, repository(1), { projectId: 'two' })
  await h.read(minutes(60))
  assert.deepEqual(sent(h), [[comment(c), 'one']])
  assert.deepEqual((await h.list())[0].rules.map((r) => r.undelivered), [[], []])
  assert.equal(h.tasks.length, 1)
  const next = g.comment(ship, 1, kai, 'two')
  await h.read()
  assert.deepEqual(sent(h).at(-1), [comment(next), 'two'])
})

test('an event recorded under a project nobody else uses is finished there before access to it ends', async (t) => {
  for (const act of ['change', 'remove', 'pause']) {
    const { g, ship, h } = world(t)
    const id = await h.connect()
    if (act === 'remove') await h.add(id, harbor, { projectId: 'two' })
    const rule = await h.add(id, act === 'remove' ? repository(1) : harbor)
    g.now += minutes(1)
    const c = g.comment(ship, 1, kai, 'one')
    h.loseCapture = true
    await h.read()
    assert.equal(h.routed.length, 1)
    if (act === 'pause') {
      await h.configure(id, { enabled: false }, rule)
      assert.deepEqual([...h.access], [])
      h.restart()
    }
    if (act === 'remove') await h.remove(id, rule)
    else await h.configure(id, { projectId: 'two', enabled: true }, rule)
    assert.deepEqual([...h.access].sort(), ['one', 'two'], act)
    await h.read(minutes(20))
    assert.deepEqual([sent(h), h.tasks.length], [[[comment(c), 'one']], 1], act)
    assert.equal(h.db.prepare('SELECT count(*) n FROM queue').get().n, 0)
    // Finished: the next look at the page gives the project back.
    await h.list()
    assert.deepEqual([...h.access], ['two'], act)
    const next = g.comment(ship, 1, kai, 'two')
    await h.read()
    assert.deepEqual(sent(h).at(-1), [comment(next), 'two'], act)
    t.mock.restoreAll()
  }
})

test('the person’s answer outdates the draft although the workflow is gone or its rule is removed, paused or disconnected', async (t) => {
  for (const act of ['none', 'remove', 'pause', 'disconnect', 'forgotten']) {
    const { g, ship, h } = world(t)
    const id = await h.connect()
    const rule = await h.add(id, harbor)
    // Another rule keeps the project, and with it the draft, open.
    await h.connect('vault-kai').then((other) => h.add(other, studio))
    g.now += minutes(1)
    const c = g.comment(ship, 1, kai, 'question')
    await h.read()
    assert.equal(h.answerable(comment(c)), true)
    h.failInvalid = 1
    if (act === 'none') {
      h.failInvalid = 0
      await h.configure(id, { workflowId: 'flow' }, rule)
      h.projects[0].workflows = []
      g.comment(ship, 2, kai, '@mei a new task')
      g.now += 2000
    }
    g.comment(ship, 1, mei, 'my answer')
    await h.read()
    if (act !== 'none') assert.equal(h.answerable(comment(c)), true)
    if (act === 'remove') await h.remove(id, rule)
    if (act === 'pause') await h.configure(id, { enabled: false }, rule)
    if (act === 'disconnect') await h.commands.disconnect({ id })
    if (act === 'forgotten') {
      h.failInvalid = Infinity
      for (let i = 0; i < 10; i++) await h.read(minutes(800))
      ship.hidden = true
      await h.read(minutes(31))
      h.failInvalid = 0
      await h.read(minutes(60 * 24 * 8))
      await h.settle()
    }
    assert.equal(h.answerable(comment(c)), false, act)
    t.mock.restoreAll()
  }
})

test('an answer given while the earlier project has no access outdates its draft once access returns', async (t) => {
  const { g, ship, h } = world(t)
  const id = await h.connect()
  const rule = await h.add(id, harbor)
  g.now += minutes(1)
  const c = g.comment(ship, 1, kai, 'question')
  await h.read()
  await h.configure(id, { projectId: 'two' }, rule)
  g.comment(ship, 1, mei, 'my answer')
  await h.read()
  await h.configure(id, { projectId: 'one' }, rule)
  assert.equal(h.answerable(comment(c)), false)
})

test('the person’s answer also outdates the draft of a task from an earlier rule', async (t) => {
  const { g, ship, h } = world(t)
  const id = await h.connect()
  await h.add(id, harbor)
  g.now += minutes(1)
  const c = g.comment(ship, 1, kai, 'question')
  await h.read()
  await h.add(id, repository(1), { projectId: 'two' })
  const answer = g.comment(ship, 1, mei, 'answer')
  await h.read()
  assert.deepEqual(h.invalid.map((e) => [e.key, e.projectId]), [[comment(answer), 'two'], [comment(answer), 'one']])
  assert.equal(h.answerable(comment(c)), false)
})

test('a project or workflow that is gone stops only its own rule, which says so and goes on without a loss', async (t) => {
  for (const gone of ['workflow', 'project']) {
    const { g, ship, site, h } = world(t)
    const id = await h.connect()
    const broken = await h.add(id, harbor, { projectId: 'one', workflowId: 'flow' }), fine = await h.add(id, studio, { projectId: 'two' })
    const { projects } = h
    h.projects = gone === 'workflow' ? [{ ...projects[0], workflows: [] }, projects[1]] : [projects[1]]
    g.now += minutes(1)
    const lost = g.comment(ship, 1, kai, 'waits'), c = g.comment(site, 1, kai, 'goes on')
    await h.read()
    g.calls.length = 0
    await h.read()
    assert.ok(!read(g, 'harbor/ship') && !read(g, 'harbor/crane') && read(g, 'studio/site'), gone)
    assert.deepEqual(sent(h), [[comment(c), 'two']])
    const [data] = await h.list()
    assert.equal(data.error, null)
    assert.match((await ruleOf(h, broken)).error, gone === 'workflow' ? /工作流程/ : /專案/)
    assert.equal((await ruleOf(h, fine)).error, null)
    assert.equal((await ruleOf(h, fine)).synced, g.now)
    // Such a rule can be paused as it is.
    await h.configure(id, { enabled: false }, fine)
    if (gone === 'project') {
      const kept = await ruleOf(h, broken)
      await h.commands.configure({ id, rule: broken, projectId: kept.projectId, workflowId: kept.workflowId, enabled: false, triggers: kept.triggers, bots: kept.bots })
      assert.equal((await ruleOf(h, broken)).enabled, false)
    } else {
      h.projects = projects
      await h.read()
      assert.deepEqual(sent(h).at(-1), [comment(lost), 'one'])
      assert.equal((await ruleOf(h, broken)).error, null)
    }
    t.mock.restoreAll()
  }
})

test('quota and a refused credential concern the account, not a rule', async (t) => {
  const { g, h } = world(t)
  const id = await h.connect()
  await h.add(id, harbor)
  await h.add(id, studio)
  g.fail = () => ({ status: 403, message: 'rate limit', headers: { 'retry-after': '900' } })
  await h.read()
  let [data] = await h.list()
  assert.deepEqual([data.retryAt, data.rules.map((r) => r.error)], [g.now + 900_000, [null, null]])
  g.fail = () => null
  g.tokens.delete('pat-mei')
  await h.read(1_000_000)
  ;[data] = await h.list()
  assert.deepEqual([data.reauth, data.rules.map((r) => r.error)], [true, [null, null]])
  assert.match(data.error, /不接受這個憑證/)
})

test('changing one rule leaves the round to the others; only its own repositories are read again', async (t) => {
  for (const act of ['add', 'change', 'pause', 'remove']) {
    const { g, ship, site, h } = world(t)
    const id = await h.connect()
    await h.add(id, harbor)
    const rule = await h.add(id, studio, { projectId: 'two' })
    g.now += minutes(1)
    const c = g.comment(ship, 1, kai, 'one'), other = g.comment(site, 1, kai, 'two')
    g.calls.length = 0
    let done
    g.before = async (path) => {
      if (done || !path.startsWith('/repos/harbor/ship/')) return
      done = act === 'add' ? h.commands.configure({ id, scopes: [repository(2)], projectId: 'two', enabled: true, triggers: only('own'), bots: false })
        : act === 'change' ? h.configure(id, { bots: true }, rule)
        : act === 'pause' ? h.configure(id, { enabled: false }, rule) : h.commands.removeRule({ id, rule })
      await null
    }
    await h.read()
    await done
    await h.settle()
    assert.ok(h.keys().includes(comment(c)), act)
    if (['add', 'change'].includes(act)) assert.ok(h.keys().includes(comment(other)), act)
    assert.equal(h.routed.length, new Set(h.keys()).size, act)
    assert.equal(g.calls.filter((path) => path.startsWith('/repos/harbor/ship/issues/comments')).length, 1, act)
    t.mock.restoreAll()
  }
})

test('a rule paused, changed or replaced while it hands over sends nothing more as it was', async (t) => {
  for (const act of ['pause', 'change', 'replace']) {
    const { g, ship, h } = world(t)
    const id = await h.connect()
    // Project one stays authorized, so only the rule itself can stop the round.
    await h.add(id, studio)
    const rule = await h.add(id, harbor)
    const said = [1, 2, 3].map((n) => ((g.now += 1000), g.comment(ship, 1, kai, 'n' + n)))
    let done
    h.beforeRoute = () => {
      done ??= act === 'pause' ? h.configure(id, { enabled: false }, rule) : act === 'change' ? h.configure(id, { projectId: 'two' }, rule) : h.add(id, repository(1), { projectId: 'two' })
      return moment()
    }
    await h.read()
    await done
    await h.settle()
    assert.deepEqual(sent(h), act === 'pause' ? [[comment(said[0]), 'one']] : said.map((c, i) => [comment(c), i ? 'two' : 'one']), act)
    t.mock.restoreAll()
  }
})

test('立即同步 of one rule reads its repositories only, also when another rule is being read', async (t) => {
  const { g, ship, site, h } = world(t)
  const id = await h.connect()
  await h.add(id, harbor)
  const rule = await h.add(id, studio)
  g.now += minutes(1)
  g.calls.length = 0
  await h.commands.sync({ id, rule })
  await h.settle()
  assert.deepEqual([read(g, 'studio/site'), read(g, 'harbor/ship')], [true, false])
  const c = g.comment(site, 1, kai, 'one'), d = g.comment(ship, 1, kai, 'two')
  g.before = async (path) => {
    if (!path.startsWith('/repos/studio/')) return
    g.before = async () => {}
    await h.commands.sync({ id })
  }
  await h.commands.sync({ id, rule })
  await h.settle()
  assert.deepEqual(h.keys().sort(), [comment(c), comment(d)].sort())
})

test('what could not become a task is shown with its rule, and on the account once no rule is left', async (t) => {
  const { g, ship, h } = world(t)
  const id = await h.connect()
  const wide = await h.add(id, harbor)
  h.refuse = (input) => (input.key === comment(lost) ? 'intake_invalid' : true)
  g.now += minutes(1)
  const lost = g.comment(ship, 1, kai, 'one'), waiting = g.comment(ship, 2, kai, '@mei two')
  await h.read()
  const where = async () => {
    const [data] = await h.list()
    return [data.undelivered, ...data.rules.map((r) => r.undelivered)].map((list) => list.map((x) => x.key))
  }
  assert.deepEqual(await where(), [[], [comment(lost)]])
  const own = await h.add(id, repository(1), { enabled: false })
  assert.deepEqual(await where(), [[], [], [comment(lost)]])
  await h.remove(id, own)
  assert.deepEqual(await where(), [[], [comment(lost)]])
  await h.remove(id, wide)
  // What still waited for its next try is shown as well.
  assert.deepEqual(await where(), [[comment(lost), comment(waiting)]])
  await h.commands.dismiss({ id, key: comment(lost) })
  h.refuse = () => false
  await h.add(id, repository(1))
  assert.deepEqual(await where(), [[], [comment(waiting)]])
  await h.sync(id)
  assert.deepEqual([await where(), h.keys()], [[[], []], [comment(waiting)]])
})

test('replies on a pull request the person reviews or took part in come with their own switch, from then on', async (t) => {
  const { g, ship, h } = world(t)
  for (const number of [3, 4, 5, 6]) g.pull(ship, number, kai)
  // From before the rule: a request, a comment and a review. Nothing on 5 and 6.
  g.ask(ship, 2, mei, kai)
  g.comment(ship, 3, mei, 'earlier')
  g.review(ship, 4, mei, 'APPROVED')
  const id = await h.connect()
  await h.add(id, harbor, { triggers: only('joined') })
  g.now += minutes(1)
  const wanted = [2, 3, 4].map((number) => g.comment(ship, number, kai, 'changed as you asked'))
  const inline = g.inline(ship, 3, kai, 'here too'), review = g.review(ship, 4, kai, 'COMMENTED', 'and a review')
  g.comment(ship, 5, kai, 'not for them')
  g.comment(ship, 1, kai, 'their own pull request has its own switch')
  g.comment(ship, 2, bot, 'automatic')
  await h.read()
  const expected = [...wanted.map(comment), 'github:1001:review_comment:' + inline.id, 'github:1001:review:' + review.id]
  assert.deepEqual(h.keys().sort(), expected.sort())
  assert.match(h.routed[0].content, /reviews or took part in/)
  // Only what comes after the person joins counts, and their own words open nothing.
  g.comment(ship, 5, mei, 'let me help')
  g.now += minutes(1)
  const later = g.comment(ship, 5, kai, 'thanks')
  g.comment(ship, 6, kai, 'still not')
  await h.read()
  assert.deepEqual(h.keys().slice(expected.length), [comment(later)])
})

test('whether the person takes part is settled later when GitHub cannot say it, without a loss or a stray task', async (t) => {
  const { g, ship, h } = world(t)
  g.pull(ship, 3, kai)
  g.comment(ship, 3, mei, 'earlier')
  const id = await h.connect()
  await h.add(id, harbor, { triggers: only('own', 'joined') })
  g.now += minutes(1)
  g.fail = (path) => /\/issues\/\d+\/comments$/.test(path) && { status: 422 }
  const kept = g.comment(ship, 3, kai, 'for them')
  g.comment(ship, 2, kai, 'not for them')
  await h.read()
  assert.deepEqual(h.keys(), [])
  g.fail = () => null
  for (let i = 0; i < 4; i++) await h.read()
  assert.deepEqual(h.keys(), [comment(kept)])
  assert.deepEqual((await h.rule()).undelivered, [])
})

test('a rule from before the switch has it off until the person turns it on', async (t) => {
  const { g, ship, h } = world(t)
  g.ask(ship, 2, mei, kai)
  const id = await h.connect()
  const added = await h.add(id, harbor, { triggers: only('mention') })
  const stored = JSON.parse(h.db.prepare('SELECT data FROM connections').get().data)
  delete stored.rules[0].triggers.joined
  h.db.prepare('UPDATE connections SET data=?').run(JSON.stringify(stored))
  h.restart()
  assert.equal((await h.rule()).triggers.joined, false)
  g.now += minutes(1)
  g.comment(ship, 2, kai, 'before')
  await h.read()
  await h.configure(id, { triggers: only('mention', 'joined') }, added)
  g.now += minutes(1)
  const after = g.comment(ship, 2, kai, 'after')
  await h.read()
  assert.deepEqual(h.keys(), [comment(after)])
})

test('a repository with pull requests turned off is no problem, and goes on where it was once they are back', async (t) => {
  const { g, ship, crane, h } = world(t)
  const id = await h.connect()
  await h.add(id, harbor)
  await h.read()
  ship.pullsOff = true
  await h.read()
  assert.deepEqual((await h.rule()).unreadable, [])
  const meanwhile = g.comment(crane, 1, kai, 'the others go on')
  await h.read()
  assert.deepEqual(h.keys(), [comment(meanwhile)])
  ship.pullsOff = false
  const back = g.comment(ship, 1, kai, 'and this one')
  await h.read()
  assert.deepEqual(h.keys(), [comment(meanwhile), comment(back)])
  // Any other 404 of the listing is still a problem.
  g.fail = (path) => path === '/repos/harbor/ship/pulls' && { status: 404 }
  await h.read()
  assert.deepEqual((await h.rule()).unreadable.map((r) => r.name), ['harbor/ship'])
})

test('repositories that cannot be read are named on their rule', async (t) => {
  const { g, ship, site, h } = world(t)
  const id = await h.connect()
  await h.add(id, harbor)
  const single = await h.add(id, repository(3))
  g.fail = (path) => path.startsWith('/repos/harbor/ship/') && { status: 422 }
  site.hidden = true
  await h.read()
  const lost = [{ id: 3, name: 'studio/site', retry: false }]
  assert.deepEqual((await h.list())[0].rules.map((r) => r.unreadable), [[{ id: 1, name: 'harbor/ship', retry: true }], lost])
  // Also after its place was given up.
  g.fail = () => null
  await h.read(minutes(60 * 24 * 8))
  await h.read(minutes(60))
  assert.deepEqual((await ruleOf(h, single)).unreadable, lost)
  assert.ok(ship)
})

test('project access goes with the last rule that uses it, and the readers follow the rule of the repository', async (t) => {
  const { g, h } = world(t)
  const id = await h.connect()
  const wide = await h.add(id, harbor), single = await h.add(id, repository(1), { projectId: 'two' }), third = await h.add(id, studio)
  assert.deepEqual([...h.access].sort(), ['one', 'two'])
  await h.configure(id, { enabled: false }, single)
  assert.deepEqual([...h.access], ['one'])
  await h.remove(id, wide)
  assert.deepEqual([...h.access], ['one'])
  g.graphql = ({ query }) => ({ data: Object.fromEntries([...query.matchAll(/(p\d+):repository/g)].map(([, key]) => [key, { databaseId: 1, pullRequest: { state: 'MERGED' } }])) })
  const target = { url: 'https://github.com/harbor/ship/pull/1', owner: 'harbor', repo: 'ship', number: 1 }
  const connected = async (projectId) => {
    let asked = 0
    await h.registered['status:github']({ projectId, targets: [target], readGraphql: async () => (asked++, '{}'), onRateLimit() {} })
    return !asked
  }
  // Paused, the rule still says whose repository it is; its owner's rule does not count for it.
  await h.add(id, harbor)
  assert.deepEqual([await connected('two'), await connected('one')], [true, false])
  await h.remove(id, single)
  assert.deepEqual([await connected('two'), await connected('one')], [false, true])
  await h.remove(id, third)
  await h.commands.disconnect({ id })
  assert.deepEqual([...h.access], [])
})

test('a repository transferred to another owner goes on under that owner’s rule', async (t) => {
  const { g, ship, h } = world(t)
  const id = await h.connect()
  await h.add(id, harbor)
  await h.add(id, studio, { projectId: 'two' })
  await h.read()
  const c = g.comment(ship, 1, kai, 'just before')
  Object.assign(ship, { formerly: 'harbor/ship', name: 'studio/ship' })
  await h.read()
  await h.read()
  assert.deepEqual(sent(h), [[comment(c), 'two']])
})

test('the list stays quick with many rules and repositories', async (t) => {
  const g = createGitHub()
  for (let i = 1; i <= 1500; i++) g.repo(i, 'harbor/r' + i)
  const h = install(t, { github: g })
  const id = await h.connect()
  const c = JSON.parse(h.db.prepare('SELECT data FROM connections').get().data)
  c.rules = Array.from({ length: 1000 }, (_, i) => ({ id: 'r' + i, scope: { ...repository(i + 1), name: 'harbor/r' + (i + 1) }, projectId: 'one', workflowId: null, enabled: false, triggers: only('own'), bots: false, revision: 1 }))
  h.db.prepare('UPDATE connections SET data=?').run(JSON.stringify(c))
  // Counted, not timed: how often a rule's scope is looked at.
  let looks = 0
  const parse = JSON.parse
  t.mock.method(JSON, 'parse', (text) => {
    const value = parse(text)
    for (const rule of value?.rules ?? []) {
      const { scope } = rule
      Object.defineProperty(rule, 'scope', { enumerable: true, get: () => (looks++, scope) })
    }
    return value
  })
  const [{ rules }] = await h.list()
  assert.deepEqual([rules.length, rules[999].unreadable], [1000, []])
  assert.ok(looks <= 20_000, String(looks))
  assert.ok(id)
})

/** A store as 2.0.0 left it: one setting per connection, no owner ids. */
function stored(settings, { at = start, repositories = [[1, 'harbor/ship'], [2, 'harbor/crane'], [3, 'studio/site']], sql = '' } = {}) {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE connections(id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE repositories(connection TEXT NOT NULL, id INTEGER NOT NULL, name TEXT NOT NULL, private INTEGER NOT NULL, missing INTEGER,
      since INTEGER, marks TEXT NOT NULL DEFAULT '{}', read_at INTEGER NOT NULL DEFAULT 0, error TEXT, PRIMARY KEY(connection, id));
    CREATE TABLE queue(connection TEXT NOT NULL, key TEXT NOT NULL, repository INTEGER NOT NULL, at INTEGER NOT NULL, item TEXT NOT NULL, event TEXT,
      reduced INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(connection, key));
    CREATE TABLE handled(connection TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY(connection, key));
    CREATE TABLE state(connection TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(connection, key))`)
  const c = {
    id: 'c1', account: 1001, login: 'mei', credential: 'vault-mei', kind: 'token', projectId: 'one', workflowId: null, enabled: true, all: true, repositories: [],
    triggers: { own: true, mention: true, review: true }, bots: false, since: { own: at, mention: at, review: at }, revision: 4, ...settings,
  }
  db.prepare('INSERT INTO connections VALUES(?,?)').run(c.id, JSON.stringify(c))
  for (const [id, name] of repositories) {
    const covered = c.all || c.repositories.includes(id)
    db.prepare('INSERT INTO repositories(connection,id,name,private,since,marks) VALUES(?,?,?,1,?,?)').run('c1', id, name, covered && c.projectId ? at : null, covered ? JSON.stringify({ comments: { at } }) : '{}')
  }
  db.prepare('INSERT INTO state VALUES(?,?,?)').run('c1', 'listed', String(at))
  if (sql) db.exec(sql)
  return db
}

test('an account of 2.0.0 that read everything gets a rule per owner and goes on without a loss or a repeat', async (t) => {
  const g = createGitHub()
  const ship = g.repo(1, 'harbor/ship'), crane = g.repo(2, 'harbor/crane'), site = g.repo(3, 'studio/site')
  for (const repo of [ship, crane, site]) g.pull(repo, 1, mei)
  g.now = start - minutes(60)
  g.comment(ship, 1, kai, 'before sync was on')
  g.now = start + minutes(1)
  const done = g.comment(ship, 1, kai, 'delivered by 2.0.0'), waiting = g.comment(crane, 1, kai, 'waits'), missed = g.comment(site, 1, kai, 'while the package was updated')
  const alert = g.comment(site, 1, kai, 'given up')
  const queued = (c, repository, name, failed) => {
    const item = { kind: 'comment', id: c.id, number: 1, at: Date.parse(c.created_at), url: c.html_url, key: comment(c), name, from: 'kai-lin', triggers: ['own'] }
    return `INSERT INTO queue(connection,key,repository,at,item,failed) VALUES('c1','${item.key}',${repository},${item.at},'${JSON.stringify(item)}',${failed})`
  }
  const db = stored({ workflowId: 'flow', triggers: only('own') }, { sql: [`INSERT INTO handled VALUES('c1','${comment(done)}')`, queued(waiting, 2, 'harbor/crane', 0), queued(alert, 3, 'studio/site', 1)].join(';') })
  g.now += minutes(5)
  const h = install(t, { github: g, db })
  h.access.add('one')
  await h.settle()
  await h.read()
  const [data] = await h.list()
  const shape = { projectId: 'one', workflowId: 'flow', enabled: true, triggers: only('own'), bots: false }
  assert.deepEqual(data.rules.map(({ scope, projectId, workflowId, enabled, triggers, bots }) => ({ scope, projectId, workflowId, enabled, triggers, bots })), [
    { scope: { ...harbor, name: 'harbor' }, ...shape }, { scope: { ...studio, name: 'studio' }, ...shape },
  ])
  assert.deepEqual(h.keys().sort(), [comment(waiting), comment(missed)].sort())
  assert.deepEqual(data.rules.map((r) => r.undelivered.map((x) => x.key)), [[], [comment(alert)]])
  // Once: a restart keeps the rules as they are, and a new owner needs a rule of its own.
  const ids = data.rules.map((r) => r.id)
  g.pull(g.repo(4, 'atoll/reef', { owner: 503 }), 1, mei)
  h.restart()
  await h.read(minutes(31))
  assert.deepEqual((await h.list())[0].rules.map((r) => r.id), ids)
  assert.ok(!read(g, 'atoll/reef'))
  assert.deepEqual((await h.list())[0].owners.map((o) => o.name), ['atoll', 'harbor', 'studio'])
})

test('chosen repositories of 2.0.0 become a rule each; a paused or unconfigured account stays silent', async (t) => {
  const cases = [
    [{ all: false, repositories: [1, 3] }, [[repository(1), true], [repository(3), true]]],
    [{ enabled: false }, [[harbor, false], [studio, false]]],
    [{ projectId: null, enabled: false, since: {} }, []],
  ]
  for (const [settings, expected] of cases) {
    const { g, ship, crane, h } = world(t, { db: stored(settings) })
    h.access.add('one')
    g.now += minutes(1)
    g.comment(crane, 1, kai, 'one')
    const c = g.comment(ship, 1, kai, 'two')
    await h.commands.repositories({ id: 'c1' })
    await h.read()
    const { rules } = (await h.list())[0]
    assert.deepEqual(rules.map((r) => [{ type: r.scope.type, id: r.scope.id }, r.enabled]), expected)
    assert.deepEqual(h.keys(), rules.some((r) => r.enabled) ? [comment(c)] : [])
    if (rules.length && !rules[0].enabled) {
      // Turning it on starts at that moment.
      await h.configure('c1', { enabled: true })
      await h.read()
      assert.deepEqual(h.keys(), [])
    }
    t.mock.restoreAll()
  }
})

test('rules from 2.0.0 cover their owner before the list was read again, also when the owner was renamed meanwhile', async (t) => {
  const { g, ship, crane, h } = world(t, { db: stored({}, { repositories: [[1, 'haven/ship'], [2, 'haven/crane']] }) })
  h.access.add('one')
  // Nothing was read yet: GitHub was out of reach.
  let [data] = await h.list()
  assert.deepEqual(data.rules.map((r) => [r.scope, r.unreadable]), [[{ type: 'owner', id: null, name: 'haven' }, []]])
  g.now += minutes(1)
  const c = g.comment(ship, 1, kai, 'one')
  await h.read()
  await h.read()
  ;[data] = await h.list()
  assert.deepEqual(data.rules.map((r) => r.scope), [{ ...harbor, name: 'harbor' }])
  assert.deepEqual(h.keys(), [comment(c)])
  await assert.rejects(h.add('c1', harbor), /已經有規則/)
  assert.ok(crane)
})

test('an update while the workflow was gone asks with what waits before it reads, for every rule', async (t) => {
  const g = createGitHub()
  const ship = g.repo(1, 'harbor/ship')
  g.pull(ship, 1, mei)
  g.now += minutes(1)
  const c = g.comment(ship, 1, kai, 'one')
  const item = { kind: 'comment', id: c.id, number: 1, at: Date.parse(c.created_at), url: c.html_url, key: comment(c), name: ship.name, from: 'kai-lin', triggers: ['own'] }
  const db = stored({ workflowId: 'gone' }, { sql: `INSERT INTO state VALUES('c1','blocked','true'); INSERT INTO queue(connection,key,repository,at,item) VALUES('c1','${item.key}',1,${item.at},'${JSON.stringify(item)}')` })
  const h = install(t, { github: g, db })
  h.access.add('one')
  h.projects[0].workflows.push({ id: 'gone', name: 'Back' })
  const { workflows } = h.projects[0]
  h.projects[0].workflows = []
  await h.settle()
  g.calls.length = 0
  await h.read()
  assert.deepEqual(g.calls.filter((path) => path.startsWith('/repos/harbor')), [])
  h.projects[0].workflows = workflows
  await h.read()
  assert.deepEqual(h.keys(), [comment(c)])
})

test('an account of 2.0.0 that could read nothing yet keeps its setting until its first repositories make the rules', async (t) => {
  for (const enabled of [true, false]) {
    const g = createGitHub(), h = install(t, { github: g, db: stored({ enabled, workflowId: 'flow', bots: true }, { repositories: [] }) })
    if (enabled) h.access.add('one')
    await h.settle()
    await h.read()
    let [data] = await h.list()
    assert.deepEqual([data.rules, data.pending], [[], { projectId: 'one', enabled }])
    // The setting uses its project like a rule does, also after a restart.
    const other = await h.connect('vault-kai')
    h.restart()
    await h.read()
    if (enabled) assert.deepEqual([...h.access], ['one'])
    const ship = g.repo(1, 'harbor/ship'), site = g.repo(2, 'studio/site')
    g.pull(ship, 1, mei)
    g.comment(ship, 1, kai, 'before it was seen')
    await h.read(minutes(31))
    if (!enabled) await h.commands.repositories({ id: 'c1' })
    ;[data] = await h.list()
    assert.equal(data.pending, null)
    assert.deepEqual(data.rules.map((r) => [r.scope, r.projectId, r.workflowId, r.enabled, r.bots]), [[{ ...harbor, name: 'harbor' }, 'one', 'flow', enabled, true], [{ ...studio, name: 'studio' }, 'one', 'flow', enabled, true]])
    g.now += minutes(1)
    const c = g.comment(ship, 1, kai, 'after')
    await h.read()
    assert.deepEqual(h.keys(), enabled ? [comment(c)] : [])
    assert.ok(other && site)
    t.mock.restoreAll()
  }
})

test('access of a waiting setting ends when the account is disconnected, and a failing list says why', async (t) => {
  const g = createGitHub(), h = install(t, { github: g, db: stored({}, { repositories: [] }) })
  h.access.add('one')
  await h.settle()
  g.tokens.delete('pat-mei')
  await h.read(minutes(31))
  assert.match((await h.list())[0].error, /不接受這個憑證/)
  await h.commands.disconnect({ id: 'c1' })
  assert.deepEqual([...h.access], [])
})
