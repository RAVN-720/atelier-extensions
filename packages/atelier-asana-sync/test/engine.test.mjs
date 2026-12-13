import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createEngine } from '../engine.mjs'
import { UserError } from '../rules.mjs'
import { OTHER_PROJECT, PROJECT, SECTIONS, USERS, WORKSPACE, asanaTask, fakeAtelier, installation, ruleA, ruleB } from './fake.mjs'

/** The acceptance board: what rules A and B should and should not take. */
function board(asana) {
  asana.add(
    asanaTask('1', USERS.alex, SECTIONS.todo),
    asanaTask('2', USERS.alex, SECTIONS.doing),
    asanaTask('3', USERS.mina, SECTIONS.review),
    asanaTask('4', USERS.mina, SECTIONS.todo),
    asanaTask('5', USERS.other, SECTIONS.doing),
    asanaTask('6', USERS.alex, SECTIONS.doing, { completed: true }),
    asanaTask('7', USERS.alex, SECTIONS.doing, { memberships: [{ project: { gid: OTHER_PROJECT }, section: { gid: '299' } }] })
  )
}

async function withRules(t, rules, options) {
  const env = await installation(t, options)
  board(env.asana)
  const accountId = await env.connect()
  await env.engine.saveRules({ rules: rules(accountId) })
  return { ...env, accountId, rules: (await env.engine.view()).rules }
}

const owners = async engine => Object.fromEntries(Object.entries((await engine.store.read()).ownership).map(([gid, row]) => [gid, row.ruleId]))

test('rules A and B import each matching task once, into their own project and workflows', async t => {
  const env = await withRules(t, id => [ruleB(id), ruleA(id)])
  const [b, a] = env.rules
  env.atelier.pick = input => input.externalSource.externalId === '3' ? 'wf-b1' : 'wf-b2'

  const first = await env.engine.run('manual')
  assert.equal(first.ok, true)
  assert.deepEqual(await owners(env.engine), { 1: a.id, 2: b.id, 3: b.id })
  assert.deepEqual([first.rules[b.id].imported, first.rules[a.id].imported, first.totals.imported], [2, 1, 3])
  for (const route of env.atelier.routes) {
    const rule = route.externalSource.externalId === '1' ? a : b
    assert.deepEqual([route.allowedProjectIds, route.allowedWorkflowIds, route.workflowOnly], [[rule.atelierProjectId], rule.workflowIds, true])
  }
  assert.deepEqual(['1', '2', '3'].map(gid => [env.atelier.taskFor(gid).projectId, env.atelier.taskFor(gid).workflowId]),
    [['atelier-a', 'wf-a'], ['atelier-b', 'wf-b2'], ['atelier-b', 'wf-b1']])

  const again = await env.engine.run('scheduled')
  assert.equal(again.totals.imported, 0)
  assert.equal(env.atelier.routes.length, 3)
  assert.equal((await env.engine.view()).lastRun.trigger, 'scheduled')
})

test('the order of rules decides the owner: rule A above B takes all of Alex\'s tasks', async t => {
  const env = await withRules(t, id => [ruleA(id), ruleB(id)])
  const [a, b] = env.rules
  await env.engine.run('manual')
  assert.deepEqual(await owners(env.engine), { 1: a.id, 2: a.id, 3: b.id })
})

test('a rule that cannot run stops alone; the others still import', async t => {
  const env = await withRules(t, id => [{ ...ruleB(id), projectGid: OTHER_PROJECT, sectionGids: [], statusMode: 'all' }, ruleA(id)])
  const [other, a] = env.rules
  env.asana.fail = (method, path, query) => path === '/tasks' && query.get('project') === OTHER_PROJECT ? 429 : undefined
  const run = await env.engine.run('manual')
  assert.equal(run.ok, false)
  assert.deepEqual([run.rules[other.id].failure, run.rules[other.id].httpStatus], ['asana', 429])
  // Rule A's tasks that the failed rule could own wait for it instead of being taken.
  assert.equal(run.rules[a.id].imported, 2)
  assert.equal(run.rules[a.id].deferred, 0)

  env.atelier.workflows.get('wf-a').nodes[1].assigneeType = 'human'
  env.asana.fail = () => undefined
  env.asana.add(asanaTask('8', USERS.alex, SECTIONS.todo))
  const second = await env.engine.run('manual')
  assert.equal(second.rules[a.id].failure, 'workflow')
  assert.equal(second.rules[other.id].imported, 1)
  assert.equal(env.atelier.taskFor('8'), undefined)
})

