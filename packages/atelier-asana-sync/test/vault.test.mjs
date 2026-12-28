import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import manifest from '../extension.json' with { type: 'json' }
import { SECTIONS, USERS, WORKSPACE, asanaTask, installation, ruleA, ruleB } from './fake.mjs'

const alex = { gid: USERS.alex, name: 'Alex', email: 'alex@example.org' }
const mina = { gid: USERS.mina, name: 'Mina', email: 'mina@example.org' }
const tag = `<a data-asana-gid="${USERS.alex}" data-asana-type="user" href="https://app.asana.com/0/profile/${USERS.alex}">@Alex</a>`

async function vaultEnv(t, options) {
  const env = await installation(t, options)
  env.credentials.add('a', alex)
  env.credentials.add('b', mina)
  env.connectItem = async (credential, accountId) => (await env.engine.connectItem({ credential, accountId })).accounts
  env.failure = async () => Object.values((await env.engine.run('manual')).rules)[0].failure
  return env
}

test('two accounts on vault items import into their own projects, write back and read their own tags', async t => {
  const env = await vaultEnv(t)
  await env.connectItem('a')
  const [first, second] = await env.connectItem('b')
  assert.deepEqual([first, second].map(row => [row.kind, row.name, row.connected, row.needsReconnect, row.credential.name]),
    [['vault', 'Alex', true, false, 'A_ASANA_TOKEN'], ['vault', 'Mina', true, false, 'B_ASANA_TOKEN']])
  await env.engine.saveRules({ rules: [
    { ...ruleA(first.id), mentions: true, writeback: true },
    { ...ruleB(second.id), assigneeGids: [USERS.mina], statusMode: 'all', sectionGids: [], workflowIds: ['wf-b1'] }
  ] })
  env.asana.add(asanaTask('1', USERS.alex, SECTIONS.todo), asanaTask('2', USERS.mina, SECTIONS.doing),
    asanaTask('20', USERS.other, SECTIONS.doing, { created_by: { gid: USERS.other, name: 'Kai' } }))
  env.asana.comment('20', USERS.other, `${tag} please check`, '2026-12-09T23:00:00Z')
  const reads = env.credentials.reads
  const run = await env.engine.run('manual')
  assert.deepEqual([run.ok, run.totals.imported, run.totals.mentions], [true, 2, 1])
  assert.equal(env.credentials.reads - reads, 2)
  assert.deepEqual(['1', '2', '20'].map(gid => env.atelier.taskFor(gid).projectId), ['atelier-a', 'atelier-b', 'atelier-a'])
  env.atelier.taskFor('1').status = 'done'
  assert.equal((await env.engine.writebackOnly()).completed, 1)
  assert.deepEqual(env.asana.puts, [{ gid: '1', data: { completed: true } }])
  assert.doesNotMatch(JSON.stringify([await env.engine.view(), await env.engine.store.read(), [...env.secrets.values]]), /token-[ab]/)
})

test('an OAuth account switched to a vault item keeps its rules and imports, and its old grant is revoked and removed', async t => {
  const env = await vaultEnv(t)
  const accountId = await env.connect()
  await env.engine.saveRules({ rules: [{ ...ruleA(accountId), mentions: true, writeback: true }] })
  env.asana.add(asanaTask('1', USERS.alex, SECTIONS.todo), asanaTask('20', USERS.other, SECTIONS.doing, { created_by: { gid: USERS.other, name: 'Kai' } }))
  env.asana.comment('20', USERS.other, tag, '2026-12-09T23:00:00Z')
  await env.engine.run('manual')
  const before = await env.engine.store.read()

  await assert.rejects(env.connectItem('b', accountId), /另一個 Asana 帳號/)
  await assert.rejects(env.connectItem('a'), /已經連結/)
  assert.ok(env.secrets.values.has(`account-${accountId}`))
  assert.deepEqual(env.credentials.released, ['b', 'a'])

  const accounts = await env.connectItem('a', accountId)
  assert.deepEqual(accounts.map(row => [row.id, row.kind]), [[accountId, 'vault']])
  assert.deepEqual([env.asana.revoked, [...env.secrets.values.keys()]], [['refresh-1'], ['app']])
  env.asana.valid.delete('access-1')
  const run = await env.engine.run('manual')
  assert.deepEqual([run.ok, run.totals.imported, run.totals.mentions, env.atelier.routes.length], [true, 0, 0, 2])
  const after = await env.engine.store.read()
  assert.deepEqual([after.rules, after.ownership], [before.rules, before.ownership])

  // Back to OAuth: the item is no longer used.
  await env.engine.startConnect({ accountId })
  assert.equal((await env.engine.finishConnect({ code: 'good-code' })).accounts[0].kind, 'oauth')
  assert.deepEqual(env.credentials.released, ['b', 'a', 'a'])
  assert.equal((await env.engine.run('manual')).ok, true)
})

