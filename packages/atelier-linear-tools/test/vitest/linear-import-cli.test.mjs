// @vitest-environment node
import { execFile } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { importHeld } from '@atelier-main/extensions/registry'
import { providerState } from '@atelier-test/project-provider'
import { buildRoutingMessage } from '../../lib/linear-import.mjs'

const scripts = resolve(import.meta.dirname, '../..')
const issue = { uuid: 'uuid-1', id: 'TKT-1', title: '補貨建議', description: 'Steps to reproduce', url: 'https://linear.app/acme/issue/TKT-1',
  status: 'Todo', statusType: 'unstarted', team: 'Core', project: 'Planning', labels: ['Bug'], priority: 2, assignee: 'Sam', assigneeEmail: 'sam@example.com' }
/** What 688b7c19 wrote for this issue with this product name in place of its own. */
const PREVIOUS = '這是 Acme 產品在 Linear（workspace acme、team Core）上指派給我的 issue，匯入 Atelier 以便推進。\n\nLinear workspace: acme / team: Core\nIssue: TKT-1 — 補貨建議\nLinear issue UUID: uuid-1\nURL: https://linear.app/acme/issue/TKT-1\nStatus: Todo (unstarted)\nPriority: 2\nLinear project: Planning\nLabels: Bug\nAssignee: Sam <sam@example.com>\n\n描述 / 驗收條件：\nSteps to reproduce'
const linear = { email: 'sam@example.com', workspace: 'acme', team: 'Core', product: 'Acme' }
let data = ''
beforeEach(() => { data = mkdtempSync(join(tmpdir(), 'atelier-linear-import-')); vi.stubEnv('ATELIER_DATA', data) })
afterEach(() => { vi.unstubAllEnvs(); rmSync(data, { recursive: true, force: true }) })
const identity = value => writeFileSync(join(data, 'identity.json'), JSON.stringify({ linear: value }))

describe('the routing message and the import hold', () => {
  const message = product => buildRoutingMessage(issue, { ...linear, product })
  it('keeps the text the previous version wrote, byte for byte', () => {
    expect(message('Acme').content).toBe(PREVIOUS)
    expect(buildRoutingMessage({ ...issue, team: undefined }, linear).content).toBe(PREVIOUS)
  })
  it('is held while the provider pauses inventory, for a tracker import and by its text alone', () => {
    providerState.topicPaused = true
    const { content, notes } = message('Acme')
    expect([importHeld(content, notes, true), importHeld(content, notes)]).toEqual([true, true])
    // The coupling this file protects: another product name is not recognized.
    expect(importHeld(message('Other').content, notes, true)).toBe(false)
    providerState.topicPaused = false
    expect(importHeld(content, notes, true)).toBe(false)
  })
})

/** Runs a script in its own process with every fetch recorded and answered here: no network. */
function run(script, args, responses = {}) {
  const log = join(data, 'calls.jsonl')
  const stub = join(data, 'stub.mjs')
  const answers = {
    'external.links': [], 'workflowReplacement.resolve': ['workflow', 'workflow-2'], 'external.syncDependencies': {},
    'chat.routeInitial': { kind: 'task', task: { id: 'task-1', title: 'TKT-1 補貨建議' }, projectId: 'project', workflowId: 'workflow' },
    'external.recordLink': { link: { id: 'link' }, created: true }, ...responses
  }
  const node = { id: issue.uuid, identifier: issue.id, title: issue.title, description: issue.description, url: issue.url, createdAt: '2026-01-01T00:00:00Z', priority: 2,
    state: { name: 'Todo', type: 'unstarted' }, team: { key: 'TKT', name: 'Core' }, project: { name: 'Planning' }, labels: { nodes: [{ name: 'Bug' }] }, assignee: { id: 'user', email: 'sam@example.com', name: 'Sam' } }
  writeFileSync(stub, `import { appendFileSync } from 'node:fs'
const answers = ${JSON.stringify(answers)}, node = ${JSON.stringify(node)}
const none = { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } }
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body)
  appendFileSync(${JSON.stringify(log)}, JSON.stringify({ url, ...body }) + '\\n')
  const reply = value => ({ ok: true, json: async () => value })
  if (url !== 'https://api.linear.app/graphql') return reply({ ok: true, result: answers[body.path] })
  if (body.query.includes('users(')) return reply({ data: { users: { nodes: [{ id: 'user', name: 'Sam', email: body.variables.email }] } } })
  if (body.query.includes('issues(')) return reply({ data: { issues: { nodes: [node], pageInfo: { hasNextPage: false } } } })
  return reply({ data: { issue: { ...node, relations: none, inverseRelations: none } } })
}`)
  return new Promise(done => execFile(process.execPath, ['--import', pathToFileURL(stub).href, join(scripts, script), ...args], {
    cwd: data, timeout: 30_000, env: { PATH: process.env.PATH, HOME: data, ATELIER_DATA: data, ATELIER_IMPORT_STATE_DIR: join(data, 'attempts'), LINEAR_API_KEY: 'fixture-only' }
  }, (error, stdout, stderr) => done({ code: error ? error.code : 0, stdout, stderr,
    calls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [] })))
}
const importArgs = ['--assignee-email', 'sam@example.com', '--allow-project', 'project', '--allow-workflow', 'workflow', '--allow-workflow', 'workflow-2', '--limit', '5']

