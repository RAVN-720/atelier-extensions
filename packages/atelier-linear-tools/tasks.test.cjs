'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { activate } = require('./index.cjs')

// A fictional Linear workspace: two people, one team, and the issues created through it.
const northProject = '00000000-0000-4000-8000-000000000009'
function linearServer(f) {
  return async (url, init) => {
    assert.equal(String(url), 'https://api.linear.app/graphql')
    const { query, variables } = JSON.parse(init.body)
    const key = init.headers.authorization
    f.linearCalls.push(query.split('{')[0].trim() || query.slice(0, 20))
    if (f.offline) throw new TypeError('fetch failed')
    const person = f.people[key]
    f.callKeys.push(key)
    if (!person) return new Response('', { status: 401 })
    const data = (() => {
      if (query.startsWith('query { viewer'))
        return { viewer: { ...person, active: true, organization: { id: 'org-1', name: 'Northwind' } } }
      const pageInfo = { hasNextPage: false, endCursor: null }
      if (query.includes('teams(first:50'))
        return { teams: { nodes: [{ key: 'ENG', name: 'Engineering' }, { key: 'OPS', name: 'Operations' }], pageInfo } }
      if (query.includes('teams(filter')) {
        const id = { ENG: 'team-1', OPS: 'team-2' }[variables.key]
        const projects = { nodes: variables.key === 'OPS' ? [{ id: northProject, name: 'Reports' }] : [], pageInfo }
        return { teams: { nodes: id ? [{ id, projects: query.includes('projects(') ? projects : undefined }] : [] }, viewer: { id: person.id } }
      }
      if (query.includes('user(id')) return { user: { id: variables.id, active: true } }
      if (query.includes('issue(id')) return { issue: f.issues.find((x) => x.identifier === variables.id) || null }
      if (query.includes('$filter:IssueFilter')) {
        const { team, title, project } = variables.filter
        return { issues: { nodes: f.issues.filter(x => x.team.key === team.key.eq && (!project || x.project?.id === project.id.eq) &&
          x.title.toLowerCase().includes(title.containsIgnoreCase.toLowerCase())) } }
      }
      if (query.includes('issues(filter:{id'))
        return { issues: { nodes: f.issues.filter((x) => x.id === variables.id) } }
      if (query.includes('issueCreate')) {
        const { id, title, description } = variables.input
        const team = variables.input.teamId === 'team-2' ? 'OPS' : 'ENG'
        const issue = {
          project: { id: variables.input.projectId },
          id,
          identifier: team + '-' + (f.issues.length + 1),
          url: `https://linear.app/northwind/issue/${team}-${f.issues.length + 1}/x`,
          title,
          description,
          team: { key: team },
          state: { type: 'unstarted' },
        }
        f.issues.push(issue)
        if (f.loseCreate) {
          f.loseCreate = false
          throw new TypeError('connection reset')
        }
        return { issueCreate: { success: true, issue: { id } } }
      }
      throw new Error('unexpected query ' + query)
    })()
    return Response.json({ data })
  }
}

