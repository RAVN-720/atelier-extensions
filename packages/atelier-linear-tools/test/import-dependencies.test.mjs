import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { createServer } from 'node:http'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fetchLinearDependencies, syncLinearDependencies } from '../lib/linear-dependencies.mjs'

const issue = (id, type = 'started') => ({ id, state: { type } })
const relation = (source, target, type = 'blocks') => ({ id: `${source.id}-${target.id}`, type, issue: source, relatedIssue: target })
const page = (nodes = [], cursor = null) => ({ nodes, pageInfo: { hasNextPage: cursor !== null, endCursor: cursor } })
const result = (id, relations = page(), inverseRelations = page(), state = 'started') => ({ issue: { ...issue(id, state), relations, inverseRelations } })

describe('Linear dependency snapshots', () => {
  it('paginates both directions, imports only incoming blocks, and deduplicates', async () => {
    const variables = []
    const pages = [
      result('dependent', page([relation(issue('dependent'), issue('downstream'))], 'out-1'), page([
        relation(issue('first'), issue('dependent')),
        relation(issue('related'), issue('dependent'), 'related')
      ], 'in-1')),
      result('dependent', page(), page([relation(issue('second', 'completed'), issue('dependent'))], 'in-2')),
      result('dependent', undefined, page([relation(issue('first'), issue('dependent'))]))
    ]
    const snapshot = await fetchLinearDependencies(async (_query, input) => {
      variables.push(input)
      return pages.shift()
    }, ['dependent', 'dependent'])
    assert.deepEqual(snapshot, {
      dependencies: [{ externalId: 'dependent', blockerExternalIds: ['first', 'second'] }],
      externalStates: [{ externalId: 'dependent', completed: false }, { externalId: 'first', completed: false }, { externalId: 'second', completed: true }]
    })
    assert.deepEqual(variables, [
      { id: 'dependent', outgoingAfter: null, incomingAfter: null, outgoing: true, incoming: true },
      { id: 'dependent', outgoingAfter: 'out-1', incomingAfter: 'in-1', outgoing: true, incoming: true },
      { id: 'dependent', outgoingAfter: null, incomingAfter: 'in-2', outgoing: false, incoming: true }
    ])
  })

  it('refreshes linked and reassigned issues, removed edges, and reopened blockers', async () => {
    const linear = async (_query, variables) => variables.id === 'linked-reassigned'
      ? result(variables.id, page(), page([relation(issue('reopened'), issue(variables.id))]))
      : result(variables.id)
    const snapshot = await fetchLinearDependencies(linear, ['linked-reassigned', 'removed-edge'])
    assert.deepEqual(snapshot.dependencies, [
      { externalId: 'linked-reassigned', blockerExternalIds: ['reopened'] },
      { externalId: 'removed-edge', blockerExternalIds: [] }
    ])
    assert.deepEqual(snapshot.externalStates.find(state => state.externalId === 'reopened'), { externalId: 'reopened', completed: false })

    const calls = []
    await syncLinearDependencies(async (...args) => calls.push(args), 'http://daemon', snapshot)
    assert.deepEqual(calls, [['http://daemon', 'external.syncDependencies', { source: 'linear', ...snapshot }]])
  })

  for (const [name, response, error] of [
    ['a missing issue', { issue: null }, /issue unavailable/],
    ['an unknown state', result('target', page(), page(), 'unrecognized'), /no verified identity\/state/]
  ]) {
    it(`rejects ${name} before publishing a snapshot`, async () => {
      const call = async () => assert.fail('must not publish a partial snapshot')
      await assert.rejects(async () => {
        await syncLinearDependencies(call, 'daemon', await fetchLinearDependencies(async () => response, ['target']))
      }, error)
    })
  }

  it('does not publish earlier issues if a later page repeats its cursor', async () => {
    const linear = async (_query, { id }) => id === 'first' ? result(id) : result(id, page(), page([], 'same'))
    const call = async () => assert.fail('must not publish a partial snapshot')
    await assert.rejects(async () => {
      await syncLinearDependencies(call, 'daemon', await fetchLinearDependencies(linear, ['first', 'second']))
    }, /pagination/)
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
      await promisify(execFile)(process.execPath, [fileURLToPath(new URL('../linear-import.mjs', import.meta.url)),
        '--snapshot', snapshotPath, '--assignee-email', 'lee@example.com', '--daemon', `http://127.0.0.1:${server.address().port}`,
        '--trace', join(directory, 'trace.jsonl'), ...(mode ? [mode] : [])],
      { env: { ATELIER_DATA: directory, ATELIER_IMPORT_STATE_DIR: join(directory, 'attempts') }, timeout: 5000 })
    } catch (caught) { error = caught }
    return { calls, error }
  }

  it('syncs existing and new relations before atomically identified routing', async () => {
    const { calls, error } = await run()
    assert.ifError(error)
    assert.deepEqual(calls.map(call => call.path), ['external.links', 'external.syncDependencies', 'external.links', 'chat.routeInitial', 'external.links', 'external.recordLink'])
    assert.deepEqual(calls[1].input.dependencies, [
      { externalId: 'existing', blockerExternalIds: [] }, { externalId: 'new', blockerExternalIds: ['existing'] }
    ])
    assert.deepEqual(calls[3].input.externalSource, { source: 'linear', externalId: 'new', externalKey: 'TKT-1', title: 'New work' })
    assert.equal(calls[5].input.requireUnboundOrSameOwner, true)
  })

  it('does not clear existing edges or route when snapshot metadata is incomplete', async () => {
    const { calls, error } = await run(undefined, false)
    assert.ok(error)
    assert.match(error.stderr, /missing a required issue/)
    assert.deepEqual(calls.map(call => call.path), ['external.links'])
  })

  it('records a baseline without mutating dependency state or starting work', async () => {
    const { calls, error } = await run('--baseline')
    assert.ifError(error)
    assert.deepEqual(calls.map(call => call.path), ['external.links', 'external.links', 'external.recordLink'])
  })

  it('skips outbound reservations written after the batch snapshot', async () => {
    const { calls, error } = await run(undefined, true, 'before-route')
    assert.ifError(error)
    assert.deepEqual(calls.map(call => call.path), ['external.links', 'external.syncDependencies', 'external.links', 'external.recordLink'])
  })

  it('preserves an outbound reservation that wins during classification', async () => {
    const { calls, error } = await run(undefined, true, 'during-route')
    assert.ifError(error)
    assert.deepEqual(calls.map(call => call.path), ['external.links', 'external.syncDependencies', 'external.links', 'chat.routeInitial', 'external.links', 'external.recordLink'])
  })

  it('refuses to overwrite a different owner found after routing', async () => {
    const { calls, error } = await run(undefined, true, 'after-route')
    assert.ok(error)
    const writes = calls.filter(call => call.path === 'external.recordLink')
    assert.equal(writes.length, 1)
    assert.equal(writes[0].input.ifAbsent, true)
    assert.equal(writes[0].input.outcome, 'skipped')
  })

  for (const reportSource of ['gleap', 'slack_customer', 'slack_bm']) {
    for (const race of ['initial', 'before-route', 'during-route', 'after-route', 'chat-failed']) {
      it(`refreshes ${reportSource} at ${race} and keeps the original binding`, async () => {
        const { calls, error } = await run(undefined, true, race, reportSource)
        if (['after-route', 'chat-failed'].includes(race)) assert.ok(error)
        else assert.ifError(error)

        const writes = calls.filter(call => call.path === 'external.recordLink')
        assert.equal(writes.length, 1)
        assert.equal(writes[0].input.externalId, 'new')
        assert.equal(writes[0].input.reportSource, reportSource)
        assert.equal(writes[0].input.ifAbsent, true)
        assert.equal(writes[0].input.outcome, 'skipped')
        assert.equal(writes[0].input.taskId, null)
        if (['initial', 'before-route'].includes(race)) assert.equal(calls.some(call => call.path === 'chat.routeInitial'), false)
      })
    }
  }

  it('keeps a dry run read-only even with newly confirmed provenance', async () => {
    const { calls, error } = await run('--dry-run', true, 'initial', 'gleap')
    assert.ifError(error)
    assert.deepEqual(calls.map(call => call.path), ['external.links'])
  })
})

it('bounds an idle sync to one call per eight issues while retaining individual cursors', async () => {
  const ids = Array.from({ length: 216 }, (_, i) => 'item-' + i)
  let count = 0
  const snapshot = await fetchLinearDependencies(async (query, variables) => {
    count++
    if (variables.id) {
      assert.equal(variables.id, 'item-7')
      assert.equal(variables.incomingAfter, 'more')
      assert.equal(variables.outgoing, false)
      return result(variables.id, page(), page([relation(issue('extra'), issue(variables.id))]))
    }
    assert.match(query, /i7: issue\(id: \$id7\)/)
    return Object.fromEntries(Object.values(variables).map((id, i) =>
      ['i' + i, result(id, page(), page([], id === 'item-7' ? 'more' : null)).issue]))
  }, ids)
  assert.equal(count, 28)
  assert.equal(snapshot.dependencies.length, ids.length)
  assert.deepEqual(snapshot.dependencies[7].blockerExternalIds, ['extra'])
  await assert.rejects(fetchLinearDependencies(async () => ({ i0: result('a').issue }), ['a', 'b', 'c']), /unavailable: b/)
})
