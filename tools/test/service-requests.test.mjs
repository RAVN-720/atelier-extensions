import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createRequire } from 'node:module'
import { allowed } from '../../service/requests.cjs'
const require = createRequire(import.meta.url)

function fixture(t, name = 'notion-sync') {
  const origin = { projectId: 'studio', taskId: 'task1', project: 'Design', task: 'Review' }
  const f = { origin, calls: [], resumed: [], account: 'user1', label: 'Casey', credential: 'grant1' }
  const id = 'atelier-' + name
  const commands = {}
  const workspace = {
    currentTask() { if (!f.origin) throw new Error('missing task'); return f.origin },
    verify(input) { if (f.stopped || input.projectId !== 'studio') throw new Error('task not active') },
    fromOwnView: () => f.view,
    resume: (who, text) => f.resumed.push({ who, text }),
    openStore: () => f.db = new DatabaseSync(':memory:'),
  }
  const context = { id, workspace, commands: {
    ValidationError: class extends Error {},
    register: (name, fn) => { commands[name.slice(id.length + 1)] = fn },
  } }
  const connections = () => [
    { account: f.account, label: f.label, credential: f.credential, projectId: 'studio' },
  ]
  const dir = '../../packages/' + id + '/'
  let stop
  if (['google-calendar', 'slides-sync'].includes(name)) {
    const grant = { provider: 'google', account: f.account, scopes: [require(dir + 'operations.cjs').scope], token: 'private-key' }
    workspace.credentials = { describe: () => ({ available: true, projectId: 'studio' }) }
    workspace.oauth = { connection: () => grant, accessToken: async () => grant }
    stop = require(dir + 'google-service.cjs').googleService(context, connections).dispose
  } else {
    stop = require(dir + 'operations.cjs').register(context, connections, async () => 'Bearer private-key')
  }
  f.call = (name, input) => commands[name](input)
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    f.calls.push({ url: String(url), ...init })
    if (f.fail) throw Error('private-key')
    return Response.json({ ok: true, data: { id: 'new' } })
  })
  t.after(stop)
  return f
}

test('service settings cannot list or decide requests reserved for Outbox', () => {
  for (const name of ['asana-sync', 'github-pr', 'google-calendar', 'linear-tools', 'notion-sync', 'slack-triage', 'slides-sync']) {
    const id = 'atelier-' + name
    const { contributes } = require('../../packages/' + id + (name === 'asana-sync' ? '/extension.json' : '/package.json'))
    const settings = contributes.views.filter(view => view.slot === 'settings.page')
    assert.ok(settings.length, id)
    for (const op of ['requests', 'review']) {
      const command = id + '.' + op
      if (name !== 'asana-sync') assert.ok(contributes.commands.includes(command), command)
      for (const view of settings) assert.ok(!view.procedures.includes(command), command)
    }
  }
})

test('project and credential scopes both apply', () => {
  const check = (item, projects) => allowed({ credentials: { describe: () => item } }, { projectId: 'a' }, 'grant', projects)
  assert.equal(check(null), false)
  assert.equal(check({ available: true, scope: 'project', projectId: 'b' }), false)
  assert.equal(check({ available: false, scope: 'global' }), false)
  assert.equal(check({ available: true, scope: 'global' }, ['b']), false)
  assert.equal(check({ available: true, scope: 'project', projectId: 'a' }, ['a']), true)
})

const example = { operation: 'pages.create', key: 'make', body: { parent: { page_id: 'page-1' } } }

test('task cannot act as Outbox, change targets, replay, or retrieve another task’s result', async t => {
  const f = fixture(t)
  const discover = await f.call('agent.operations')
  assert.deepEqual(discover.accounts, [{ account: 'user1', label: 'Casey' }])
  assert.equal(JSON.stringify(discover).includes('grant1'), false)
  for (const bad of [
    { operation: 'https://example.invalid' },
    { operation: 'pages.get', path: { page: '..' } },
    { operation: 'pages.get', path: { page: 'other/%2e' } },
    { query: { token: 'bad' } }, { body: { _method: 'DELETE' } }, { account: 'unknown' },
  ]) await assert.rejects(f.call('agent.request', { ...example, ...bad }))
  const proposal = await f.call('agent.request', example)
  const { id } = proposal
  assert.equal(proposal.state, 'pending')
  assert.deepEqual(await f.call('agent.request', example), proposal)
  await assert.rejects(f.call('agent.request', { ...example, body: {} }))
  await assert.rejects(f.call('requests'))
  await assert.rejects(f.call('review', { id, approve: true }))
  f.view = true
  const [pending] = await f.call('requests')
  assert.equal(pending.projectId, f.origin.projectId)
  assert.equal(pending.taskId, f.origin.taskId)
  assert.ok(Number.isSafeInteger(pending.createdAt) && pending.createdAt > 0)
  assert.deepEqual(pending.request.body, example.body)
  await assert.rejects(f.call('review', { id, approve: true, body: {} }))
  f.credential = 'different'
  await assert.rejects(f.call('review', { id, approve: true }))
  f.credential = 'grant1'
  f.stopped = true
  await assert.rejects(f.call('review', { id, approve: true }))
  f.stopped = false
  assert.equal(f.calls.length, 0)
  const answers = await Promise.allSettled([1,2].map(() => f.call('review', { id, approve: true })))
  assert.equal(answers.filter(a => a.status === 'fulfilled').length, 1)
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].url, 'https://api.notion.com/v1/pages')
  assert.deepEqual(JSON.parse(f.calls[0].body), example.body)
  assert.equal(f.calls[0].redirect, 'error')
  assert.equal(f.calls[0].headers.authorization, 'Bearer private-key')
  assert.deepEqual(await f.call('requests'), [])
  assert.equal(f.resumed.length, 1)
  assert.equal((await f.call('agent.result', { id })).result.data.id, 'new')
  f.origin = { ...f.origin, taskId: 'other' }
  await assert.rejects(f.call('agent.result', { id }))
  f.origin = { ...f.origin, projectId: 'other' }
  assert.deepEqual((await f.call('agent.operations')).accounts, [])
})