test('the version 1 account keeps its project token until an item is picked, even before its user was known', async t => {
  for (const ranBefore of [true, false]) {
    const env = await vaultEnv(t)
    await writeFile(join(env.dir, 'config.json'), JSON.stringify({ enabled: true, atelierProjectId: 'atelier-a', credentialName: 'ASANA_TOKEN',
      workspaceGid: WORKSPACE, assigneeEmail: 'alex@example.org', workflowId: 'wf-a' }), { mode: 0o600 })
    env.asana.add(asanaTask('1', USERS.alex, SECTIONS.todo))
    if (ranBefore) assert.equal((await env.engine.run('scheduled')).totals.imported, 1)
    const [{ id, kind }] = (await env.engine.view()).accounts
    assert.equal(kind, 'legacy')
    await assert.rejects(env.connectItem('b', id), /另一個 Asana 帳號/)
    await env.connectItem('a', id)
    env.asana.valid.delete('legacy-token')
    assert.equal((await env.engine.run('scheduled')).ok, true)
    assert.equal(env.atelier.routes.length, 1)
    const state = await env.engine.store.read()
    assert.deepEqual(state.rules[0].assigneeGids, [USERS.alex])
    assert.deepEqual(state.accounts[0].credentialName, undefined)
  }
})

test('a replaced value applies next round; one of another person, a refused one or a deleted item stops only its rules', async t => {
  const env = await vaultEnv(t)
  const [{ id }] = await env.connectItem('a')
  await env.engine.saveRules({ rules: [ruleA(id)] })
  assert.equal(await env.failure(), undefined)
  env.asana.valid.delete('token-a')
  assert.equal(await env.failure(), 'account')
  env.credentials.add('a', alex, 'token-new')
  assert.equal(await env.failure(), undefined)
  env.credentials.add('a', mina, 'token-mina')
  assert.equal(await env.failure(), 'account')
  env.credentials.add('a', alex, 'token-new')
  env.credentials.locked = true
  assert.equal(await env.failure(), 'vault')
  env.credentials.locked = false
  assert.equal(await env.failure(), undefined)

  env.credentials.items.delete('a')
  assert.equal(await env.failure(), 'account')
  assert.equal((await env.engine.view()).accounts[0].needsReconnect, true)
  env.credentials.add('c', alex)
  const [account] = await env.connectItem('c', id)
  assert.deepEqual([account.id, account.needsReconnect, account.credential.name], [id, false, 'C_ASANA_TOKEN'])
  assert.deepEqual(env.credentials.released, ['a'])
  assert.equal(await env.failure(), undefined)
})

