import test from 'node:test'
import assert from 'node:assert/strict'
import { createSkipRules } from '../source-skips.cjs'
import { mentions, plainText, skipOptions } from '../mentions.mjs'
import { SECTIONS, USERS, asanaTask, installation, ruleA, fakeSecrets } from './fake.mjs'

const tag = (gid, name) => `<a data-asana-gid="${gid}" data-asana-type="user" data-asana-accessible="true" href="https://app.asana.com/0/profile/${gid}">@${name}</a>`
const alex = tag(USERS.alex, 'Alex')
const minute = 60_000
const start = Date.parse('2026-12-10T00:00:00Z')
const at = offset => new Date(start + offset * minute).toISOString()

/** Rule A plus comments; tasks 20+ belong to Kai, so only a tag brings them in. */
async function env(t, patch = {}, options) {
  const env = await installation(t, options)
  const accountId = await env.connect()
  await env.engine.saveRules({ rules: [{ ...ruleA(accountId), mentions: true, writeback: true, ...patch }] })
  const add = (gid, overrides) => env.asana.add(asanaTask(gid, USERS.other, SECTIONS.doing, { created_by: { gid: USERS.other, name: 'Kai' }, ...overrides }))
  const run = async (offset = 5) => { env.clock.now += offset * minute; const result = await env.engine.run('scheduled'); return { result, rule: Object.values(result.rules)[0] } }
  return { ...env, accountId, add, run }
}

test('a tag is Asana\'s own link to the person, and text keeps names and addresses', () => {
  assert.equal(mentions(`<body>${alex} please</body>`, USERS.alex), true)
  assert.equal(mentions('<body>@Alex data-asana-gid="900"</body>', USERS.alex), false)
  assert.equal(mentions(`<body>${tag(USERS.mina, 'Mina')}</body>`, USERS.alex), false)
  assert.equal(mentions(null, USERS.alex), false)
  assert.equal(plainText(`<body>${alex} see <a href="https://example.org/x">sheet</a><ul><li>a &amp; b</li><li>&lt;c&gt;</li></ul></body>`),
    '@Alex see sheet (https://example.org/x)\n- a & b\n- <c>')
})

test('a tag on someone else\'s task opens one task that never completes theirs', async t => {
  const e = await env(t)
  e.add('20')
  e.asana.comment('20', USERS.mina, `${alex} please review item 10`, at(-60))
  const { result, rule } = await e.run()
  assert.deepEqual([result.ok, rule.mentioned, result.totals.mentions], [true, 1, 1])
  const [route] = e.atelier.routes
  assert.deepEqual([route.allowedProjectIds, route.allowedWorkflowIds, route.workflowOnly, route.externalSource.externalId], [['atelier-a'], ['wf-a'], true, '20'])
  assert.match(route.notes, /Mina 在 Asana 任務「Task 20」tag 了 Alex/)
  assert.match(route.notes, /\d+:\d{2}:\d{2}（台北時間）/)
  assert.match(route.notes, /please review item 10/)
  assert.match(route.notes, /負責人：Kai/)

  await e.run()
  assert.equal(e.atelier.routes.length, 1)
  e.atelier.taskFor('20').status = 'done'
  await e.run()
  assert.deepEqual(e.asana.puts, [])
})

test('a new tag joins the open task, and opens a linked follow-up once that one is done', async t => {
  const e = await env(t)
  e.add('20')
  e.asana.comment('20', USERS.mina, `${alex} first`, at(-60))
  await e.run()
  const task = e.atelier.taskFor('20')
  e.asana.comment('20', USERS.other, `${alex} second`, at(6))
  const second = await e.run()
  assert.equal(second.rule.mentionsMerged, 1)
  assert.equal(e.atelier.submits.length, 1)
  assert.equal(e.atelier.submits[0].external.externalId, '20')
  assert.match(e.atelier.submits[0].notes, /second/)
  assert.doesNotMatch(e.atelier.submits[0].notes, /first/)
  await e.run()
  assert.equal(e.atelier.submits.length, 1)

  task.status = 'done'
  e.asana.comment('20', USERS.mina, `${alex} third`, at(18))
  const third = await e.run()
  assert.equal(third.rule.mentioned, 1)
  assert.equal(e.atelier.routes.length, 1)
  assert.equal(e.atelier.tasks.size, 2)
})

