import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fetchLinearDependencies, syncLinearDependencies, validateDependencySnapshot } from '../../lib/linear-dependencies.mjs'

const issue = (id, type = 'started') => ({ id, state: { type } })
const relation = (source, target, type = 'blocks') => ({ id: `${source.id}-${target.id}`, type, issue: source, relatedIssue: target })
const page = (nodes = [], cursor = null) => ({ nodes, pageInfo: { hasNextPage: cursor !== null, endCursor: cursor } })
const result = (id, relations = page(), inverseRelations = page(), state = 'started') => ({ issue: { ...issue(id, state), relations, inverseRelations } })

describe('Linear dependency snapshots', () => {
  it('paginates both directions independently, imports only incoming blocks and deduplicates', async () => {
    const linear = vi.fn()
      .mockResolvedValueOnce(result('dependent', page([relation(issue('dependent'), issue('downstream'))], 'out-1'), page([
        relation(issue('first'), issue('dependent')),
        relation(issue('related'), issue('dependent'), 'related')
      ], 'in-1')))
      .mockResolvedValueOnce(result('dependent', page(), page([relation(issue('second', 'completed'), issue('dependent'))], 'in-2')))
      .mockResolvedValueOnce(result('dependent', undefined, page([relation(issue('first'), issue('dependent'))])))
    const snapshot = await fetchLinearDependencies(linear, ['dependent', 'dependent'])
    expect(snapshot).toEqual({
      dependencies: [{ externalId: 'dependent', blockerExternalIds: ['first', 'second'] }],
      externalStates: [{ externalId: 'dependent', completed: false }, { externalId: 'first', completed: false }, { externalId: 'second', completed: true }]
    })
    expect(linear).toHaveBeenCalledTimes(3)
    expect(linear.mock.calls[1][1]).toMatchObject({ outgoingAfter: 'out-1', incomingAfter: 'in-1', outgoing: true, incoming: true })
    expect(linear.mock.calls[2][1]).toMatchObject({ incomingAfter: 'in-2', outgoing: false, incoming: true })
  })

  it('refreshes linked/reassigned issue IDs, including removed edges and reopened blockers', async () => {
    const linear = vi.fn(async (_query, variables) => variables.id === 'linked-reassigned'
      ? result(variables.id, page(), page([relation(issue('reopened'), issue(variables.id))]))
      : result(variables.id))
    const snapshot = await fetchLinearDependencies(linear, ['linked-reassigned', 'removed-edge'])
    expect(snapshot.dependencies).toEqual([
      { externalId: 'linked-reassigned', blockerExternalIds: ['reopened'] },
      { externalId: 'removed-edge', blockerExternalIds: [] }
    ])
    expect(snapshot.externalStates).toContainEqual({ externalId: 'reopened', completed: false })
    const call = vi.fn(async () => ({ updated: 2 }))
    await syncLinearDependencies(call, 'http://daemon', snapshot)
    expect(call).toHaveBeenCalledWith('http://daemon', 'external.syncDependencies', { source: 'linear', ...snapshot })
  })

  it.each([
    ['missing issue', { issue: null }],
    ['missing connection', { issue: { ...issue('target'), relations: page() } }],
    ['unknown state', result('target', page(), page(), 'unrecognized')],
    ['reversed relation', result('target', page(), page([relation(issue('target'), issue('other'))]))],
    ['missing blocker state', result('target', page(), page([relation({ id: 'blocker' }, issue('target'))]))],
    ['non-advancing cursor', result('target', page(), { nodes: [], pageInfo: { hasNextPage: true, endCursor: null } })]
  ])('rejects %s without producing a partial authoritative snapshot', async (_name, response) => {
    const call = vi.fn()
    await expect((async () => syncLinearDependencies(call, 'daemon', await fetchLinearDependencies(async () => response, ['target'])))()).rejects.toThrow()
    expect(call).not.toHaveBeenCalled()
  })

  it('does not publish earlier issues if a later page fails or repeats its cursor', async () => {
    const linear = vi.fn()
      .mockResolvedValueOnce(result('first'))
      .mockResolvedValue(result('second', page(), page([], 'same')))
    const call = vi.fn()
    await expect((async () => syncLinearDependencies(call, 'daemon', await fetchLinearDependencies(linear, ['first', 'second'])))()).rejects.toThrow(/pagination/)
    expect(call).not.toHaveBeenCalled()
  })

  it('requires complete snapshot metadata instead of interpreting absent fields as no blockers', () => {
    expect(() => validateDependencySnapshot(undefined, ['target'])).toThrow(/complete dependencySnapshot/)
    expect(() => validateDependencySnapshot({ dependencies: [], externalStates: [] }, ['target'])).toThrow(/missing a required issue/)
    expect(() => validateDependencySnapshot({ dependencies: [{ externalId: 'target', blockerExternalIds: ['missing'] }], externalStates: [{ externalId: 'target', completed: false }] }, ['target'])).toThrow(/missing an issue state/)
  })

  it('preserves readable blocker labels and rejects whitespace UUIDs', async () => {
    const data = result('target', page(), page([relation({ ...issue('blocker'), identifier: 'TKT-2', title: 'Fix prerequisite' }, issue('target'))]))
    expect((await fetchLinearDependencies(async () => data, ['target'])).externalStates)
      .toContainEqual({ externalId: 'blocker', completed: false, externalKey: 'TKT-2', title: 'Fix prerequisite' })
    await expect(fetchLinearDependencies(vi.fn(), [' target '])).rejects.toThrow(/UUID/)
  })
})

