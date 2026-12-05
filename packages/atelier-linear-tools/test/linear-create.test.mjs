import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLinkedLinearIssue, legacyLinearIssueId, linearIssueId } from '../lib/linear-create.mjs'
import { run } from '../linear-create.mjs'

function assertFields(actual, expected) {
  assert.ok(actual && typeof actual === 'object')
  for (const [name, value] of Object.entries(expected)) {
    if (value && typeof value === 'object') assertFields(actual[name], value)
    else assert.equal(actual[name], value, name)
  }
}

const input = { teamId: 'team', taskId: 'task', requestKey: 'primary', title: 'Fix the launcher', description: 'Native cron commands must use shell quoting.' }

function fixture() {
  const links = new Map()
  const issues = new Map()
  const events = []
  let loseCreateResponse = false
  const call = mock.fn(async (path, value) => {
    events.push(path)
    if (path === 'external.capabilities') return { linearCreateReservation: 1, linearCreateSupersede: 1 }
    if (path === 'task.get') {
      const linked = [...links.values()].find(link => link.taskId === value.id)
      return { id: value.id, projectId: 'shop', workflowId: 'workflow', externalLink: linked ? { source: 'linear', key: linked.externalKey } : null }
    }
    if (path === 'chat.conversations') return [{ id: 'chat', projectId: 'shop', taskId: null }]
    if (path === 'external.links') return value.externalIds.map(id => links.get(id)).filter(Boolean)
    if (path === 'external.recordLink') {
      if (value.supersedes) {
        const legacy = links.get(value.supersedes.externalId)
        if (legacy?.detail.state === 'pending' && legacy.detail.requestDigest === value.supersedes.requestDigest) {
          legacy.detail = { ...legacy.detail, state: 'superseded', supersededBy: value.externalId }
        } else if (legacy?.detail.supersededBy !== value.externalId) throw new Error('earlier reservation belongs to another request')
      }
      if (value.ifAbsent && links.has(value.externalId)) return { link: links.get(value.externalId), created: false }
      const link = { ...value, id: 'binding', createdAt: 1 }
      links.set(value.externalId, link)
      return { link, created: true }
    }
    throw new Error(`Unexpected daemon call ${path}`)
  })
  const linear = mock.fn(async (query, variables) => {
    if (query.includes('ResolveLinearCreateOwner')) return { users: { nodes: [{ id: 'sam', email: 'sam@example.com', active: true }] }, team: { id: 'team' } }
    if (query.includes('ReadReservedLinearIssue')) {
      const id = query.match(/eq: "([^"]+)"/)[1]
      return { issues: { nodes: issues.has(id) ? [issues.get(id)] : [] } }
    }
    if (query.includes('CreateReservedLinearIssue')) {
      const value = variables.input
      events.push('issueCreate')
      assert.equal(links.get(value.id)?.detail.state, 'pending')
      assert.equal(links.get(value.id)?.outcome, 'skipped')
      assert.equal(links.get(value.id)?.taskId, null)
      if (issues.has(value.id)) throw new Error('duplicate issue')
      issues.set(value.id, {
        ...value, identifier: 'TKT-123', url: 'https://linear.app/acme/issue/TKT-123',
        team: { id: value.teamId }, assignee: { id: value.assigneeId, email: 'sam@example.com' },
        state: { id: value.stateId }, project: { id: value.projectId }, labels: { nodes: (value.labelIds ?? []).map(id => ({ id })) }
      })
      if (loseCreateResponse) { loseCreateResponse = false; throw new Error('lost create response') }
      return { issueCreate: { success: true, issue: { id: value.id } } }
    }
    throw new Error('Unexpected Linear operation')
  })
  return { call, linear, assigneeEmail: 'sam@example.com', links, issues, events, loseCreate: () => { loseCreateResponse = true } }
}

// The reservation an earlier helper wrote under the version-5 id for `input`.
function legacyReservation(overrides = {}) {
  const origin = ['task', 'task']
  const id = legacyLinearIssueId('team', origin, 'primary')
  const issueInput = { teamId: 'team', title: input.title, description: input.description, id, assigneeId: 'sam' }
  const requestDigest = createHash('sha256').update(JSON.stringify({ origin, requestKey: 'primary', issueInput })).digest('hex')
  return {
    source: 'linear', externalId: id, outcome: 'skipped', taskId: null, conversationId: null,
    detail: { kind: 'linear-create', state: 'pending', requestDigest, requestKey: 'primary', taskId: 'task', conversationId: null, ...overrides }
  }
}

