// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const host = vi.hoisted(() => ({ script: '', data: '', db: null as Database.Database | null,
  homes: [{ lane: 'codex1', home: '/home/me/.codex-atelier-1' }, { lane: 'codex2', home: '/home/me/.codex-atelier-2' }],
  output: '', error: null as Error | null, fork: vi.fn() }))
vi.mock('node:child_process', async original => ({ ...await original<typeof import('node:child_process')>(), fork: host.fork }))
vi.mock('@atelier-main/paths', () => ({ dataDir: () => host.data }))
vi.mock('@atelier-main/db', () => ({ getDb: () => ({ $client: host.db }) }))
vi.mock('@atelier-main/execution-settings', () => ({ codexAccountHomes: () => host.homes }))
import { buildCodexSessionsRefs, codexSessionsRefsReader } from '@atelier-main/codex-sessions'
import { agentOutputsRefsReader, buildAgentOutputsRefs } from '@atelier-main/agent-outputs'
import { migrateAgentOutputRefs } from '@atelier-main/db/agent-output-refs'
import { forwardScrubbed } from '@atelier-main/credential-vault-redaction'
import { retentionDir, writePrivateJson } from '@atelier-main/retention-storage'
import { UpdateGate, UpdateAdmissionError, UpdatePausedError, UpdateBusyError, updateGate, withAdmissionHandle } from '@atelier-main/update-gate'
import { AGENT_OUTPUTS_CHILD_TIMEOUT_MS, AGENT_OUTPUTS_STOP_GRACE_MS, activate, createAgentOutputsService, createCodexSessionsService, profileArgs } from '../src/index'

const dependencies = {
  dataPath: () => host.data,
  retentionDirectory: retentionDir,
  writePrivateJson,
  readRefs: agentOutputsRefsReader,
  reserveScript: () => updateGate().reserve({ kind: 'script' }),
  withAdmission: withAdmissionHandle,
  isUpdateAdmissionError: (error: unknown) => error instanceof UpdateAdmissionError,
  isUpdatePausedError: (error: unknown) => error instanceof UpdatePausedError,
  forwardDiagnostics: (stream: NodeJS.ReadableStream) => forwardScrubbed(stream as PassThrough, process.stderr)
}
let service: ReturnType<typeof createAgentOutputsService>
const runAgentOutputsArchive: typeof service.run = options => service.run(options)
const agentOutputsMarkerPath = () => service.marker()
const stopAgentOutputsArchiveForUpdate = () => service.stopForUpdate()

const OUT = '/home/me/.local/share/atelier/agent/outputs'
let directory: string
let warn: ReturnType<typeof vi.spyOn>
let info: ReturnType<typeof vi.spyOn>
const refsFile = () => join(host.data, 'artifact-retention/agent-outputs-refs.json')
const localSource = () => ({ module: join(directory, 'archive-refs.cjs'), database: join(host.data, 'atelier.db') })
const archive = { bucket: 'bucket', prefix: 'host-a/atelier-agent-outputs/20261124T000000Z', objectName: 'host-a/atelier-agent-outputs/20261124T000000Z/archive.tar.zst', bytes: 4096 }
const report = (domain: Record<string, unknown> = {}) => ({ freedBytes: 8192, availableBefore: 100, availableAfter: 8292,
  domains: { 'agent-outputs': { status: 'archived', deleted: [{ name: 'old', bytes: 8192 }], planned: [], failed: [], kept: [{ name: 'new', reason: 'recent' }], deferred: 2, archive, ...domain } } })
const SCHEMA = `CREATE TABLE tasks(id TEXT PRIMARY KEY,status TEXT,notes TEXT,attachments TEXT);
  CREATE TABLE task_stage_records(task_id TEXT,output TEXT); CREATE TABLE stage_check_runs(task_id TEXT,log_path TEXT,command TEXT);
  CREATE TABLE subagent_runs(status TEXT,brief TEXT,cwd TEXT,result TEXT); CREATE TABLE workflow_incidents(status TEXT,body TEXT);
  CREATE TABLE task_node_visits(status TEXT,output TEXT);
  CREATE TABLE messages(content TEXT,attachments TEXT); CREATE TABLE work_session_messages(content TEXT,reply TEXT,attachments TEXT);
  CREATE TABLE agent_interactions(description TEXT,html TEXT,brief TEXT);
  CREATE TABLE workflow_nodes(goal TEXT,script_source TEXT); CREATE TABLE projects(description TEXT,instructions TEXT);
  CREATE TABLE owners(loop TEXT); CREATE TABLE owner_state(body TEXT); CREATE TABLE managed_scripts(source TEXT); CREATE TABLE owner_metrics(script TEXT);`
