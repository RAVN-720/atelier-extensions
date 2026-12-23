'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { activate } = require('./index.cjs')

// A fictional Linear workspace: two people, one team, and the issues created through it.
function linearServer(f) {
  return async (url, init) => {
    assert.equal(String(url), 'https://api.linear.app/graphql')
    const { query, variables } = JSON.parse(init.body)
    const key = init.headers.authorization
    f.linearCalls.push(query.split('{')[0].trim() || query.slice(0, 20))
    if (f.offline) throw new TypeError('fetch failed')
    const person = f.people[key]
    if (!person) return new Response('', { status: 401 })
    const data = (() => {
      if (query.startsWith('query { viewer'))
        return { viewer: { ...person, active: true, organization: { id: 'org-1', name: 'Northwind' } } }
      if (query.includes('teams(filter'))
        return { teams: { nodes: variables.key === 'ENG' ? [{ id: 'team-1' }] : [] }, viewer: { id: person.id } }
      if (query.includes('user(id')) return { user: { id: variables.id, active: true } }
      if (query.includes('issue(id')) return { issue: f.issues.find((x) => x.identifier === variables.id) || null }
      if (query.includes('title:{containsIgnoreCase'))
        return { issues: { nodes: f.issues.filter((x) => x.title.toLowerCase().includes(variables.text.toLowerCase())) } }
      if (query.includes('issues(filter:{id'))
        return { issues: { nodes: f.issues.filter((x) => x.id === variables.id) } }
      if (query.includes('issueCreate')) {
        const { id, title, description } = variables.input
        const issue = {
          id,
          identifier: 'ENG-' + (f.issues.length + 1),
          url: `https://linear.app/northwind/issue/ENG-${f.issues.length + 1}/x`,
          title,
          description,
          team: { key: 'ENG' },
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
      projectId: 'store',
      teamKey: 'ENG',
      assignee: '',
    },
  ])

  // A second connection may not take the same project, and a vault item of another person is refused.
  const second = await f.commands.connect({ credential: 'other' })
  await assert.rejects(f.commands.configure({ id: second.id, projectId: 'store', teamKey: 'ENG' }), /另一個 Linear 連線/)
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
  assert.deepEqual(await f.commands.task({ taskId: 'task-1' }), {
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
