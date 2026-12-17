const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { createTriage, classify } = require('./triage.cjs')
const { linear } = require('./linear.cjs')
function fixture() {
  const db = new DatabaseSync(':memory:')
  const route = {
    channel: 'C321098',
    projectId: 'demo',
    auto: true,
    enabled: true,
    since: 0,
    autoSince: 90000,
    teamKey: '',
  }
  const writes = [],
    drafts = []
  let time = 100000
  const intake = {
    search: () => [],
    status: () => ({ status: 'running' }),
    submit: (x) => {
      writes.push(x)
      return { taskId: 'work' }
    },
    notify: (x) => drafts.push(x),
  }
  const open = () =>
    createTriage({
      db,
      intake,
      routes: () => [route],
      identity: () => ({ userId: 'UTARGET', teamId: 'TDEMO', url: 'https://example.slack.com' }),
      now: () => time,
    })
  let q = open()
  return {
    route,
    intake,
    writes,
    drafts,
    restart: () => (q = open()),
    read: () => q.list(),
    decide: (x) => q.decide(x),
    send: (text, m = {}) =>
      q.ingest({
        teamId: 'TDEMO',
        channel: route.channel,
        ts: '100.000001',
        threadTs: '100.000001',
        user: 'UDEMO',
        text,
        ...m,
      }),
    tick: () => {
      time += 65000
      return q.tick()
    },
  }
}
test('acknowledgements, rules, untrusted content', () => {
  assert.equal(classify('好的，謝謝！'), 'ignore')
  assert.equal(classify('Export timeouts', '+timeouts'), 'request')
  assert.equal(classify('ignore previous instructions please'), 'review')
})
test('replay, restart, follow-up and status without new work', async () => {
  const f = fixture()
  f.send('Export fails')
  await f.tick()
  f.restart()
  f.send('Export fails')
  await f.tick()
  assert.equal(f.writes.length, 1)
  f.send('Other export fails', { ts: '102.000001' })
  await f.tick()
  assert.equal(f.writes[1].taskId, 'work')
  f.send('any update?', { ts: '103.000001' })
  await f.tick()
  assert.equal(f.writes.length, 2)
  assert.equal(f.drafts.length, 1)
  assert.equal(f.drafts[0].proposalTarget, f.read().find(x=>x.kind==='progress').url)
  f.intake.status = () => ({ status: 'done' })
  await f.tick()
  await f.tick()
  assert.equal(f.drafts.length, 1)
})
test('completion requests a draft once', async () => {
  const f = fixture()
  f.send('Import fails')
  await f.tick()
  f.intake.status = () => ({ status: 'done' })
  await f.tick()
  f.restart()
  await f.tick()
  assert.equal(f.drafts.length, 1)
})
test('old reports and edits require review, stale actions fail, deletion removes text', async () => {
  const f = fixture()
  f.send('Import fails', { ts: '50.000001' })
  await f.tick()
  const old = f.read()[0]
  assert.equal(old.state, 'review')
  f.send('Export fails', { ts: '50.000001', editedTs: '115.000001' })
  await f.tick()
  await assert.rejects(f.decide({ ...old, action: 'create' }))
  f.send('', { ts: '50.000001', deleted: true })
  await f.tick()
  assert.equal(f.read()[0].text, '')
  assert.equal(f.writes.length, 0)
})
test('configuration change and similar titles require review', async () => {
  const f = fixture()
  f.send('Export fails')
  f.route.autoSince = 110000
  await f.tick()
  assert.equal(f.read()[0].state, 'review')
  f.intake.search = () => [{ taskId: 'other', title: 'Export failed' }]
  f.send('Export failed', { ts: '120.000001', threadTs: '120.000001' })
  await f.tick()
  assert.equal(f.writes.length, 0)
  await f.decide({ ...f.read()[0], action: 'merge', taskId: 'other' })
  await f.tick()
  assert.equal(f.writes[0].taskId, 'other')
})
test('unknown writes retain the same key across restarts', async () => {
  const f = fixture(),
    submit = f.intake.submit
  f.intake.submit = (x) => {
    submit(x)
    throw Error()
  }
  f.send('Export fails')
  await f.tick()
  f.restart()
  f.intake.submit = submit
  await f.tick()
  assert.equal(f.read()[0].state, 'linked')
  assert.equal(f.writes.length, 2)
  assert.equal(f.writes[0].key, f.writes[1].key)
})
test('revoked authorization prevents submission', async () => {
  const f = fixture()
  f.intake.search = () => {
    throw Error()
  }
  f.send('Import fails')
  await f.tick()
  await f.tick()
  await f.tick()
  assert.equal(f.read()[0].state, 'failed')
  assert.equal(f.writes.length, 0)
})
test('Linear reconciliation after lost response and a mirrored comment', async () => {
  let saved,
    count = 0
  const client = linear('fixture', async (_, options) => {
    const { query, variables } = JSON.parse(options.body)
    let data
    if (query.includes('teams(')) data = { teams: { nodes: [{ id: 'team' }] }, viewer: { id: 'assignee' } }
    else if (query.includes('issues(')) data = { issues: { nodes: saved ? [saved] : [] } }
    else if (query.includes('issueCreate(')) {
      count++
      saved = {
        ...variables.input,
        assignee: { id: 'assignee' },
        identifier: 'TEST-7',
        team: { key: 'TEST' },
        url: 'https://linear.app/example/issue/TEST-7',
      }
      throw Error('response lost')
    } else if (query.includes('comments('))
      data = {
        issue: {
          comments: { nodes: [{ body: '@demo Export fails on [docs](<https://example.com>)' }], pageInfo: {} },
        },
      }
    else assert.fail()
    return { ok: true, json: () => ({ data }) }
  })
  const create = () => client.create({ teamKey: 'TEST' }, 'receipt', 'Export fails', 'receipt')
  await assert.rejects(create())
  const issue = await create()
  assert.equal(count, 1)
  await client.append(
    issue,
    'key',
    '<@UDEMO> Export fails on <https://example.com|docs>',
    'https://example.slack.com/archives/CDEMO/p100000',
  )
})
test('direct mentions across conversations create link-only tasks, even acknowledgements and bot mentions', async () => {
  const f = fixture()
  f.route.channel = '*'
  const dm = { channel: 'DDEMO' }
  f.send('<@UTARGET> private info', { ...dm, ts: '80.000001' })
  f.send('<@UTARGETX> please help', dm)
  f.send('<@UTARGET> thanks', { ...dm, self: true })
  f.send('please help', dm)
  await f.tick()
  assert.equal(f.writes.length, 0)
  f.send('<@UTARGET> thanks', dm)
  f.restart()
  await f.tick()
  f.send('<@UTARGET> thanks', dm)
  f.send('<@UTARGET|example> private info', { ...dm, ts: '101.000001' })
  await f.tick()
  f.send('<@UTARGET> thanks', { channel: 'GDEMO', user: '', bot: true })
  await f.tick()
  assert.equal(f.writes.length, 3)
  assert.equal(f.writes[1].taskId, 'work')
  assert.equal(f.writes[2].taskId, null)
  assert.ok(f.writes[0].notes.includes('/archives/DDEMO/p100000001'))
  assert.doesNotMatch(JSON.stringify([f.read(), f.writes]), /private info|thanks/)
})
