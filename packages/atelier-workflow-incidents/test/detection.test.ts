// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, writeFileSync, appendFileSync, rmSync, mkdirSync, realpathSync, statSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrateWorkflowIncidents } from '@atelier-main/db/workflow-incidents'
import { migratedMemoryDb } from '@atelier-test/migrated-db'
import { enqueueIncidentEnd, incidentState, listIncidents, readAssessment, readIncident, saveAssessment, saveIncident, saveIncidentState } from '@atelier-main/workflow-incident-store'
import { configureWorkflowIncidents, workflowSafety } from '@atelier-main/workflow-incident-policy'
import type { IncidentEnd, WorkflowIncident } from '@atelier-main/workflow-incident-types'
import {
  assessNextIncident, assessmentFailureCause, consumeIncidentEvent, discoverNativeIncidentEnds,
  nativeIncidentExclusion, nativeMetadataScope, readNativeIncidentScope, newIncidentCursor, type IncidentCursor
} from './detector'

let db: Database.Database, directory: string
const end: IncidentEnd = { id: 'end-1', host: 'host', source: 'codex', sessionId: 'session', turnId: 'turn', endedAt: 2000,
  outcome: 'task_complete', locator: '/source.jsonl', evidence: 'The build could not start because its toolchain is missing.', incomplete: false }
beforeEach(() => {
  // Discovery canonicalizes roots; cursor keys and the helper cwd use that same
  // path on macOS, where /var is an alias of /private/var.
  directory = realpathSync(mkdtempSync(join(tmpdir(), 'atelier-incident-')))
  vi.stubEnv('ATELIER_DATA', directory)
  db = new Database(':memory:'); migrateWorkflowIncidents(db)
  // These fixtures are native Codex ends, judged only with native sources on.
  configureWorkflowIncidents(db, 'host', { enabled: true, nativeSources: true }, 0)
  db.exec('CREATE TABLE chat_turns (session_id TEXT,conversation_id TEXT); CREATE TABLE task_stage_records (session_id TEXT);')
})
afterEach(() => { db.close(); vi.unstubAllEnvs(); rmSync(directory, { recursive: true, force: true }) })

const event = (type: string, payload: object, timestamp = '2026-10-26T04:00:00Z') => ({ type, payload, timestamp })
const meta = event('session_meta', { id: 'session' })
const metaAt = (cwd: string) => event('session_meta', { id: 'session', cwd, source: 'exec', thread_source: 'user' })
const start = event('event_msg', { type: 'task_started', turn_id: 'turn' })
const message = event('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Blocked by missing toolchain.' }] })
const done = event('event_msg', { type: 'task_complete', turn_id: 'turn' })
const writeEvents = (path: string, events: object[]) => writeFileSync(path, events.map(value => JSON.stringify(value) + '\n').join(''))
const ends = () => db.prepare('SELECT count(*) n FROM workflow_incident_ends').get()

it('requires a real terminal record, excludes reasoning/tool payloads, and preserves interrupted outcomes for Jev', () => {
  const cursor = newIncidentCursor('1'), context = { host: 'host', path: '/source', since: 0 }
  for (const e of [meta, start, message, event('response_item', { type: 'reasoning', content: 'private-reasoning' }), event('response_item', { type: 'function_call', arguments: 'secret-tool-input' })]) expect(consumeIncidentEvent(cursor, e, context)).toBeNull()
  const result = consumeIncidentEvent(cursor, event('event_msg', { type: 'turn_aborted', turn_id: 'turn' }), context)!
  expect(result.outcome).toBe('turn_aborted')
  expect(result.evidence).toContain('missing toolchain')
  expect(result.evidence).not.toMatch(/private-reasoning|secret-tool-input/)
})

it('does not mistake a late prior turn end for the currently running turn', () => {
  const cursor = newIncidentCursor('1'), context = { host: 'host', path: '/source', since: 0 }
  for (const e of [meta, start, message]) consumeIncidentEvent(cursor, e, context)
  expect(consumeIncidentEvent(cursor, event('event_msg', { type: 'task_complete', turn_id: 'older' }), context)).toBeNull()
  expect(cursor.current).toContain('toolchain')
})

