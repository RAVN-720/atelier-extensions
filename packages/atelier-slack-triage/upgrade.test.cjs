'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { open } = require('./test-host.cjs')

// What version 1.5.0 stored after it read one mention, one channel report and one older report in the first
// slot, and one mention and one private message in the second. Written by that version's own code.
const database = `
CREATE TABLE routes(channel TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE slot_guard(id INTEGER PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE events(mid TEXT PRIMARY KEY, root TEXT NOT NULL, rev TEXT, deleted INTEGER, refs TEXT, stamp TEXT);
CREATE TABLE cases(id TEXT PRIMARY KEY,mid TEXT,root TEXT,updated INTEGER,payload TEXT);
CREATE TABLE secondary_routes(channel TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE secondary_slot_guard(id INTEGER PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE secondary_events(mid TEXT PRIMARY KEY, root TEXT NOT NULL, rev TEXT, deleted INTEGER, refs TEXT, stamp TEXT);
CREATE TABLE secondary_cases(id TEXT PRIMARY KEY,mid TEXT,root TEXT,updated INTEGER,payload TEXT);
CREATE TABLE slack_subscriptions( owner TEXT NOT NULL, project TEXT NOT NULL, channel TEXT NOT NULL, root TEXT NOT NULL, first TEXT NOT NULL, PRIMARY KEY(owner,project,channel,root));
CREATE TABLE slack_notifications( owner TEXT NOT NULL, project TEXT NOT NULL, event TEXT NOT NULL, task TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(owner,project,event));
CREATE TABLE slack_mention_sync( owner TEXT PRIMARY KEY, since INTEGER NOT NULL, synced INTEGER, retry INTEGER, error TEXT);
CREATE TABLE slack_mention_seen( owner TEXT NOT NULL, channel TEXT NOT NULL, ts TEXT NOT NULL, revision TEXT NOT NULL, PRIMARY KEY(owner,channel,ts));
CREATE TABLE slack_read_cursors ( owner TEXT NOT NULL, channel TEXT NOT NULL, root TEXT NOT NULL, low TEXT NOT NULL, high TEXT NOT NULL DEFAULT '', cursor TEXT NOT NULL DEFAULT '', due INTEGER NOT NULL DEFAULT 0, synced INTEGER, error TEXT, manual INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(owner,channel,root));
CREATE TABLE slack_envelopes ( owner TEXT NOT NULL, event TEXT NOT NULL, received INTEGER NOT NULL, PRIMARY KEY(owner,event));
CREATE TABLE slack_read_limits ( owner TEXT NOT NULL, method TEXT NOT NULL, retry INTEGER NOT NULL, PRIMARY KEY(owner,method));
CREATE TABLE secondary_slack_subscriptions( owner TEXT NOT NULL, project TEXT NOT NULL, channel TEXT NOT NULL, root TEXT NOT NULL, first TEXT NOT NULL, PRIMARY KEY(owner,project,channel,root));
CREATE TABLE secondary_slack_notifications( owner TEXT NOT NULL, project TEXT NOT NULL, event TEXT NOT NULL, task TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(owner,project,event));
CREATE TABLE secondary_slack_mention_sync( owner TEXT PRIMARY KEY, since INTEGER NOT NULL, synced INTEGER, retry INTEGER, error TEXT);
CREATE TABLE secondary_slack_mention_seen( owner TEXT NOT NULL, channel TEXT NOT NULL, ts TEXT NOT NULL, revision TEXT NOT NULL, PRIMARY KEY(owner,channel,ts));
CREATE TABLE secondary_slack_read_cursors ( owner TEXT NOT NULL, channel TEXT NOT NULL, root TEXT NOT NULL, low TEXT NOT NULL, high TEXT NOT NULL DEFAULT '', cursor TEXT NOT NULL DEFAULT '', due INTEGER NOT NULL DEFAULT 0, synced INTEGER, error TEXT, manual INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(owner,channel,root));
CREATE TABLE secondary_slack_envelopes ( owner TEXT NOT NULL, event TEXT NOT NULL, received INTEGER NOT NULL, PRIMARY KEY(owner,event));
CREATE TABLE secondary_slack_read_limits ( owner TEXT NOT NULL, method TEXT NOT NULL, retry INTEGER NOT NULL, PRIMARY KEY(owner,method));
CREATE TABLE secondary_dm_sync( owner TEXT PRIMARY KEY, since INTEGER NOT NULL, synced INTEGER, retry INTEGER, error TEXT);
CREATE TABLE secondary_dm_heads( owner TEXT NOT NULL, channel TEXT NOT NULL, ts TEXT NOT NULL, root TEXT NOT NULL, due INTEGER, PRIMARY KEY(owner,channel));
CREATE TABLE secondary_dm_drafts( owner TEXT NOT NULL, id TEXT NOT NULL, task TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(owner,id));
CREATE INDEX by_thread ON events(root);
CREATE INDEX by_message ON cases(mid);
CREATE INDEX by_root ON cases(root);
CREATE INDEX secondary_by_thread ON secondary_events(root);
CREATE INDEX secondary_by_message ON secondary_cases(mid);
CREATE INDEX secondary_by_root ON secondary_cases(root);
CREATE INDEX slack_read_due ON slack_read_cursors(owner,channel,due,root);
CREATE INDEX slack_envelope_age ON slack_envelopes(received);
CREATE INDEX secondary_slack_read_due ON secondary_slack_read_cursors(owner,channel,due,root);
CREATE INDEX secondary_slack_envelope_age ON secondary_slack_envelopes(received);
INSERT INTO routes VALUES('*','{"unified":true,"channel":"*","projectId":"first","workflowId":"","teamKey":"","owner":"","rules":"","days":1,"auto":true,"enabled":true,"binding":{"teamId":"TALPHA","userId":"UALPHA","host":"alpha.slack.com","projectId":"first"},"since":1779913600000,"autoSince":1780000000000}');
INSERT INTO routes VALUES('C100001','{"unified":false,"channel":"C100001","projectId":"second","workflowId":"","teamKey":"","owner":"","rules":"","days":30,"auto":true,"enabled":true,"binding":{"teamId":"TALPHA","userId":"UALPHA","host":"alpha.slack.com","projectId":"second"},"since":1777408000000,"autoSince":1780000000000}');
INSERT INTO slot_guard VALUES(1,'{"teamId":"TALPHA","userId":"UALPHA","host":"alpha.slack.com"}');
INSERT INTO events VALUES('TALPHA:C100001:1779900000.000000','TALPHA:C100001:1779900000.000000','1779900000.000000',0,'[]','880df997b6beaaddbe79bb3562dcbf2a6b8d82d84ea666a5b31defa9762640bc');
INSERT INTO events VALUES('TALPHA:C100001:1780000059.002000','TALPHA:C100001:1780000059.002000','1780000059.002000',0,'[]','f7ade2330b4e4106e507d2e9a148ee555d1b900af0797ff4e5c230628628adf2');
INSERT INTO cases VALUES('e5746aa4be8736a96ea5348fc5d58acf','TALPHA:C100001:1779900000.000000','TALPHA:C100001:1779900000.000000',1780000160000,'{"id":"e5746aa4be8736a96ea5348fc5d58acf","mid":"TALPHA:C100001:1779900000.000000","root":"TALPHA:C100001:1779900000.000000","channel":"C100001","routeKey":"C100001","projectId":"second","url":"https://alpha.slack.com/archives/C100001/p1779900000000000?thread_ts=1779900000.000000","createdAt":1779900000000,"revision":2,"title":"Please add a print button","text":"Please add a print button","kind":"request","stamp":"880df997b6beaaddbe79bb3562dcbf2a6b8d82d84ea666a5b31defa9762640bc","state":"review","intent":null,"attempts":0,"auto":false,"reason":"請確認是否開票或追加。","retryAt":1780000015000,"candidates":[],"reply":"","updatedAt":1780000160000}');
INSERT INTO cases VALUES('de1e59bce137f74b93905e90459314f7','TALPHA:C100001:1780000059.002000','TALPHA:C100001:1780000059.002000',1780000260000,'{"id":"de1e59bce137f74b93905e90459314f7","mid":"TALPHA:C100001:1780000059.002000","root":"TALPHA:C100001:1780000059.002000","channel":"C100001","routeKey":"C100001","projectId":"second","url":"https://alpha.slack.com/archives/C100001/p1780000059002000?thread_ts=1780000059.002000","createdAt":1780000059002,"revision":3,"title":"The export fails with an error","text":"The export fails with an error","kind":"request","stamp":"f7ade2330b4e4106e507d2e9a148ee555d1b900af0797ff4e5c230628628adf2","state":"linked","intent":null,"attempts":0,"auto":true,"reason":"已建立任務","retryAt":0,"candidates":[],"reply":"","updatedAt":1780000260000,"taskId":"task-4"}');
INSERT INTO secondary_routes VALUES('*','{"unified":true,"channel":"*","projectId":"third","workflowId":"","teamKey":"","owner":"","rules":"","days":1,"auto":true,"enabled":true,"binding":{"teamId":"TBETA","userId":"UBETA","host":"beta.slack.com","projectId":"third"},"since":1779913600000,"autoSince":1780000000000}');
INSERT INTO secondary_routes VALUES('dm','{"unified":true,"channel":"dm","projectId":"third","workflowId":"","teamKey":"","owner":"","rules":"","days":1,"auto":true,"enabled":true,"binding":{"teamId":"TBETA","userId":"UBETA","host":"beta.slack.com","projectId":"third"},"dmOwner":"TBETA:UBETA","since":1779913600000,"autoSince":1780000000000}');
INSERT INTO secondary_slot_guard VALUES(1,'{"teamId":"TBETA","userId":"UBETA","host":"beta.slack.com"}');
INSERT INTO slack_subscriptions VALUES('TALPHA:UALPHA','first','C200002','1780000059.001000','1780000059.001000');
INSERT INTO slack_notifications VALUES('TALPHA:UALPHA','first','slack:TALPHA:UALPHA:C200002:1780000059.001000','task-1','{"id":"slack:TALPHA:UALPHA:C200002:1780000059.001000","unified":true,"kind":"mention","routeKey":"*","channel":"C200002","projectId":"first","taskId":"task-1","title":"Slack 討論串 · 2026-05-28 20:27 UTC","url":"https://alpha.slack.com/archives/C200002/p1780000059001000","createdAt":1780000059001,"updatedAt":1780000059001,"revision":1,"state":"linked","text":"","reply":""}');
INSERT INTO slack_mention_sync VALUES('TALPHA:UALPHA:own',1779913600000,1780000360000,NULL,NULL);
INSERT INTO slack_mention_sync VALUES('TALPHA:UALPHA',1779913600000,1780000360000,NULL,NULL);
INSERT INTO slack_mention_seen VALUES('TALPHA:UALPHA','C200002','1780000059.001000','1780000059.001000');
INSERT INTO slack_read_cursors VALUES('TALPHA:UALPHA','C100001','','1780000360.000000','','',1780000420000,1780000360000,NULL,0);
INSERT INTO slack_read_cursors VALUES('TALPHA:UALPHA','C100001','1779900000.000000','1780000360.000000','','',1780000660000,1780000360000,NULL,0);
INSERT INTO slack_read_cursors VALUES('TALPHA:UALPHA','C200002','1780000059.001000','1780000160.000000','','',1780000460000,1780000160000,NULL,0);
INSERT INTO slack_read_cursors VALUES('TALPHA:UALPHA','C100001','1780000059.002000','1780000160.000000','','',1780000460000,1780000160000,NULL,0);
INSERT INTO secondary_slack_subscriptions VALUES('TBETA:UBETA','third','C300003','1780000059.003000','1780000059.003000');
INSERT INTO secondary_slack_notifications VALUES('TBETA:UBETA','third','slack:TBETA:UBETA:C300003:1780000059.003000','task-2','{"id":"slack:TBETA:UBETA:C300003:1780000059.003000","unified":true,"kind":"mention","routeKey":"*","channel":"C300003","projectId":"third","taskId":"task-2","title":"Slack 討論串 · 2026-05-28 20:27 UTC","url":"https://beta.slack.com/archives/C300003/p1780000059003000","createdAt":1780000059003,"updatedAt":1780000059003,"revision":1,"state":"linked","text":"","reply":""}');
INSERT INTO secondary_slack_notifications VALUES('TBETA:UBETA','third','slack-dm-1ba57b9d6b94154bab836a3ffdb56e76e4b1dddf939535bfac9efff787a354b1','task-3','{"id":"slack-dm-1ba57b9d6b94154bab836a3ffdb56e76e4b1dddf939535bfac9efff787a354b1","unified":true,"kind":"dm","routeKey":"dm","channel":"D400004","projectId":"third","taskId":"task-3","title":"Slack 私訊 · 2026-05-28 20:27 UTC","url":"https://beta.slack.com/archives/D400004/p1780000059004000","createdAt":1780000059004,"updatedAt":1780000059004,"revision":1,"state":"linked","text":"","reply":""}');
INSERT INTO secondary_slack_mention_sync VALUES('TBETA:UBETA:own',1779913600000,1780000360000,NULL,NULL);
INSERT INTO secondary_slack_mention_sync VALUES('TBETA:UBETA',1779913600000,1780000360000,NULL,NULL);
INSERT INTO secondary_slack_mention_seen VALUES('TBETA:UBETA','C300003','1780000059.003000','1780000059.003000');
INSERT INTO secondary_slack_read_cursors VALUES('TBETA:UBETA','C300003','1780000059.003000','1780000160.000000','','',1780000460000,1780000160000,NULL,0);
INSERT INTO secondary_dm_sync VALUES('TBETA:UBETA',1780000000000,1780000360000,NULL,NULL);
`
const secrets = {
  "connection": {
    "teamId": "TALPHA",
    "userId": "UALPHA",
    "url": "https://alpha.slack.com/",
    "userToken": "alpha",
    "who": null
  },
  "secondary-connection": {
    "teamId": "TBETA",
    "userId": "UBETA",
    "url": "https://beta.slack.com/",
    "userToken": "beta",
    "who": null
  },
  "secondary-dm-connection": {
    "teamId": "TBETA",
    "userId": "UBETA",
    "url": "https://beta.slack.com/",
    "userToken": "beta"
  }
}
const said = [
  {"to": "alpha", "channel": "C100001", "text": "Please add a print button", "user": "UOTHER", "ts": "1779900000.000000"},
  {"to": "alpha", "channel": "C200002", "text": "<@UALPHA> please check the draft", "user": "UOTHER", "ts": "1780000059.001000"},
  {"to": "alpha", "channel": "C100001", "text": "The export fails with an error", "user": "UOTHER", "ts": "1780000059.002000"},
  {"to": "beta", "channel": "C300003", "text": "<@UBETA> please check the numbers", "user": "UOTHER", "ts": "1780000059.003000"},
  {"to": "beta", "channel": "D400004", "text": "Are you around?", "user": "UOTHER", "ts": "1780000059.004000"},
]
const tasks = [
  {"taskId": "task-1", "projectId": "first", "status": "in_progress", "title": "Slack 討論串 · 2026-05-28 20:27 UTC", "scope": "https://alpha.slack.com/archives/C200002/p1780000059001000"},
  {"taskId": "task-2", "projectId": "third", "status": "in_progress", "title": "Slack 討論串 · 2026-05-28 20:27 UTC", "scope": "https://beta.slack.com/archives/C300003/p1780000059003000"},
  {"taskId": "task-3", "projectId": "third", "status": "in_progress", "title": "Slack 私訊 · 2026-05-28 20:27 UTC", "scope": "https://beta.slack.com/archives/D400004/p1780000059004000"},
  {"taskId": "task-4", "projectId": "second", "status": "in_progress", "title": "The export fails with an error"},
]
const events = [
  ["event|first|slack:TALPHA:UALPHA:C200002:1780000059.001000", {"taskId": "task-1", "action": "created"}],
  ["event|third|slack:TBETA:UBETA:C300003:1780000059.003000", {"taskId": "task-2", "action": "created"}],
  ["event|third|slack-dm-1ba57b9d6b94154bab836a3ffdb56e76e4b1dddf939535bfac9efff787a354b1", {"taskId": "task-3", "action": "created"}],
  ["submit|second|triage-0c6c41657f938c7cb1c229f3bf2c24b9c94ee402a228f0515fb11dc0a126610f", {"taskId": "task-4", "action": "created"}],
]