test('a higher rule whose read failed defers the tasks it could own', async t => {
  const env = await withRules(t, id => [{ ...ruleB(id), statusMode: 'all', sectionGids: [], assigneeGids: [USERS.alex] }, ruleA(id)])
  const [b, a] = env.rules
  let reads = 0
  env.asana.fail = (method, path) => path === '/tasks' && ++reads === 1 ? 500 : undefined
  const run = await env.engine.run('manual')
  assert.equal(run.rules[b.id].failure, 'asana')
  assert.deepEqual([run.rules[a.id].imported, run.rules[a.id].deferred], [0, 2])
  assert.equal(env.atelier.routes.length, 0)
})

test('a higher rule on another account whose read failed defers a task the lower account sees only in part', async t => {
  const env = await installation(t)
  const both = asanaTask('1', USERS.alex, SECTIONS.doing, { memberships: [
    { project: { gid: PROJECT }, section: { gid: SECTIONS.doing } }, { project: { gid: OTHER_PROJECT }, section: { gid: '299' } }] })
  env.asana.add(both)
  env.asana.access.set(USERS.alex, new Set([PROJECT]))
  const alexAccount = await env.connect()
  env.asana.me = { ...env.asana.me, gid: USERS.mina, name: 'Mina', email: 'mina@example.org' }
  env.asana.access.set(USERS.mina, new Set([OTHER_PROJECT]))
  const minaAccount = await env.connect()
  const all = { statusMode: 'all', sectionGids: [], assigneeGids: [USERS.alex] }
  await env.engine.saveRules({ rules: [{ ...ruleA(alexAccount), ...all, name: 'Alex 的帳號' },
    { ...ruleA(minaAccount), ...all, name: 'Mina 的帳號', projectGid: OTHER_PROJECT, atelierProjectId: 'atelier-b', workflowIds: ['wf-b1'] }] })
  const [higher, lower] = (await env.engine.view()).rules
  env.asana.fail = (method, path, query) => path === '/tasks' && query.get('project') === PROJECT ? 500 : undefined

  const run = await env.engine.run('manual')
  assert.equal(run.rules[higher.id].failure, 'asana')
  assert.deepEqual([run.rules[lower.id].imported, run.rules[lower.id].deferred], [0, 1])
  assert.equal(env.atelier.routes.length, 0)
  const preview = await env.engine.preview({ rules: [higher, lower], index: 1 })
  assert.deepEqual(preview.tasks.map(row => [row.gid, row.status]), [['1', 'deferred']])

  env.asana.fail = () => undefined
  await env.engine.run('manual')
  assert.deepEqual(await owners(env.engine), { 1: higher.id })
  assert.equal(env.atelier.taskFor('1').projectId, 'atelier-a')
})

test('Jev being unavailable stops the rule without a task, and the next run imports once', async t => {
  const env = await withRules(t, id => [ruleB(id)])
  const [b] = env.rules
  env.atelier.beforeRoute = () => { throw Object.assign(new Error('Atelier chat.routeInitial failed'), { code: 'jev_extension_unavailable' }) }
  const failed = await env.engine.run('manual')
  assert.equal(failed.rules[b.id].failure, 'jev')
  assert.deepEqual(await owners(env.engine), {})
  env.atelier.beforeRoute = () => {}
  const retry = await env.engine.run('manual')
  assert.equal(retry.rules[b.id].imported, 2)
  assert.equal(env.atelier.tasks.size, 2)
})

test('a lost routing answer whose task landed counts as imported and is never routed again', async t => {
  const env = await withRules(t, id => [ruleA(id)])
  env.atelier.afterRoute = () => { throw new Error('socket hang up') }
  const run = await env.engine.run('manual')
  assert.equal(run.totals.imported, 2)
  env.atelier.afterRoute = () => {}
  await env.engine.run('manual')
  assert.equal(env.atelier.routes.length, 2)
  assert.equal(env.atelier.tasks.size, 2)
})