function open(t) {
  const f = {
    db: new DatabaseSync(':memory:'),
    vault: { north: 'lin_north', other: 'lin_other' },
    people: { lin_north: { id: 'user-1', name: 'Mira' }, lin_other: { id: 'user-2', name: 'Ola' } },
    issues: [
      {
        id: 'issue-7',
        identifier: 'ENG-7',
        url: 'https://linear.app/northwind/issue/ENG-7/export-fails',
        title: 'Export fails on large files',
        team: { key: 'ENG' },
        state: { type: 'started' },
      },
    ],
    tasks: [
      { taskId: 'task-1', projectId: 'store', status: 'in_progress', title: 'Export fails' },
      { taskId: 'task-2', projectId: 'store', status: 'done', title: 'Old report' },
      { taskId: 'task-3', projectId: 'studio', status: 'in_progress', title: 'Elsewhere' },
    ],
    grants: new Set(),
    released: [],
    submitted: [],
    linearCalls: [],
    callKeys: [],
    commands: {},
  }
  const real = globalThis.fetch
  globalThis.fetch = linearServer(f)
  class ValidationError extends Error {}
  const disposers = []
  activate({
    id: 'atelier-linear-tools',
    workspace: {
      openStore: () => {
        if (f.opened) return new DatabaseSync(':memory:')
        f.opened = true
        return f.db
      },
      currentTask: () => f.origin,
      verify: origin => assert.equal(origin.taskId, f.origin.taskId),
      resume: async origin => { f.resumed = origin.taskId },
      fromOwnView: () => true,
      credentials: {
        read: async (id) => {
          if (!(id in f.vault)) throw Object.assign(new Error('gone'), { code: 'credential_not_found' })
          return f.vault[id]
        },
        describe: (id) => (id in f.vault ? { id, name: id.toUpperCase(), scope: 'global', available: true } : null),
        release: (id) => f.released.push(id),
      },
      intake: {
        projects: () => [
          { id: 'store', name: 'Store' },
          { id: 'studio', name: 'Studio' },
        ],
        authorize: (id, on) => (on ? f.grants.add(id) : f.grants.delete(id)),
        status: ({ projectId, taskId }) => {
          assert(f.grants.has(projectId), 'no grant')
          const task = f.tasks.find((x) => x.taskId === taskId && x.projectId === projectId)
          if (!task) throw new Error('not found')
          return task
        },
        lookup: ({ externalId }) => {
          const hit = f.submitted.find((x) => x.external.externalId === externalId)
          return hit ? { taskId: hit.taskId } : null
        },
        submit: async (input) => {
          if (f.loseSubmit) {
            f.loseSubmit = false
            throw new Error('daemon restarted')
          }
          if (!f.submitted.some((x) => x.key === input.key)) f.submitted.push(input)
          f.tasks.find((x) => x.taskId === input.taskId).url = input.external.url
          return { taskId: input.taskId }
        },
      },
    },
    commands: {
      ValidationError,
      register: (name, run) => (f.commands[name.split('.').pop()] = run),
    },
    onDispose: (d) => disposers.push(d),
  })
  t.after(() => {
    globalThis.fetch = real
    for (const d of disposers) d()
  })
  return f
}

test('a connection is a vault item, one project and a team; removing it gives back the project and the item', async (t) => {
  const f = open(t)
  const { id } = await f.commands.connect({ credential: 'north' })
  assert.deepEqual(f.released, [])
  await assert.rejects(f.commands.configure({ id, projectId: 'store', teamKey: 'NOPE' }), /團隊代號/)
  await f.commands.configure({ id, projectId: 'store', teamKey: 'eng' })
  assert.deepEqual([...f.grants], ['store'])
  const listed = await f.commands.list()
  assert.deepEqual(listed.connections, [
    {
      id,
      credential: { id: 'north', name: 'NORTH', scope: 'global', available: true },
      who: { name: 'Mira', orgName: 'Northwind' },
      rules: [{ id: listed.connections[0].rules[0].id, projectId: 'store', teamKey: 'ENG', assignee: '', linearProjectId: '', linearProjectName: '', enabled: true }],
    },
  ])

  // Replacing the credential must not switch users or duplicate an existing account.
  await f.commands.connect({ credential: 'other' })
  await assert.rejects(f.commands.connect({ credential: 'north' }), /已連線/)
  await assert.rejects(f.commands.connect({ id, credential: 'other' }), /原 Linear 帳號/)

  // Moving the project ends the old grant.
  await f.commands.configure({ id, projectId: 'studio', teamKey: 'ENG' })
  assert.deepEqual([...f.grants], ['studio'])
  await f.commands.disconnect({ id })
  assert.deepEqual([...f.grants], [])
  assert.deepEqual(f.released, ['north'])
})

test('a task gets a new issue once, even when the answer of the first try was lost', async (t) => {
  const f = open(t)
  const { id } = await f.commands.connect({ credential: 'north' })
  await f.commands.configure({ id, projectId: 'store', teamKey: 'ENG' })
  assert.equal(await f.commands.task({ taskId: 'task-3' }), null)
  const { sources, sourceId, ...task } = await f.commands.task({ taskId: 'task-1' })
  assert.equal(sources.length, 1)
  assert.equal(sourceId, sources[0].id)
  assert.deepEqual(task, {
    taskId: 'task-1',
    teamKey: 'ENG',
    open: true,
    state: 'none',
    issue: null,
    error: null,
    retry: null,
    busy: false,
  })

  f.loseCreate = true
  await assert.rejects(f.commands.decide({ taskId: 'task-1', action: 'create' }))
  const failed = await f.commands.task({ taskId: 'task-1' })
  assert.deepEqual([failed.state, failed.retry], ['failed', 'create'])
  await f.commands.decide({ taskId: 'task-1', action: 'create' })
  assert.equal(f.issues.length, 2)
  assert.deepEqual(f.submitted.map((x) => [x.taskId, x.external.source, x.external.key]), [['task-1', 'linear', 'ENG-2']])
  const linked = await f.commands.task({ taskId: 'task-1' })
  assert.deepEqual([linked.state, linked.issue.ticket], ['linked', 'ENG-2'])
  await assert.rejects(f.commands.decide({ taskId: 'task-1', action: 'create' }), /已有 Linear 工單/)
})

