import { describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLinkedLinearIssue, legacyLinearIssueId, linearIssueId } from '../../lib/linear-create.mjs'
import { run } from '../../linear-create.mjs'

const input = { teamId: 'team', taskId: 'task', requestKey: 'primary', title: 'Fix the launcher', description: 'Native cron commands must use shell quoting.' }

function fixture() {
  const links = new Map()
  const issues = new Map()
  const events = []
  let loseCreateResponse = false
  let loseFinalizeResponse = false
  const call = vi.fn(async (path, value) => {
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
      if (value.detail.state === 'created' && loseFinalizeResponse) { loseFinalizeResponse = false; throw new Error('lost finalize response') }
      return { link, created: true }
    }
    throw new Error(`Unexpected daemon call ${path}`)
  })
  const linear = vi.fn(async (query, variables) => {
    if (query.includes('ResolveLinearCreateOwner')) return { users: { nodes: [{ id: 'sam', email: 'sam@example.com', active: true }] }, team: { id: 'team' } }
    if (query.includes('ReadReservedLinearIssue')) {
      const id = query.match(/eq: "([^"]+)"/)[1]
      return { issues: { nodes: issues.has(id) ? [issues.get(id)] : [] } }
    }
    if (query.includes('CreateReservedLinearIssue')) {
      const value = variables.input
      events.push('issueCreate')
      expect(links.get(value.id)?.detail.state).toBe('pending')
      expect(links.get(value.id)?.outcome).toBe('skipped')
      expect(links.get(value.id)?.taskId).toBeNull()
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
  return { call, linear, assigneeEmail: 'sam@example.com', links, issues, events, loseCreate: () => { loseCreateResponse = true }, loseFinalize: () => { loseFinalizeResponse = true } }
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
  it.each([
    ['team', ['task', 'task'], 'primary'],
    ['c546eed1-5a97-43bf-8144-57a5e080c546', ['task', '67a79bf7-cfaa-4c69-8205-07a58cb567a7'], 'eval-oversize-result-blanks-deterministic-metrics'],
    ['team', ['chat', 'chat'], 'x'.repeat(500)]
  ])('derives the same version-4 UUID for %s every time', (teamId, origin, requestKey) => {
    const id = linearIssueId(teamId, origin, requestKey)
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(linearIssueId(teamId, [...origin], requestKey)).toBe(id)
    expect(id).not.toBe(legacyLinearIssueId(teamId, origin, requestKey))
    expect(linearIssueId(teamId, origin, `${requestKey}-other`)).not.toBe(id)
  })
})