it('checkpoints complete lines only, resumes a split UTF-8 end record and deduplicates replay', async () => {
  const path = join(directory, 'rollout.jsonl')
  writeFileSync(path, [meta, start, message].map(e => JSON.stringify(e) + '\n').join('') + JSON.stringify(done).slice(0, 25))
  await discoverNativeIncidentEnds(db, [directory, directory], 'host', 0)
  expect(ends()).toEqual({ n: 0 })
  appendFileSync(path, JSON.stringify(done).slice(25) + '\n')
  await discoverNativeIncidentEnds(db, [directory], 'host', 0)
  await discoverNativeIncidentEnds(db, [directory], 'host', 0)
  expect(ends()).toEqual({ n: 1 })
})

it.each([
  { source: 'a sidecar session Atelier owns', owned: true, since: 0 },
  { source: 'a historical completion on first enable', owned: false, since: Date.parse('2026-10-27T00:00:00Z') }
])('does not queue $source', async ({ owned, since }) => {
  if (owned) db.prepare('INSERT INTO chat_turns VALUES (?,?)').run('session', 'conversation')
  writeEvents(join(directory, 'rollout.jsonl'), [meta, start, message, done])
  await discoverNativeIncidentEnds(db, [directory], 'host', since)
  expect(ends()).toEqual({ n: 0 })
})