test('a tag on a subtask joins the open work on its parent', async t => {
  const e = await env(t)
  e.asana.add(asanaTask('1', USERS.alex, SECTIONS.doing))
  await e.run()
  e.add('20', { parent: { gid: '1' } })
  e.asana.comment('20', USERS.mina, `${alex} ok?`, at(6))
  const { rule } = await e.run()
  assert.equal(rule.mentionsMerged, 1)
  assert.equal(e.atelier.submits[0].taskId, e.atelier.taskFor('1').id)
})

test('answered, own, untagged and earlier finished comments stay out', async t => {
  const e = await env(t)
  for (const gid of ['20', '21', '22', '23', '24']) e.add(gid)
  e.asana.comment('20', USERS.mina, `${alex} question`, at(-60))
  e.asana.comment('20', USERS.alex, 'answer', at(-50))
  e.asana.comment('21', USERS.alex, `${alex} note to self`, at(-60))
  e.asana.comment('22', USERS.mina, `${tag(USERS.other, 'Kai')} hello`, at(-60))
  e.asana.tasks.get('22').followers.push(USERS.alex)
  e.asana.comment('23', USERS.mina, `${alex} old`, at(-60 * 24 * 4))
  e.asana.comment('23', USERS.mina, 'bump', at(-10))
  e.asana.comment('24', USERS.mina, `${alex} finished`, at(-60))
  e.asana.tasks.get('24').completed = true
  const first = await e.run()
  assert.deepEqual([first.result.ok, e.atelier.routes.length], [true, 0])
  // A question on finished work counts from here on.
  e.asana.comment('24', USERS.mina, `${alex} one more`, at(6))
  await e.run()
  assert.deepEqual(e.atelier.routes.map(row => row.externalSource.externalId), ['24'])
  assert.doesNotMatch(e.atelier.routes[0].notes, /finished/)
})

test('a tag in the description counts, and a task assigned here stays the import\'s and is completed', async t => {
  const e = await env(t)
  e.add('20', { created_at: at(-30), modified_at: at(-30), followers: [USERS.alex], html_notes: `<body>${alex} check</body>` })
  e.asana.add(asanaTask('1', USERS.alex, SECTIONS.doing))
  e.asana.comment('1', USERS.mina, `${alex} go`, at(-20))
  const { rule } = await e.run()
  assert.deepEqual([rule.imported, rule.mentioned, e.atelier.submits.length], [1, 1, 0])

  // Kai's task becomes Alex's: from then on it is imported work like any other.
  e.asana.tasks.get('20').assignee = { gid: USERS.alex, name: 'Alex' }
  await e.run()
  assert.equal(e.atelier.routes.length, 2)
  for (const task of e.atelier.tasks.values()) task.status = 'done'
  await e.run()
  assert.deepEqual(e.asana.puts.map(row => row.gid).sort(), ['1', '20'])
})

test('a failed read or a refused task is tried again, and nothing is delivered twice', async t => {
  const e = await env(t)
  e.add('20')
  e.add('21')
  e.asana.comment('20', USERS.mina, `${alex} a`, at(-60))
  e.asana.comment('21', USERS.mina, `${alex} b`, at(-59))
  e.asana.fail = (method, path) => path === '/tasks/20/stories' ? 500 : undefined
  const failed = await e.run()
  assert.deepEqual([failed.result.ok, failed.rule.mentionFailure, failed.rule.mentionStatus, e.atelier.routes.length], [false, 'asana', 500, 0])

  e.asana.fail = () => undefined
  let refuse = true
  e.atelier.beforeRoute = input => { if (refuse && input.externalSource.externalId === '20') throw new Error('refused') }
  const refused = await e.run()
  assert.equal(refused.result.ok, false)
  refuse = false
  await e.run()
  await e.run()
  assert.deepEqual([e.atelier.tasks.size, [...e.atelier.links.keys()].sort()], [2, ['20', '21']])
})

test('comments on a canceled task share one new task and leave the old link alone', async t => {
  const e = await env(t)
  e.add('20')
  e.asana.comment('20', USERS.mina, `${alex} a`, at(-60))
  await e.run()
  const canceled = e.atelier.taskFor('20')
  canceled.status = 'canceled'
  e.asana.comment('20', USERS.mina, `${alex} b`, at(6))
  await e.run()
  e.asana.comment('20', USERS.mina, `${alex} c`, at(11))
  const { rule } = await e.run()
  assert.deepEqual([e.atelier.tasks.size, rule.mentionsMerged, e.atelier.taskFor('20')], [2, 1, canceled])
})