test('version 1.5.0 data keeps its routes and history, sends nothing twice and goes on after a vault item replaces the token', async (t) => {
  const db = new DatabaseSync(':memory:')
  db.exec(database)
  const f = open(t, {
    db,
    secrets: structuredClone(secrets),
    granted: ['first', 'second', 'third'],
    tasks: structuredClone(tasks),
    events,
  })
  f.time = 1780000360000
  f.said.push(...said)
  const read = async () => (await f.commands.list()).connections
  const [one, two] = await read()
  assert.deepEqual([one.id, two.id], ['primary', 'secondary'])
  assert.deepEqual(
    [one, two].map((c) => c.routes.map((r) => [r.channel, r.projectId, r.enabled])),
    [
      [['*', 'first', true], ['C100001', 'second', true]],
      [['*', 'third', true], ['dm', 'third', true]],
    ],
  )
  // Its history stays in the store.
  const count = (table) => db.prepare('SELECT count(*) AS n FROM ' + table).get().n
  assert.deepEqual(
    ['cases', 'events', 'slack_notifications', 'secondary_slack_notifications'].map(count),
    [2, 2, 1, 2],
  )

  await f.read()
  await f.read(4000000)
  assert.equal(f.delivered().length, events.length)
  assert.equal(f.notes.length, 0)
  assert.deepEqual(f.secrets, secrets)

  await f.commands.connect({ slot: 'primary', credential: 'alpha' })
  assert.deepEqual(Object.keys(f.secrets), ['secondary-connection', 'secondary-dm-connection'])
  await f.commands.connect({ slot: 'secondary', credential: 'beta' })
  await f.commands.connect({ slot: 'secondary', field: 'dm', credential: 'beta' })
  assert.deepEqual(f.secrets, {})
  f.restart()
  await f.read()
  assert.equal(f.delivered().length, events.length)

  f.say('alpha', 'C200002', 'One more thing', { thread_ts: said[1].ts })
  f.say('alpha', 'C100001', 'The import fails too')
  f.say('beta', 'D400004', 'Thanks')
  await f.read()
  await f.read()
  assert.deepEqual(
    f.delivered().slice(events.length).map(([kind, project]) => [kind, project]).sort(),
    [['event', 'first'], ['event', 'second'], ['event', 'third']],
  )
  // The reply joined the task that has its thread, and the private message the task of its conversation.
  assert.equal(f.tasks.length, tasks.length + 1)
  assert.equal(f.routed.find((x) => x.target.includes('D400004')).taskId, 'task-3')
  assert.deepEqual((await read()).map((c) => c.sync.error), [null, null])
  assert.deepEqual(['cases', 'slack_notifications', 'secondary_slack_notifications'].map(count), [2, 3, 3])

  // Its routes take a new project like any other.
  await f.commands.route({ ...one.routes[0], slot: 'primary', projectId: 'third' })
  f.say('alpha', 'C200002', 'And another', { thread_ts: said[1].ts })
  f.say('alpha', 'C200009', '<@UALPHA> a new topic')
  await f.read()
  await f.read()
  assert.deepEqual(f.delivered().slice(-2).map(([, project]) => project).sort(), ['first', 'third'])
})

