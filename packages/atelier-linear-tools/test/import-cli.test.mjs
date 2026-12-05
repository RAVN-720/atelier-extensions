import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { beginImportAttempt } from '../lib/linear-import-attempts.mjs'

const scripts = fileURLToPath(new URL('../', import.meta.url))
const preload = fileURLToPath(new URL('./fixtures/import-preload.mjs', import.meta.url))
const daemonUrl = 'https://daemon.example.invalid'
const node = {
  id: 'uuid-1',
  identifier: 'TKT-1',
  title: '補貨建議',
  description: 'Steps to reproduce',
  url: 'https://linear.app/acme/issue/TKT-1',
  createdAt: '2026-01-01T00:00:00Z',
  priority: 2,
  state: { name: 'Todo', type: 'unstarted' },
  team: { key: 'TKT', name: 'Core' },
  project: { name: 'Planning' },
  labels: { nodes: [{ name: 'Bug' }] },
  assignee: { id: 'user', email: 'sam@example.com', name: 'Sam' }
}
const linear = { email: 'sam@example.com', workspace: 'acme', team: 'Core', product: 'Acme' }
const importArgs = ['--assignee-email', 'sam@example.com', '--allow-project', 'project', '--allow-workflow', 'workflow', '--allow-workflow', 'workflow-2', '--limit', '5']

/** Historical routing text. The daemon also recognizes the product from this message. */
const previousContent = [
  '這是 Acme 產品在 Linear（workspace acme、team Core）上指派給我的 issue，匯入 Atelier 以便推進。',
  '',
  'Linear workspace: acme / team: Core',
  'Issue: TKT-1 — 補貨建議',
  'Linear issue UUID: uuid-1',
  'URL: https://linear.app/acme/issue/TKT-1',
  'Status: Todo (unstarted)',
  'Priority: 2',
  'Linear project: Planning',
  'Labels: Bug',
  'Assignee: Sam <sam@example.com>',
  '',
  '描述 / 驗收條件：',
  'Steps to reproduce'
].join('\n')

function tempData(t) {
  const data = mkdtempSync(join(tmpdir(), 'atelier-linear-import-'))
  t.after(() => rmSync(data, { recursive: true, force: true }))
  return data
}

function run(data, script, args) {
  const fixture = join(data, 'fixture.json')
  const log = join(data, 'calls.jsonl')
  writeFileSync(log, '')
  const answers = {
    'external.links': [],
    'workflowReplacement.resolve': ['resolved-workflow', 'resolved-workflow-2'],
    'external.syncDependencies': {},
    'chat.routeInitial': { kind: 'task', task: { id: 'task-1', title: 'TKT-1 補貨建議' }, projectId: 'project', workflowId: 'resolved-workflow' },
    'external.recordLink': { link: { id: 'link' }, created: true }
  }
  writeFileSync(fixture, JSON.stringify({ answers, log, node, daemonUrl }))
  return new Promise(resolve => execFile(process.execPath, ['--import', preload, join(scripts, script), ...args], {
    cwd: data,
    timeout: 5000,
    env: {
      ATELIER_DATA: data,
      ATELIER_IMPORT_STATE_DIR: join(data, 'attempts'),
      ATELIER_URL: daemonUrl + '/',
      ATELIER_EXECUTION_KIND: 'task',
      ATELIER_TOKEN: 'mock-daemon-token',
      LINEAR_API_KEY: 'mock-linear-token',
      IMPORT_TEST_FIXTURE: fixture
    }
  }, (error, stdout, stderr) => resolve({
    code: error?.code ?? (error ? -1 : 0), stdout, stderr,
    calls: readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
  })))
}

