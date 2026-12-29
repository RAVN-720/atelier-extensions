// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, lstatSync, lutimesSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { requestHomes } from '../bin/archive-job.mjs'
import { tmpdir } from 'node:os'
import { registerFixtureCommand } from '@atelier-test/isolation-fixtures'
import { LOCK_PERL, acquireRunLock, archiveAgentOutputs, defaultHostLabel } from '../bin/agent-outputs.mjs'
import { STALE_LOCK_MS } from '../bin/archive-job.mjs'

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

  const VALID_TAG = 'Signature: 8a477f597d28d172789f06886806bc55\n# atelier-regenerable: theme-pixel-capture\n# This directory holds regenerable screenshots; see https://bford.info/cachedir/\n'
  function capture(path = join(outputs, 'theme-tokens/captures/run-a'), { tag = VALID_TAG, age = 2 * DAY } = {}) {
    mkdirSync(path, { recursive: true })
    for (const name of ['one.png', 'two.png', 'one.styles.txt.gz']) writeFileSync(join(path, name), 'capture')
    if (tag !== null) writeFileSync(join(path, 'CACHEDIR.TAG'), tag)
    old(join(outputs, path.slice(outputs.length + 1).split('/')[0]), age)
    return path
  }

  it.each(['nested', 'top-level'])('removes a marker-proven capture under a finished entry: %s', async layout => {
    const path = capture(join(outputs, layout === 'nested' ? 'theme-tokens/captures/run-a' : 'theme-tokens'))
    if (layout === 'nested') { writeFileSync(join(outputs, 'theme-tokens/report.md'), 'report'); old(join(outputs, 'theme-tokens'), 2 * DAY) }
    const report = await run(), result = report.domains['agent-outputs']
    expect(existsSync(path)).toBe(false)
    if (layout === 'nested') {
      expect(readFileSync(join(outputs, 'theme-tokens/report.md'), 'utf8')).toBe('report')
      expect(outcome(report).kept['theme-tokens']).toBe('recent')
    }
    expect(result.prunedCount).toBe(1); expect(result.prunedBytes).toBeGreaterThan(0)
    expect(report.freedBytes).toBe(result.prunedBytes); expect(result.deleted).toEqual([])
    expect(agentDeps.uploadArchive).not.toHaveBeenCalled()
    expect(history().at(-1)).toMatchObject({ pruned: result.pruned, prunedCount: 1, prunedBytes: result.prunedBytes })
  })

  it.each(['task', 'fresh task', 'visit', 'chat', 'config', 'in-use', 'fresh in-use', 'command'])('keeps a marker-proven capture under a referenced entry: %s', async mode => {
    const path = capture(), kind = mode === 'fresh task' ? 'task' : mode
    let options = {}
    if (['task', 'visit', 'chat', 'config'].includes(mode)) options = { refs: refs([{ kind, segment: 'theme-tokens/captures/run-a/one.png' }]) }
    if (mode === 'fresh task') agentDeps.refreshRefs.mockResolvedValue(refs([{ kind: 'task', segment: 'theme-tokens' }]))
    if (mode === 'in-use') agentDeps.scan.mockResolvedValue({ commands: [], openPaths: [join(path, 'CACHEDIR.TAG')] })
    if (mode === 'fresh in-use') agentDeps.scan.mockResolvedValueOnce({ commands: [], openPaths: [] }).mockResolvedValue({ commands: [], openPaths: [join(path, 'CACHEDIR.TAG')] })
    if (mode === 'command') agentDeps.scan.mockResolvedValue({ commands: [`node shots.mjs ${path}`], openPaths: [] })
    const report = await run(options), result = report.domains['agent-outputs']
    expect(existsSync(path)).toBe(true); expect(result.pruned).toEqual([])
    const expected = ['in-use', 'fresh in-use', 'command'].includes(mode) ? 'in-use' : kind
    expect([...result.kept, ...result.pruneKept].some(row => row.reason === expected)).toBe(true)
    expect(agentDeps.uploadArchive).not.toHaveBeenCalled()
  })

  it.each([
    ['absent', null], ['standard', VALID_TAG.split('\n')[0] + '\n'], ['wrong', 'wrong\n# atelier-regenerable: capture\n'],
    ['directory', null], ['fifo', null], ['oversized', VALID_TAG + 'a'.repeat(4096)], ['notes.md', VALID_TAG, 'capture-unexpected-file'],
    ['api-key.txt', VALID_TAG, 'credential-like'], ['recent', VALID_TAG, 'recent'], ['symlink', VALID_TAG, 'capture-symlink'], ['special', VALID_TAG, 'special-file']
  ])('keeps a capture without valid proof or safe contents: %s', async (mode, tag, reason) => {
    const path = capture(undefined, { tag })
    if (mode === 'directory') mkdirSync(join(path, 'CACHEDIR.TAG'))
    if (mode === 'fifo' || mode === 'special') {
      const args = [join(path, mode === 'fifo' ? 'CACHEDIR.TAG' : 'pipe.txt')], revoke = registerFixtureCommand('/usr/bin/mkfifo', args)
      try { execFileSync('/usr/bin/mkfifo', args) } finally { revoke() }
    }
    if (mode === 'notes.md' || mode === 'api-key.txt') writeFileSync(join(path, mode), 'keep')
    if (mode === 'symlink') symlinkSync(join(path, 'one.png'), join(path, 'linked.png'))
    old(join(outputs, 'theme-tokens'), 2 * DAY)
    if (mode === 'recent') old(join(path, 'one.png'), 10 * 60000)
    const report = await run(), result = report.domains['agent-outputs']
    expect(existsSync(path)).toBe(true); expect(result.pruned).toEqual([])
    if (reason) expect(result.pruneKept).toContainEqual({ path: 'theme-tokens/captures/run-a', reason })
    expect(agentDeps.uploadArchive).not.toHaveBeenCalled()
  })

  it.each(['marker', 'parent'])('a symlinked %s does not authorize deletion', async mode => {
    const outside = join(root, 'outside'); mkdirSync(outside)
    writeFileSync(join(outside, 'CACHEDIR.TAG'), VALID_TAG); writeFileSync(join(outside, 'one.png'), 'outside')
    const path = capture(undefined, { tag: mode === 'marker' ? null : VALID_TAG })
    if (mode === 'marker') symlinkSync(join(outside, 'CACHEDIR.TAG'), join(path, 'CACHEDIR.TAG'))
    else { rmSync(join(outputs, 'theme-tokens/captures'), { recursive: true }); symlinkSync(outside, join(outputs, 'theme-tokens/captures')) }
    old(join(outputs, 'theme-tokens'), 2 * DAY)
    const report = await run()
    expect(report.domains['agent-outputs'].pruned).toEqual([])
    expect(readFileSync(join(outside, 'one.png'), 'utf8')).toBe('outside')
    expect(readFileSync(join(outside, 'CACHEDIR.TAG'), 'utf8')).toBe(VALID_TAG)
    expect(existsSync(join(outputs, 'theme-tokens/captures'))).toBe(true)
  })

  it.each(['zstd-missing', 'b2-config-invalid'])('prunes while archive is blocked by %s, preserving recovery journals', async reason => {
    const path = capture()
    mkdirSync(retention(''), { recursive: true })
    json(retention('agent-outputs-run.json'), { state: 'uploading', fileId: 'prior' })
    writeFileSync(retention('agent-outputs-run-deleted.jsonl'), 'prior\n')
    const overrides = reason === 'zstd-missing' ? { zstd: join(root, 'missing') } : { loadConfig: () => { throw Error('invalid config') } }
    const report = await run({}, overrides)
    expect(existsSync(path)).toBe(false); expect(report.domains['agent-outputs'].reason).toBe(reason)
    expect(readFileSync(retention('agent-outputs-run-deleted.jsonl'), 'utf8')).toBe('prior\n')
    expect(JSON.parse(readFileSync(retention('agent-outputs-run.json'), 'utf8')).fileId).toBe('prior')
    expect(agentDeps.client.cancelLargeFile).not.toHaveBeenCalled(); expect(agentDeps.uploadArchive).not.toHaveBeenCalled()
  })

  it('stops at zstd-missing on Windows, before the process scan the prune needs', async () => {
    const path = capture()
    const report = await run({}, { zstd: join(root, 'missing'), platform: 'win32' })
    expect(report.domains['agent-outputs']).toMatchObject({ status: 'skipped', reason: 'zstd-missing' })
    expect(existsSync(path)).toBe(true); expect(report.freedBytes).toBe(0)
    expect(agentDeps.scan).not.toHaveBeenCalled(); expect(agentDeps.uploadArchive).not.toHaveBeenCalled()
  })

  it('plans capture prune in a dry run without locking, writing, or deleting', async () => {
    const path = capture(), report = await run({ dryRun: true }), result = report.domains['agent-outputs']
    expect(existsSync(path)).toBe(true); expect(result.prunePlanned).toEqual(['theme-tokens/captures/run-a'])
    expect(result.prunePlannedBytes).toBeGreaterThan(0); expect(report.freedBytes).toBe(0)
    expect(existsSync(retention(''))).toBe(false)
    expect(agentDeps.lock).not.toHaveBeenCalled(); expect(agentDeps.uploadArchive).not.toHaveBeenCalled()
  })

  it.each(['agent-outputs-prune.disabled', 'agent-outputs.disabled', 'disabled'])('honors %s', async name => {
    const path = capture(); entry('old-report')
    mkdirSync(retention(''), { recursive: true }); writeFileSync(retention(name), '')
    const report = await run()
    expect(existsSync(path)).toBe(true)
    expect(report.domains['agent-outputs'].pruned).toBeUndefined()
    expect(existsSync(join(outputs, 'old-report'))).toBe(name !== 'agent-outputs-prune.disabled')
  })

  it.each(['refs', 'scan', 'invalid refs'])('keeps remaining captures when fresh %s fails', async mode => {
    const paths = [capture(join(outputs, 'a/run')), capture(join(outputs, 'b/run'))]
    if (mode === 'refs') agentDeps.refreshRefs.mockRejectedValue(Error('daemon restart'))
    if (mode === 'invalid refs') agentDeps.refreshRefs.mockResolvedValue(refs([], { generatedAt: 1 }))
    if (mode === 'scan') agentDeps.scan.mockResolvedValueOnce({ commands: [], openPaths: [] }).mockRejectedValue(Error('scan failed'))
    const report = await run(), result = report.domains['agent-outputs']
    expect(paths.every(existsSync)).toBe(true); expect(result.pruned).toEqual([])
    expect(result.pruneKept).toEqual(paths.map(path => ({ path: path.slice(outputs.length + 1), reason: mode === 'scan' ? 'process-scan-failed' : 'refs-refresh-failed' })))
  })

  it.each(['local', 'IPC'])('reads %s references without an extra yield before all capture deletions in the entry', async mode => {
    const paths = [capture(join(outputs, 'a/run-1')), capture(join(outputs, 'a/run-2'))], observations = []
    writeFileSync(join(outputs, 'a/report.md'), 'preserve'); old(join(outputs, 'a/report.md'), 2 * DAY)
    const read = vi.fn(() => {
      if (read.mock.calls.length > 1) queueMicrotask(() => observations.push(paths.map(existsSync)))
      return refs()
    })
    const refreshRefs = vi.fn(() => Promise.resolve().then(() => {
      // One microtask is the original IPC await; a second wrapper await would
      // let this observation run before the synchronous deletion section.
      queueMicrotask(() => queueMicrotask(() => observations.push(paths.map(existsSync))))
      return refs()
    }))
    if (mode === 'local') {
      await run({ refs: undefined, refsSource: {} }, { openRefsSource: () => ({ read, close() {} }) })
      expect(read).toHaveBeenCalledTimes(2)
    } else {
      await run({}, { refreshRefs })
      expect(refreshRefs).toHaveBeenCalledOnce()
    }
    expect(observations).toEqual([[false, false]])
  })

  it.each(['hidden', 'unsafe', 'protected', 'extra protected', 'credential ancestor'])('keeps captures under a %s entry', async mode => {
    const name = { hidden: '.hidden', unsafe: '-unsafe', protected: 'attachments', 'extra protected': 'custom', 'credential ancestor': 'theme-tokens/secrets' }[mode]
    const path = capture(join(outputs, name, 'run'))
    const report = await run({ protectedNames: ['custom'] })
    expect(existsSync(path)).toBe(true); expect(report.domains['agent-outputs'].pruned).toEqual([])
  })

  it.each(['marker', 'report', 'parent'])('revalidates a %s changed during the fresh reference request', async mode => {
    const path = capture(), outside = join(root, 'outside')
    mkdirSync(outside); writeFileSync(join(outside, 'one.png'), 'outside')
    agentDeps.refreshRefs.mockImplementation(async () => {
      if (mode === 'marker') writeFileSync(join(path, 'CACHEDIR.TAG'), 'invalid')
      if (mode === 'report') { writeFileSync(join(path, 'report.md'), 'preserve'); old(path, 2 * DAY) }
      if (mode === 'parent') { rmSync(path, { recursive: true }); symlinkSync(outside, path) }
      return refs()
    })
    const report = await run()
    expect(existsSync(path)).toBe(true); expect(report.domains['agent-outputs'].pruned).toEqual([])
    expect(readFileSync(join(outside, 'one.png'), 'utf8')).toBe('outside')
  })

  it('resumes a partial capture deletion with its marker intact on the next run', async () => {
    const path = capture()
    const first = await run({}, { removeEntry: target => { rmSync(join(target, 'one.png')); return { bytes: 4096, error: 'interrupted' } } })
    expect(existsSync(join(path, 'CACHEDIR.TAG'))).toBe(true)
    expect(first.domains['agent-outputs'].pruneFailed).toHaveLength(1); expect(first.freedBytes).toBe(4096)
    old(path, 2 * DAY)
    const second = await run()
    expect(existsSync(path)).toBe(false); expect(second.domains['agent-outputs'].prunedCount).toBe(1)
  })

  it('keeps captures when another run holds the lock', async () => {
    const path = capture(), report = await run({}, { lock: () => null })
    expect(existsSync(path)).toBe(true); expect(report.domains['agent-outputs'].reason).toBe('already-running')
    expect(agentDeps.scan).not.toHaveBeenCalled()
  })

  it.each([[15, false], [8, false], [7, false], [8, true]])('archives entries whose newest descendant is %i days old (coordinator refs=%s), then records the B2 object and bytes without touching anything outside outputs', async (ageDays, coordinatorRefs) => {
    const outside = join(root, 'outside'); mkdirSync(outside); writeFileSync(join(outside, 'safe'), 'safe')
    entry('newer'); old(join(outputs, 'newer/nested/shot.png'), ageDays * DAY)
    entry('recent'); old(join(outputs, 'recent/nested/shot.png'), 6 * DAY)
    entry('older', { age: 30 * DAY }); symlinkSync(outside, join(outputs, 'link')); old(join(outputs, 'link'), 20 * DAY)
    writeFileSync(join(data, 'agent/notes.md'), 'keep'); old(join(data, 'agent/notes.md'))
    const snapshot = refs(coordinatorRefs ? [{ kind: 'task', segment: 'task-owned' }] : [])
    if (coordinatorRefs) {
      entry('task-owned', { age: ageDays * DAY })
      agentDeps.refreshRefs.mockResolvedValue(snapshot)
      const upload = agentDeps.uploadArchive.getMockImplementation()
      agentDeps.uploadArchive.mockImplementation(async options => {
        expect(existsSync(join(outputs, 'newer'))).toBe(true)
        expect(existsSync(join(outputs, 'task-owned'))).toBe(true)
        return upload(options)
      })
    }
    const report = await run({ refs: snapshot })
    const result = report.domains['agent-outputs']
    expect(result.status).toBe('archived')
    expect(agentDeps.uploadArchive.mock.calls[0][0]).toMatchObject({ root: outputs, members: ['older', 'link', 'newer'], prefix: PREFIX, bucketId: 'bucket-id', host: 'host-a' })
    expect(result.archive).toMatchObject({ bucket: 'bucket', prefix: PREFIX, objectName: `${PREFIX}/archive.tar.zst`, bytes: 321, members: 3, uploadAccepted: true, readbackVerified: false })
    expect(result.deleted.map(e => e.name).sort()).toEqual(['link', 'newer', 'older'])
    expect(result.deleted.every(e => e.object === `${PREFIX}/archive.tar.zst` && Number.isSafeInteger(e.bytes))).toBe(true)
    expect(report.freedBytes).toBe(result.deleted.reduce((sum, e) => sum + e.bytes, 0))
    expect(outcome(report).kept).toEqual({ recent: 'recent', ...(coordinatorRefs ? { 'task-owned': 'task' } : {}) })
    expect(readdirSync(outputs).sort()).toEqual(coordinatorRefs ? ['recent', 'task-owned'] : ['recent'])
    expect(readFileSync(join(outputs, 'recent/nested/shot.png'), 'utf8')).toBe('evidence')
    expect(readFileSync(join(outside, 'safe'), 'utf8')).toBe('safe'); expect(readFileSync(join(data, 'agent/notes.md'), 'utf8')).toBe('keep')
    expect(JSON.parse(readFileSync(retention('agent-outputs-latest.json'), 'utf8')).domains['agent-outputs'].archive.prefix).toBe(PREFIX)
    expect(history().at(-1)).toMatchObject({ domain: 'agent-outputs', deletedCount: 3, archive: { prefix: PREFIX, objectName: `${PREFIX}/archive.tar.zst`, bytes: 321 },
      archived: expect.arrayContaining(result.deleted.map(({ name, bytes }) => ({ name, bytes }))) })
    expect(existsSync(retention('agent-outputs-run.json'))).toBe(false)
  })

  it.each(['upload failure', 'coordinator refs and checksum failure'])('keeps every source after %s', async mode => {
    entry('target', { age: 8 * DAY })
    const coordinatorRefs = mode === 'coordinator refs and checksum failure'
    const snapshot = refs(coordinatorRefs ? [{ kind: 'task', segment: 'task-owned' }] : [])
    if (coordinatorRefs) entry('task-owned', { age: 8 * DAY })
    const error = coordinatorRefs ? 'checksum_mismatch' : 'B2 upload HTTP 503: service_unavailable'
    agentDeps.uploadArchive.mockRejectedValue(new Error(error))
    const report = await run({ refs: snapshot })
    expect(outcome(report)).toEqual({ deleted: [], kept: { target: 'upload-failed', ...(coordinatorRefs ? { 'task-owned': 'task' } : {}) } })
    expect(report.domains['agent-outputs']).toMatchObject({ status: 'failed', reason: 'upload-failed', archive: null })
    expect(report.error).toBe(error)
    expect(JSON.parse(readFileSync(retention('agent-outputs-latest.json'), 'utf8'))).toMatchObject({ error: report.error, domains: { 'agent-outputs': { status: 'failed' } } })
    expect(report.freedBytes).toBe(0); expect(existsSync(join(outputs, 'target/nested/shot.png'))).toBe(true)
    expect(existsSync(retention('agent-outputs-run.json'))).toBe(false)
    expect(history().at(-1)).toMatchObject({ archive: null, archived: [], skipped: {}, failures: { 'agent-outputs': 'upload-failed' } })
  })

  it.each([
  ['the reference refresh fails', () => agentDeps.refreshRefs.mockRejectedValue(new Error('daemon gone')), 'refs-refresh-failed'],
  ['the refreshed references are stale', () => agentDeps.refreshRefs.mockResolvedValue(refs([], { generatedAt: NOW - 11 * 60000 })), 'refs-refresh-failed'],
  ...['throw', 'stale', 'invalid'].map(failure => [`the local source refresh is ${failure}`, () => {
    const read = vi.fn().mockReturnValueOnce(refs()).mockImplementation(() => {
      if (failure === 'throw') throw new Error('database unavailable')
      return failure === 'stale' ? refs([], { generatedAt: NOW - 11 * 60000 }) : refs([], { refs: null })
    })
    agentDeps.openRefsSource = vi.fn(() => ({ read, close: vi.fn() }))
    return { refs: undefined, refsSource: {} }
  }, 'refs-refresh-failed'])
])('keeps every uploaded source when %s', async (_name, setup, reason) => {
    entry('target'); entry('control'); const options = setup()
    const report = await run(options?.refsSource ? options : {})
    if (options?.refsSource) expect(agentDeps.refreshRefs).not.toHaveBeenCalled()
    expect(outcome(report)).toEqual({ deleted: [], kept: { control: reason, target: reason } })
    expect(report.domains['agent-outputs']).toMatchObject({ reason, archive: { prefix: PREFIX } })
    expect(readdirSync(outputs).sort()).toEqual(['control', 'target'])
    expect(history().at(-1)).toMatchObject({ archive: { prefix: PREFIX }, archived: [], skipped: { 'agent-outputs': reason } })
  })

  it('reads initial and every chunk locally without yielding between the read and deletion', async () => {
    entry('target', { age: 30 * DAY }); entry('control')
    const observations = [], read = vi.fn(() => {
      if (read.mock.calls.length > 1) queueMicrotask(() => observations.push(readdirSync(outputs).sort()))
      return refs(read.mock.calls.length === 2 ? [{ kind: 'task', segment: 'target' }] : [])
    }), close = vi.fn()
    const report = await run({ refs: undefined, refsSource: {} }, { openRefsSource: () => ({ read, close }) })
    expect(outcome(report)).toEqual({ deleted: ['control'], kept: { target: 'task' } })
    expect(read).toHaveBeenCalledTimes(3)
    expect(observations).toEqual([['control', 'target'], ['target']])
    expect(agentDeps.refreshRefs).not.toHaveBeenCalled(); expect(close).toHaveBeenCalledTimes(1)
  })

  it('keeps the failed local chunk and every later chunk after an earlier deletion', async () => {
    entry('first', { age: 40 * DAY }); entry('second', { age: 30 * DAY }); entry('third')
    const read = vi.fn().mockReturnValueOnce(refs()).mockReturnValueOnce(refs()).mockImplementation(() => { throw new Error('table disappeared') })
    const close = vi.fn()
    const report = await run({ refs: undefined, refsSource: {} }, { openRefsSource: () => ({ read, close }) })
    expect(outcome(report)).toEqual({ deleted: ['first'], kept: { second: 'refs-refresh-failed', third: 'refs-refresh-failed' } })
    expect(readdirSync(outputs).sort()).toEqual(['second', 'third'])
    expect(read).toHaveBeenCalledTimes(3); expect(close).toHaveBeenCalledTimes(1)
    expect(agentDeps.refreshRefs).not.toHaveBeenCalled()
  })

  it.each(['success', 'keep', 'upload error', 'initial read error', 'invalid refs', 'scan error', 'already running', 'dry run', 'close error'])('closes the local reader on %s before releasing the lock', async mode => {
    entry('target')
    const order = [], read = vi.fn(() => {
      if (mode === 'initial read error') throw new Error('ABI mismatch')
      return mode === 'invalid refs' ? null : refs(mode === 'keep' ? [{ kind: 'task', segment: 'target' }] : [])
    })
    const close = vi.fn(() => { order.push('close'); if (mode === 'close error') throw new Error('close failed') })
    if (mode === 'upload error') agentDeps.uploadArchive.mockRejectedValue(new Error('upload failed'))
    if (mode === 'scan error') agentDeps.scan.mockRejectedValue(new Error('scan failed'))
    const report = await run({ refs: undefined, refsSource: {}, dryRun: mode === 'dry run' }, {
      openRefsSource: () => ({ read, close }), lock: () => mode === 'already running' ? null : { release: () => order.push('release') }
    })
    expect(close).toHaveBeenCalledTimes(1); expect(order[0]).toBe('close')
    if (['success', 'close error'].includes(mode)) expect(outcome(report).deleted).toEqual(['target'])
    else expect(existsSync(join(outputs, 'target'))).toBe(true)
    expect(agentDeps.refreshRefs).not.toHaveBeenCalled()
    if (mode === 'initial read error') expect(report.domains['agent-outputs'].reason).toBe('refs-invalid')
  })

  it.each(['relative module', 'js module', 'linked module', 'missing module', 'module directory', 'no export', 'null export', 'no close', 'no read', 'open error', 'read error', 'relative database', 'outside database', 'linked database', 'missing database', 'database directory'])('keeps all sources with %s', async mode => {
    entry('target')
    const closed = join(root, 'closed'), opened = join(root, 'opened')
    let module = join(root, 'reader.cjs'), database = join(data, 'atelier.db')
    writeFileSync(database, '')
    const closeCode = `close() { require('node:fs').appendFileSync(${JSON.stringify(closed)}, 'closed\\n') }`
    let body = `exports.openArchiveRefs = () => { require('node:fs').writeFileSync(${JSON.stringify(opened)}, ''); return {read() { return ${JSON.stringify(refs())} }, ${closeCode}} }`
    if (mode === 'no export') body = 'exports.other = () => {}'
    if (mode === 'null export') body = 'module.exports = null'
    if (mode === 'no close') body = 'exports.openArchiveRefs = () => ({ read() {} })'
    if (mode === 'no read') body = `exports.openArchiveRefs = () => ({ ${closeCode} })`
    if (mode === 'open error') body = "exports.openArchiveRefs = () => { throw new Error('ABI mismatch') }"
    if (mode === 'read error') body = `exports.openArchiveRefs = () => ({ read() { throw new Error('table missing') }, ${closeCode} })`
    writeFileSync(module, body)
    if (mode === 'relative module') module = 'reader.cjs'
    if (mode === 'js module') { module = join(root, 'reader.js'); writeFileSync(module, body) }
    if (mode === 'linked module') { const link = join(root, 'linked.cjs'); symlinkSync(module, link); module = link }
    if (mode === 'missing module') module = join(root, 'missing.cjs')
    if (mode === 'module directory') { module = join(root, 'directory.cjs'); mkdirSync(module) }
    if (mode === 'relative database') database = 'atelier.db'
    if (mode === 'outside database') { database = join(root, 'other.db'); writeFileSync(database, '') }
    if (mode === 'linked database') { const link = join(data, 'linked.db'); symlinkSync(database, link); database = link }
    if (mode === 'missing database') database = join(data, 'missing.db')
    if (mode === 'database directory') { database = join(data, 'directory.db'); mkdirSync(database) }
    const report = await run({ refs: undefined, refsSource: { module, database } })
    expect(report.domains['agent-outputs'].reason).toBe('refs-invalid')
    expect(existsSync(join(outputs, 'target'))).toBe(true)
    expect(agentDeps.uploadArchive).not.toHaveBeenCalled(); expect(agentDeps.refreshRefs).not.toHaveBeenCalled()
    if (['no read', 'read error'].includes(mode)) expect(readFileSync(closed, 'utf8')).toBe('closed\n')
    else expect(existsSync(closed)).toBe(false)
    if (mode.includes('database')) expect(existsSync(opened)).toBe(false)
  })

  it('prefers supplied refs over a local source and a local source over the legacy snapshot', async () => {
    entry('target')
    const openRefsSource = vi.fn(() => ({ read: () => refs(), close: vi.fn() }))
    expect((await run({ dryRun: true, refsSource: {}, refsFile: '/missing' }, { openRefsSource })).domains['agent-outputs'].planned).toEqual(['target'])
    expect(openRefsSource).not.toHaveBeenCalled()
    expect((await run({ dryRun: true, refs: undefined, refsSource: {}, refsFile: '/missing' }, { openRefsSource })).domains['agent-outputs'].planned).toEqual(['target'])
    expect(openRefsSource).toHaveBeenCalledTimes(1)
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

  it('keeps the perl flock on macOS', () => {
    mkdirSync(join(data, 'artifact-retention'), { recursive: true })
    const exec = vi.fn(), lock = acquireRunLock(retention('agent-outputs.lock'), { platform: 'darwin', exec })
    expect(exec).toHaveBeenCalledWith('/usr/bin/perl', ['-e', LOCK_PERL], expect.objectContaining({ stdio: ['ignore', 'pipe', 'pipe', expect.any(Number)] }))
    expect(readFileSync(retention('agent-outputs.lock'), 'utf8')).toBe('')
    lock.release()
    expect(existsSync(retention('agent-outputs.lock'))).toBe(true)
    exec.mockImplementation(() => { throw Object.assign(new Error('held'), { status: 73 }) })
    expect(acquireRunLock(retention('agent-outputs.lock'), { platform: 'darwin', exec })).toBeNull()
  })

  describe('Windows run lock', () => {
    const lock = () => retention('agent-outputs.lock')
    const windows = (options = {}) => acquireRunLock(lock(), { platform: 'win32', now: () => NOW, ...options })
    const holder = () => JSON.parse(readFileSync(lock(), 'utf8'))
    const stale = () => readdirSync(join(data, 'artifact-retention')).filter(name => name.startsWith('agent-outputs.lock.stale-'))
    const gone = Object.assign(new Error('no such process'), { code: 'ESRCH' })
    beforeEach(() => mkdirSync(join(data, 'artifact-retention'), { recursive: true }))

    it('lets one process create the lock, refuses a second process and removes the file on release', () => {
      const listeners = process.listenerCount('exit'), first = windows()
      expect(first).not.toBeNull()
      expect(holder()).toEqual({ pid: process.pid, startedAt: NOW })
      expect(windows()).toBeNull()
      const module = fileURLToPath(new URL('../bin/archive-job.mjs', import.meta.url))
      const args = ['--input-type=module', '-e', `const { acquireRunLock } = await import(${JSON.stringify(module)}); process.stdout.write(String(acquireRunLock(${JSON.stringify(lock())}, { platform: 'win32' })))`]
      const revoke = registerFixtureCommand(process.execPath, args)
      try { expect(execFileSync(process.execPath, args, { encoding: 'utf8' })).toBe('null') } finally { revoke() }
      expect(holder()).toEqual({ pid: process.pid, startedAt: NOW })
      first.release()
      expect(existsSync(lock())).toBe(false)
      expect(process.listenerCount('exit')).toBe(listeners)
      const again = windows(); expect(again).not.toBeNull(); again.release()
      expect(stale()).toEqual([])
    })

    it.each([
      ['a dead pid', { pid: 4242, startedAt: NOW - 60_000 }, () => { throw gone }, true],
      ['a lock older than six hours', { pid: 4242, startedAt: NOW - STALE_LOCK_MS - 1 }, () => true, true],
      ['a live pid', { pid: 4242, startedAt: NOW - 60_000 }, () => true, false],
      ['a live pid of another user', { pid: 4242, startedAt: NOW - 60_000 }, () => { throw Object.assign(new Error('denied'), { code: 'EPERM' }) }, false],
      ['a lock just under six hours old', { pid: 4242, startedAt: NOW - STALE_LOCK_MS + 60_000 }, () => true, false]
    ])('decides whether to reclaim %s', (_name, previous, probe, reclaimed) => {
      writeFileSync(lock(), JSON.stringify(previous))
      const kill = vi.fn(probe), result = windows({ kill })
      if (!reclaimed) {
        expect(result).toBeNull()
        expect(holder()).toEqual(previous); expect(stale()).toEqual([])
        return
      }
      expect(result).not.toBeNull()
      expect(holder()).toEqual({ pid: process.pid, startedAt: NOW })
      expect(stale()).toEqual([`agent-outputs.lock.stale-${NOW}`])
      expect(JSON.parse(readFileSync(retention(stale()[0]), 'utf8'))).toEqual(previous)
      result.release()
      expect(existsSync(lock())).toBe(false)
    })

    it('reclaims a lock left empty by a crash only after six hours', () => {
      writeFileSync(lock(), '')
      utimesSync(lock(), (NOW - 60_000) / 1000, (NOW - 60_000) / 1000)
      expect(windows()).toBeNull()
      utimesSync(lock(), (NOW - STALE_LOCK_MS - 1000) / 1000, (NOW - STALE_LOCK_MS - 1000) / 1000)
      const result = windows(); expect(result).not.toBeNull(); result.release()
    })

    it('removes the lock when the run throws after taking it', async () => {
      entry('target')
      let held
      const report = await run({}, { platform: 'win32', lock: acquireRunLock, scanManifest: () => { held = holder(); throw new Error('volume detached') } })
      expect(held).toEqual({ pid: process.pid, startedAt: expect.any(Number) })
      expect(report.domains['agent-outputs'].reason).toBe('inspection-failed')
      expect(report.error).toBe('volume detached')
      expect(existsSync(lock())).toBe(false)
      expect(existsSync(join(outputs, 'target/nested/shot.png'))).toBe(true)
    })
  })
})