test('after a restart, a pending import is settled from the Atelier link instead of routed again', async t => {
  const env = await withRules(t, id => [ruleA(id)])
  const [a] = env.rules
  // The previous process wrote the claim for task 1, routed it, then died; task 2's claim never reached routing.
  await env.engine.run('manual')
  await env.engine.store.update(state => {
    state.ownership['1'] = { ...state.ownership['1'], pending: true }
    delete state.ownership['1'].taskId
    state.ownership['2'] = { accountId: env.accountId, ruleId: a.id, workspaceGid: WORKSPACE, atelierProjectId: 'atelier-a', pending: true }
  })
  env.atelier.links.delete('2')
  const restarted = createEngine({ dir: env.dir, secrets: env.secrets, call: env.atelier.call, network: env.asana.network,
    now: () => env.clock.now, legacyToken: () => null })
  const run = await restarted.run('scheduled')
  assert.equal(run.totals.imported, 1)
  assert.deepEqual(env.atelier.routes.map(route => route.externalSource.externalId), ['1', '2', '2'])
  const { ownership } = await restarted.store.read()
  assert.deepEqual([ownership['1'].taskId, ownership['1'].pending, ownership['2'].pending], [env.atelier.links.get('1').taskId, undefined, undefined])
})

test('concurrent runs join one run and route each task once', async t => {
  const env = await withRules(t, id => [ruleA(id)])
  const [first, second] = await Promise.all([env.engine.run('scheduled'), env.engine.run('manual')])
  assert.equal(first, second)
  assert.equal(env.atelier.routes.length, 2)
})

test('an Atelier without workflow-only routing is refused before any task is routed', async t => {
  const env = await withRules(t, id => [ruleA(id)])
  env.atelier.capabilities = { trackerAsanaRelations: 1 }
  const run = await env.engine.run('manual')
  assert.deepEqual([run.ok, run.failure], [false, 'atelier_outdated'])
  assert.equal(env.atelier.routes.length, 0)
})

test('a stored empty selection cannot import or give its tasks to a lower rule, even on a host with generic routing', async t => {
  const env = await withRules(t, id => [ruleA(id), ruleB(id)])
  const [a, b] = env.rules
  env.atelier.capabilities.trackerAutoRoute = 1
  await env.engine.store.update(state => { state.rules[0].workflowIds = [] })
  const run = await env.engine.run('scheduled')
  assert.deepEqual([run.rules[a.id].failure, run.rules[a.id].imported, run.rules[b.id].imported], ['workflow', 0, 1])
  assert.deepEqual(await owners(env.engine), { 3: b.id })
  assert.equal(env.atelier.calls.includes('task.createRouted'), false)

  await env.engine.saveRules({ rules: env.rules })
  assert.equal((await env.engine.run('manual')).totals.imported, 2)
  assert.deepEqual(await owners(env.engine), { 1: a.id, 2: a.id, 3: b.id })
  assert.equal(env.atelier.taskFor('2').workflowId, 'wf-a')
  assert.equal(env.atelier.routes.length, 3)
})

test('imports oldest first up to the limit; unreadable or malformed tasks do not block newer ones', async t => {
  const env = await installation(t)
  env.asana.add(...['1', '2', '3', '4', '5'].map(gid => asanaTask(gid, USERS.alex, SECTIONS.todo)))
  env.asana.tasks.get('3').due_on = '2026-02-30'
  env.asana.tasks.get('4').notes = {}
  const accountId = await env.connect()
  await env.engine.saveRules({ rules: [{ ...ruleA(accountId), limit: 1 }] })
  const [rule] = (await env.engine.view()).rules
  env.asana.fail = (method, path) => ['/tasks/1', '/tasks/2'].includes(path) ? (path.endsWith('1') ? 403 : 404) : undefined
  const run = await env.engine.run('manual')
  assert.deepEqual([run.rules[rule.id].unavailable, run.rules[rule.id].failed, run.rules[rule.id].imported], [2, 2, 1])
  assert.deepEqual(env.atelier.routes.map(route => route.externalSource.externalId), ['5'])
})

test('a throttled task read stops the rule and the next run continues without duplicates', async t => {
  const env = await withRules(t, id => [ruleA(id)])
  const [a] = env.rules
  env.asana.fail = (method, path) => path === '/tasks/2' ? 429 : undefined
  const throttled = await env.engine.run('manual')
  assert.deepEqual([throttled.rules[a.id].imported, throttled.rules[a.id].failure, throttled.rules[a.id].httpStatus], [1, 'asana', 429])
  env.asana.fail = () => undefined
  assert.equal((await env.engine.run('manual')).rules[a.id].imported, 1)
  assert.deepEqual(env.atelier.routes.map(route => route.externalSource.externalId), ['1', '2'])
})