describe('scheduled Linear import CLI', () => {
  it('stops before reads or writes if the product is missing', async t => {
    const data = tempData(t)
    writeFileSync(join(data, 'identity.json'), JSON.stringify({ linear: { ...linear, product: undefined } }))
    const result = await run(data, 'linear-import.mjs', importArgs)
    assert.equal(result.code, 1)
    assert.deepEqual(result.calls, [])
    assert.match(result.stderr, /Linear product is missing/)
    assert.equal(existsSync(join(data, 'linear-import-traces')), false)
  })

  for (const [name, corrupt] of [
    ['truncated JSON', path => writeFileSync(path, '{"linear":')],
    ['an oversized file', path => writeFileSync(path, JSON.stringify({ linear, pad: 'x'.repeat(70_000) }))],
    ['an array at the top level', path => writeFileSync(path, JSON.stringify([{ linear }]))],
    ['a directory', path => mkdirSync(path)],
    ...(process.getuid?.() === 0 ? [] : [['a file without read permission', path => {
      writeFileSync(path, JSON.stringify({ linear }))
      chmodSync(path, 0)
    }]])
  ]) {
    it(`refuses to import or create using ${name} as identity.json`, async t => {
      const data = tempData(t)
      corrupt(join(data, 'identity.json'))
      const imported = await run(data, 'linear-import.mjs', importArgs)
      assert.equal(imported.code, 1)
      assert.deepEqual(imported.calls, [])
      assert.match(imported.stderr, /Linear workspace is missing/)

      const request = join(data, 'request.json')
      writeFileSync(request, JSON.stringify({ teamId: 'team', taskId: 'task', requestKey: 'key', title: 'Title' }))
      const created = await run(data, 'linear-create.mjs', ['--input', request])
      assert.equal(created.code, 1)
      assert.deepEqual(created.calls, [])
      assert.match(created.stderr, /Linear email is missing/)
    })
  }

  it('uses the Linear identity when a separate Chrome profile is invalid', async t => {
    const data = tempData(t)
    const identity = { linear, chromeProfiles: [{ email: 'typo@example', purpose: 'website', label: 'x' }] }
    writeFileSync(join(data, 'identity.json'), JSON.stringify(identity))
    const result = await run(data, 'linear-import.mjs', importArgs)
    assert.equal(result.code, 0, result.stderr)
    const route = result.calls.find(call => call.path === 'chat.routeInitial')
    assert.equal(route.input.content, previousContent)
    assert.equal(route.input.notes, node.description)
    assert.deepEqual(route.input.allowedProjectIds, ['project'])
    assert.deepEqual(route.input.allowedWorkflowIds, ['resolved-workflow', 'resolved-workflow-2'])

    const traceDir = join(data, 'linear-import-traces')
    const [traceName] = readdirSync(traceDir)
    assert.match(traceName, /^linear-import-.*\.jsonl$/)
    const raw = readFileSync(join(traceDir, traceName), 'utf8')
    assert.ok(raw.endsWith('\n'))
    const trace = raw.trimEnd().split('\n').map(line => JSON.parse(line))
    assert.ok(trace.some(row => row.event === 'imported' && row.externalId === 'uuid-1'))
    assert.deepEqual(readdirSync(join(data, 'attempts')), [])
  })

  it('reads the inventory pause policy and honors a custom trace path', async t => {
    const data = tempData(t)
    writeFileSync(join(data, 'identity.json'), JSON.stringify({ linear }))
    writeFileSync(join(data, 'linear-import-policy.json'), '{"pauseInventory":true}')
    const tracePath = join(data, 'custom', 'paused.jsonl')
    const result = await run(data, 'linear-import.mjs', [...importArgs, '--trace', tracePath])
    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout).skipped, { inventory_paused_by_user: 1 })
    assert.equal(result.calls.some(call => call.path === 'chat.routeInitial'), false)
    assert.equal(existsSync(join(data, 'linear-import-traces')), false)
    const last = JSON.parse(readFileSync(tracePath, 'utf8').trimEnd().split('\n').at(-1))
    assert.equal(last.event, 'run_end')
    assert.equal(last.summary.tracePath, tracePath)
  })

  it('reads the pause policy from --policy instead of the data dir default', async t => {
    const data = tempData(t)
    writeFileSync(join(data, 'identity.json'), JSON.stringify({ linear }))
    writeFileSync(join(data, 'linear-import-policy.json'), '{"pauseInventory":false}')
    const policy = join(data, 'custom-policy.json')
    writeFileSync(policy, '{"pauseInventory":true}')
    const result = await run(data, 'linear-import.mjs', [...importArgs, '--policy', policy])
    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout).skipped, { inventory_paused_by_user: 1 })
    assert.equal(result.calls.some(call => call.path === 'chat.routeInitial'), false)
  })

  it('leaves a legacy unresolved attempt file intact and does not route the issue again', async t => {
    const data = tempData(t)
    writeFileSync(join(data, 'identity.json'), JSON.stringify({ linear }))
    const marker = beginImportAttempt(join(data, 'attempts'), daemonUrl, linear.email, node.id)
    const before = readFileSync(marker, 'utf8')
    const result = await run(data, 'linear-import.mjs', importArgs)
    assert.equal(result.code, 2, result.stderr)
    assert.match(JSON.parse(result.stdout).aborted.reason, /unresolved import attempt/)
    assert.equal(result.calls.some(call => call.path === 'chat.routeInitial'), false)
    assert.equal(readFileSync(marker, 'utf8'), before)
  })
})