describe('linear-import.mjs as a scheduled job runs it', () => {
  it('sends the same message with only the flags the job passes', async () => {
    identity(linear)
    const trace = join(data, 'job', 'trace.jsonl')
    const result = await run('linear-import.mjs', [...importArgs, '--trace', trace])
    expect(result).toMatchObject({ code: 0, stderr: '' })
    const routed = result.calls.filter(call => call.path === 'chat.routeInitial')
    expect(routed.map(call => call.input)).toEqual([{ content: PREVIOUS, title: 'TKT-1 補貨建議', notes: 'Steps to reproduce',
      externalSource: { source: 'linear', externalId: 'uuid-1', externalKey: 'TKT-1', url: issue.url, title: issue.title },
      allowedProjectIds: ['project'], allowedWorkflowIds: ['workflow', 'workflow-2'] }])
    expect(readFileSync(trace, 'utf8')).toContain('"event":"imported"')
    expect(existsSync(join(data, 'linear-import-traces'))).toBe(false)
  })

  it.each([
    ['without identity.json', () => {}, 'workspace'], ['without the product', () => identity({ ...linear, product: undefined }), 'product'],
    ['with an unusable product', () => identity({ ...linear, product: 'Bu\nff' }), 'product']
  ])('stops %s before it reads or writes anything', async (_name, prepare, missing) => {
    prepare()
    const result = await run('linear-import.mjs', importArgs)
    expect(result).toMatchObject({ code: 1, calls: [] })
    expect(result.stderr).toContain(`Linear ${missing} is missing`)
    expect(existsSync(join(data, 'linear-import-traces'))).toBe(false)
  })

  const raw = text => writeFileSync(join(data, 'identity.json'), text)
  const unusable = [
    ['truncated JSON', () => raw('{"linear":')], ['an oversized file', () => raw(JSON.stringify({ linear, pad: 'x'.repeat(70_000) }))],
    ['an array at the top level', () => raw(JSON.stringify([{ linear }]))], ['a directory', () => mkdirSync(join(data, 'identity.json'))],
    ...(process.getuid?.() === 0 ? [] : [['a file without read permission', () => { identity(linear); chmodSync(join(data, 'identity.json'), 0) }]])
  ]
  it.each(unusable)('neither imports nor creates on defaults with an unusable identity.json: %s', async (_name, corrupt) => {
    corrupt()
    expect(await run('linear-import.mjs', importArgs)).toMatchObject({ code: 1, calls: [], stderr: expect.stringContaining('Linear workspace is missing') })
    writeFileSync(join(data, 'request.json'), JSON.stringify({ teamId: 'team', taskId: 'task', requestKey: 'key', title: 'Title' }))
    expect(await run('linear-create.mjs', ['--input', join(data, 'request.json')])).toMatchObject({ code: 1, calls: [], stderr: expect.stringContaining('Linear email is missing') })
  })
  it('runs on the configured Linear block when only a Chrome profile is bad', async () => {
    raw(JSON.stringify({ linear, chromeProfiles: [{ email: 'typo@example', purpose: 'website', label: 'x' }] }))
    const result = await run('linear-import.mjs', importArgs)
    expect(result.calls.find(call => call.path === 'chat.routeInitial').input.content).toBe(PREVIOUS)
  })

  it('takes every value from flags, and the account from identity.json without one', async () => {
    const flags = ['--workspace', 'acme', '--team', 'Core', '--product', 'Acme']
    const first = await run('linear-import.mjs', [...importArgs, ...flags, '--trace', join(data, 'a.jsonl')])
    expect(first.calls.find(call => call.path === 'chat.routeInitial').input.content).toBe(PREVIOUS)
    rmSync(join(data, 'calls.jsonl'))
    identity({ ...linear, email: 'configured@example.com' })
    const second = await run('linear-import.mjs', ['--dry-run', '--trace', join(data, 'b.jsonl')])
    expect(second.code).toBe(0)
    expect(second.calls[0].variables).toEqual({ email: 'configured@example.com' })
  })

  it('writes its default trace to the data dir, not to the working directory', async () => {
    identity(linear)
    expect((await run('linear-import.mjs', [...importArgs, '--dry-run'])).code).toBe(0)
    expect(readdirSync(join(data, 'linear-import-traces'))).toEqual([expect.stringMatching(/^linear-import-.*\.jsonl$/)])
    expect(existsSync(join(data, 'outputs'))).toBe(false)
  })
})

it('linear-writeback.mjs runs with --since alone and needs no identity', async () => {
  expect(await run('linear-writeback.mjs', ['--since', '2026-01-01T00:00:00Z'])).toMatchObject({ code: 0, stderr: '', calls: [{ path: 'external.links', input: { source: 'linear' } }] })
})