test('reject and lost response never send twice or echo an error', async t => {
  const f = fixture(t)
  f.view = true
  const declined = await f.call('agent.request', example)
  await f.call('review', { id: declined.id, approve: false })
  assert.equal((await f.call('agent.request', example)).state, 'rejected')
  assert.equal(f.calls.length, 0)
  f.fail = true
  const { id } = await f.call('agent.request', { ...example, key: 'other' })
  await f.call('review', { id, approve: true })
  await assert.rejects(f.call('review', { id, approve: true }))
  assert.deepEqual(await f.call('agent.result', { id }), { id, state: 'uncertain' })
  assert.equal(f.calls.length, 1)
})

for (const [name, operation, path, url] of [
  ['linear-tools', 'issues.create', {}, 'https://api.linear.app/graphql'],
  ['github-pr', 'issues.create', { owner: 'atelier', repo: 'sample' }, 'https://api.github.com/repos/atelier/sample/issues'],
  ['asana-sync', 'tasks.create', {}, 'https://app.asana.com/api/1.0/tasks'],
  ['slack-triage', 'reactions.add', {}, 'https://slack.com/api/reactions.add'],
]) test(name + ' submits only the reviewed route on the provider', async t => {
  const f = fixture(t, name)
  const { id } = await f.call('agent.request', { key: 'one', operation, path, body: {} })
  assert.equal(f.calls.length, 0)
  f.view = true
  assert.equal((await f.call('review', { id, approve: true })).state, 'completed')
  assert.equal(f.calls[0].url, url)
  assert.equal(f.calls[0].method, 'POST')
  if (name === 'linear-tools') assert.match(f.calls[0].body, /issueCreate/)
})

for (const name of ['asana-sync', 'github-pr', 'slack-triage', 'linear-tools', 'notion-sync', 'google-calendar', 'slides-sync']) {
  test(name + ' runs only known reads immediately and never queues them', async t => {
    const f = fixture(t, name)
    const { operations } = await f.call('agent.operations')
    const queries = ['viewer', 'teams', 'users', 'states', 'labels', 'cycles', 'issues.get', 'issues.list',
      'projects.get', 'projects.list', 'search', 'dataSources.query', 'freebusy.query']
    let reads = 0, writes = 0
    for (const { operation, method, path, body } of operations) {
      const input = { operation, key: operation, path: Object.fromEntries(path.map(key => [key, 'sample'])), ...(body && { body: {} }) }
      const read = method === 'GET' || (method === 'POST' && queries.includes(operation))
      f.view = false
      const response = await f.call('agent.request', input)
      f.view = true
      if (read) {
        reads++
        assert.equal(response.state, 'completed', operation)
        assert.equal(response.result.data.id, 'new')
        assert.deepEqual(await f.call('agent.request', input), response)
        assert.deepEqual(await f.call('requests'), [])
      } else {
        writes++
        assert.equal(response.state, 'pending', operation)
        await f.call('review', { id: response.id, approve: false })
      }
      assert.equal(f.calls.length, reads)
      assert.equal(f.resumed.length, writes)
    }
    assert.ok(reads && writes)
  })
}

for (const revoked of [false, true]) test('pre-upgrade Slack reads are claimed once, respecting revocation ' + revoked, async t => {
  const f = fixture(t, 'slack-triage')
  const request = { operation: 'conversations.replies', path: {}, query: { channel: 'C1', ts: '123.456' } }
  const { id } = await f.call('agent.request', { ...request, key: 'thread' })
  f.db.prepare("UPDATE service_requests SET state='pending', payload=?, result=NULL WHERE id=?").run(JSON.stringify(request), id)
  f.calls.length = 0
  const write = await f.call('agent.request', { operation: 'chat.postMessage', key: 'post', body: {} })
  if (revoked) f.credential = 'changed'
  f.view = true
  for (const rows of await Promise.all([f.call('requests'), f.call('requests')])) assert.deepEqual(rows.map(r => r.id), [write.id])
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.resumed.length, 1)
  assert.equal(f.calls.length, revoked ? 0 : 1)
  assert.equal((await f.call('agent.result', { id })).state, revoked ? 'refused' : 'completed')
})