test('blockers and parents sync for new and imported tasks; more than 20 blockers isolates only that task', async t => {
  const env = await withRules(t, id => [ruleA(id)])
  env.asana.tasks.get('1').parent = { gid: '2', name: 'Task 2' }
  env.asana.dependencies.set('2', Array.from({ length: 21 }, (_, i) => String(300 + i)))
  const run = await env.engine.run('manual')
  assert.deepEqual([run.totals.imported, run.rules[env.rules[0].id].overBlockerLimit], [1, 1])
  assert.deepEqual(env.atelier.parentSyncs.at(-1).parents, [{ externalId: '1', parentExternalId: '2', parentUrl: 'https://app.asana.com/0/0/2', parentTitle: 'Task 2' }])
  // A task imported in this run is not read again for the relation refresh.
  assert.equal(env.asana.requests.filter(row => row.path === '/tasks/1').length, 1)
  env.asana.dependencies.set('1', ['2'])
  await env.engine.run('manual')
  assert.deepEqual(env.atelier.dependencySyncs.at(-1).dependencies, [{ externalId: '1', blockerExternalIds: ['2'] }])
})

test('writeback completes only the linked Asana task of a done task, once, and never re-imports it', async t => {
  const env = await withRules(t, id => [ruleB(id), ruleA(id)])
  await env.engine.run('manual')
  for (const gid of ['1', '2']) env.atelier.taskFor(gid).status = 'done'

  const counts = await env.engine.writebackOnly()
  assert.deepEqual([counts.completed, counts.failed], [1, 0])
  assert.deepEqual(env.asana.puts, [{ gid: '2', data: { completed: true } }])
  // Rule A imports only, so task 1 stays open in Asana.
  assert.equal(env.asana.tasks.get('1').completed, false)

  await env.engine.writebackOnly()
  const run = await env.engine.run('manual')
  assert.deepEqual([env.asana.puts.length, run.totals.imported, env.atelier.routes.length], [1, 0, 3])
})

test('writeback skips tasks moved out of the rule, rules switched to another account and paused rules', async t => {
  const env = await withRules(t, id => [ruleB(id)])
  const [b] = env.rules
  await env.engine.run('manual')
  for (const gid of ['2', '3']) env.atelier.taskFor(gid).status = 'done'
  env.asana.tasks.get('3').memberships = [{ project: { gid: OTHER_PROJECT }, section: { gid: '299' } }]
  env.asana.tasks.get('2').completed = true
  const counts = await env.engine.writebackOnly()
  assert.deepEqual([counts.outOfScope, counts.alreadyComplete, counts.completed], [1, 1, 0])
  assert.equal(env.asana.puts.length, 0)

  await env.engine.store.update(state => {
    state.accounts.push({ ...state.accounts[0], id: 'second' })
    state.ownership['3'].writtenBackAt = undefined
  })
  env.asana.tasks.get('3').memberships = asanaTask('3', USERS.mina, SECTIONS.review).memberships
  await env.engine.saveRules({ rules: [{ ...b, accountId: 'second' }] })
  assert.equal((await env.engine.writebackOnly()).checked, 0)
  await env.engine.saveRules({ rules: [{ ...b, enabled: false }] })
  assert.equal((await env.engine.writebackOnly()).checked, 0)
  assert.equal(env.asana.puts.length, 0)
})

test('an expired access token renews once for concurrent reads; a refused renewal asks to reconnect', async t => {
  const env = await withRules(t, id => [ruleA(id), { ...ruleA(id), name: 'Copy', atelierProjectId: 'atelier-b', workflowIds: ['wf-b1'] }])
  env.clock.now += 2 * 3600_000
  const renewals = () => env.asana.tokenRequests.filter(row => row.grant_type === 'refresh_token').length
  await env.engine.run('manual')
  assert.equal(renewals(), 1)
  assert.equal(env.atelier.routes.length, 2)

  env.clock.now += 2 * 3600_000
  env.asana.fail = (method, path) => path === '/-/oauth_token' ? 400 : undefined
  const refused = await env.engine.run('manual')
  assert.equal(Object.values(refused.rules)[0].failure, 'account')
  assert.equal((await env.engine.view()).accounts[0].needsReconnect, true)
})