beforeEach(() => {
  vi.stubEnv('ATELIER_UPDATE_HANDOFF', '1')
  directory = mkdtempSync(join(tmpdir(), 'agent-outputs-daemon-'))
  host.data = join(directory, 'Application Support/atelier')
  host.script = join(directory, 'agent-outputs.mjs')
  writeFileSync(host.script, '// fixture only\n')
  service = createAgentOutputsService(dependencies, host.script)
  host.db = new Database(':memory:'); host.db.exec(SCHEMA); migrateAgentOutputRefs(host.db)
  host.output = JSON.stringify(report()) + '\n'; host.error = null
  children.length = 0
  host.fork.mockReset().mockImplementation(() => {
    const child = new FakeChild(); children.push(child)
    queueMicrotask(() => child.finish()); return child
  })
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  info = vi.spyOn(console, 'info').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers(); vi.unstubAllEnvs()
  warn.mockRestore(); info.mockRestore(); host.db!.close()
  rmSync(directory, { recursive: true, force: true })
})
/** A forked child: stdout, stderr, the IPC channel and its exit. */
class FakeChild extends EventEmitter {
  stdout = Object.assign(new EventEmitter(), { setEncoding() { return this } })
  stderr = new PassThrough()
  sent: unknown[] = []
  send = vi.fn((message: unknown, callback?: (error: Error | null) => void) => { this.sent.push(message); callback?.(null); return true })
  kill = vi.fn()
  finish(error = host.error, output = host.output, exitCode: number | null = 0, signal: NodeJS.Signals | null = null) {
    if (error) { this.emit('error', error); this.emit('close', 1, null); return }
    this.stdout.emit('data', output); this.emit('close', exitCode, signal)
  }
}
const children: FakeChild[] = []
const insert = (table: string, ...values: unknown[]) => host.db!.prepare(`INSERT INTO ${table} VALUES(${values.map(() => '?').join(',')})`).run(...values)

it('collects references from open work, active visits, all chat and configuration, ignoring finished tasks', () => {
  insert('tasks', 'open', 'backlog', `notes ${OUT}/task-notes`, JSON.stringify([`${OUT}/task-attachment.png`]))
  insert('tasks', 'done', 'done', `notes ${OUT}/finished-notes`, null)
  insert('tasks', 'gone', 'canceled', null, null)
  insert('task_stage_records', 'open', JSON.stringify({ summary: `${OUT}/stage-output` }))
  insert('task_stage_records', 'done', JSON.stringify({ summary: `${OUT}/finished-stage` }))
  insert('stage_check_runs', 'open', `${OUT}/check-log.txt`, `node x > ${OUT}/check-command.txt`)
  insert('subagent_runs', 'running', `brief ${OUT}/sub-brief`, `${OUT}/sub-cwd`, null)
  insert('subagent_runs', 'done', `brief ${OUT}/sub-finished`, null, null)
  insert('workflow_incidents', 'open', `${OUT}/incident`)
  insert('workflow_incidents', 'dismissed', `${OUT}/dismissed-incident`)
  insert('task_node_visits', 'active', `${OUT}/visit`)
  insert('task_node_visits', 'completed', `${OUT}/old-visit`)
  insert('messages', `![chart](<${OUT}/chart.png>)`, null)
  insert('work_session_messages', null, `reply ${OUT}/reply.png`, null)
  insert('agent_interactions', null, `<img src="${OUT}/form.png">`, null)
  insert('owner_state', `${OUT}/owner-state`)
  insert('messages', `also ${OUT}/task-notes`, null)
  const refs = buildAgentOutputsRefs(500)
  expect(refs).toMatchObject({ version: 1, generatedAt: 500, dataDir: host.data })
  expect(refs.refs).toEqual([
    ...['task-notes', 'task-attachment.png"]', 'stage-output"}', 'check-log.txt', 'check-command.txt', 'sub-brief', 'sub-cwd', 'incident'].map(segment => ({ kind: 'task', segment })),
    { kind: 'visit', segment: 'visit' },
    ...['chart.png>)', 'task-notes', 'reply.png', 'form.png">'].map(segment => ({ kind: 'chat', segment })),
    { kind: 'config', segment: 'owner-state' }
  ])
})

it('fails closed without launching a child when a reference table is missing', async () => {
  host.db!.exec('DROP TABLE agent_interactions')
  expect(() => buildAgentOutputsRefs()).toThrow()
  await expect(runAgentOutputsArchive({ source: 'host' })).resolves.toBeNull()
  expect(host.fork).not.toHaveBeenCalled()
})