test('Asana refusing the search is named, and the import keeps running', async t => {
  const e = await env(t)
  e.asana.fail = (method, path) => path.endsWith('/search') ? 402 : undefined
  e.asana.add(asanaTask('1', USERS.alex, SECTIONS.doing))
  const { rule } = await e.run()
  assert.deepEqual([rule.imported, rule.mentionFailure, rule.mentionStatus], [1, 'mentions', 402])
})

test('one task out of sight is skipped; comments refused everywhere are named', async t => {
  const e = await env(t)
  for (const gid of ['20', '21']) { e.add(gid); e.asana.comment(gid, USERS.mina, `${alex} a`, at(-60)) }
  e.asana.fail = (method, path) => path.endsWith('/stories') ? 403 : undefined
  assert.equal((await e.run()).rule.mentionFailure, 'mentions')
  e.asana.fail = (method, path) => path === '/tasks/20/stories' ? 404 : undefined
  const { result } = await e.run()
  assert.deepEqual([result.ok, [...e.atelier.links.keys()]], [true, ['21']])
})

test('only a rule with the switch on reads comments, and only its project is granted', async t => {
  const e = await env(t, { mentions: false })
  e.add('20')
  e.asana.comment('20', USERS.mina, `${alex} a`, at(-60))
  await e.run()
  assert.equal(e.asana.requests.some(row => /search|stories/.test(row.path)), false)
  assert.deepEqual([...e.atelier.grants], [])
  const { rules } = await e.engine.view()
  await e.engine.saveRules({ rules: rules.map(rule => ({ ...rule, mentions: true })) })
  assert.deepEqual([...e.atelier.grants], ['atelier-a'])
  await e.run()
  assert.equal(e.atelier.routes.length, 1)
  await e.engine.saveRules({ rules })
  assert.deepEqual([[...e.atelier.grants], (await e.engine.store.read()).mentions], [[], {}])
})

test('a host without the intake keeps the switch off', async t => {
  await assert.rejects(env(t, {}, { intake: null }), /請先更新 Atelier/)
})

test('a tag joins the open task that already wrote on the Asana task', async t => {
  const e = await env(t)
  e.add('20')
  e.atelier.tasks.set('answering', { id: 'answering', projectId: 'atelier-a', workflowId: null, status: 'in_progress', title: 'Check the answers' })
  e.atelier.working = new Map([['20', { taskId: 'answering', status: 'in_progress' }]])
  e.asana.comment('20', USERS.mina, `${alex} changed it`, at(-60))
  const { rule } = await e.run()
  assert.equal(rule.mentionsMerged, 1)
  assert.equal(e.atelier.routes.length, 0)
  assert.equal(e.atelier.submits[0].taskId, 'answering')
  assert.equal(e.atelier.tasks.size, 1)
})

test('ignored mentions settle individually, including on linked tasks and during overlap', async t => {
  const e = await env(t)
  e.add('20')
  e.add('21')
  e.atelier.intake.ignored = ({ projectId, url, text }) =>
    projectId === 'atelier-a' && (url.endsWith('/21') || text === '@Alex routine')
  e.asana.comment('20', USERS.other, `${alex} review`, at(-4))
  e.asana.comment('20', USERS.mina, `${alex} <strong>routine</strong>`, at(-3))
  e.asana.comment('21', USERS.other, `${alex} review`, at(-2))
  const first = await e.run()
  assert.equal(first.rule.mentioned, 1)
  assert.equal(e.atelier.routes.length, 1)
  assert.match(e.atelier.routes[0].notes, /review/)
  assert.doesNotMatch(e.atelier.routes[0].notes, /routine|Mina/)
  e.asana.comment('20', USERS.mina, `${alex} routine`, at(6))
  e.asana.comment('20', USERS.other, `${alex} confirm`, at(7))
  await e.run()
  assert.equal(e.atelier.submits.length, 1)
  assert.match(e.atelier.submits[0].notes, /confirm/)
  assert.doesNotMatch(e.atelier.submits[0].notes, /routine|Mina/)
  delete e.atelier.intake.ignored
  await e.run()
  assert.equal(e.atelier.routes.length, 1)
  assert.equal(e.atelier.submits.length, 1)
})