describe('Linear issue id', () => {
  it('derives the same version-4 UUID for the same team, origin, and request key', () => {
    const teamId = 'team'
    const origin = ['task', 'task']
    const requestKey = 'primary'
    const id = linearIssueId(teamId, origin, requestKey)
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    assert.equal(linearIssueId(teamId, [...origin], requestKey), id)
    assert.notEqual(id, legacyLinearIssueId(teamId, origin, requestKey))
    assert.notEqual(linearIssueId(teamId, origin, `${requestKey}-other`), id)
  })
})

describe('bound Linear creation', () => {
  it('reserves the UUID before publishing and binds the verified issue to its existing task', async () => {
    const f = fixture()
    const result = await createLinkedLinearIssue(input, f)
    assertFields(result, { identifier: 'TKT-123', taskId: 'task', conversationId: null, assigneeEmail: 'sam@example.com' })
    assert.ok(f.events.indexOf('external.recordLink') < f.events.indexOf('issueCreate'))
    assertFields(f.links.get(result.id), { outcome: 'task', taskId: 'task', projectId: 'shop', workflowId: 'workflow', detail: { state: 'created' } })
    assert.equal(f.issues.size, 1)
  })

  it('reconciles a lost create response without publishing a second issue', async () => {
    const f = fixture()
    f.loseCreate()
    await assert.rejects(createLinkedLinearIssue(input, f), /lost/)
    const result = await createLinkedLinearIssue(input, f)
    assert.equal(f.issues.size, 1)
    assert.equal(f.events.filter(event => event === 'issueCreate').length, 1)
    assertFields(f.links.get(result.id), { outcome: 'task', taskId: 'task' })
  })

  it('retains a pending UUID after a failed create and uses it on retry', async () => {
    const f = fixture()
    const linear = mock.fn(async (query, variables) => {
      if (query.includes('CreateReservedLinearIssue')) throw new Error('unavailable')
      return f.linear(query, variables)
    })
    await assert.rejects(createLinkedLinearIssue(input, { ...f, linear }), /unavailable/)
    const [id, reserved] = [...f.links.entries()][0]
    assertFields(reserved, { outcome: 'skipped', taskId: null, conversationId: null, detail: { state: 'pending', taskId: 'task' } })
    assert.equal((await createLinkedLinearIssue(input, f)).id, id)
    assert.equal(f.issues.size, 1)
  })

  it('never publishes when the reservation cannot be persisted', async () => {
    const f = fixture()
    const call = mock.fn(async (path, value) => {
      if (path === 'external.recordLink') throw new Error('daemon unavailable')
      return f.call(path, value)
    })
    await assert.rejects(createLinkedLinearIssue(input, { ...f, call }), /daemon unavailable/)
    assert.equal(f.issues.size, 0)
  })

  it('rejects changed content for a pending request instead of overwriting its reservation', async () => {
    const f = fixture()
    f.loseCreate()
    await assert.rejects(createLinkedLinearIssue(input, f), /lost create response/)
    await assert.rejects(createLinkedLinearIssue({ ...input, title: 'Different scope' }, f), /another request/)
    assert.equal(f.events.filter(event => event === 'issueCreate').length, 1)
  })

  it('does not overwrite an issue bound to a different owner', async () => {
    const f = fixture()
    const id = linearIssueId('team', ['task', 'task'], 'primary')
    f.links.set(id, { source: 'linear', externalId: id, outcome: 'task', taskId: 'other' })
    await assert.rejects(createLinkedLinearIssue(input, f), /another request/)
    assert.equal(f.issues.size, 0)
    assert.equal(f.links.get(id).taskId, 'other')
  })

  it('binds a standalone conversation without creating or borrowing a task', async () => {
    const f = fixture()
    const result = await createLinkedLinearIssue({ ...input, taskId: undefined, conversationId: 'chat' }, f)
    assertFields(f.links.get(result.id), { outcome: 'chat', taskId: null, conversationId: 'chat', projectId: 'shop' })
    assert.ok(!f.events.includes('task.create'))
  })

  it('leaves the pending reservation when readback has the wrong assignee', async () => {
    const f = fixture()
    const linear = mock.fn(async (query, variables) => {
      const result = await f.linear(query, variables)
      if (query.includes('ReadReservedLinearIssue') && result.issues.nodes.length) result.issues.nodes[0].assignee.email = 'someone@example.com'
      return result
    })
    await assert.rejects(createLinkedLinearIssue(input, { ...f, linear }), /readback/)
    assert.equal([...f.links.values()][0].detail.state, 'pending')
  })

  // Linear stores its own markdown form, so readback returns `stored`.
  function storedAs(f, stored) {
    return mock.fn(async (query, variables) => {
      const result = await f.linear(query, variables)
      if (query.includes('ReadReservedLinearIssue') && result.issues.nodes.length) result.issues.nodes[0] = { ...result.issues.nodes[0], description: stored }
      return result
    })
  }

  for (const [name, description, stored, matches] of [
    ['a list missing the blank line Linear inserts', 'Steps:\n- one\n  - nested\n1. first', 'Steps:\n\n* one\n  * nested\n1. first', true],
    ['a link whose text differs from its target', 'See loop.py', 'See [loop.py](<http://evil.example>)', false]
  ]) {
    it(`compares the description readback with ${name} in Linear's stored form`, async () => {
      const f = fixture()
      const run = createLinkedLinearIssue({ ...input, description }, { ...f, linear: storedAs(f, stored) })
      if (matches) {
        const result = await run
        assertFields(f.links.get(result.id), { outcome: 'task', taskId: 'task', detail: { state: 'created' } })
      } else {
        await assert.rejects(run, /readback/)
        assertFields([...f.links.values()][0], { outcome: 'skipped', taskId: null, detail: { state: 'pending' } })
      }
      assert.equal(f.issues.size, 1)
    })
  }

  it('binds a pending reservation whose issue Linear already stored in its own markdown on rerun', async () => {
    const f = fixture()
    const request = { ...input, description: 'Steps:\n- one\n' }
    f.loseCreate()
    await assert.rejects(createLinkedLinearIssue(request, f), /lost create response/)
    const result = await createLinkedLinearIssue(request, { ...f, linear: storedAs(f, 'Steps:\n\n* one') })
    assert.equal(f.events.filter(event => event === 'issueCreate').length, 1)
    assertFields(f.links.get(result.id), { outcome: 'task', taskId: 'task', detail: { state: 'created' } })
  })

  it('reruns cleanly after an interruption between retiring the earlier reservation and publishing', async () => {
    const f = fixture()
    const legacy = legacyReservation()
    f.links.set(legacy.externalId, legacy)
    f.loseCreate()
    await assert.rejects(createLinkedLinearIssue(input, f), /lost create response/)
    assert.equal(f.links.get(legacy.externalId).detail.state, 'superseded')
    const result = await createLinkedLinearIssue(input, f)
    assert.equal(f.events.filter(event => event === 'issueCreate').length, 1)
    assertFields(f.links.get(result.id), { outcome: 'task', taskId: 'task' })
  })

  for (const [name, detail, message] of [
    ['already published', { state: 'created' }, /not pending/],
    ['owned by another task', { taskId: 'other' }, /another request/]
  ]) {
    it(`stops without publishing when the earlier reservation is ${name}`, async () => {
      const f = fixture()
      const legacy = legacyReservation(detail)
      f.links.set(legacy.externalId, legacy)
      await assert.rejects(createLinkedLinearIssue(input, f), message)
      assert.equal(f.issues.size, 0)
      assert.equal(f.links.size, 1)
      assert.equal(f.links.get(legacy.externalId).detail.state, detail.state ?? 'pending')
    })
  }

  it('requires an explicit origin and stable request key before any network operation', async () => {
    const f = fixture()
    await assert.rejects(createLinkedLinearIssue({ ...input, requestKey: '' }, f), /requestKey/)
    await assert.rejects(createLinkedLinearIssue({ ...input, conversationId: 'chat' }, f), /exactly one/)
    assert.equal(f.call.mock.callCount(), 0)
    assert.equal(f.linear.mock.callCount(), 0)
  })

  it('checks the key and local identity before any request', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'linear-create-'))
    const request = mock.fn()
    const err = mock.fn()
    const argv = ['--input', join(directory, 'request.json')]
    try {
      assert.equal(await run(argv, { env: { ATELIER_DATA: directory }, fetch: request, err }), 1)
      assert.match(err.mock.calls[0].arguments[0], /LINEAR_API_KEY is required/)
      const env = { LINEAR_API_KEY: 'linear-test-secret', ATELIER_DATA: directory }
      assert.equal(await run(argv, { env, fetch: request, err }), 1)
      assert.match(err.mock.calls[1].arguments[0], /identity\.json/)
      assert.equal(request.mock.callCount(), 0)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('CLI uses the authenticated daemon endpoint and does not print credentials', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'linear-create-'))
    const path = join(directory, 'request.json')
    writeFileSync(path, JSON.stringify(input))
    writeFileSync(join(directory, 'identity.json'), JSON.stringify({ linear: { email: 'sam@example.com', workspace: 'acme', team: 'Core' } }))
    const f = fixture()
    const out = mock.fn()
    const err = mock.fn()
    const request = mock.fn(async (url, options) => {
      const body = JSON.parse(options.body)
      assert.ok(options.signal instanceof AbortSignal)
      if (url === 'https://api.linear.app/graphql') {
        assert.equal(options.headers.authorization, 'linear-test-secret')
        assert.equal(options.headers['x-atelier-agent-run'], undefined)
        return { ok: true, json: async () => ({ data: await f.linear(body.query, body.variables) }) }
      }
      assert.equal(url, 'http://daemon.test/call')
      assert.equal(options.headers.authorization, 'Bearer daemon-test-secret')
      assert.equal(options.headers['x-atelier-agent-run'], '1')
      return { ok: true, json: async () => ({ ok: true, result: await f.call(body.path, body.input) }) }
    })
    try {
      assert.equal(await run(['--input', path], {
        env: {
          LINEAR_API_KEY: 'linear-test-secret',
          ATELIER_DAEMON_URL: 'http://daemon.test/',
          ATELIER_URL: 'http://agent-daemon.test',
          ATELIER_EXECUTION_KIND: 'stage',
          ATELIER_TOKEN: 'daemon-test-secret',
          ATELIER_DATA: directory
        },
        fetch: request, out, err
      }), 0)
      assert.equal(err.mock.callCount(), 0)
      assert.ok(!out.mock.calls.flatMap(call => call.arguments).join('').includes('secret'))
      assertFields(JSON.parse(out.mock.calls[0].arguments[0]), { identifier: 'TKT-123', taskId: 'task' })
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('CLI reports Linear rejection details for hostile error text without the key', async () => {
    const status = { ok: true, status: 200 }
    const constraints = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`c${i}`, 'y'.repeat(1000)]))
    const errors = [{
      message: `token linear-test-secret\n${'x'.repeat(5000)}`,
      extensions: { validationErrors: Array(50).fill({ constraints }) }
    }]
    const directory = mkdtempSync(join(tmpdir(), 'linear-create-'))
    const path = join(directory, 'request.json')
    writeFileSync(path, JSON.stringify(input))
    writeFileSync(join(directory, 'identity.json'), JSON.stringify({ linear: { email: 'sam@example.com', workspace: 'acme', team: 'Core' } }))
    const f = fixture()
    const err = mock.fn()
    const request = mock.fn(async (url, options) => {
      const body = JSON.parse(options.body)
      if (url === 'https://api.linear.app/graphql') {
        if (body.query.includes('CreateReservedLinearIssue')) return { ...status, json: async () => ({ errors }) }
        return { ok: true, json: async () => ({ data: await f.linear(body.query, body.variables) }) }
      }
      return { ok: true, json: async () => ({ ok: true, result: await f.call(body.path, body.input) }) }
    })
    try {
      assert.equal(await run(['--input', path], {
        env: { LINEAR_API_KEY: 'linear-test-secret', ATELIER_DAEMON_URL: 'http://daemon.test', ATELIER_TOKEN: 'daemon-test-secret', ATELIER_DATA: directory },
        fetch: request, out: mock.fn(), err
      }), 1)
      const message = err.mock.calls.flatMap(call => call.arguments).join('')
      assert.match(message, /\[redacted\]/)
      assert.ok(!message.includes('secret'))
      assert.ok(message.length < 2400)
      assert.equal(f.issues.size, 0)
      assert.equal([...f.links.values()][0].detail.state, 'pending')
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})

it('runs from the symlink used by a package bin', () => {
  const directory = mkdtempSync(join(tmpdir(), 'linear-create-bin-'))
  try {
    const entrypoint = join(directory, 'atelier-linear-create')
    symlinkSync(fileURLToPath(new URL('../linear-create.mjs', import.meta.url)), entrypoint)
    const result = spawnSync(process.execPath, [entrypoint], { encoding: 'utf8' })
    assert.equal(result.error, undefined)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /^Usage: atelier-linear-create --input/)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