describe('local source CLI', () => {
  const script = fileURLToPath(new URL('../bin/agent-outputs.mjs', import.meta.url))
  const invoke = flags => {
    const args = [script, ...flags], revoke = registerFixtureCommand(process.execPath, args)
    try { return { status: 0, stdout: execFileSync(process.execPath, args, { encoding: 'utf8', env: { ...process.env, ATELIER_DATA: data }, stdio: ['ignore', 'pipe', 'pipe'] }) } }
    catch (error) { return { status: error.status, stderr: String(error.stderr), stdout: String(error.stdout) } }
    finally { revoke() }
  }
  it.each([
    [['--refs-file', 'old.json', '--refs-source', 'source.cjs', '--database', 'db'], 'Invalid arguments'],
    [[], 'Refs file or source required'],
    [['--database', 'db'], 'Invalid arguments'],
    [['--refs-source', 'source.cjs'], 'Database required'],
    [['--refs-source'], 'Option value required'],
    [['--refs-source', 'one', '--refs-source', 'two'], 'Invalid arguments'],
    [['--refs-source', 'one', '--database'], 'Option value required'],
    [['--refs-source', 'one', '--database', 'db', '--database', 'db'], 'Invalid arguments']
  ])('rejects %j before writing a report', (flags, message) => {
    expect(invoke(flags)).toMatchObject({ status: 1, stderr: expect.stringContaining(message) })
    expect(existsSync(join(data, 'artifact-retention'))).toBe(false)
  })
  it('loads a real fixture module with source flags and no refs file', () => {
    const module = join(root, 'source.cjs'), database = join(data, 'atelier.db'), closed = join(root, 'closed')
    writeFileSync(database, '')
    writeFileSync(module, `exports.openArchiveRefs = (domain, {dataDir}) => ({ read(now) { if (domain !== 'agent-outputs') throw new Error('wrong domain'); return {version:1,generatedAt:now,dataDir,refs:[]} }, close() { require('node:fs').appendFileSync(${JSON.stringify(closed)}, 'closed') } })`)
    const result = invoke(['--refs-source', module, '--database', database, '--dry-run', '--json'])
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({ dryRun: true, domains: { 'agent-outputs': { reason: 'absent' } } })
    expect(readFileSync(closed, 'utf8')).toBe('closed')
    expect(existsSync(join(data, 'artifact-retention'))).toBe(false)
  })
})