test('an ignored task cannot be imported by assignment or promoted to writeback ownership', async t => {
  const e = await env(t)
  e.add('20')
  e.asana.comment('20', USERS.mina, `${alex} review`, at(-2))
  await e.run()
  e.atelier.taskFor('20').status = 'done'
  for (const gid of ['20', '21', '22']) e.asana.add(asanaTask(gid, USERS.alex, SECTIONS.doing))
  e.atelier.intake.ignored = ({ projectId, url, text }) =>
    projectId === 'atelier-a' && text === '' && /\/(20|21)$/.test(url)
  const next = await e.run()
  assert.equal(next.rule.imported, 1)
  assert.deepEqual(e.atelier.routes.map(route => route.externalSource.externalId), ['20', '22'])
  assert.deepEqual(e.asana.puts, [])
})

async function skipFixture(t) {
  const secrets = fakeSecrets()
  let request, e
  const provider = () => createSkipRules({
    id: 'atelier-asana-sync',
    commands: { ValidationError: Error, register(_, handler) { request = handler } },
    workspace: { fromOwnView: () => true, secrets, intake: { projects: () => [{ id: 'atelier-a', name: 'Course' }] } }
  }, 'Asana', async source => skipOptions(await e.engine.store.read(), source))
  e = await env(t, {}, { secrets, skips: provider() })
  e.add('20')
  e.asana.comment('20', USERS.mina, alex + ' first', at(-5))
  await e.run()
  const source = { projectId: 'atelier-a', taskId: e.atelier.taskFor('20').id, target: 'https://app.asana.com/1/10/project/100/task/20', createdAt: e.clock.now }
  const [choices] = await request({ op: 'options', sources: [source] })
  return { e, source, choices, request, provider }
}

for (const [kind, allowOtherAuthor, allowOtherTask] of [
  ['sender', true, false], ['task', false, true], ['taskSender', true, true]
]) {
  test('auto-skip ' + kind + ' checks each incoming mention and resumes after removal', async t => {
    const { e, source, choices, request, provider } = await skipFixture(t)
    assert.deepEqual(choices.map(c => c.kind), ['sender', 'task', 'taskSender'])
    assert.match(choices[0].label, /Mina/)
    const { id } = await request({ op: 'add', source, ...choices.find(c => c.kind === kind) })
    const persisted = provider()
    assert.equal(await persisted.matches('atelier-b', choices), false)
    assert.equal(await persisted.matches('atelier-a', choices), true)
    e.add('21')
    e.asana.comment('20', USERS.mina, alex + ' skip me', at(6))
    e.asana.comment('20', USERS.other, alex + ' someone else', at(7))
    e.asana.comment('21', USERS.mina, alex + ' another task', at(8))
    await e.run()
    assert.equal(e.atelier.submits.length, Number(allowOtherAuthor))
    if (allowOtherAuthor) {
      assert.match(e.atelier.submits[0].notes, /someone else/)
      assert.doesNotMatch(e.atelier.submits[0].notes, /skip me/)
    }
    assert.equal(e.atelier.links.has('21'), allowOtherTask)
    await request({ op: 'remove', id })
    e.asana.comment('20', USERS.mina, alex + ' after removal', at(11))
    await e.run()
    assert.match(e.atelier.submits.at(-1).notes, /after removal/)
    assert.doesNotMatch(e.atelier.submits.at(-1).notes, /skip me/)
  })
}

test('Asana limits scopes to verified tasks, senders and the batch preceding the draft', async t => {
  const { e, source, choices, request } = await skipFixture(t)
  const changed = [{ projectId: 'atelier-b' }, { taskId: 'other' }, { target: source.target.replace('/10/', '/11/') },
    { target: source.target + '/oops' }, { target: 'https://example.org/0/100/20' }]
  assert.deepEqual(await request({ op: 'options', sources: changed.map(patch => ({ ...source, ...patch })) }), changed.map(() => []))
  await assert.rejects(request({ op: 'add', source, kind: 'sender', subject: '10:902' }))
  e.asana.comment('20', USERS.mina, alex + ' third', at(6))
  e.asana.comment('20', USERS.other, alex + ' fourth', at(7))
  await e.run()
  assert.deepEqual(await request({ op: 'options', sources: [source, { ...source, target: 'https://app.asana.com/0/100/20/f', createdAt: e.clock.now }] }),
    [choices, [choices[1]]])
})