it('writes private references and launches a bounded child with argument arrays', async () => {
  insert('messages', `${OUT}/kept.png`, null)
  host.output = `diagnostic\n${host.output}`
  const pending = runAgentOutputsArchive({ source: 'host' })
  await vi.waitFor(() => expect(host.fork).toHaveBeenCalledOnce())
  const [script, args, options] = host.fork.mock.calls[0]
  expect(script).toBe(host.script)
  expect(args).toEqual(['--json', '--data', host.data, '--refs-file', refsFile()])
  expect(options).toMatchObject({ execPath: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' }, timeout: AGENT_OUTPUTS_CHILD_TIMEOUT_MS,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
  expect(options).not.toHaveProperty('shell')
  // Its diagnostics still reach the process log, through the vault scrubber.
  const log = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  try {
    children[0].stderr.write('child diagnostic\n')
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith(Buffer.from('child diagnostic\n')))
  } finally { log.mockRestore() }
  expect(statSync(refsFile()).mode & 0o777).toBe(0o600)
  expect(JSON.parse(readFileSync(refsFile(), 'utf8')).refs).toEqual([{ kind: 'chat', segment: 'kept.png' }])
  await expect(pending).resolves.toEqual({ freedBytes: 8192, deleted: 1, skipped: {}, availableBefore: 100, availableAfter: 8292, dryRun: false,
    reportPath: join(host.data, 'artifact-retention/agent-outputs-latest.json'), planned: 0, plannedBytes: 0, kept: 1, deferred: 2, failed: 0, archive })
  expect(statSync(agentOutputsMarkerPath()).mode & 0o777).toBe(0o600)
  expect(JSON.parse(readFileSync(agentOutputsMarkerPath(), 'utf8'))).toMatchObject({ source: 'host', freedBytes: 8192, prefix: archive.prefix })
})

it('reports capture pruning separately from archived deletions without counting freed bytes twice', async () => {
  host.output = JSON.stringify(report({
    pruned: [{ path: 'theme/captures/base', bytes: 4096 }, { path: 'theme/captures/after', bytes: 2048 }],
    prunedCount: 2, prunedBytes: 6144, prunePlanned: ['next/captures/base'], prunePlannedBytes: 1024
  }))
  await expect(runAgentOutputsArchive({ source: 'host' })).resolves.toMatchObject({
    freedBytes: 8192, deleted: 1, pruned: { count: 2, bytes: 6144, planned: 1, plannedBytes: 1024 }
  })
})

it.each([
  ...['prunedCount', 'prunedBytes', 'prunePlannedBytes'].flatMap(field => [-1, 0.5, '1'].map(value => ({ field, value }))),
  ...['pruned', 'prunePlanned'].flatMap(field => [null, {}, '1'].map(value => ({ field, value })))
])('rejects invalid capture prune accounting $field=$value', async ({ field, value }) => {
  host.output = JSON.stringify(report({ [field]: value }))
  await expect(runAgentOutputsArchive({ source: 'host' })).resolves.toBeNull()
  expect(existsSync(agentOutputsMarkerPath())).toBe(false)
  expect(host.fork).toHaveBeenCalledOnce()
})

it.each([false, true])('uses the local source without building or persisting references, dryRun=%s', async dryRun => {
  const readRefs = vi.fn(dependencies.readRefs), writeJson = vi.fn(writePrivateJson), refsSource = vi.fn(localSource)
  service = createAgentOutputsService({ ...dependencies, readRefs, writePrivateJson: writeJson, refsSource }, host.script,
    () => ({ hostLabel: 'machine', protectedNames: ['tool-locks'] }))
  writePrivateJson(refsFile(), { obsolete: true })
  holdChild()
  const pending = runAgentOutputsArchive({ source: 'host', dryRun })
  await vi.waitFor(() => expect(children).toHaveLength(1))
  expect(host.fork.mock.calls[0][1]).toEqual(['--json', '--data', host.data, '--refs-source', localSource().module,
    '--database', localSource().database, ...(dryRun ? ['--dry-run'] : []), '--host-label', 'machine', '--protect', 'tool-locks'])
  expect(refsSource).toHaveBeenCalledOnce()
  expect(readRefs).not.toHaveBeenCalled()
  expect(writeJson).not.toHaveBeenCalled()
  expect(existsSync(refsFile())).toBe(false)
  // No later message can make this run fall back to the daemon's references.
  children[0].emit('message', { type: 'agent-outputs-refs-request', id: 'stray' })
  expect(children[0].sent).toEqual([{ type: 'agent-outputs-refs', id: 'stray', error: 'Reference refresh failed' }])
  children[0].emit('message', { type: 'agent-outputs-homes-request', id: 'unsupported' })
  children[0].emit('message', { type: 'agent-outputs-refs-request', id: 1 })
  children[0].emit('message', { type: 'codex-sessions-refs-request', id: 'wrong-domain' })
  expect(children[0].sent).toHaveLength(1)
  children[0].finish()
  await expect(pending).resolves.toMatchObject({ dryRun, deleted: 1 })
  expect(readRefs).not.toHaveBeenCalled()
  expect(writeJson.mock.calls.every(([file]) => file !== refsFile())).toBe(true)
  expect(existsSync(refsFile())).toBe(false)
})

it('keeps a failed source lookup from falling back and allows the next run to recover', async () => {
  const readRefs = vi.fn(dependencies.readRefs)
  const refsSource = vi.fn(localSource).mockImplementationOnce(() => { throw new Error('Source unavailable') })
  service = createAgentOutputsService({ ...dependencies, readRefs, refsSource }, host.script)
  await expect(runAgentOutputsArchive({ source: 'host' })).resolves.toBeNull()
  expect(host.fork).not.toHaveBeenCalled()
  expect(readRefs).not.toHaveBeenCalled()
  expect(existsSync(refsFile())).toBe(false)
  prepareBothModes(false)
  await expect(runAgentOutputsArchive({ source: 'daily' })).resolves.toMatchObject({ deleted: 1 })
  expect(host.fork).toHaveBeenCalledOnce()
  expect(readRefs).not.toHaveBeenCalled()
})

it('passes the profile host label and protected names to the child, dropping values it would refuse', async () => {
  const profile = { hostLabel: 'host-a', protectedNames: ['tool-locks', '--json', 'a/b', 7] }
  service = createAgentOutputsService(dependencies, host.script, () => profile)
  await runAgentOutputsArchive({ source: 'host' })
  expect(host.fork.mock.calls[0][1]).toEqual(['--json', '--data', host.data, '--refs-file', refsFile(), '--host-label', 'host-a', '--protect', 'tool-locks'])
  expect(profileArgs({ hostLabel: '../x' })).toEqual([])
})

it.each([
  ['current', 'failed', 1],
  ['legacy', 'skipped', 0]
] as const)('reports a %s upload failure for every trigger and retains the daily throttle', async (_name, status, exitCode) => {
  host.output = JSON.stringify({ ...report({ status, reason: 'upload-failed', deleted: [], archive: null }), ...(status === 'failed' ? { error: 'B2 upload failed' } : {}) })
  host.fork.mockImplementation(() => {
    const child = new FakeChild(); children.push(child)
    queueMicrotask(() => child.finish(null, host.output, exitCode)); return child
  })
  for (const source of ['daily', 'disk-check', 'host'] as const) {
    await expect(runAgentOutputsArchive({ source })).resolves.toMatchObject({ deleted: 0, skipped: {}, failures: { 'agent-outputs': 'upload-failed' }, archive: null })
    expect(JSON.parse(readFileSync(agentOutputsMarkerPath(), 'utf8'))).toMatchObject({ source, prefix: null, failures: { 'agent-outputs': 'upload-failed' } })
  }
  host.output = JSON.stringify(report())
  host.fork.mockImplementation(() => { const child = new FakeChild(); queueMicrotask(() => child.finish()); return child })
  expect(await runAgentOutputsArchive({ source: 'host' })).not.toHaveProperty('failures')
  expect(JSON.parse(readFileSync(agentOutputsMarkerPath(), 'utf8'))).not.toHaveProperty('failures')
})

it('rebuilds references only when the database changed, by this connection or another process', () => {
  host.db!.close(); host.db = new Database(join(directory, 'atelier.db')); host.db.exec(SCHEMA); migrateAgentOutputRefs(host.db)
  const other = new Database(join(directory, 'atelier.db'))
  try {
    const read = agentOutputsRefsReader(), segments = () => read().refs.map(ref => ref.segment)
    expect(segments()).toEqual([])
    const prepare = vi.spyOn(host.db, 'prepare')
    expect(segments()).toEqual([])
    expect(prepare.mock.calls.some(([query]) => String(query).includes('outputs'))).toBe(false)
    other.prepare('INSERT INTO messages VALUES(?,?)').run(`${OUT}/other process.png`, null)
    expect(segments()).toEqual(['other process.png'])
    insert('agent_interactions', `${OUT}/this connection.png`, null, null)
    expect(segments()).toEqual(['other process.png', 'this connection.png'])
  } finally { other.close() }
})

it.each([false, true].flatMap(dryRun => [false, true].map(local => ({ dryRun, local }))))('single-flights equal-mode callers and serializes the other mode: first dryRun=$dryRun, local=$local', async ({ dryRun, local }) => {
  if (local) service = createAgentOutputsService({ ...dependencies, refsSource: localSource }, host.script)
  host.fork.mockImplementation(() => { const child = new FakeChild(); children.push(child); return child })
  const a = runAgentOutputsArchive({ source: 'daily', dryRun }), b = runAgentOutputsArchive({ source: 'disk-check', dryRun }), other = runAgentOutputsArchive({ source: 'host', dryRun: !dryRun })
  await vi.waitFor(() => expect(children).toHaveLength(1))
  prepareBothModes(!dryRun)
  children[0].finish()
  expect(await a).toEqual(await b)
  await vi.waitFor(() => expect(children).toHaveLength(2))
  expect(host.fork.mock.calls[1][1].includes('--dry-run')).toBe(!dryRun)
  prepareBothModes(dryRun)
  children[1].finish()
  await expect(other).resolves.toMatchObject({ dryRun: !dryRun })
  prepareBothModes(false)
})

const target = 'a'.repeat(40)
const gate = () => new UpdateGate(join(host.data, 'update-gate'), () => new Set([process.pid]))
function holdChild() {
  host.fork.mockImplementation(() => { const child = new FakeChild(); children.push(child); return child })
}
function prepareBothModes(blocked: boolean) {
  for (const options of [{}, { handoff: 2 }]) {
    const prepare = () => gate().prepare(target, () => ({ durable: [], transient: [] }), options)
    if (blocked) expect(prepare).toThrow(UpdateBusyError)
    else gate().release(prepare().token)
  }
}
it.each([false, true])('protects the archive until child close, dryRun=%s', async dryRun => {
  holdChild()
  const pending = runAgentOutputsArchive({ source: 'daily', dryRun })
  await vi.waitFor(() => expect(children).toHaveLength(1))
  prepareBothModes(!dryRun)
  // Exit does not mean its streams have closed or its report has been read.
  children[0].emit('exit', 0, null)
  prepareBothModes(!dryRun)
  children[0].finish()
  await expect(pending).resolves.toMatchObject({ dryRun, deleted: 1 })
  prepareBothModes(false)
})
// Disk pressure reports must not call a deferred archive a failure.
const updateSkipped = { freedBytes: 0, deleted: 0, skipped: { 'agent-outputs': 'updater-busy' } }
it.each([
  { source: 'daily', dryRun: false }, { source: 'disk-check', dryRun: false },
  { source: 'host', dryRun: false }, { source: 'host', dryRun: true },
  { source: 'host', dryRun: true, waitingReal: true }
] as const)('honors the update drain: $source, dryRun=$dryRun', async options => {
  const lease = gate().beginDrain(target)
  const refused = 'waitingReal' in options ? expect(runAgentOutputsArchive({ source: 'host' })).rejects.toBeInstanceOf(UpdatePausedError) : null
  const pending = runAgentOutputsArchive(options)
  // Admission is shared, but each caller must keep its own refusal contract.
  const joined = options.dryRun ? null : runAgentOutputsArchive({ source: options.source === 'host' ? 'daily' : 'host' })
  const joiningOutcome = !joined ? null : options.source === 'host'
    ? expect(joined).resolves.toMatchObject(updateSkipped) : expect(joined).rejects.toBeInstanceOf(UpdatePausedError)
  if (options.dryRun) await expect(pending).resolves.toMatchObject({ dryRun: true })
  else if (options.source === 'host') await expect(pending).rejects.toBeInstanceOf(UpdatePausedError)
  else await expect(pending).resolves.toMatchObject(updateSkipped)
  await joiningOutcome
  await refused
  expect(host.fork).toHaveBeenCalledTimes(options.dryRun ? 1 : 0)
  expect(existsSync(agentOutputsMarkerPath())).toBe(false)
  expect(existsSync(refsFile())).toBe(options.dryRun)
  gate().release(lease.token)
  // A skipped schedule must be able to retry after the update.
  await expect(runAgentOutputsArchive({ source: 'daily' })).resolves.toMatchObject({ deleted: 1 })
})
it.each((['idle', 'before fork', 'SIGTERM', 'SIGKILL'] as const).flatMap(scenario => [false, true].map(local => ({ scenario, local }))))('stops for a manual update and frees admission: $scenario, local=$local', async ({ scenario, local }) => {
  if (local) service = createAgentOutputsService({ ...dependencies, refsSource: localSource }, host.script)
  holdChild()
  const pending = scenario === 'idle' ? null : runAgentOutputsArchive({ source: 'host' })
  if (scenario !== 'idle' && scenario !== 'before fork') await vi.waitFor(() => expect(children).toHaveLength(1))
  const lease = gate().beginDrain(target)
  vi.useFakeTimers()
  let stopped = false
  const stopping = stopAgentOutputsArchiveForUpdate().then(() => { stopped = true })
  if (scenario === 'SIGTERM' || scenario === 'SIGKILL') {
    const child = children[0]
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM')
    await vi.advanceTimersByTimeAsync(AGENT_OUTPUTS_STOP_GRACE_MS - 1)
    expect(child.kill).toHaveBeenCalledTimes(1)
    if (scenario === 'SIGKILL') {
      await vi.advanceTimersByTimeAsync(1)
      expect(child.kill).toHaveBeenLastCalledWith('SIGKILL')
    }
    expect(stopped).toBe(false)
    prepareBothModes(true)
    child.finish(null, '', null, scenario)
  }
  await stopping
  if (pending) await expect(pending).resolves.toBeNull()
  expect(existsSync(agentOutputsMarkerPath())).toBe(false)
  if (scenario === 'before fork') expect(host.fork).not.toHaveBeenCalled()
  gate().release(lease.token)
  prepareBothModes(false)
  await stopAgentOutputsArchiveForUpdate()
  host.fork.mockImplementation(() => { const child = new FakeChild(); queueMicrotask(() => child.finish()); return child })
  await expect(runAgentOutputsArchive({ source: 'daily' })).resolves.toMatchObject({ deleted: 1 })
})


const SESSION_ID = '01234567-89ab-cdef-0123-456789abcdef'
function sessionSchema() {
  host.db!.exec(`
    CREATE TABLE conversations(id TEXT PRIMARY KEY, cli_session_id TEXT, archived INTEGER);
    CREATE TABLE chat_turns(id TEXT PRIMARY KEY, conversation_id TEXT, session_id TEXT);
    CREATE TABLE canvas_sessions(session_id TEXT);
    ALTER TABLE task_stage_records ADD COLUMN id TEXT;
    ALTER TABLE task_stage_records ADD COLUMN session_id TEXT;
    ALTER TABLE subagent_runs ADD COLUMN vendor TEXT;
    ALTER TABLE subagent_runs ADD COLUMN session_id TEXT;
    ALTER TABLE subagent_runs ADD COLUMN pending_message TEXT;
    ALTER TABLE subagent_runs ADD COLUMN parent_kind TEXT;
    ALTER TABLE subagent_runs ADD COLUMN parent_id TEXT;
    INSERT INTO tasks(id,status) VALUES('open','in_progress'),('done','done'),('canceled','canceled');
    INSERT INTO task_stage_records(id,task_id) VALUES('open-stage','open'),('done-stage','done'),('canceled-stage','canceled');
    INSERT INTO conversations(id,archived) VALUES('chat',1);
    INSERT INTO chat_turns(id,conversation_id) VALUES('turn','chat');
  `)
}
it.each([
  ['archived conversation', "UPDATE conversations SET cli_session_id=?", 'chat'],
  ['chat turn', "UPDATE chat_turns SET session_id=?", 'chat'],
  ['canvas session', "INSERT INTO canvas_sessions(session_id) VALUES(?)", 'chat'],
  ['unfinished stage', "UPDATE task_stage_records SET session_id=? WHERE id='open-stage'", 'task'],
  ['finished stage', "UPDATE task_stage_records SET session_id=? WHERE id='done-stage'", null],
  ['canceled stage', "UPDATE task_stage_records SET session_id=? WHERE id='canceled-stage'", null],
  ['queued subagent', "INSERT INTO subagent_runs(session_id,vendor,status) VALUES(?,'codex','queued')", 'subagent'],
  ['running subagent', "INSERT INTO subagent_runs(session_id,vendor,status) VALUES(?,'codex','running')", 'subagent'],
  ['pending-message subagent', "INSERT INTO subagent_runs(session_id,vendor,status,pending_message) VALUES(?,'codex','done','resume')", 'subagent'],
  ['chat-parent subagent', "INSERT INTO subagent_runs(session_id,vendor,status,parent_kind,parent_id) VALUES(?,'codex','done','chat','turn')", 'subagent'],
  ['missing-chat subagent', "INSERT INTO subagent_runs(session_id,vendor,status,parent_kind,parent_id) VALUES(?,'codex','done','chat','missing')", null],
  ['unfinished-stage subagent', "INSERT INTO subagent_runs(session_id,vendor,status,parent_kind,parent_id) VALUES(?,'codex','done','stage','open-stage')", 'subagent'],
  ['finished-stage subagent', "INSERT INTO subagent_runs(session_id,vendor,status,parent_kind,parent_id) VALUES(?,'codex','done','stage','done-stage')", null],
  ['canceled-stage subagent', "INSERT INTO subagent_runs(session_id,vendor,status,parent_kind,parent_id) VALUES(?,'codex','done','stage','canceled-stage')", null],
  ['other-vendor subagent', "INSERT INTO subagent_runs(session_id,vendor,status) VALUES(?,'claude','running')", null]
] as const)('collects resumable Codex references: %s', (_name, sql, kind) => {
  sessionSchema()
  host.db!.prepare(sql).run(SESSION_ID)
  expect(buildCodexSessionsRefs(500)).toEqual({ version: 1, generatedAt: 500, dataDir: host.data,
    homes: host.homes, threads: kind ? [{ id: SESSION_ID, kind }] : [] })
})

it('ignores malformed session IDs and fails closed when a Codex reference table is missing', () => {
  sessionSchema()
  host.db!.prepare('UPDATE conversations SET cli_session_id=?').run('not-a-thread')
  expect(buildCodexSessionsRefs().threads).toEqual([])
  host.db!.exec('DROP TABLE canvas_sessions')
  expect(() => buildCodexSessionsRefs()).toThrow()
})

it('refreshes Codex references after local or external writes and reads managed homes on every snapshot', () => {
  host.db!.close(); host.db = new Database(join(directory, 'sessions.db')); host.db.exec(SCHEMA); migrateAgentOutputRefs(host.db); sessionSchema()
  const other = new Database(join(directory, 'sessions.db'))
  const originalHomes = host.homes
  try {
    const read = codexSessionsRefsReader()
    expect(read().threads).toEqual([])
    other.prepare('UPDATE conversations SET cli_session_id=?').run(SESSION_ID)
    expect(read().threads).toEqual([{ id: SESSION_ID, kind: 'chat' }])
    host.db!.prepare('UPDATE conversations SET cli_session_id=NULL').run()
    host.homes = [...originalHomes, { lane: 'codex-removed', home: '/home/me/.codex-atelier-deadbeef' }]
    expect(read()).toMatchObject({ threads: [], homes: host.homes })
  } finally { other.close(); host.homes = originalHomes }
})

const sessionReport = () => ({ ...report(), domains: { 'codex-sessions': report().domains['agent-outputs'] },
  homes: [{ lane: 'codex1', home: '/home/me/.codex-atelier-1', filesBefore: 1, bytesBefore: 8192, bytesAfter: 0 }],
  removedDirectories: ['.codex-atelier-1/sessions/2026/01/01'] })
it('answers only Codex homes requests in source mode and preserves request failures', async () => {
  const readRefs = vi.fn(codexSessionsRefsReader), readHomes = vi.fn(() => host.homes), refsSource = vi.fn(localSource)
  const writeJson = vi.fn(writePrivateJson)
  const sessions = createCodexSessionsService({ ...dependencies, readRefs, readHomes, refsSource, writePrivateJson: writeJson }, host.script,
    () => ({ hostLabel: 'machine', protectedNames: ['outputs-only'] }))
  const file = join(host.data, 'artifact-retention/codex-sessions-refs.json')
  writePrivateJson(file, { obsolete: true })
  holdChild()
  const pending = sessions.run({ source: 'host' })
  await vi.waitFor(() => expect(children).toHaveLength(1))
  expect(host.fork.mock.calls[0][1]).toEqual(['--json', '--data', host.data, '--refs-source', localSource().module,
    '--database', localSource().database, '--host-label', 'machine'])
  expect(existsSync(file)).toBe(false)
  expect(readRefs).not.toHaveBeenCalled()
  expect(writeJson).not.toHaveBeenCalled()
  expect(refsSource).toHaveBeenCalledOnce()
  children[0].emit('message', { type: 'agent-outputs-homes-request', id: 'wrong-domain' })
  children[0].emit('message', { type: 'codex-sessions-homes-request', id: null })
  expect(children[0].sent).toEqual([])
  children[0].emit('message', { type: 'codex-sessions-homes-request', id: 'homes' })
  expect(children[0].sent).toEqual([{ type: 'codex-sessions-homes', id: 'homes', homes: host.homes }])
  readHomes.mockImplementationOnce(() => { throw new Error('Homes unavailable') })
  children[0].emit('message', { type: 'codex-sessions-homes-request', id: 'failed' })
  expect(children[0].sent[1]).toEqual({ type: 'codex-sessions-homes', id: 'failed', error: 'Homes request failed' })
  children[0].emit('message', { type: 'codex-sessions-refs-request', id: 'stray' })
  expect(children[0].sent[2]).toEqual({ type: 'codex-sessions-refs', id: 'stray', error: 'Reference refresh failed' })
  expect(readHomes).toHaveBeenCalledTimes(2)
  expect(readRefs).not.toHaveBeenCalled()
  children[0].finish(null, JSON.stringify(sessionReport()))
  await expect(pending).resolves.toMatchObject({ deleted: 1, homes: sessionReport().homes })
  expect(existsSync(file)).toBe(false)
  expect(writeJson.mock.calls.every(([path]) => path !== file)).toBe(true)
})

it.each([
  { domain: 'agent-outputs', availableSource: false, homes: false },
  { domain: 'codex-sessions', availableSource: false, homes: true },
  { domain: 'codex-sessions', availableSource: true, homes: false }
] as const)('keeps IPC compatibility: $domain, source=$availableSource, homes=$homes', async ({ domain, availableSource, homes }) => {
  sessionSchema()
  const refsSource = vi.fn(() => availableSource ? localSource() : undefined), readHomes = vi.fn(() => host.homes)
  const readRefs = vi.fn(domain === 'agent-outputs' ? agentOutputsRefsReader : codexSessionsRefsReader)
  const shared = { ...dependencies, refsSource, ...(homes ? { readHomes } : {}) }
  const current = domain === 'agent-outputs'
    ? createAgentOutputsService({ ...shared, readRefs: readRefs as typeof agentOutputsRefsReader }, host.script)
    : createCodexSessionsService({ ...shared, readRefs: readRefs as typeof codexSessionsRefsReader }, host.script)
  holdChild()
  const pending = current.run({ source: 'host', dryRun: true })
  await vi.waitFor(() => expect(children).toHaveLength(1))
  const file = join(host.data, `artifact-retention/${domain}-refs.json`)
  expect(host.fork.mock.calls[0][1]).toEqual(['--json', '--data', host.data, '--refs-file', file, '--dry-run'])
  expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ version: 1, dataDir: host.data })
  expect(readRefs).toHaveBeenCalledOnce()
  expect(readHomes).not.toHaveBeenCalled()
  children[0].emit('message', { type: `${domain}-refs-request`, id: 'refresh' })
  expect(children[0].sent).toEqual([{ type: `${domain}-refs`, id: 'refresh', refs: expect.objectContaining({ version: 1, dataDir: host.data }) }])
  children[0].emit('message', { type: `${domain}-homes-request`, id: 'unsupported' })
  expect(children[0].sent).toHaveLength(1)
  children[0].finish(null, JSON.stringify(domain === 'agent-outputs' ? report() : sessionReport()))
  await expect(pending).resolves.toMatchObject({ deleted: 1, dryRun: true })
  expect(existsSync(file)).toBe(true)
})