// What version 1.6.0 stored for a connection that also wrote Linear issues: a vault item for the Linear key,
// a channel whose reports waited for review with a Linear team, and one that opened tasks by itself.
const linked = {
  id: 'c1',
  mid: 'TALPHA:C100003:1780000059.002000',
  root: 'TALPHA:C100003:1780000059.002000',
  channel: 'C100003',
  routeKey: 'C100003',
  projectId: 'second',
  url: 'https://alpha.slack.com/archives/C100003/p1780000059002000?thread_ts=1780000059.002000',
  createdAt: 1780000059002,
  revision: 3,
  title: 'The export fails with an error',
  text: 'The export fails with an error',
  kind: 'request',
  state: 'linked',
  taskId: 'task-4',
  ticket: 'CASE-7',
  updatedAt: 1780000260000,
}
const waiting = {
  ...linked,
  id: 'c2',
  mid: 'TALPHA:C100001:1780000060.000000',
  root: 'TALPHA:C100001:1780000060.000000',
  channel: 'C100001',
  routeKey: 'C100001',
  url: 'https://alpha.slack.com/archives/C100001/p1780000060000000?thread_ts=1780000060.000000',
  state: 'review',
  taskId: null,
  ticket: null,
}
const binding = { teamId: 'TALPHA', userId: 'UALPHA', host: 'alpha.slack.com' }
const route = (channel, more) =>
  JSON.stringify({
    channel,
    projectId: 'second',
    workflowId: '',
    teamKey: '',
    owner: '',
    rules: '',
    days: 30,
    auto: true,
    enabled: true,
    binding: { ...binding, projectId: 'second' },
    since: 1777408000000,
    autoSince: 1780000000000,
    ...more,
  })

