import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'node:test'
import { fileURLToPath } from 'node:url'

const entry = fileURLToPath(new URL('../linear-writeback.mjs', import.meta.url))
const preload = fileURLToPath(new URL('./fixtures/preload.mjs', import.meta.url))
const daemonUrl = 'https://daemon.example.invalid'
const linearUrl = 'https://api.linear.app/graphql'
const linearKey = 'mock-linear-api-key'
const since = '2026-10-27T00:00:00Z'
const createdAt = Date.parse(since)
const recent = (externalId, taskId) => ({ externalId, taskId, createdAt })
const stateFilename = 'linear-writeback-state.json'
const unstarted = { id: 'todo', name: 'Todo', type: 'unstarted' }
const started = { id: 'progress', name: 'In Progress', type: 'started' }
const done = { id: 'done', name: 'Done', type: 'completed' }
const linkedIssue = (id, identifier, state) => ({
  id, identifier, title: 'Public issue',
  state, team: { states: { nodes: [unstarted, started, done] } }
})
const issueQuery = '^query.*\\n\\s+issue\\(id: \\$id\\)'
const scopedCommentQuery = '^query.*comments\\(filter: \\{id: \\{eq: \\$id\\}\\}, first: 2\\)'
const issueStateQuery = '^query.*issue\\(id: \\$id\\) \\{ id state \\{ id type \\} \\}'
const updateIssueMutation = '^mutation.*issueUpdate\\(id: \\$id, input: \\{ stateId: \\$stateId \\}\\)'

const daemon = (path, input, result, { base = daemonUrl, agent = false, token } = {}) => ({
  url: base + '/call', path, input, response: { ok: true, result },
  headers: { 'content-type': 'application/json', ...(agent ? { 'x-atelier-agent-run': '1' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }
})
const linear = (query, variables, data) => ({
  url: linearUrl, query, variables, response: { data },
  headers: { 'content-type': 'application/json', authorization: linearKey }
})

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'atelier-linear-tools-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function run(dir, args, steps, moreEnv = {}) {
  const fixturePath = join(dir, 'steps.json')
  const tracePath = join(dir, 'http.jsonl')
  writeFileSync(fixturePath, JSON.stringify(steps))
  writeFileSync(tracePath, '')
  const result = spawnSync(process.execPath, ['--import', preload, entry, ...args], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 5000,
    env: {
      HOME: dir,
      ATELIER_DATA: dir,
      ATELIER_URL: daemonUrl + '/',
      LINEAR_API_KEY: linearKey,
      WRITEBACK_TEST_STEPS: fixturePath,
      WRITEBACK_TEST_TRACE: tracePath,
      ...moreEnv
    }
  })
  assert.ifError(result.error)
  const trace = readFileSync(tracePath, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  assert.equal(trace.length, steps.length, result.stderr)
  return { ...result, trace }
}

it('uses the default journal and leaves its bytes unchanged during a dry run', t => {
  const dir = tempDir(t)
  const statePath = join(dir, stateFilename)
  const before = '{\n "finished": {"phase":"done"}, "settled": { "phase": "started" }\n}\n'
  writeFileSync(statePath, before)
  const token = 'mock-daemon-token'
  const rpc = (path, input, result) => daemon(path, input, result, { agent: true, token })
  const active = [recent('settled', 'settled-task'), recent('working', 'working-task')]
  const result = run(dir, ['--since', since, '--dry-run'], [
    rpc('external.links', { source: 'linear' }, [
      { ...recent('old', 'old-task'), createdAt: createdAt - 1 },
      recent('unlinked', null), recent('deleted', 'deleted-task'), recent('finished', 'finished-journal'),
      recent('lifecycle', 'finished-task'), ...active
    ]),
    rpc('task.get', { id: 'deleted-task' }, null),
    rpc('task.get', { id: 'finished-task' }, { status: 'done' }),
    rpc('releaseLifecycle.status', { taskId: 'finished-task' }, { owned: true }),
    ...active.flatMap(({ externalId, taskId }) => [
      rpc('task.get', { id: taskId }, { id: taskId, status: 'in_progress' }),
      // Lifecycle ownership suppresses only completed tasks.
      rpc('releaseLifecycle.status', { taskId }, { owned: externalId === 'working' }),
      rpc('task.workflowState', { taskId }, { records: [] }),
      linear(issueQuery, { id: externalId }, { issue: linkedIssue(externalId, externalId.toUpperCase(), unstarted) })
    ])
  ], { ATELIER_EXECUTION_KIND: 'task', ATELIER_TOKEN: token })

  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), '{"issue":"WORKING","phase":"started","stateId":"progress","dryRun":true}')
  assert.equal(readFileSync(statePath, 'utf8'), before)
  assert.equal(existsSync(statePath + '.tmp'), false)
})