it('registers both features and runs the Codex worker with its own references, IPC and marker', async () => {
  sessionSchema()
  type Feature = { createService(host: unknown): ReturnType<typeof createCodexSessionsService> }
  const features = new Map<string, Feature>()
  const disposals: Array<() => void> = []
  activate({ features: { register: (id, implementation) => features.set(id, implementation as Feature) },
    onDispose: dispose => disposals.push(dispose), profile: () => ({ hostLabel: 'machine', protectedNames: ['outputs-only'] }) })
  expect([...features.keys()]).toEqual(['agent-outputs', 'codex-sessions'])
  const registered = features.get('codex-sessions')!.createService({ ...dependencies, readRefs: codexSessionsRefsReader })
  expect(registered.marker()).toBe(join(host.data, 'artifact-retention/codex-sessions-last-run.json'))
  // The service adapter uses the same child lifecycle as activation; a fixture
  // script lets this source-level test run before the bundle is generated.
  host.script = join(directory, 'bin/codex-sessions.mjs'); mkdirSync(join(directory, 'bin')); writeFileSync(host.script, '// fixture')
  const sessions = createCodexSessionsService({ ...dependencies, readRefs: codexSessionsRefsReader }, host.script,
    () => ({ hostLabel: 'machine', protectedNames: ['outputs-only'] }))
  const lease = gate().beginDrain(target)
  await expect(sessions.run({ source: 'disk-check' })).resolves.toMatchObject({
    freedBytes: 0, deleted: 0, failed: 0, skipped: { 'codex-sessions': 'updater-busy' },
    homes: [], removedDirectories: [], archive: null
  })
  expect(host.fork).not.toHaveBeenCalled()
  expect(existsSync(sessions.marker())).toBe(false)
  gate().release(lease.token)
  holdChild()
  const pending = sessions.run({ source: 'host' })
  await vi.waitFor(() => expect(children).toHaveLength(1))
  const file = join(host.data, 'artifact-retention/codex-sessions-refs.json')
  expect(host.fork.mock.calls[0][0]).toBe(host.script)
  expect(host.fork.mock.calls[0][1]).toEqual(['--json', '--data', host.data, '--refs-file', file, '--host-label', 'machine'])
  expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ homes: host.homes, threads: [] })
  host.db!.prepare('UPDATE conversations SET cli_session_id=?').run(SESSION_ID)
  children[0].emit('message', { type: 'agent-outputs-refs-request', id: 'wrong-channel' })
  expect(children[0].sent).toEqual([])
  children[0].emit('message', { type: 'codex-sessions-refs-request', id: 'refresh' })
  expect(children[0].sent).toEqual([{ type: 'codex-sessions-refs', id: 'refresh', refs: expect.objectContaining({ threads: [{ id: SESSION_ID, kind: 'chat' }] }) }])
  children[0].finish(null, JSON.stringify(sessionReport()))
  await expect(pending).resolves.toMatchObject({ deleted: 1, homes: sessionReport().homes, removedDirectories: sessionReport().removedDirectories,
    reportPath: join(host.data, 'artifact-retention/codex-sessions-latest.json') })
  expect(JSON.parse(readFileSync(sessions.marker(), 'utf8'))).toMatchObject({ source: 'host', freedBytes: 8192 })
  expect(sessions.marker()).toBe(join(host.data, 'artifact-retention/codex-sessions-last-run.json'))
  expect(existsSync(agentOutputsMarkerPath())).toBe(false)
  for (const dispose of disposals) dispose()
})