describe('homes IPC transport', () => {
  it.each(['reply', 'error reply', 'timeout', 'send throws', 'send callback error', 'no channel'])('settles and releases the listener after %s', async mode => {
    vi.useFakeTimers()
    const original = Object.getOwnPropertyDescriptor(process, 'send'), listeners = process.listenerCount('message')
    let request
    Object.defineProperty(process, 'send', { configurable: true, value: mode === 'no channel' ? undefined : (message, callback) => {
      request = message
      if (mode === 'send throws') throw new Error('disconnected')
      if (mode === 'send callback error') callback(new Error('closed channel'))
    } })
    try {
      const pending = requestHomes('codex-sessions')
      const settled = pending.then(homes => ({ homes }), error => ({ error: error.message }))
      if (['reply', 'error reply'].includes(mode)) {
        process.emit('message', { type: 'agent-outputs-homes', id: request.id, homes: ['ignored'] })
        process.emit('message', { type: 'codex-sessions-homes', id: 'other', homes: ['ignored'] })
        process.emit('message', { type: 'codex-sessions-homes', id: request.id, ...(mode === 'reply' ? { homes: [] } : { error: 'homes unavailable' }) })
      } else if (mode === 'timeout') await vi.advanceTimersByTimeAsync(60_000)
      expect(await settled).toEqual(mode === 'reply' ? { homes: [] } : { error: expect.any(String) })
      expect(process.listenerCount('message')).toBe(listeners)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      if (original) Object.defineProperty(process, 'send', original)
      else delete process.send
      vi.useRealTimers()
    }
  })
})