test('version 1.6.0 data: Linear is let go, a review channel waits to be enabled again, old tasks still get their replies', async (t) => {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE connections(id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE s1_routes(channel TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE s1_slot_guard(id INTEGER PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE s1_cases(id TEXT PRIMARY KEY,mid TEXT,root TEXT,updated INTEGER,payload TEXT);
    CREATE TABLE s1_events(mid TEXT PRIMARY KEY, root TEXT NOT NULL, rev TEXT, deleted INTEGER, refs TEXT, stamp TEXT);`)
  db.prepare('INSERT INTO connections VALUES(?,?)').run(
    's1',
    JSON.stringify({ items: { user: 'alpha', linear: 'linear' }, who: { id: 'person', org: 'org' } }),
  )
  db.prepare('INSERT INTO s1_slot_guard VALUES(1,?)').run(JSON.stringify(binding))
  db.prepare('INSERT INTO s1_routes VALUES(?,?)').run('C100001', route('C100001', { auto: false, teamKey: 'CASE', rules: '+fails' }))
  db.prepare('INSERT INTO s1_routes VALUES(?,?)').run('C100003', route('C100003', { teamKey: 'CASE' }))
  for (const x of [linked, waiting]) {
    db.prepare('INSERT INTO s1_cases VALUES(?,?,?,?,?)').run(x.id, x.mid, x.root, x.updatedAt, JSON.stringify(x))
    db.prepare("INSERT INTO s1_events VALUES(?,?,?,0,'[]','')").run(x.mid, x.root, x.mid.split(':')[2])
  }
  const f = open(t, {
    db,
    granted: ['second'],
    tasks: [{ taskId: 'task-4', projectId: 'second', status: 'in_progress', title: linked.title }],
  })
  f.time = 1780000360000
  f.said.push(
    { to: 'alpha', channel: 'C100003', text: linked.text, user: 'UOTHER', ts: '1780000059.002000' },
    { to: 'alpha', channel: 'C100001', text: waiting.text, user: 'UOTHER', ts: '1780000060.000000' },
  )
  const [one] = (await f.commands.list()).connections
  assert.deepEqual(Object.keys(one.credentials), ['user', 'app', 'dm'])
  assert.deepEqual(
    one.routes.map((r) => [r.channel, r.enabled, !!r.held]),
    [['C100001', false, true], ['C100003', true, false]],
  )
  assert.match(one.sync.error, /重新啟用/)
  assert.deepEqual(one.routes.map((r) => Object.keys(r).filter((k) => /team|owner|rules|auto/.test(k))), [[], []])

  // A reply to the task the old version opened reaches that task; the paused channel sends nothing.
  f.say('alpha', 'C100003', 'Also for CSV', { thread_ts: '1780000059.002000' })
  f.say('alpha', 'C100001', 'The import fails')
  await f.read()
  await f.read()
  assert.deepEqual(f.routed.map((x) => [x.projectId, x.taskId]), [['second', 'task-4']])
  assert(f.grants.has('second'))

  // Enabling it again sends what arrives from then on.
  await f.commands.route({ slot: 's1', channel: 'C100001', projectId: 'second', enabled: true })
  f.say('alpha', 'C100001', 'The print button fails')
  await f.read()
  await f.read()
  assert.deepEqual(f.routed.map((x) => x.projectId), ['second', 'second'])
  assert.match(f.routed.at(-1).target, /C100001/)

  // The Linear vault item goes with the next change; the history stays.
  assert.deepEqual(f.released, [])
  await f.commands.connect({ slot: 's1', credential: 'alpha' })
  assert.deepEqual(f.released, ['linear'])
  assert.deepEqual(JSON.parse(db.prepare("SELECT data FROM connections WHERE id='s1'").get().data), { items: { user: 'alpha' } })
  assert.equal(db.prepare('SELECT count(*) AS n FROM s1_cases').get().n, 2)
})