test('an interrupted binding resumes with the issue it already has', async (t) => {
  const f = open(t)
  const { id } = await f.commands.connect({ credential: 'north' })
  await f.commands.configure({ id, projectId: 'store', teamKey: 'ENG' })
  f.loseSubmit = true
  await assert.rejects(f.commands.decide({ taskId: 'task-1', action: 'create' }))
  await f.commands.decide({ taskId: 'task-1', action: 'create' })
  assert.equal(f.issues.length, 2)
  assert.equal(f.submitted.length, 1)
})

test('link an existing issue found by title, skip or undo; closed tasks only show what they have', async (t) => {
  const f = open(t)
  const { id } = await f.commands.connect({ credential: 'north' })
  await f.commands.configure({ id, projectId: 'store', teamKey: 'ENG' })
  assert.deepEqual((await f.commands.search({ taskId: 'task-1' })).issues.map((x) => x.ticket), ['ENG-7'])
  await assert.rejects(f.commands.decide({ taskId: 'task-1', action: 'link', ticket: 'OPS-1' }), /找不到|團隊/)
  assert.equal((await f.commands.task({ taskId: 'task-1' })).state, 'none')

  await f.commands.decide({ taskId: 'task-1', action: 'skip' })
  assert.equal((await f.commands.task({ taskId: 'task-1' })).state, 'skipped')
  await f.commands.decide({ taskId: 'task-1', action: 'undo' })
  await f.commands.decide({ taskId: 'task-1', action: 'link', ticket: 'eng-7' })
  assert.deepEqual(f.submitted.map((x) => [x.taskId, x.external.externalId]), [['task-1', 'issue-7']])
  assert.equal(f.issues.length, 1)

  assert.equal((await f.commands.task({ taskId: 'task-2' })).open, false)
  await assert.rejects(f.commands.decide({ taskId: 'task-2', action: 'create' }), /進行中或待辦/)
})

test('a deleted vault item says so', async (t) => {
  const f = open(t)
  const { id } = await f.commands.connect({ credential: 'north' })
  await f.commands.configure({ id, projectId: 'store', teamKey: 'ENG' })
  delete f.vault.north
  await assert.rejects(f.commands.decide({ taskId: 'task-1', action: 'create' }), /保管庫項目已刪除/)
  assert.deepEqual((await f.commands.list()).connections[0].credential, { missing: true })
})


test('service requests reuse the connected Linear account, restrict project and require review', async t => {
  const f = open(t)
  const { id } = await f.commands.connect({ credential: 'north' })
  f.origin = { taskId: 'task-1', projectId: 'store' }
  assert.deepEqual((await f.commands.operations()).accounts.map(row => row.account), [id])
  await f.commands.configure({ id, projectId: 'store', teamKey: 'eng' })
  const proposal = await f.commands.request({ key: 'one', operation: 'issues.create',
    body: { input: { title: 'A new issue', teamId: 'team-1' } } })
  assert.equal(f.issues.length, 1)
  f.origin.projectId = 'studio'
  assert.deepEqual((await f.commands.operations()).accounts, [])
  await assert.rejects(f.commands.result(proposal))
  f.origin.projectId = 'store'
  assert.equal((await f.commands.review({ id: proposal.id, approve: true })).state, 'completed')
  assert.equal(f.issues[1].title, 'A new issue')
  assert.equal(f.resumed, 'task-1')
  assert.equal((await f.commands.result(proposal)).result.data.issueCreate.success, true)
})