test('reconnecting must be the same Asana user; disconnecting revokes the grant and keeps the rules', async t => {
  const env = await withRules(t, id => [ruleA(id)])
  env.asana.me = { ...env.asana.me, gid: '999', email: 'someone@example.org' }
  await env.engine.startConnect({ accountId: env.accountId })
  await assert.rejects(env.engine.finishConnect({ code: 'good-code' }), /另一個 Asana 帳號/)

  const view = await env.engine.disconnect({ accountId: env.accountId })
  assert.deepEqual(env.asana.revoked, ['refresh-1'])
  assert.equal(env.secrets.values.has(`account-${env.accountId}`), false)
  assert.deepEqual([view.accounts[0].connected, view.rules.length], [false, 1])
  assert.equal(Object.values((await env.engine.run('manual')).rules)[0].failure, 'account')
  assert.doesNotMatch(JSON.stringify(view), /refresh-1|access-|secret-value/)
})

test('an authorization code expires after ten minutes and works only once', async t => {
  const env = await installation(t)
  await env.engine.saveApp({ clientId: 'client1234', clientSecret: 'secret-value-1' })
  const { url } = await env.engine.startConnect({})
  assert.equal(new URL(url).searchParams.get('code_challenge_method'), 'S256')
  env.clock.now += 11 * 60_000
  await assert.rejects(env.engine.finishConnect({ code: 'good-code' }), /逾時/)
  await env.engine.startConnect({})
  await env.engine.finishConnect({ code: 'good-code' })
  await assert.rejects(env.engine.finishConnect({ code: 'good-code' }), /逾時/)
})

test('preview and save require an eligible selection on both new and edited rules', async t => {
  const env = await withRules(t, id => [ruleA(id)])
  for (const rule of [ruleA(env.accountId), env.rules[0]]) {
    for (const change of [{ workflowIds: [] }, { workflowIds: ['wf-human'] }, { workflowIds: ['wf-a', 'wf-human'] },
      { workflowIds: ['wf-missing'] }, { workflowIds: ['wf-human'], enabled: false }]) {
      const rules = [{ ...rule, ...change }]
      await assert.rejects(env.engine.preview({ rules, index: 0 }), UserError)
      await assert.rejects(env.engine.saveRules({ rules }), UserError)
    }
  }
  assert.deepEqual((await env.engine.view()).rules, env.rules)
  assert.equal(env.atelier.tasks.size, 0)
})

test('a rule whose workflow became ineligible stays as stored while the others are edited, reordered and paused', async t => {
  for (const enabled of [false, true]) {
    const env = await withRules(t, id => [{ ...ruleA(id), enabled }, ruleB(id)])
    const [a, b] = env.rules
    env.atelier.workflows.delete('wf-a')
    await env.engine.saveRules({ rules: [a, { ...b, writeback: false }] })
    await env.engine.saveRules({ rules: [{ ...b, writeback: false, enabled: false }, a] })
    const reloaded = await installation(t, env)
    assert.deepEqual((await reloaded.engine.view()).rules.map(rule => [rule.id, rule.enabled, rule.writeback]),
      [[b.id, false, false], [a.id, enabled, false]])

    // Switching the stale rule on, or changing its workflows or project, still needs an eligible workflow.
    const stored = (await reloaded.engine.view()).rules
    for (const change of [...(enabled ? [] : [{ enabled: true }]), { workflowIds: ['wf-gone'] }, { workflowIds: ['wf-human'] }, { atelierProjectId: 'atelier-b' }]) {
      await assert.rejects(reloaded.engine.saveRules({ rules: [stored[0], { ...stored[1], ...change }] }), UserError)
    }
    assert.deepEqual((await reloaded.engine.view()).rules, stored)

    // The stale rule imports nothing and hands nothing down; B, switched back on, imports its own tasks.
    await reloaded.engine.saveRules({ rules: [{ ...stored[0], enabled: true }, stored[1]] })
    const run = await reloaded.engine.run('manual')
    assert.deepEqual(await owners(reloaded.engine), { 2: b.id, 3: b.id })
    if (enabled) assert.equal(run.rules[a.id].failure, 'workflow')
    assert.equal(env.atelier.taskFor('1'), undefined)

    // Repairing the rule resumes it without importing anything twice.
    await reloaded.engine.saveRules({ rules: [{ ...stored[0], enabled: true }, { ...stored[1], enabled: true, workflowIds: ['wf-b1'] }] })
    assert.equal((await reloaded.engine.run('manual')).totals.imported, 1)
    assert.deepEqual(await owners(reloaded.engine), { 1: a.id, 2: b.id, 3: b.id })
    assert.equal(env.atelier.routes.length, 3)
  }
})

