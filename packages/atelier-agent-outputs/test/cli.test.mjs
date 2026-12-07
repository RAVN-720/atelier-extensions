// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, lstatSync, lutimesSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { registerFixtureCommand } from '@atelier-test/isolation-fixtures'
import { LOCK_PERL, acquireRunLock, archiveAgentOutputs, defaultHostLabel } from '../bin/agent-outputs.mjs'

const DAY = 86400000, NOW = 2_000_000_000_000
let root, data

const json = (path, value) => writeFileSync(path, JSON.stringify(value))
function old(path, age = 10 * DAY) {
  const stat = lstatSync(path)
  if (stat.isDirectory()) for (const child of readdirSync(path)) old(join(path, child), age)
  if (stat.isSymbolicLink()) lutimesSync(path, (NOW - age) / 1000, (NOW - age) / 1000)
  else utimesSync(path, (NOW - age) / 1000, (NOW - age) / 1000)
}
function snapshot(path) {
  return readdirSync(path).sort().flatMap(name => { const p = join(path, name), s = lstatSync(p); return [name, ...(s.isDirectory() ? snapshot(p).map(child => `${name}/${child}`) : [])] })
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-outputs-retention-')))
  data = join(root, 'data')
  mkdirSync(data, { recursive: true })
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('agent outputs archive', () => {
  const PREFIX = 'host-a/atelier-agent-outputs/20330518T033320Z'
  let outputs, agentDeps
  /** One top-level outputs entry whose newest file is `age` old. */
  function entry(name, { age = 20 * DAY, file = false, content = 'evidence' } = {}) {
    const path = join(outputs, name)
    if (file) writeFileSync(path, content)
    else { mkdirSync(join(path, 'nested'), { recursive: true }); writeFileSync(join(path, 'nested/shot.png'), content) }
    old(path, age); return path
  }
  const refs = (list = [], extra = {}) => ({ version: 1, generatedAt: NOW, dataDir: data, refs: list, ...extra })
  const run = (options = {}, overrides = {}) => archiveAgentOutputs({ data, refs: refs(), hostLabel: 'host-a', ...options }, { ...agentDeps, ...overrides })
  const outcome = report => {
    const result = report.domains['agent-outputs']
    return { deleted: result.deleted.map(e => e.name).sort(), kept: Object.fromEntries(result.kept.map(e => [e.name, e.reason])) }
  }
  const retention = name => join(data, 'artifact-retention', name)
  const history = () => readFileSync(retention('history.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  beforeEach(() => {
    outputs = join(data, 'agent/outputs'); mkdirSync(outputs, { recursive: true })
    agentDeps = {
      now: () => NOW, scan: vi.fn(async () => ({ commands: [], openPaths: [] })), refreshRefs: vi.fn(async () => refs()), statfs: vi.fn(() => ({ bavail: 1000, bsize: 4096 })),
      lock: vi.fn(() => ({ release: vi.fn() })), loadConfig: () => ({ bucketId: 'bucket-id', bucketName: 'bucket' }), client: { cancelLargeFile: vi.fn(async () => ({})) },
      zstd: '/bin/sh', log: vi.fn(),
      uploadArchive: vi.fn(async ({ prefix, onLargeFile }) => { onLargeFile('large-1'); return { objectName: `${prefix}/archive.tar.zst`, fileId: 'large-1', bytes: 321, sha256: 'a'.repeat(64), manifestSha256: 'b'.repeat(64) } })
    }
  })

  it.each([15, 8, 7])('archives entries whose newest descendant is %i days old, then records the B2 object and bytes without touching anything outside outputs', async ageDays => {
    const outside = join(root, 'outside'); mkdirSync(outside); writeFileSync(join(outside, 'safe'), 'safe')
    entry('newer'); old(join(outputs, 'newer/nested/shot.png'), ageDays * DAY)
    entry('recent'); old(join(outputs, 'recent/nested/shot.png'), 6 * DAY)
    entry('older', { age: 30 * DAY }); symlinkSync(outside, join(outputs, 'link')); old(join(outputs, 'link'), 20 * DAY)
    writeFileSync(join(data, 'agent/notes.md'), 'keep'); old(join(data, 'agent/notes.md'))
    const report = await run()
    const result = report.domains['agent-outputs']
    expect(result.status).toBe('archived')
    expect(agentDeps.uploadArchive.mock.calls[0][0]).toMatchObject({ root: outputs, members: ['older', 'link', 'newer'], prefix: PREFIX, bucketId: 'bucket-id', host: 'host-a' })
    expect(result.archive).toMatchObject({ bucket: 'bucket', prefix: PREFIX, objectName: `${PREFIX}/archive.tar.zst`, bytes: 321, members: 3, uploadAccepted: true, readbackVerified: false })
    expect(result.deleted.map(e => e.name).sort()).toEqual(['link', 'newer', 'older'])
    expect(result.deleted.every(e => e.object === `${PREFIX}/archive.tar.zst` && Number.isSafeInteger(e.bytes))).toBe(true)
    expect(report.freedBytes).toBe(result.deleted.reduce((sum, e) => sum + e.bytes, 0))
    expect(outcome(report).kept).toEqual({ recent: 'recent' })
    expect(readdirSync(outputs)).toEqual(['recent'])
    expect(readFileSync(join(outputs, 'recent/nested/shot.png'), 'utf8')).toBe('evidence')
    expect(readFileSync(join(outside, 'safe'), 'utf8')).toBe('safe'); expect(readFileSync(join(data, 'agent/notes.md'), 'utf8')).toBe('keep')
    expect(JSON.parse(readFileSync(retention('agent-outputs-latest.json'), 'utf8')).domains['agent-outputs'].archive.prefix).toBe(PREFIX)
    expect(history().at(-1)).toMatchObject({ domain: 'agent-outputs', deletedCount: 3, archive: { prefix: PREFIX, objectName: `${PREFIX}/archive.tar.zst`, bytes: 321 },
      archived: expect.arrayContaining(result.deleted.map(({ name, bytes }) => ({ name, bytes }))) })
    expect(existsSync(retention('agent-outputs-run.json'))).toBe(false)
  })

  it('keeps every source when the upload fails', async () => {
    entry('target')
    agentDeps.uploadArchive.mockRejectedValue(new Error('B2 upload HTTP 503: service_unavailable'))
    const report = await run()
    expect(outcome(report)).toEqual({ deleted: [], kept: { target: 'upload-failed' } })
    expect(report.domains['agent-outputs']).toMatchObject({ status: 'failed', reason: 'upload-failed', archive: null })
    expect(report.error).toBe('B2 upload HTTP 503: service_unavailable')
    expect(JSON.parse(readFileSync(retention('agent-outputs-latest.json'), 'utf8'))).toMatchObject({ error: report.error, domains: { 'agent-outputs': { status: 'failed' } } })
    expect(report.freedBytes).toBe(0); expect(existsSync(join(outputs, 'target/nested/shot.png'))).toBe(true)
    expect(existsSync(retention('agent-outputs-run.json'))).toBe(false)
    expect(history().at(-1)).toMatchObject({ archive: null, archived: [], skipped: {}, failures: { 'agent-outputs': 'upload-failed' } })
  })

  it.each([
  ['the reference refresh fails', () => agentDeps.refreshRefs.mockRejectedValue(new Error('daemon gone')), 'refs-refresh-failed'],
  ['the refreshed references are stale', () => agentDeps.refreshRefs.mockResolvedValue(refs([], { generatedAt: NOW - 11 * 60000 })), 'refs-refresh-failed']
])('keeps every uploaded source when %s', async (_name, setup, reason) => {
    entry('target'); entry('control'); setup()
    const report = await run()
    expect(outcome(report)).toEqual({ deleted: [], kept: { control: reason, target: reason } })
    expect(report.domains['agent-outputs']).toMatchObject({ reason, archive: { prefix: PREFIX } })
    expect(readdirSync(outputs).sort()).toEqual(['control', 'target'])
    expect(history().at(-1)).toMatchObject({ archive: { prefix: PREFIX }, archived: [], skipped: { 'agent-outputs': reason } })
  })

  it('keeps the extra protected names it is given and labels archives with the hostname by default', async () => {
    entry('tool-locks'); entry('plain')
    const report = await run({ hostLabel: undefined, protectedNames: ['Tool-Locks'] })
    expect(outcome(report)).toEqual({ deleted: ['plain'], kept: { 'tool-locks': 'protected' } })
    const upload = agentDeps.uploadArchive.mock.calls[0][0]
    expect(defaultHostLabel()).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
    expect(upload.prefix).toBe(`${defaultHostLabel()}/atelier-agent-outputs/20330518T033320Z`)
    expect(upload.host).toBe(defaultHostLabel())
  })

  it('records the entries a run killed mid-deletion had removed, under its own prefix, then archives the rest again', async () => {
    entry('first', { age: 30 * DAY }); entry('second')
    // The first run hangs in its pre-delete scan for `second`, as a killed process would stop.
    let scans = 0
    agentDeps.scan.mockImplementation(() => ++scans <= 2 ? Promise.resolve({ commands: [], openPaths: [] }) : new Promise(() => {}))
    void run()
    await vi.waitFor(() => expect(scans).toBe(3))
    expect(existsSync(join(outputs, 'first'))).toBe(false); expect(existsSync(retention('history.jsonl'))).toBe(false)
    const later = NOW + 60000, laterPrefix = 'host-a/atelier-agent-outputs/20330518T033420Z'
    const report = await run({}, { now: () => later, scan: vi.fn(async () => ({ commands: [], openPaths: [] })) })
    expect(report.domains['agent-outputs'].recovered).toMatchObject({ state: 'uploaded', prefix: PREFIX, archived: 1 })
    const [recovered, current] = history()
    expect(recovered).toMatchObject({ domain: 'agent-outputs', recovered: true, deletedCount: 1, archive: { prefix: PREFIX, objectName: `${PREFIX}/archive.tar.zst` },
      archived: [{ name: 'first', bytes: expect.any(Number) }] })
    expect(current).toMatchObject({ archive: { prefix: laterPrefix }, archived: [{ name: 'second', bytes: expect.any(Number) }] })
    expect(readdirSync(outputs)).toEqual([])
    expect(['agent-outputs-run.json', 'agent-outputs-run-deleted.jsonl'].some(name => existsSync(retention(name)))).toBe(false)
  })

  it('maps an entry a run was killed inside of to its object as partial, without counting it as freed', async () => {
    entry('first', { age: 30 * DAY }); entry('second'); writeFileSync(join(outputs, 'first/nested/other.png'), 'more'); old(join(outputs, 'first'), 30 * DAY)
    // The first run stops inside `first`: one file is gone, the directory is
    // not, and the run never gets further (its next scan hangs).
    let scans = 0
    agentDeps.scan.mockImplementation(() => ++scans <= 2 ? Promise.resolve({ commands: [], openPaths: [] }) : new Promise(() => {}))
    void run({}, { removeEntry: path => { rmSync(join(path, 'nested/shot.png')); return { bytes: 0, error: 'killed' } } })
    await vi.waitFor(() => expect(scans).toBe(3))
    expect(existsSync(join(outputs, 'first/nested/other.png'))).toBe(true); expect(existsSync(join(outputs, 'first/nested/shot.png'))).toBe(false)
    const report = await run({}, { now: () => NOW + 60000, scan: vi.fn(async () => ({ commands: [], openPaths: [] })) })
    expect(report.domains['agent-outputs'].recovered).toMatchObject({ state: 'uploaded', prefix: PREFIX, archived: 0, partial: 1 })
    const [recovered] = history()
    expect(recovered).toMatchObject({ recovered: true, deletedCount: 0, freedBytes: 0, archived: [], archive: { prefix: PREFIX, objectName: `${PREFIX}/archive.tar.zst` },
      partial: [{ name: 'first', bytes: expect.any(Number) }] })
  })

  it('keeps its journal until it is done, so a successor that locks on release keeps its own', async () => {
    entry('target')
    const successor = { state: 'uploading', prefix: 'host-a/atelier-agent-outputs/successor' }
    const report = await run({}, { lock: () => ({ release: () => { json(retention('agent-outputs-run.json'), successor); writeFileSync(retention('agent-outputs-run-deleted.jsonl'), '{"name":"next","bytes":1,"state":"deleting"}\n') } }) })
    expect(outcome(report).deleted).toEqual(['target'])
    expect(JSON.parse(readFileSync(retention('agent-outputs-run.json'), 'utf8'))).toEqual(successor)
    expect(readFileSync(retention('agent-outputs-run-deleted.jsonl'), 'utf8')).toContain('"next"')
    expect(history()).toHaveLength(1)
  })

  it('dry run plans without locking, uploading or writing', async () => {
    entry('target'); old(join(outputs, 'target/nested/shot.png'), 8 * DAY)
    entry('recent'); old(join(outputs, 'recent/nested/shot.png'), 6 * DAY)
    const before = snapshot(root), report = await run({ dryRun: true })
    expect(report.domains['agent-outputs']).toMatchObject({ status: 'archived', planned: ['target'], deleted: [] })
    expect(outcome(report).kept).toEqual({ recent: 'recent' })
    expect(agentDeps.lock).not.toHaveBeenCalled(); expect(agentDeps.uploadArchive).not.toHaveBeenCalled()
    expect(snapshot(root)).toEqual(before)
  })

  it('cancels the unfinished large file an interrupted run left behind, then archives again', async () => {
    entry('target'); mkdirSync(join(data, 'artifact-retention'), { recursive: true })
    json(retention('agent-outputs-run.json'), { state: 'uploading', prefix: 'host-a/atelier-agent-outputs/20330501T000000Z', fileId: 'large-old' })
    const report = await run()
    expect(agentDeps.client.cancelLargeFile).toHaveBeenCalledWith('large-old')
    expect(report.domains['agent-outputs'].recovered).toEqual({ state: 'uploading', prefix: 'host-a/atelier-agent-outputs/20330501T000000Z', canceled: true })
    expect(outcome(report).deleted).toEqual(['target']); expect(existsSync(retention('agent-outputs-run.json'))).toBe(false)
  })

  it('lets only one run hold the kernel lock, and frees it on release', () => {
    mkdirSync(join(data, 'artifact-retention'), { recursive: true })
    const revoke = registerFixtureCommand('/usr/bin/perl', ['-e', LOCK_PERL])
    try {
      const first = acquireRunLock(retention('agent-outputs.lock'))
      expect(first).not.toBeNull(); expect(acquireRunLock(retention('agent-outputs.lock'))).toBeNull()
      first.release()
      const again = acquireRunLock(retention('agent-outputs.lock')); expect(again).not.toBeNull(); again.release()
    } finally { revoke() }
  })
})