it('uses exact runtime helper cwd, not a title, prompt or similarly named work directory', () => {
  expect(nativeMetadataScope({ cwd: join(directory, 'helper'), source: 'exec' }).excluded).toBe(true)
  expect(nativeMetadataScope({ cwd: join(directory, 'helper') + '/.' }).excluded).toBe(true)
  for (const cwd of [join(directory, 'helper-work'), join(directory, 'helper', 'actual-project'), '/projects/helper', 'helper']) {
    expect(nativeMetadataScope({ cwd }).excluded).toBe(false)
  }
  const cursor = newIncidentCursor('id'), context = { host: 'host', path: '/source', since: 0 }
  consumeIncidentEvent(cursor, metaAt('/projects/atelier'), context)
  consumeIncidentEvent(cursor, start, context)
  consumeIncidentEvent(cursor, event('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: `You assess task complexity. Quoted cwd: ${join(directory, 'helper')}` }] }), context)
  expect(consumeIncidentEvent(cursor, done, context)?.sessionId).toBe('session')
})

it('excludes new helper terminal events and child sessions', async () => {
  const path = join(directory, 'rollout.jsonl')
  writeEvents(path, [metaAt(join(directory, 'helper')), start, done])
  await discoverNativeIncidentEnds(db, [directory], 'host', 0)
  expect(ends()).toEqual({ n: 0 })
  expect(incidentState<IncidentCursor>(db, `file:host:${path}`)).toMatchObject({ excluded: true, sourceCwd: join(directory, 'helper'), scopeVersion: 1 })
  expect(nativeMetadataScope({ cwd: '/projects/atelier', source: { subagent: { thread_spawn: { parent_thread_id: 'parent' } } } }).excluded).toBe(true)
})

it('recognizes a canonical helper cwd when the configured data directory is an alias', () => {
  mkdirSync(join(directory, 'helper'))
  const alias = join(directory, 'data-alias')
  symlinkSync(directory, alias)
  vi.stubEnv('ATELIER_DATA', alias)
  expect(nativeMetadataScope({ cwd: join(directory, 'helper') }).excluded).toBe(true)
  mkdirSync(join(directory, 'helper-work'))
  expect(nativeMetadataScope({ cwd: join(directory, 'helper-work') }).excluded).toBe(false)
})

it('upgrades an old in-flight helper cursor without replaying or losing its offset/history', async () => {
  const path = join(directory, 'old.jsonl')
  writeEvents(path, [metaAt(join(directory, 'helper')), start])
  const info = statSync(path)
  saveIncidentState(db, `file:host:${path}`, { ...newIncidentCursor(`${info.dev}:${info.ino}`), offset: info.size,
    sessionId: 'session', turnId: 'turn', current: 'existing current evidence', history: 'retained history' })
  await discoverNativeIncidentEnds(db, [directory], 'host', 0)
  expect(incidentState<IncidentCursor>(db, `file:host:${path}`)).toMatchObject({ offset: info.size, excluded: true, history: 'retained history' })
  appendFileSync(path, JSON.stringify(done) + '\n')
  await discoverNativeIncidentEnds(db, [directory], 'host', 0)
  expect(ends()).toEqual({ n: 0 })
  expect(incidentState<IncidentCursor>(db, `file:host:${path}`)?.offset).toBe(statSync(path).size)
})

it('bounds old cursor metadata upgrades and makes progress across sweeps', async () => {
  for (let n = 0; n < 10; n++) {
    const path = join(directory, `old-${n}.jsonl`)
    writeEvents(path, [metaAt(join(directory, 'helper')), start])
    const info = statSync(path)
    saveIncidentState(db, `file:host:${path}`, { ...newIncidentCursor(`${info.dev}:${info.ino}`), offset: info.size, sessionId: 'session' })
  }
  const first = await discoverNativeIncidentEnds(db, [directory], 'host', 0)
  expect(first.processed).toBe(8); expect(first.pending).toBe(2)
  const second = await discoverNativeIncidentEnds(db, [directory], 'host', 0)
  expect(second.processed).toBe(2); expect(second.pending).toBe(0)
})

it('excludes an already queued helper before consuming classifier budget', async () => {
  const path = join(directory, 'queued.jsonl')
  writeEvents(path, [metaAt(join(directory, 'helper')), start, done])
  enqueueIncidentEnd(db, { ...end, id: 'old-queued-end', locator: path })
  const judge = vi.fn().mockResolvedValue({ verdict: 'none' })
  await assessNextIncident(db, 'host', 3000, judge)
  expect(judge).not.toHaveBeenCalled()
  expect(readAssessment(db, 'old-queued-end')).toMatchObject({ status: 'excluded', attempts: 0 })
  expect(workflowSafety(db, 'host', 3000).requests).toEqual([])
})

it('does not discard actual work for missing, mismatched, oversized or symlinked metadata', () => {
  const path = join(directory, 'source.jsonl')
  writeEvents(path, [metaAt(join(directory, 'helper'))])
  expect(nativeIncidentExclusion({ ...end, locator: path, source: 'atelier-stage' })).toBeUndefined()
  expect(readNativeIncidentScope(path, 'different-session')).toBeNull()
  const link = join(directory, 'symlink.jsonl'); symlinkSync(path, link)
  expect(readNativeIncidentScope(link, 'session')).toBeNull()
  writeFileSync(path, JSON.stringify(metaAt(join(directory, 'helper'))).slice(0, -1) + ' '.repeat(70 * 1024) + '}\n')
  expect(readNativeIncidentScope(path, 'session')).toBeNull()
  expect(readNativeIncidentScope(join(directory, 'missing.jsonl'), 'session')).toBeNull()
})

it.each([
  ['none', undefined, 0], ['unknown', undefined, 0], ['none', 'legitimate_decision', 0], ['none', 'credential_or_permission', 0],
  ['none', 'unsure', 0], ['none', 'avoidable_missing_context', 1], ['none', 'avoidable_repeat', 1]
] as const)('a %s verdict with ask=%s creates %i signals', async (verdict, ask, signals) => {
  enqueueIncidentEnd(db, ask ? { ...end, outcome: 'awaiting_user' } : end)
  await assessNextIncident(db, 'host', 3000, async () => ({ verdict, ask }))
  expect(listIncidents(db, 'host')).toHaveLength(signals)
  if (signals) expect(listIncidents(db, 'host')[0]).toMatchObject({ status: 'signal', kind: 'workflow', ask })
  expect(readAssessment(db, end.id)).toMatchObject(ask ? { status: 'assessed', verdict, ask } : { verdict })
})

it('keeps Jev transport failure retryable and never records it as healthy', async () => {
  enqueueIncidentEnd(db, end)
  await assessNextIncident(db, 'host', 3000, async () => { throw new Error('secret-provider-body') })
  const row = readAssessment(db, end.id)!
  expect(row.status).toBe('pending'); expect(row.verdict).toBeUndefined(); expect(row.nextAt).toBeGreaterThan(3000)
  expect(JSON.stringify(row)).not.toContain('secret-provider-body')
  expect(row.error).toContain('(Error)')
})

it('records why an assessment failed without leaking provider text', () => {
  expect(assessmentFailureCause(new Error('Jev 連線失敗或逾時，請重試'))).toBe('Jev 連線失敗或逾時，請重試')
  expect(assessmentFailureCause(new Error('Invalid incident match'))).toBe('Invalid incident match')
  expect(assessmentFailureCause(new TypeError("Cannot read properties of undefined (reading 'id')"))).toBe("TypeError: Cannot read properties of undefined (reading 'id')")
  expect(assessmentFailureCause(Object.assign(new Error('database is locked'), { name: 'SqliteError', code: 'SQLITE_BUSY' }))).toBe('SQLite SQLITE_BUSY')
  expect(assessmentFailureCause(new Error('raw provider body'))).toBe('Error')
})

it('persists one signal across repeated delivery and merges a same-cause end as a recurrence', async () => {
  enqueueIncidentEnd(db, end); enqueueIncidentEnd(db, end)
  await assessNextIncident(db, 'host', 3000, async () => ({ verdict: 'environment', existingId: undefined }))
  const incident = listIncidents(db, 'host')[0]
  expect(incident).toMatchObject({ status: 'signal', kind: 'environment', sourceId: end.id, createdAt: 3000, updatedAt: 3000 })
  expect(incident.recurrences).toBeUndefined()
  enqueueIncidentEnd(db, { ...end, id: 'end-2', endedAt: 30000 })
  await assessNextIncident(db, 'host', 33000, async () => ({ verdict: 'environment', existingId: incident.id }))
  expect(listIncidents(db, 'host')).toHaveLength(1)
  expect(listIncidents(db, 'host')[0]).toMatchObject({ status: 'signal', sourceId: end.id, createdAt: 3000, updatedAt: 33000,
    recurrences: [{ endId: 'end-2', endedAt: 30000 }] })
  expect(readAssessment(db, 'end-2')?.incidentId).toBe(incident.id)
})

it('orders judge candidates newest-updated open signal first, plus unresolved repair-era items, never dismissed or verified', async () => {
  const base = { host: 'host', kind: 'workflow' as const, sourceId: 'src', summary: 's', createdAt: 1 }
  saveIncident(db, { ...base, id: 'old-signal', conversationId: 'c1', status: 'signal', updatedAt: 10 })
  saveIncident(db, { ...base, id: 'new-signal', conversationId: 'c2', status: 'signal', updatedAt: 50 })
  saveIncident(db, { ...base, id: 'legacy', conversationId: 'c3', status: 'attention', updatedAt: 5 })
  saveIncident(db, { ...base, id: 'dismissed', conversationId: 'c4', status: 'dismissed', updatedAt: 99 })
  saveIncident(db, { ...base, id: 'verified', conversationId: 'c5', status: 'verified', updatedAt: 99 })
  enqueueIncidentEnd(db, end)
  const judge = vi.fn().mockResolvedValue({ verdict: 'none' })
  await assessNextIncident(db, 'host', 3000, judge)
  expect(judge.mock.calls[0][1].map((i: { id: string }) => i.id)).toEqual(['new-signal', 'old-signal', 'legacy'])
})

it('fences late Jev results after recovery reclaims an attempt', async () => {
  enqueueIncidentEnd(db, end)
  let finish!: (value: { verdict: 'environment'; existingId: undefined }) => void
  const pending = assessNextIncident(db, 'host', 3000, () => new Promise(resolve => { finish = resolve }))
  const row = readAssessment(db, end.id)!; row.status = 'pending'; saveAssessment(db, row)
  finish({ verdict: 'environment', existingId: undefined }); await pending
  expect(listIncidents(db, 'host')).toHaveLength(0)
})

it('defers new signals above the open-signal cap without tripping the circuit, but still merges recurrences', async () => {
  for (let n = 0; n < 60; n++) saveIncident(db, { id: `s${n}`, host: 'host', kind: 'workflow', sourceId: `src-${n}`, summary: 's',
    conversationId: `c${n}`, status: 'signal', createdAt: 1, updatedAt: 1 })
  enqueueIncidentEnd(db, end)
  await assessNextIncident(db, 'host', 3000, async () => ({ verdict: 'workflow' }))
  expect(readAssessment(db, end.id)).toMatchObject({ status: 'deferred', verdict: 'workflow', error: expect.stringContaining('cap') })
  expect(workflowSafety(db, 'host').circuit).toBeNull()
  expect(listIncidents(db, 'host').filter(i => i.status === 'signal')).toHaveLength(60)
  enqueueIncidentEnd(db, { ...end, id: 'same-cause', endedAt: 2500 })
  await assessNextIncident(db, 'host', 33000, async () => ({ verdict: 'workflow', existingId: 's7' }))
  expect(readIncident(db, 'host', 's7')).toMatchObject({ updatedAt: 33000, recurrences: [{ endId: 'same-cause', endedAt: 2500 }] })
})

it('does not judge queued native ends while native sources are off', async () => {
  configureWorkflowIncidents(db, 'host', { enabled: true, nativeSources: false }, 1)
  enqueueIncidentEnd(db, end)
  const judge = vi.fn()
  await assessNextIncident(db, 'host', 3000, judge)
  expect(judge).not.toHaveBeenCalled()
  expect(readAssessment(db, end.id)).toMatchObject({ status: 'excluded', error: expect.stringContaining('Native sources are off') })
})

const repair: WorkflowIncident = { id: 'incident', host: 'host', kind: 'environment', sourceId: 'source', summary: 'unused',
  conversationId: 'repair', status: 'queued', createdAt: 1, updatedAt: 1 }


it('rolls back the initial queue entry and cursor if a later terminal record fails to persist', async () => {
  const path = join(directory, 'batch.jsonl')
  writeEvents(path, [meta, start, message, done, event('event_msg', { type: 'task_started', turn_id: 'next' }),
    event('event_msg', { type: 'task_complete', turn_id: 'next' })])
  db.exec("CREATE TRIGGER stop_second BEFORE INSERT ON workflow_incident_ends WHEN (SELECT count(*) FROM workflow_incident_ends)>0 BEGIN SELECT RAISE(ABORT,'write failed'); END")
  const failed = await discoverNativeIncidentEnds(db, [directory], 'host', 0)
  expect(failed.issues).toHaveLength(1)
  expect(ends()).toEqual({ n: 0 })
  expect(incidentState<IncidentCursor>(db, 'file:host:' + path) == null).toBe(true)
  db.exec('DROP TRIGGER stop_second')
  await discoverNativeIncidentEnds(db, [directory], 'host', 0)
  expect(ends()).toEqual({ n: 2 })
  expect(incidentState<IncidentCursor>(db, 'file:host:' + path)?.offset).toBe(statSync(path).size)
})

it('reuses a scan window without reading past a shorter file or losing an oversize line cursor', async () => {
  const long = join(directory, 'a.jsonl'), short = join(directory, 'b.jsonl')
  writeFileSync(long, 'x'.repeat(1024 * 1024))
  writeFileSync(short, JSON.stringify(meta) + '\n' + JSON.stringify(start).slice(0, 8))
  const first = await discoverNativeIncidentEnds(db, [directory], 'host', 0)
  expect(first.issues).toEqual(['Oversize source line omitted'])
  const cursor = (file: string) => incidentState<IncidentCursor>(db, 'file:host:' + file)
  expect(cursor(long)).toMatchObject({ offset: 1024 * 1024, incomplete: true, droppingLine: true })
  expect(cursor(short)).toMatchObject({ offset: Buffer.byteLength(JSON.stringify(meta)) + 1, incomplete: false })
  appendFileSync(long, 'omitted tail\n')
  appendFileSync(short, JSON.stringify(start).slice(8) + '\n' + JSON.stringify(done) + '\n')
  await discoverNativeIncidentEnds(db, [directory], 'host', 0)
  expect(cursor(long)?.droppingLine).toBe(false)
  expect(cursor(short)?.offset).toBe(statSync(short).size)
  expect(ends()).toEqual({ n: 1 })
})

describe('one judgement per end, newest first, within 72 hours', () => {
  const H = 3600000, now = 1_800_000_000_000
  const STALE = 'Stale backlog: ended more than 72h before assessment'
  const chatEnd = (id: string, endedAt: number, more = {}): IncidentEnd => ({ id, host: 'host', source: 'atelier-chat', sessionId: null,
    turnId: id, endedAt, outcome: 'settled', evidence: 'e', locator: 'l', incomplete: false, ...more })
  const openSignals = (n: number) => { for (let i = 0; i < n; i++) saveIncident(db, { id: 's' + i, host: 'host', kind: 'workflow', sourceId: 'x' + i,
    summary: 's', conversationId: 'c' + i, status: 'signal', createdAt: 1, updatedAt: 1 }) }
  const requests = () => workflowSafety(db, 'host', now).requests.length
  beforeEach(() => { db.close(); db = migratedMemoryDb(); configureWorkflowIncidents(db, 'host', { enabled: true }, 0) })

  it('keeps a verdict made while the signal cap is full and opens the signal from it, with no new judgement or request', async () => {
    openSignals(60); enqueueIncidentEnd(db, chatEnd('a', now - H))
    const judge = vi.fn().mockResolvedValue({ verdict: 'workflow' })
    await assessNextIncident(db, 'host', now, judge)
    expect(readAssessment(db, 'a')).toMatchObject({ status: 'deferred', verdict: 'workflow', judgedAttempt: 1 })
    for (let i = 1; i < 4; i++) await assessNextIncident(db, 'host', now + i * 31000, judge)
    expect(judge).toHaveBeenCalledTimes(1)
    saveIncident(db, { ...readIncident(db, 'host', 's0')!, status: 'dismissed' })
    const before = requests()
    await assessNextIncident(db, 'host', now + 5 * 31000, judge)
    expect(judge).toHaveBeenCalledTimes(1); expect(requests()).toBe(before)
    const a = readAssessment(db, 'a')!
    expect(a).toMatchObject({ status: 'assessed', attempts: 1, judgedAttempt: 1 })
    expect(readIncident(db, 'host', a.incidentId!)).toMatchObject({ status: 'signal', sourceId: 'a', sourceEndedAt: now - H, createdAt: now + 5 * 31000 })
  })

  it('excludes pending and deferred ends older than 72 hours without judging them, and still judges one at exactly 72 hours', async () => {
    enqueueIncidentEnd(db, chatEnd('old', now - 72 * H - 1)); enqueueIncidentEnd(db, chatEnd('edge', now - 72 * H))
    enqueueIncidentEnd(db, chatEnd('dold', now - 80 * H)); saveAssessment(db, { ...readAssessment(db, 'dold')!, status: 'deferred', verdict: 'workflow' })
    const judge = vi.fn().mockResolvedValue({ verdict: 'none' })
    await assessNextIncident(db, 'host', now, judge)
    expect(judge.mock.calls.map(c => c[0].id)).toEqual(['edge'])
    for (const id of ['old', 'dold']) expect(readAssessment(db, id)).toMatchObject({ status: 'excluded', error: STALE })
    expect(listIncidents(db, 'host')).toHaveLength(0)
  })

  it('judges newer ends before older ones', async () => {
    for (const [id, h] of [['o', 3], ['n', 1], ['m', 2]] as const) enqueueIncidentEnd(db, chatEnd(id, now - h * H))
    const judge = vi.fn().mockResolvedValue({ verdict: 'none' })
    for (let i = 0; i < 3; i++) await assessNextIncident(db, 'host', now + i * 31000, judge)
    expect(judge.mock.calls.map(c => c[0].id)).toEqual(['n', 'm', 'o'])
  })

  it('never trips the circuit on stale rate-limited ends while the request window is full', async () => {
    saveIncidentState(db, 'safety:host', { ...workflowSafety(db, 'host', now), requests: Array.from({ length: 100 }, (_, i) => now - 1000 * i - 1000 * 60 * 20) })
    for (let i = 0; i < 60; i++) enqueueIncidentEnd(db, chatEnd('r' + i, now - 90 * H + i, { providerRateLimited: true }))
    enqueueIncidentEnd(db, chatEnd('fresh', now - H))
    const judge = vi.fn()
    for (let i = 0; i < 3; i++) await assessNextIncident(db, 'host', now + i * 31000, judge)
    expect(judge).not.toHaveBeenCalled(); expect(workflowSafety(db, 'host', now).circuit).toBeNull()
    expect(readAssessment(db, 'fresh')?.status).toBe('pending')
    expect(readAssessment(db, 'r0')).toMatchObject({ status: 'excluded', error: STALE })
  })

  it('settles a pending end that already has a verdict from 1.2.10 without judging it again', async () => {
    for (const [id, v] of [['w', 'workflow'], ['u', 'unknown']] as const) {
      enqueueIncidentEnd(db, chatEnd(id, now - H)); saveAssessment(db, { ...readAssessment(db, id)!, verdict: v, attempts: 4 })
    }
    const judge = vi.fn()
    for (let i = 0; i < 4; i++) await assessNextIncident(db, 'host', now + i * 31000, judge)
    expect(judge).not.toHaveBeenCalled(); expect(listIncidents(db, 'host')).toHaveLength(1)
    expect(readAssessment(db, 'w')).toMatchObject({ status: 'assessed', judgedAttempt: 4 })
    expect(readAssessment(db, 'u')).toMatchObject({ status: 'assessed', judgedAttempt: 4 })
  })

  it('does not let an end older than 72 hours touch an open signal', async () => {
    openSignals(1); enqueueIncidentEnd(db, chatEnd('late', now - 73 * H))
    const judge = vi.fn().mockResolvedValue({ verdict: 'workflow', existingId: 's0' })
    await assessNextIncident(db, 'host', now, judge)
    expect(judge).not.toHaveBeenCalled(); expect(readIncident(db, 'host', 's0')).toMatchObject({ updatedAt: 1 })
    expect(readIncident(db, 'host', 's0')).not.toHaveProperty('recurrences')
  })

  it('does nothing while monitoring is off, and excludes ends deferred before it was turned back on', async () => {
    for (const [id, h] of [['d', 1], ['old', 80]] as const) {
      enqueueIncidentEnd(db, chatEnd(id, now - h * H)); saveAssessment(db, { ...readAssessment(db, id)!, status: 'deferred', verdict: 'workflow' })
    }
    configureWorkflowIncidents(db, 'host', { enabled: false }, now)
    await assessNextIncident(db, 'host', now, vi.fn())
    expect(readAssessment(db, 'd')?.status).toBe('deferred'); expect(readAssessment(db, 'old')?.status).toBe('deferred')
    configureWorkflowIncidents(db, 'host', { enabled: true }, now + 1)
    await assessNextIncident(db, 'host', now + 1000, vi.fn())
    expect(readAssessment(db, 'd')).toMatchObject({ status: 'excluded', error: 'Outside the active source scope' })
    expect(readAssessment(db, 'old')).toMatchObject({ status: 'excluded', error: STALE })
    expect(listIncidents(db, 'host')).toHaveLength(0)
  })

  it('retries a provider failure, and the verdict that follows is not counted as a repeat', async () => {
    enqueueIncidentEnd(db, chatEnd('p', now - H))
    await assessNextIncident(db, 'host', now, async () => { throw new Error('Jev down') })
    expect(readAssessment(db, 'p')).toMatchObject({ status: 'pending', attempts: 1, nextAt: now + 60000 })
    expect(readAssessment(db, 'p')).not.toHaveProperty('judgedAttempt')
    await assessNextIncident(db, 'host', now + 61000, async () => ({ verdict: 'none' }))
    expect(readAssessment(db, 'p')).toMatchObject({ status: 'assessed', attempts: 2, judgedAttempt: 2 })
  })

  it('settles an unknown verdict on the first answer', async () => {
    enqueueIncidentEnd(db, chatEnd('u', now - H))
    const judge = vi.fn().mockResolvedValue({ verdict: 'unknown' })
    for (let i = 0; i < 3; i++) await assessNextIncident(db, 'host', now + i * 31 * 60000, judge)
    expect(judge).toHaveBeenCalledTimes(1); expect(readAssessment(db, 'u')).toMatchObject({ status: 'assessed', attempts: 1, judgedAttempt: 1 })
  })

  it('shows a forced second judgement as attempts above judgedAttempt', async () => {
    enqueueIncidentEnd(db, chatEnd('r', now - H))
    await assessNextIncident(db, 'host', now, async () => ({ verdict: 'none' }))
    const { verdict: _, ...row } = readAssessment(db, 'r')!
    saveAssessment(db, { ...row, status: 'pending', nextAt: 0 })
    await assessNextIncident(db, 'host', now + 31000, async () => ({ verdict: 'none' }))
    expect(readAssessment(db, 'r')).toMatchObject({ attempts: 2, judgedAttempt: 1 })
  })
})