describe('bound Linear creation', () => {
  it('reserves the UUID before publishing and binds the verified issue to its existing task', async () => {
    const f = fixture()
    const result = await createLinkedLinearIssue(input, f)
    expect(result).toMatchObject({ identifier: 'TKT-123', taskId: 'task', conversationId: null, assigneeEmail: 'sam@example.com' })
    expect(f.events.indexOf('external.recordLink')).toBeLessThan(f.events.indexOf('issueCreate'))
    expect(f.links.get(result.id)).toMatchObject({ outcome: 'task', taskId: 'task', projectId: 'shop', workflowId: 'workflow', detail: { state: 'created' } })
    expect(f.issues.size).toBe(1)
  })

  it.each(['create', 'finalize'])('reconciles a lost %s response without publishing a second issue', async (phase) => {
    const f = fixture()
    if (phase === 'create') f.loseCreate()
    else f.loseFinalize()
    await expect(createLinkedLinearIssue(input, f)).rejects.toThrow(/lost/)
    const result = await createLinkedLinearIssue(input, f)
    expect(f.issues.size).toBe(1)
    expect(f.events.filter(event => event === 'issueCreate')).toHaveLength(1)
    expect(f.links.get(result.id)).toMatchObject({ outcome: 'task', taskId: 'task' })
  })

  it('retains a pending UUID after a failed create and uses it on retry', async () => {
    const f = fixture()
    const linear = vi.fn(async (query, variables) => {
      if (query.includes('CreateReservedLinearIssue')) throw new Error('unavailable')
      return f.linear(query, variables)
    })
    await expect(createLinkedLinearIssue(input, { ...f, linear })).rejects.toThrow('unavailable')
    const [id, reserved] = [...f.links.entries()][0]
    expect(reserved).toMatchObject({ outcome: 'skipped', taskId: null, conversationId: null, detail: { state: 'pending', taskId: 'task' } })
    expect((await createLinkedLinearIssue(input, f)).id).toBe(id)
    expect(f.issues.size).toBe(1)
  })

  it('never publishes when the reservation cannot be persisted', async () => {
    const f = fixture()
    const call = vi.fn(async (path, value) => {
      if (path === 'external.recordLink') throw new Error('daemon unavailable')
      return f.call(path, value)
    })
    await expect(createLinkedLinearIssue(input, { ...f, call })).rejects.toThrow('daemon unavailable')
    expect(f.issues.size).toBe(0)
  })

  it('refuses an older daemon before reserving or publishing anything', async () => {
    const f = fixture()
    const call = vi.fn(async (path, value) => path === 'external.capabilities' ? {} : f.call(path, value))
    await expect(createLinkedLinearIssue(input, { ...f, call })).rejects.toThrow('does not support safe Linear issue reservations')
    expect(call).toHaveBeenCalledExactlyOnceWith('external.capabilities', {})
    expect(f.linear).not.toHaveBeenCalled()
    expect(f.links.size).toBe(0)
  })

  it('rejects changed content for a pending request instead of overwriting its reservation', async () => {
    const f = fixture()
    f.loseCreate()
    await expect(createLinkedLinearIssue(input, f)).rejects.toThrow('lost create response')
    await expect(createLinkedLinearIssue({ ...input, title: 'Different scope' }, f)).rejects.toThrow('another request')
    expect(f.events.filter(event => event === 'issueCreate')).toHaveLength(1)
  })

  it('does not overwrite an issue bound to a different owner', async () => {
    const f = fixture()
    const id = linearIssueId('team', ['task', 'task'], 'primary')
    f.links.set(id, { source: 'linear', externalId: id, outcome: 'task', taskId: 'other' })
    await expect(createLinkedLinearIssue(input, f)).rejects.toThrow('another request')
    expect(f.issues.size).toBe(0)
    expect(f.links.get(id).taskId).toBe('other')
  })

  it('binds a standalone conversation without creating or borrowing a task', async () => {
    const f = fixture()
    const result = await createLinkedLinearIssue({ ...input, taskId: undefined, conversationId: 'chat' }, f)
    expect(f.links.get(result.id)).toMatchObject({ outcome: 'chat', taskId: null, conversationId: 'chat', projectId: 'shop' })
    expect(f.events).not.toContain('task.create')
  })

  it('refuses a second issue for an already linked task', async () => {
    const f = fixture()
    await createLinkedLinearIssue(input, f)
    await expect(createLinkedLinearIssue({ ...input, requestKey: 'another-finding' }, f)).rejects.toThrow('already has a Linear issue')
    expect(f.issues.size).toBe(1)
  })

  it('leaves the pending reservation when readback has the wrong assignee', async () => {
    const f = fixture()
    const linear = vi.fn(async (query, variables) => {
      const result = await f.linear(query, variables)
      if (query.includes('ReadReservedLinearIssue') && result.issues.nodes.length) result.issues.nodes[0].assignee.email = 'someone@example.com'
      return result
    })
    await expect(createLinkedLinearIssue(input, { ...f, linear })).rejects.toThrow('readback')
    expect([...f.links.values()][0].detail.state).toBe('pending')
  })

  // Linear stores its own markdown form, so readback returns `stored`.
  function storedAs(f, stored) {
    return vi.fn(async (query, variables) => {
      const result = await f.linear(query, variables)
      if (query.includes('ReadReservedLinearIssue') && result.issues.nodes.length) result.issues.nodes[0] = { ...result.issues.nodes[0], description: stored }
      return result
    })
  }

  it.each([
    ['a "- " list read back as "* "', 'Steps:\n\n- one\n- two', 'Steps:\n\n* one\n* two', true],
    ['a list missing the blank line Linear inserts', 'Steps:\n- one\n  - nested\n1. first', 'Steps:\n\n* one\n  * nested\n1. first', true],
    ['a trailing newline Linear trims', 'Fix the launcher.  \n\n', 'Fix the launcher.', true],
    ['CRLF line endings', 'Steps:\r\n- one\r\n', 'Steps:\n\n* one', true],
    ['file names, domains and emails Linear autolinks', 'Edit loop.py via core.ai; mail lee@x.example', 'Edit [loop.py](<http://loop.py>) via [core.ai](<http://core.ai>); mail [lee@x.example](<mailto:lee@x.example>)', true],
    ['markdown characters Linear escapes', 'Agents call propose_* only', 'Agents call propose\\_\\* only', true],
    ['a link whose text differs from its target', 'See loop.py', 'See [loop.py](<http://evil.example>)', false],
    ['a real content difference', 'Steps:\n- one', 'Steps:\n\n* two', false]
  ])('compares the description readback with %s in Linear\'s stored form', async (_case, description, stored, matches) => {
    const f = fixture()
    const run = createLinkedLinearIssue({ ...input, description }, { ...f, linear: storedAs(f, stored) })
    if (matches) {
      const result = await run
      expect(f.links.get(result.id)).toMatchObject({ outcome: 'task', taskId: 'task', detail: { state: 'created' } })
    } else {
      await expect(run).rejects.toThrow('readback')
      expect([...f.links.values()][0]).toMatchObject({ outcome: 'skipped', taskId: null, detail: { state: 'pending' } })
    }
    expect(f.issues.size).toBe(1)
  })

  it('binds a pending reservation whose issue Linear already stored in its own markdown on rerun', async () => {
    const f = fixture()
    const request = { ...input, description: 'Steps:\n- one\n' }
    f.loseCreate()
    await expect(createLinkedLinearIssue(request, f)).rejects.toThrow('lost create response')
    const result = await createLinkedLinearIssue(request, { ...f, linear: storedAs(f, 'Steps:\n\n* one') })
    expect(f.events.filter(event => event === 'issueCreate')).toHaveLength(1)
    expect(f.links.get(result.id)).toMatchObject({ outcome: 'task', taskId: 'task', detail: { state: 'created' } })
  })

  it('retires the earlier rejected reservation of the same request and publishes once', async () => {
    const f = fixture()
    const legacy = legacyReservation()
    f.links.set(legacy.externalId, legacy)
    const result = await createLinkedLinearIssue(input, f)
    expect(result.id).toBe(linearIssueId('team', ['task', 'task'], 'primary'))
    expect(f.links.get(legacy.externalId).detail).toMatchObject({ state: 'superseded', supersededBy: result.id })
    expect(f.links.get(result.id)).toMatchObject({ outcome: 'task', taskId: 'task', detail: { state: 'created' } })
    expect(f.issues.size).toBe(1)
  })

  it('reruns cleanly after an interruption between retiring the earlier reservation and publishing', async () => {
    const f = fixture()
    const legacy = legacyReservation()
    f.links.set(legacy.externalId, legacy)
    f.loseCreate()
    await expect(createLinkedLinearIssue(input, f)).rejects.toThrow('lost create response')
    expect(f.links.get(legacy.externalId).detail.state).toBe('superseded')
    const result = await createLinkedLinearIssue(input, f)
    expect(f.events.filter(event => event === 'issueCreate')).toHaveLength(1)
    expect(f.links.get(result.id)).toMatchObject({ outcome: 'task', taskId: 'task' })
  })

  it.each([
    ['already published', { state: 'created' }, {}, 'not pending'],
    ['written by different content', { requestDigest: 'other' }, {}, 'another request'],
    ['owned by another task', { taskId: 'other' }, {}, 'another request'],
    ['on a daemon that cannot retire it', {}, { linearCreateSupersede: undefined }, 'update the daemon']
  ])('stops without publishing when the earlier reservation is %s', async (_case, detail, capabilities, message) => {
    const f = fixture()
    const legacy = legacyReservation(detail)
    f.links.set(legacy.externalId, legacy)
    const call = vi.fn(async (path, value) => path === 'external.capabilities'
      ? { ...(await f.call(path, value)), ...capabilities } : f.call(path, value))
    await expect(createLinkedLinearIssue(input, { ...f, call })).rejects.toThrow(message)
    expect(f.issues.size).toBe(0)
    expect(f.links.size).toBe(1)
    expect(f.links.get(legacy.externalId).detail.state).toBe(detail.state ?? 'pending')
  })

  it('requires an explicit origin and stable request key before any network operation', async () => {
    const f = fixture()
    await expect(createLinkedLinearIssue({ ...input, requestKey: '' }, f)).rejects.toThrow('requestKey')
    await expect(createLinkedLinearIssue({ ...input, conversationId: 'chat' }, f)).rejects.toThrow('exactly one')
    expect(f.call).not.toHaveBeenCalled()
    expect(f.linear).not.toHaveBeenCalled()
  })

  it('CLI uses the authenticated daemon endpoint and does not print credentials', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'linear-create-'))
    const path = join(directory, 'request.json')
    writeFileSync(path, JSON.stringify(input))
    writeFileSync(join(directory, 'identity.json'), JSON.stringify({ linear: { email: 'sam@example.com', workspace: 'acme', team: 'Core' } }))
    const f = fixture()
    const out = vi.fn()
    const err = vi.fn()
    const request = vi.fn(async (url, options) => {
      const body = JSON.parse(options.body)
      if (url === 'https://api.linear.app/graphql') {
        expect(options.headers.authorization).toBe('linear-test-secret')
        return { ok: true, json: async () => ({ data: await f.linear(body.query, body.variables) }) }
      }
      expect(url).toBe('http://daemon.test/call')
      expect(options.headers.authorization).toBe('Bearer daemon-test-secret')
      return { ok: true, json: async () => ({ ok: true, result: await f.call(body.path, body.input) }) }
    })
    try {
      expect(await run(['--input', path], {
        env: { LINEAR_API_KEY: 'linear-test-secret', ATELIER_DAEMON_URL: 'http://daemon.test', ATELIER_TOKEN: 'daemon-test-secret', ATELIER_DATA: directory },
        fetch: request, out, err
      })).toBe(0)
      expect(err).not.toHaveBeenCalled()
      expect(out.mock.calls.flat().join('')).not.toContain('secret')
      expect(JSON.parse(out.mock.calls[0][0])).toMatchObject({ identifier: 'TKT-123', taskId: 'task' })
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it.each([
    ['a validation error', { ok: true, status: 200 }, [{ message: 'Argument Validation Error', extensions: { validationErrors: [{ property: 'id', constraints: { isUuid: 'id must be a UUID' } }] } }], ['Argument Validation Error', 'isUuid: id must be a UUID']],
    ['an HTTP 400 error body', { ok: false, status: 400 }, [{ message: 'Bad input', extensions: { userPresentableMessage: 'Team not found' } }], ['HTTP 400', 'Bad input', 'Team not found']],
    ['hostile error text', { ok: true, status: 200 }, [{ message: `token linear-test-secret\n${'x'.repeat(5000)}`, extensions: { validationErrors: Array(50).fill({ constraints: Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`c${i}`, 'y'.repeat(1000)])) }) } }], ['[redacted]']]
  ])('CLI reports Linear rejection details for %s without the key', async (_case, status, errors, expected) => {
    const directory = mkdtempSync(join(tmpdir(), 'linear-create-'))
    const path = join(directory, 'request.json')
    writeFileSync(path, JSON.stringify(input))
    writeFileSync(join(directory, 'identity.json'), JSON.stringify({ linear: { email: 'sam@example.com', workspace: 'acme', team: 'Core' } }))
    const f = fixture()
    const err = vi.fn()
    const request = vi.fn(async (url, options) => {
      const body = JSON.parse(options.body)
      if (url === 'https://api.linear.app/graphql') {
        if (body.query.includes('CreateReservedLinearIssue')) return { ...status, json: async () => ({ errors }) }
        return { ok: true, json: async () => ({ data: await f.linear(body.query, body.variables) }) }
      }
      return { ok: true, json: async () => ({ ok: true, result: await f.call(body.path, body.input) }) }
    })
    try {
      expect(await run(['--input', path], {
        env: { LINEAR_API_KEY: 'linear-test-secret', ATELIER_DAEMON_URL: 'http://daemon.test', ATELIER_TOKEN: 'daemon-test-secret', ATELIER_DATA: directory },
        fetch: request, out: vi.fn(), err
      })).toBe(1)
      const message = err.mock.calls.flat().join('')
      for (const text of expected) expect(message).toContain(text)
      expect(message).not.toContain('secret')
      expect(message.length).toBeLessThan(2400)
      expect(f.issues.size).toBe(0)
      expect([...f.links.values()][0].detail.state).toBe('pending')
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