for (const delivery of [null, 'prepared', 'sending']) {
  it(`keeps a PR mention out of review with ${delivery ?? 'no'} pending delivery`, t => {
    const dir = tempDir(t)
    const statePath = join(dir, stateFilename)
    const issueId = 'issue'
    const taskId = 'task'
    const url = 'https://github.com/example-co/shop_backend/pull/1719'
    const id = 'ec2465e4-d00a-4cf4-88f4-1ea43099861e'
    const body = `- ${url}`
    const pending = delivery ? { issueId, taskId, phase: 'review', stateId: 'review', comment: { id, body, state: delivery } } : undefined
    writeFileSync(statePath, JSON.stringify({ [issueId]: { phase: 'started', taskId, pending } }))

    const steps = [
      daemon('external.links', { source: 'linear' }, [recent(issueId, taskId)]),
      daemon('task.get', { id: taskId }, { id: taskId, status: 'in_progress' }),
      daemon('releaseLifecycle.status', { taskId }, { owned: false }),
      daemon('task.workflowState', { taskId }, { records: [{ status: 'done', output: { summary: `See ${url}` } }] }),
      linear(issueQuery, { id: issueId }, { issue: linkedIssue(issueId, 'TKT-1', started) })
    ]
    if (delivery === 'sending') steps.push(linear(scopedCommentQuery, { id }, {
      comments: { nodes: [{ id, body, issue: { id: issueId } }], pageInfo: { hasNextPage: false } }
    }))
    const result = run(dir, ['--since', since], steps)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')), { [issueId]: { phase: 'started', taskId } })
  })
}

it('recovers a legacy sending journal by UUID and exact body without a comment replay', t => {
  const dir = tempDir(t)
  const statePath = join(dir, 'existing.json')
  const separateDaemon = 'https://override.example.invalid'
  const args = ['--daemon', separateDaemon + '/', '--state', statePath, '--since', since]
  const issueId = 'issue'
  const taskId = 'task'
  const id = 'ec2465e4-d00a-4cf4-88f4-1ea43099861e'
  const body = '原先的完成摘要\n- 驗收通過。'
  const pending = { issueId, taskId, phase: 'done', stateId: 'done', comment: { id, body, state: 'sending' } }
  const prior = { untouched: { phase: 'review', taskId: 'other' }, [issueId]: { pending } }
  const before = JSON.stringify(prior) + '\n'
  writeFileSync(statePath, before)

  const rpc = (path, input, result) => daemon(path, input, result, { base: separateDaemon })
  const initial = [
    rpc('external.links', { source: 'linear' }, [recent(issueId, taskId)]),
    rpc('task.get', { id: taskId }, { id: taskId, status: 'done' }),
    rpc('releaseLifecycle.status', { taskId }, { owned: false }),
    rpc('task.workflowState', { taskId }, { records: [] }),
    linear(issueQuery, { id: issueId }, { issue: linkedIssue(issueId, 'TKT-1', started) })
  ]
  const comments = nodes => linear(scopedCommentQuery, { id }, { comments: { nodes, pageInfo: { hasNextPage: false } } })
  const first = run(dir, args, [...initial, comments([])])

  assert.equal(first.status, 1)
  assert.equal(first.stderr.trim(), 'Linear comment delivery is uncertain; waiting for readback')
  assert.equal(readFileSync(statePath, 'utf8'), before)
  assert.equal(existsSync(statePath + '.tmp'), false)

  const recovered = run(dir, args, [
    ...initial,
    comments([{ id, body, issue: { id: issueId } }]),
    linear(issueStateQuery, { id: issueId }, { issue: { id: issueId, state: started } }),
    linear(updateIssueMutation, { id: issueId, stateId: 'done' }, { issueUpdate: { success: true } }),
    linear(issueStateQuery, { id: issueId }, { issue: { id: issueId, state: done } })
  ])

  assert.equal(recovered.status, 0, recovered.stderr)
  const after = readFileSync(statePath, 'utf8')
  const at = JSON.parse(after)[issueId].at
  assert.match(at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  assert.equal(after, JSON.stringify({ ...prior, [issueId]: { phase: 'done', taskId, at, commentId: id } }, null, 2))
  assert.equal(existsSync(statePath + '.tmp'), false)
  assert.equal(existsSync(join(dir, stateFilename)), false)
})

it('uses the legacy home directory and loopback defaults with no environment overrides', t => {
  const dir = tempDir(t)
  const data = join(dir, 'Library', 'Application Support', 'atelier')
  mkdirSync(data, { recursive: true })
  const path = join(data, stateFilename)
  writeFileSync(path, '{"issue":{"phase":"started"}}')
  const taskId = 'task'
  const rpc = (path, input, result) => daemon(path, input, result, { base: 'http://127.0.0.1:8787' })
  const result = run(dir, ['--since', since], [
    rpc('external.links', { source: 'linear' }, [recent('issue', taskId)]),
    rpc('task.get', { id: taskId }, { id: taskId, status: 'in_progress' }),
    rpc('releaseLifecycle.status', { taskId }, { owned: false }),
    rpc('task.workflowState', { taskId }, { records: [] }),
    linear(issueQuery, { id: 'issue' }, { issue: linkedIssue('issue', 'TKT-1', unstarted) })
  ], { ATELIER_DATA: undefined, ATELIER_URL: undefined })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, '')
  assert.equal(readFileSync(path, 'utf8'), '{"issue":{"phase":"started"}}')
})

it('keeps the installed help and usage-error behavior', t => {
  const dir = tempDir(t)
  const help = run(dir, ['--help'], [])
  assert.equal(help.status, 0)
  assert.match(help.stdout, /atelier-linear-writeback --since/)
  for (const [args, error] of [
    [[], '--since <iso timestamp> is required'],
    [['--since', 'not-a-date'], '--since <iso timestamp> is required'],
    [['--since', '--dry-run'], '--since needs a value'],
    [['--unknown'], 'Unknown option --unknown']
  ]) {
    const invalid = run(dir, args, [])
    assert.equal(invalid.status, 1)
    assert.equal(invalid.stderr.trim(), error)
  }
})