// Invalid accounting must not become a successful host summary or daily marker.
it.each(['filesBefore', 'bytesBefore', 'bytesAfter'].flatMap(field =>
  [undefined, -1, 0.5, '1', null].map(value => ({ field, value }))
))('rejects invalid session accounting $field=$value', async ({ field, value }) => {
  sessionSchema()
  const invalid = sessionReport()
  Object.assign(invalid.homes[0], { [field]: value })
  host.output = JSON.stringify(invalid)
  const sessions = createCodexSessionsService({ ...dependencies, readRefs: codexSessionsRefsReader }, host.script)
  await expect(sessions.run({ source: 'host' })).resolves.toBeNull()
  expect(existsSync(sessions.marker())).toBe(false)
})

it('keeps just the last nonblank report across fragmented output and trailing blank lines', async () => {
  holdChild()
  const pending = runAgentOutputsArchive({ source: 'daily', dryRun: true })
  await vi.waitFor(() => expect(children).toHaveLength(1))
  const data = JSON.stringify(report())
  for (const part of ['diagnostic', '\n'.repeat(200_000), 'tail\n' + data.slice(0, 7), data.slice(7), '\r\n \n']) {
    children[0].stdout.emit('data', part)
  }
  children[0].finish(null, '\t')
  await expect(pending).resolves.toMatchObject({ deleted: 1, dryRun: true })
})