describe('Linear importer dependency admission', () => {
  const cleanups = []
  afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })
  async function run(mode, complete = true, race = null, reportSource) {
    const directory = mkdtempSync(join(tmpdir(), 'atelier-linear-dependency-cli-'))
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
    const calls = []
    let linkReads = 0
    let reserved = race === 'initial'
    const server = createServer(async (request, response) => {
      let body = ''; for await (const chunk of request) body += chunk
      const call = JSON.parse(body); calls.push(call)
      const results = {
        'external.links': [{ source: 'linear', externalId: 'existing', outcome: 'task', taskId: 'existing-task' }],
        'external.syncDependencies': { updated: 2 },
        'chat.routeInitial': { kind: 'task', task: { id: 'new-task', title: 'TKT-1 New work' }, projectId: 'shop', workflowId: 'workflow' },
        'external.recordLink': { link: { id: 'atomic-link' }, created: false }
      }
      if (call.path === 'external.links') {
        linkReads++
        if (race === 'before-route' && linkReads === 2) reserved = true
        if (race === 'after-route' && linkReads === 3) reserved = true
        if (reserved) results[call.path] = race === 'chat-failed'
          ? [{ id: 'imported-chat', source: 'linear', externalId: 'new', outcome: 'chat', conversationId: 'new-chat' }]
          : [{ id: 'outbound-reservation', source: 'linear', externalId: 'new', outcome: 'skipped', detail: { kind: 'linear-create' } }]
      }
      if (call.path === 'chat.routeInitial' && ['during-route', 'chat-failed'].includes(race)) {
        reserved = true
        response.setHeader('content-type', 'application/json')
        response.end(JSON.stringify({ ok: false, error: race === 'chat-failed' ? 'Chat admission unavailable' : 'This Linear issue is already linked' }))
        return
      }
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ ok: true, result: results[call.path] }))
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    cleanups.unshift(() => new Promise(resolve => server.close(resolve)))
    const fixture = {
      assignee: { id: 'lee', email: 'lee@example.com' },
      issues: [{ uuid: 'new', id: 'TKT-1', title: 'New work', assigneeId: 'lee', assigneeEmail: 'lee@example.com', statusType: 'unstarted', ...(reportSource ? { reportSource } : {}) }],
      dependencySnapshot: {
        dependencies: [
          { externalId: 'new', blockerExternalIds: ['existing'] },
          ...(complete ? [{ externalId: 'existing', blockerExternalIds: [] }] : [])
        ],
        externalStates: [{ externalId: 'new', completed: false }, { externalId: 'existing', completed: false }]
      }
    }
    const snapshotPath = join(directory, 'snapshot.json')
    writeFileSync(join(directory, 'identity.json'), JSON.stringify({ linear: { email: 'sam@example.com', workspace: 'acme', team: 'Core', product: 'Acme' } }))
    writeFileSync(snapshotPath, JSON.stringify(fixture))
    let error
    try {
      await promisify(execFile)(process.execPath, [fileURLToPath(new URL('../../linear-import.mjs', import.meta.url)),
        '--snapshot', snapshotPath, '--assignee-email', 'lee@example.com', '--daemon', `http://127.0.0.1:${server.address().port}`,
        '--trace', join(directory, 'trace.jsonl'), ...(mode ? [mode] : [])],
      { env: { ...process.env, ATELIER_DATA: directory, ATELIER_IMPORT_STATE_DIR: join(directory, 'attempts') } })
    } catch (caught) { error = caught }
    return { calls, error }
  }

  it('syncs existing and new relations before atomically identified routing', async () => {
    const { calls, error } = await run()
    expect(error).toBeUndefined()
    expect(calls.map(call => call.path)).toEqual(['external.links', 'external.syncDependencies', 'external.links', 'chat.routeInitial', 'external.links', 'external.recordLink'])
    expect(calls[1].input.dependencies).toEqual([
      { externalId: 'existing', blockerExternalIds: [] }, { externalId: 'new', blockerExternalIds: ['existing'] }
    ])
    expect(calls[3].input.externalSource).toMatchObject({ source: 'linear', externalId: 'new', externalKey: 'TKT-1' })
    expect(calls[5].input.requireUnboundOrSameOwner).toBe(true)
  })

  it('does not clear existing edges or route when snapshot metadata is incomplete', async () => {
    const { calls, error } = await run(undefined, false)
    expect(error).toBeDefined()
    expect(calls.map(call => call.path)).toEqual(['external.links'])
  })

  it.each([
    ['--dry-run', ['external.links']],
    ['--baseline', ['external.links', 'external.links', 'external.recordLink']]
  ])('%s never mutates dependency state or starts work', async (mode, expected) => {
    const { calls, error } = await run(mode)
    expect(error).toBeUndefined()
    expect(calls.map(call => call.path)).toEqual(expected)
  })

  it('skips outbound reservations written after the batch snapshot without routing or replacing them', async () => {
    const { calls, error } = await run(undefined, true, 'before-route')
    expect(error).toBeUndefined()
    expect(calls.map(call => call.path)).toEqual(['external.links', 'external.syncDependencies', 'external.links', 'external.recordLink'])
  })

  it('preserves an outbound reservation that wins during classification', async () => {
    const { calls, error } = await run(undefined, true, 'during-route')
    expect(error).toBeUndefined()
    expect(calls.map(call => call.path)).toEqual(['external.links', 'external.syncDependencies', 'external.links', 'chat.routeInitial', 'external.links', 'external.recordLink'])
  })

  it('refuses to overwrite a different owner found after routing', async () => {
    const { calls, error } = await run(undefined, true, 'after-route')
    expect(error).toBeDefined()
    expect(calls.filter(call => call.path === 'external.recordLink').map(call => call.input)).toEqual([expect.objectContaining({ ifAbsent: true, outcome: 'skipped' })])
  })

  it('reports a bound chat admission failure instead of treating it as a successful import', async () => {
    const { calls, error } = await run(undefined, true, 'chat-failed')
    expect(error).toBeDefined()
    expect(calls.filter(call => call.path === 'external.recordLink').map(call => call.input)).toEqual([expect.objectContaining({ ifAbsent: true, outcome: 'skipped' })])
  })

  it.each(['gleap', 'slack_customer', 'slack_bm'].flatMap(reportSource =>
    ['initial', 'before-route', 'during-route', 'after-route', 'chat-failed'].map(race => ({ reportSource, race }))))(
    'refreshes $reportSource at $race without replacing the binding', async ({ reportSource, race }) => {
      const { calls, error } = await run(undefined, true, race, reportSource)
      if (['after-route', 'chat-failed'].includes(race)) expect(error).toBeDefined()
      else expect(error).toBeUndefined()
      const writes = calls.filter(call => call.path === 'external.recordLink')
      expect(writes).toHaveLength(1)
      expect(writes[0].input).toMatchObject({ externalId: 'new', reportSource, ifAbsent: true, outcome: 'skipped' })
      expect(writes[0].input.taskId).toBeNull()
      if (['initial', 'before-route'].includes(race)) expect(calls.some(call => call.path === 'chat.routeInitial')).toBe(false)
    })

  it('keeps a dry run read-only even with newly confirmed provenance', async () => {
    const { calls, error } = await run('--dry-run', true, 'initial', 'gleap')
    expect(error).toBeUndefined()
    expect(calls.map(call => call.path)).toEqual(['external.links'])
  })

})
