// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const host = vi.hoisted(() => ({ script: '', data: '', db: null as Database.Database | null,
  output: '', error: null as Error | null, fork: vi.fn() }))
vi.mock('node:child_process', async original => ({ ...await original<typeof import('node:child_process')>(), fork: host.fork }))
vi.mock('@atelier-main/paths', () => ({ dataDir: () => host.data }))
vi.mock('@atelier-main/db', () => ({ getDb: () => ({ $client: host.db }) }))
import { agentOutputsRefsReader, buildAgentOutputsRefs } from '@atelier-main/agent-outputs'
import { forwardScrubbed } from '@atelier-main/credential-vault-redaction'
import { retentionDir, writePrivateJson } from '@atelier-main/retention-storage'
import { UpdateGate, UpdateAdmissionError, UpdatePausedError, UpdateBusyError, updateGate, withAdmissionHandle } from '@atelier-main/update-gate'
import { AGENT_OUTPUTS_CHILD_TIMEOUT_MS, AGENT_OUTPUTS_STOP_GRACE_MS, createAgentOutputsService, profileArgs } from '../src/index'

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
  host.db = new Database(':memory:'); host.db.exec(SCHEMA)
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
  host.db!.close(); host.db = new Database(join(directory, 'atelier.db')); host.db.exec(SCHEMA)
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

it.each([false, true])('single-flights equal-mode callers and serializes the other mode: first dryRun=%s', async dryRun => {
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
    ? expect(joined).resolves.toBeNull() : expect(joined).rejects.toBeInstanceOf(UpdatePausedError)
  if (options.dryRun) await expect(pending).resolves.toMatchObject({ dryRun: true })
  else if (options.source === 'host') await expect(pending).rejects.toBeInstanceOf(UpdatePausedError)
  else await expect(pending).resolves.toBeNull()
  await joiningOutcome
  await refused
  expect(host.fork).toHaveBeenCalledTimes(options.dryRun ? 1 : 0)
  expect(existsSync(agentOutputsMarkerPath())).toBe(false)
  expect(existsSync(refsFile())).toBe(options.dryRun)
  gate().release(lease.token)
  // A skipped schedule must be able to retry after the update.
  await expect(runAgentOutputsArchive({ source: 'daily' })).resolves.toMatchObject({ deleted: 1 })
})
it.each(['idle', 'before fork', 'SIGTERM', 'SIGKILL'] as const)('stops for a manual update and frees admission: %s', async scenario => {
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