it('releases the report reader on close and preserves split Unicode in a short tail', async () => {
  holdChild()
  const pending = runAgentOutputsArchive({ source: 'daily', dryRun: true })
  await vi.waitFor(() => expect(children).toHaveLength(1))
  const data = JSON.stringify(report({ archive: { ...archive, prefix: 'archive-𠮷' } }))
  const split = data.indexOf('𠮷') + 1
  children[0].stdout.emit('data', 'x'.repeat(65500) + '\n' + data.slice(0, split))
  children[0].finish(null, data.slice(split) + '\n  \n')
  await expect(pending).resolves.toMatchObject({ archive: { prefix: 'archive-𠮷' } })
  expect(children[0].stdout.listenerCount('data')).toBe(0)
  expect(children[0].listenerCount('message')).toBe(0)
  expect(children[0].listenerCount('close')).toBe(0)
})

it('bounds per-service warning history and logs an evicted error again', async () => {
  let id = 0
  const failed = createAgentOutputsService({ ...dependencies, readRefs: () => {
    throw new Error('fixture failure ' + id)
  } }, host.script)
  const run = () => failed.run({ source: 'daily', dryRun: true })
  await run()
  await run()
  expect(warn).toHaveBeenCalledTimes(1)
  for (id = 1; id <= 128; id++) await run()
  id = 0
  await run()
  expect(warn).toHaveBeenCalledTimes(130)
  expect(host.fork).not.toHaveBeenCalled()
})