test('a slow workflow repair cannot restore writeback switched off during validation', async t => {
  const atelier = fakeAtelier()
  const call = atelier.call
  let duringValidation
  atelier.call = async (path, input) => {
    if (path === 'workflow.get' && duringValidation) {
      const save = duringValidation
      duringValidation = null
      await save()
    }
    return call(path, input)
  }
  const env = await withRules(t, id => [ruleA(id), ruleB(id)], { atelier })
  const [a, b] = env.rules
  atelier.workflows.delete('wf-a')
  const readOnly = { ...b, writeback: false }
  const repaired = { ...a, workflowIds: ['wf-b1'] }
  duringValidation = () => env.engine.saveRules({ rules: [a, readOnly] })
  await assert.rejects(env.engine.saveRules({ rules: [repaired, b] }), UserError)
  const { engine } = await installation(t, env)
  assert.deepEqual((await engine.view()).rules, [a, readOnly])
  await engine.saveRules({ rules: [repaired, readOnly] })
  await engine.run('scheduled')
  atelier.taskFor('3').status = 'done'
  await engine.writebackOnly()
  assert.deepEqual(env.asana.puts, [])
})

test('options read live choices; workflows that start with a person are left out', async t => {
  const env = await installation(t)
  const accountId = await env.connect()
  const options = await env.engine.options({ accountId, workspaceGid: WORKSPACE, projectGid: PROJECT, atelierProjectId: 'atelier-b' })
  assert.deepEqual(options.atelierProjects.map(row => row.id), ['atelier-a', 'atelier-b'])
  assert.deepEqual(options.workflows.map(row => row.id), ['wf-a', 'wf-b1', 'wf-b2'])
  assert.deepEqual(options.workspaces, [{ gid: WORKSPACE, name: 'Work' }])
  assert.deepEqual(options.projects.map(row => row.gid), [PROJECT, OTHER_PROJECT])
  assert.deepEqual(options.users.map(row => row.gid), [USERS.alex, USERS.mina, USERS.other])
  assert.deepEqual(options.sections.map(row => row.name), ['To do', 'Doing', 'Review'])
})

test('preview counts new, already linked and higher-rule tasks without writing anything', async t => {
  const env = await withRules(t, id => [ruleA(id)])
  await env.engine.store.update(state => { state.ownership['1'] = { accountId: env.accountId, ruleId: env.rules[0].id, taskId: 'task-x' } })
  const before = JSON.stringify(await env.engine.store.read())
  const preview = await env.engine.preview({ rules: [...env.rules, ruleB(env.accountId)], index: 1 })
  assert.deepEqual(preview.counts, { new: 1, linked: 0, higher: 1, deferred: 0 })
  assert.deepEqual(preview.tasks.map(row => [row.gid, row.status, row.owner ?? null]), [['2', 'higher', 'Alex 全部'], ['3', 'new', null]])
  const own = await env.engine.preview({ rules: env.rules, index: 0 })
  assert.deepEqual(own.counts, { new: 1, linked: 1, higher: 0, deferred: 0 })
  assert.equal(JSON.stringify(await env.engine.store.read()), before)
  assert.equal(env.atelier.routes.length, 0)
})