test('a legacy connection gains multiple mapped teams, projects and independent grants', async t => {
  const f = open(t)
  const { id } = await f.commands.connect({ credential: 'north' })
  const record = JSON.parse(f.db.prepare('SELECT data FROM linear_connections').get().data)
  f.db.prepare('UPDATE linear_connections SET data=?').run(JSON.stringify({ ...record, projectId: 'store', teamKey: 'ENG' }))
  f.grants.add('store')
  const rules = async () => (await f.commands.list()).connections[0].rules
  assert.equal((await rules())[0].teamKey, 'ENG')
  assert.equal((await f.commands.sources({ id })).options[1].id, 'OPS')
  assert.equal((await f.commands.sources({ id, teamKey: 'OPS' })).options[0].id, northProject)
  const second = { id, ruleId: null, projectId: 'studio', teamKey: 'OPS', linearProjectId: northProject }
  await assert.rejects(f.commands.configure({ ...second, teamKey: 'ENG' }), /此團隊/)
  const { ruleId } = await f.commands.configure(second)
  await assert.rejects(f.commands.configure(second), /已有規則/)
  await assert.rejects(f.commands.configure({ id, projectId: 'studio', teamKey: 'ENG' }), /設定已變更/)
  assert.deepEqual([...f.grants], ['store', 'studio'])
  assert.deepEqual((await rules()).map(r => [r.projectId, r.teamKey, r.linearProjectName]), [['store', 'ENG', ''], ['studio', 'OPS', 'Reports']])
  assert.equal((await f.commands.task({ taskId: 'task-1' })).teamKey, 'ENG')
  assert.equal((await f.commands.task({ taskId: 'task-3' })).teamKey, 'OPS')
  f.issues.push({ ...f.issues[0], team: { key: 'OPS' }, identifier: 'OPS-8', title: 'Elsewhere' })
  await assert.rejects(f.commands.decide({ taskId: 'task-3', action: 'link', ticket: 'OPS-8' }), /專案/)
  assert.deepEqual(await f.commands.search({ taskId: 'task-3' }), { issues: [] })
  await f.commands.decide({ taskId: 'task-3', action: 'create' })
  assert.equal(f.issues.at(-1).project.id, northProject)
  assert.equal(f.submitted[0].projectId, 'studio')
  assert.equal((await f.commands.search({ taskId: 'task-3' })).issues.length, 1)

  await f.commands.configure({ ...second, ruleId, enabled: false })
  assert.deepEqual([...f.grants], ['store'])
  f.origin = { projectId: 'studio', taskId: 'task-3' }
  assert.deepEqual((await f.commands.operations()).accounts, [])
  await f.commands.configure({ ...second, ruleId })
  assert.equal((await f.commands.operations()).accounts[0].account, id)
  await f.commands.configure({ id, ruleId, remove: true })
  assert.deepEqual([...f.grants], ['store'])
  await f.commands.configure({ id, ruleId: id, remove: true })
  assert.deepEqual((await f.commands.operations()).accounts, [])
  assert.deepEqual(f.released, [])
})

test('same destination requires a source and a failed write stays with the selected account and team', async t => {
  const f = open(t)
  const taskId = 'task-1'
  const { id } = await f.commands.connect({ credential: 'north' })
  await f.commands.configure({ id, projectId: 'store', teamKey: 'ENG' })
  const other = await f.commands.connect({ credential: 'other' })
  const { ruleId } = await f.commands.configure({ id: other.id, projectId: 'store', teamKey: 'OPS' })
  await f.commands.configure({ id, ruleId: null, projectId: 'store', teamKey: 'OPS' })
  await assert.rejects(f.commands.configure({ id, ruleId, remove: true }), /設定已變更/)
  f.origin = { projectId: 'store', taskId }
  assert.deepEqual((await f.commands.operations()).accounts.map(x => x.account), [id, other.id])
  const state = await f.commands.task({ taskId })
  assert.equal(state.sources.length, 3)
  assert.equal(state.sourceId, '')
  await assert.rejects(f.commands.search({ taskId }), /來源/)
  await assert.rejects(f.commands.decide({ taskId, action: 'create' }), /來源/)
  assert.equal(f.issues.length, 1)
  const sourceId = state.sources[2].id
  await f.commands.search({ taskId, sourceId })
  assert.equal(f.callKeys.at(-1), 'lin_other')
  f.loseCreate = true
  await assert.rejects(f.commands.decide({ taskId, action: 'create', sourceId }))
  await assert.rejects(f.commands.decide({ taskId, action: 'create', sourceId: state.sources[0].id }), /恢復原本/)
  assert.equal((await f.commands.task({ taskId })).sourceId, sourceId)
  await f.commands.decide({ taskId, action: 'create', sourceId })
  assert.equal(f.callKeys.at(-1), 'lin_other')
  assert.deepEqual(f.submitted.map(x => x.external.key), ['OPS-2'])
  assert.equal(f.issues.length, 2)
  await f.commands.disconnect({ id: other.id })
  assert.deepEqual([...f.grants], ['store'])
  await assert.rejects(f.commands.search({ taskId, sourceId }), /來源/)
  await f.commands.disconnect({ id })
  assert.deepEqual([...f.grants], [])
})