test('an item without a valid token is refused and released; disconnecting releases the item and keeps the rules', async t => {
  const env = await vaultEnv(t)
  env.credentials.add('bad')
  env.credentials.add('empty', null, ' ')
  for (const id of ['bad', 'empty']) await assert.rejects(env.connectItem(id), /不是有效的 Asana 個人存取權杖/)
  await assert.rejects(env.connectItem('missing'), /重新選擇/)
  const [{ id }] = await env.connectItem('a')
  await env.engine.saveRules({ rules: [ruleA(id)] })
  const view = await env.engine.disconnect({ accountId: id })
  assert.deepEqual([view.accounts[0].connected, view.accounts[0].credential, view.accounts[0].needsReconnect, view.rules.length], [false, undefined, false, 1])
  assert.deepEqual(env.credentials.released, ['bad', 'empty', 'a'])
  assert.equal(await env.failure(), 'account')
  // Adding the same person again reconnects that account and its rules.
  assert.deepEqual((await env.connectItem('a')).map(row => [row.id, row.connected]), [[id, true]])
  assert.equal(await env.failure(), undefined)
})

test('a host without the vault picker hides it and keeps OAuth', async t => {
  const env = await installation(t, { credentials: null })
  await env.connect()
  const view = await env.engine.view()
  assert.deepEqual([view.supported.vault, view.supported.oauth, view.accounts[0].kind], [false, true, 'oauth'])
  await assert.rejects(env.engine.connectItem({ credential: 'a' }), /請先更新 Atelier/)
})

test('a lost sign-in opens the affected account once across rules and restarts, without replaying history', async t => {
  const original = await vaultEnv(t)
  const [{ id }] = await original.connectItem('a')
  await original.engine.saveRules({ rules: [ruleA(id), ruleB(id)] })
  original.asana.valid.delete('token-a')
  assert.equal(await original.failure(), 'account') // Hosts without inbox support still sync.

  const posts = []
  const restart = () => installation(t, { ...original, notifications: { post: input => posts.push(input) } })
  const env = await restart()
  await env.engine.run('scheduled')
  await env.engine.run('scheduled')
  env.credentials.add('a', alex)
  await env.engine.run('scheduled')
  env.credentials.locked = true
  await env.engine.run('scheduled')
  env.credentials.locked = false
  env.asana.fail = () => 403
  await env.engine.run('scheduled')
  assert.deepEqual(posts, [])
  env.asana.fail = () => undefined
  env.asana.valid.delete('token-a')
  await env.engine.run('scheduled')
  await env.engine.run('manual')
  const after = await restart()
  await after.engine.run('scheduled')
  assert.equal(posts.length, 1)
  assert.equal(posts[0].memberId, 'member_admin')
  assert.equal(posts[0].kind, 'reconnect')
  assert.deepEqual(posts[0].target, {
    kind: 'view', viewId: 'atelier-asana-sync.connection', params: { connectionId: id }
  })
  const [settings, destination] = manifest.contributes.views
  assert.equal(destination.id, posts[0].target.viewId)
  assert.equal(destination.slot, 'workspace.page')
  assert.equal(destination.script, settings.script)
  assert.deepEqual(destination.procedures, settings.procedures)
  assert.deepEqual(destination.hostRequests, settings.hostRequests)
  assert.doesNotMatch(JSON.stringify(posts), /token-a|A_ASANA_TOKEN|@example/)
  after.credentials.add('a', alex, 'replacement')
  await after.engine.run('scheduled')
  after.credentials.items.delete('a')
  await after.engine.run('scheduled')
  assert.equal(posts.length, 2)
  assert.notEqual(posts[0].key, posts[1].key)
})

test('an expired access token that refreshes is silent, a refused renewal posts once', async t => {
  const posts = []
  const env = await installation(t, { notifications: { post: input => posts.push(input) } })
  const id = await env.connect()
  await env.engine.saveRules({ rules: [ruleA(id)] })
  env.asana.valid.delete('access-1')
  await env.engine.run('scheduled')
  assert.deepEqual(posts, [])
  env.clock.now += 2 * 3600_000
  env.asana.fail = (method, path) => path === '/-/oauth_token' ? 400 : undefined
  await env.engine.run('scheduled')
  await env.engine.run('scheduled')
  assert.equal(posts.length, 1)
  assert.match(posts[0].body, /重新連接/)
})