test('version 1 preserves links and resumes new imports only with an eligible workflow', async t => {
  for (const workflowId of ['wf-a', undefined, 'wf-human', 'wf-gone']) {
    const env = await installation(t)
    await writeFile(join(env.dir, 'config.json'), JSON.stringify({ enabled: true, atelierProjectId: 'atelier-a', credentialName: 'ASANA_TOKEN',
      workspaceGid: WORKSPACE, assigneeEmail: 'alex@example.org', workflowId, limit: 5 }), { mode: 0o600 })
    env.asana.add(asanaTask('1', USERS.alex, SECTIONS.todo), asanaTask('2', USERS.alex, SECTIONS.doing, { memberships: [] }))
    env.atelier.links.set('1', { source: 'asana', externalId: '1', outcome: 'task', taskId: 'old-1', projectId: 'atelier-a' })
    env.atelier.tasks.set('old-1', { id: 'old-1', status: 'done' })

    if (workflowId === 'wf-a') {
      const { rules } = await env.engine.view()
      assert.equal((await env.engine.preview({ rules, index: 0 })).counts.new, 1)
    }
    const run = await env.engine.run('scheduled')
    const view = await env.engine.view()
    const [rule] = view.rules
    assert.deepEqual(view.rules.map(rule => [rule.name, rule.projectGid, rule.writeback, rule.assigneeGids]), [['指派給我的工作', null, false, [USERS.alex]]])
    assert.deepEqual(view.accounts.map(row => [row.kind, row.connected]), [['legacy', true]])
    assert.equal((await env.engine.store.read()).ownership['1'].taskId, 'old-1')
    if (workflowId !== 'wf-a') {
      assert.equal(run.rules[rule.id].failure, 'workflow')
      assert.equal(env.atelier.routes.length, 0)
      assert.equal(env.atelier.calls.includes('task.createRouted'), false)
      // A restart must preserve both the old link and the need to choose an eligible workflow.
      const { engine } = await installation(t, env)
      assert.equal((await engine.run('scheduled')).rules[rule.id].failure, 'workflow')
      // The stored rule can be paused as it is, but switching it back on needs an eligible workflow.
      await engine.saveRules({ rules: [{ ...rule, enabled: false }] })
      await assert.rejects(engine.saveRules({ rules: [rule] }), UserError)
      await engine.saveRules({ rules: [{ ...rule, workflowIds: ['wf-a'] }] })
      assert.equal((await engine.run('manual')).totals.imported, 1)
    } else {
      assert.equal(run.ok, true)
      await env.engine.saveRules({ rules: view.rules })
    }
    // The workspace-wide rule also reads tasks outside projects. Task 1 stays with its old import.
    assert.deepEqual(env.atelier.routes.map(route => [route.externalSource.externalId, route.allowedProjectIds, route.allowedWorkflowIds, route.workflowOnly]),
      [['2', ['atelier-a'], ['wf-a'], true]])
    assert.equal((await env.engine.view()).rules[0].projectGid, null)
    assert.equal((await env.engine.writebackOnly()).checked, 0)
    assert.equal((await env.engine.run('manual')).totals.imported, 0)
    assert.deepEqual(await owners(env.engine), { 1: rule.id, 2: rule.id })
  }
})

test('version 1 with a token for another person stops at reconnect instead of importing their tasks', async t => {
  const env = await installation(t, { legacyToken: () => 'legacy-token' })
  await writeFile(join(env.dir, 'config.json'), JSON.stringify({ enabled: true, atelierProjectId: 'atelier-a', credentialName: 'ASANA_TOKEN',
    workspaceGid: WORKSPACE, assigneeEmail: 'mina@example.org', workflowId: 'wf-a' }), { mode: 0o600 })
  env.asana.add(asanaTask('1', USERS.alex, SECTIONS.todo))
  const run = await env.engine.run('scheduled')
  assert.equal(Object.values(run.rules)[0].failure, 'account')
  assert.equal(env.atelier.routes.length, 0)
  assert.equal((await env.engine.view()).accounts[0].needsReconnect, true)

  // The unresolved legacy assignee must not block another account's settings.
  const id = await env.connect()
  const [legacy] = (await env.engine.view()).rules
  const paused = { ...legacy, enabled: false }
  const { rules } = await env.engine.saveRules({ rules: [legacy, ruleB(id)] })
  const readOnly = { ...rules[1], writeback: false }
  await env.engine.saveRules({ rules: [readOnly, paused] })
  const { engine } = await installation(t, env)
  assert.deepEqual((await engine.view()).rules, [readOnly, paused])
  await assert.rejects(engine.saveRules({ rules: [readOnly, legacy] }), UserError)
  await assert.rejects(engine.preview({ rules: [readOnly, paused], index: 1 }), UserError)
  assert.equal((await engine.preview({ rules: [readOnly, paused], index: 0 })).total, 0)
})

test('a host without extension secrets keeps version 1 running and refuses to connect', async t => {
  const env = await installation(t, { secrets: null })
  const view = await env.engine.view()
  assert.equal(view.supported.oauth, false)
  await assert.rejects(env.engine.saveApp({ clientId: 'client1234', clientSecret: 'secret-value-1' }), /請先更新 Atelier/)
})