test('a pending service review becomes invalid when its source changes', async t => {
  const f = open(t)
  const { id } = await f.commands.connect({ credential: 'north' })
  const { ruleId } = await f.commands.configure({ id, projectId: 'store', teamKey: 'ENG' })
  f.origin = { taskId: 'task-1', projectId: 'store' }
  const proposal = await f.commands.request({ key: 'first', operation: 'issues.create',
    body: { input: { title: 'Report', teamId: 'team-1' } } })
  await f.commands.configure({ id, ruleId, projectId: 'store', teamKey: 'OPS' })
  await assert.rejects(f.commands.review({ id: proposal.id, approve: true }), /帳號或授權已改變/)
  assert.equal(f.issues.length, 1)
})

test('a source cannot be removed or switched while its issue is being written', async t => {
  const f = open(t)
  const { id } = await f.commands.connect({ credential: 'north' })
  const { ruleId } = await f.commands.configure({ id, projectId: 'store', teamKey: 'ENG' })
  const action = f.commands.decide({ taskId: 'task-1', action: 'create' })
  await assert.rejects(f.commands.configure({ id, ruleId, remove: true }), /正在處理/)
  await action
  assert.equal(f.issues.length, 2)
})

test('a legacy create without a source id cannot be redirected by changing the original team', async t => {
  const f = open(t)
  const { id } = await f.commands.connect({ credential: 'north' })
  const account = JSON.parse(f.db.prepare('SELECT data FROM linear_connections').get().data)
  const taskId = 'task-1'
  f.db.prepare('UPDATE linear_connections SET data=?').run(JSON.stringify({ ...account, projectId: 'store', teamKey: 'ENG' }))
  f.grants.add('store')
  f.db.prepare('INSERT INTO linear_decisions VALUES(?,?,?)').run(taskId, id,
    JSON.stringify({ taskId, state: 'creating', action: 'create', key: 'task:task-1:1234' }))
  const change = { id, ruleId: id, projectId: 'store', teamKey: 'OPS' }
  await assert.rejects(f.commands.configure(change), /尚未完成/)
  await assert.rejects(f.commands.configure({ id, ruleId: id, remove: true }), /尚未完成/)
  assert.equal((await f.commands.task({ taskId })).teamKey, 'ENG')
  await f.commands.decide({ taskId, action: 'create' })
  assert.deepEqual(f.submitted.map(row => row.external.key), ['ENG-2'])
  await f.commands.configure(change)
  assert.equal((await f.commands.list()).connections[0].rules[0].teamKey, 'OPS')
})

test('pending creates and bindings keep their rule recoverable while other rules can change', async t => {
  for (const failure of ['loseCreate', 'loseSubmit']) await t.test(failure, async t => {
    const f = open(t)
    const taskId = 'task-1'
    const { id } = await f.commands.connect({ credential: 'north' })
    const cfg = { id, projectId: 'store', teamKey: 'ENG' }
    const { ruleId } = await f.commands.configure(cfg)
    const remove = { id, ruleId, remove: true }
    f[failure] = true
    await assert.rejects(f.commands.decide({ taskId, action: 'create' }))
    await assert.rejects(f.commands.configure(remove), /尚未完成/)
    await assert.rejects(f.commands.configure({ ...cfg, ruleId, projectId: 'studio' }), /尚未完成/)
    const other = await f.commands.configure({ id, ruleId: null, projectId: 'studio', teamKey: 'OPS' })
    await f.commands.configure({ id, ruleId: other.ruleId, remove: true })
    await f.commands.configure({ ...cfg, ruleId, enabled: false })
    assert.equal(await f.commands.task({ taskId }), null)
    await assert.rejects(f.commands.configure(remove), /尚未完成/)
    await f.commands.configure({ ...cfg, ruleId, enabled: true })
    await f.commands.decide({ taskId, action: 'create' })
    assert.equal(f.issues.length, 2)
    assert.deepEqual(f.submitted.map(row => row.external.key), ['ENG-2'])
    await f.commands.configure(remove)
    assert.equal(f.grants.size, 0)
  })
})
