// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { tmpdir } from 'node:os'
import { scanManifest } from '../bin/b2-archive.mjs'
import { archiveCodexSessions, CODEX_SESSIONS } from '../bin/codex-sessions.mjs'

const DAY = 86400_000, NOW = 2_000_000_000_000
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
let root, data, homes, deps, threads
const retention = name => join(data, 'artifact-retention', name)
const refs = (overrides = {}) => ({ version: 1, generatedAt: NOW, dataDir: data, homes, threads, ...overrides })
const run = (options = {}, overrides = {}) => archiveCodexSessions({ data, refs: refs(), hostLabel: 'host-a', ...options }, { ...deps, ...overrides })
const domain = report => report.domains['codex-sessions']
const uploaded = () => deps.uploadArchive.mock.calls.flatMap(([args]) => args.members)
function entry(n = 1, { home = homes[0].home, day = '2033/01/02', filename, age = 31 * DAY, payload = {}, header } = {}) {
  const path = join(home, 'sessions', day, filename || `rollout-2033-01-02T00-00-00-${id(n)}.jsonl`)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, header ?? JSON.stringify({ type: 'session_meta', payload: { id: id(n), ...payload } }) + '\n')
  utimesSync(path, (NOW - age) / 1000, (NOW - age) / 1000)
  return path
}
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-sessions-')))
  data = join(root, 'data'); mkdirSync(data)
  homes = [1, 2].map(n => ({ lane: `codex${n}`, home: join(root, `.codex-atelier-${n}`) }))
  for (const { home } of homes) mkdirSync(join(home, 'sessions'), { recursive: true })
  threads = []
  deps = { homeDir: root, now: () => NOW, scan: vi.fn(async () => ({ commands: [], openPaths: [] })), refreshRefs: vi.fn(async () => refs()),
    statfs: () => ({ bavail: 1000, bsize: 4096 }), lock: vi.fn(() => ({ release: vi.fn() })),
    loadConfig: () => ({ bucketId: 'bucket-id', bucketName: 'bucket', prefix: 'wrong/atelier-agent-outputs', host: 'host-a' }),
    client: { cancelLargeFile: vi.fn(async () => ({})) }, zstd: '/bin/sh', log: vi.fn(),
    uploadArchive: vi.fn(async ({ prefix, onLargeFile }) => { onLargeFile('large-1'); return { objectName: `${prefix}/archive.tar.zst`, fileId: 'large-1', bytes: 321, sha256: 'a'.repeat(64) } }) }
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('Codex session archive policy', () => {
  it.each([
    ['recent', () => entry(1, { age: 29 * DAY })],
    ['not-regular', () => { const target = entry(99, { home: join(root, 'outside') }); const path = entry(); rmSync(path); symlinkSync(target, path); return path }],
    ['not-regular', () => { const target = entry(99, { home: join(root, 'outside') }); const day = join(homes[0].home, 'sessions/2033/01/02'); mkdirSync(dirname(day), { recursive: true }); symlinkSync(dirname(target), day); return day }],
    ['unexpected-path', () => entry(1, { day: 'unexpected' })],
    ['unexpected-name', () => entry(1, { filename: 'other.jsonl' })],
    ['unreadable-header', () => entry(1, { header: '{bad json\n' })],
    ['unreadable-header', () => entry(1, { header: 'x'.repeat(CODEX_SESSIONS.headerMaxBytes + 1) + '\n' })],
    ...['chat', 'task', 'subagent'].map(kind => [kind, () => { threads.push({ id: id(1), kind }); return entry() }]),
    ...['session_id', 'parent_thread_id', 'source'].map(field => ['chat', () => {
      threads.push({ id: id(99), kind: 'chat' }); return entry(1, { payload: { [field]: field === 'source' ? { subagent: { thread_spawn: { parent_thread_id: id(99) } } } : id(99) } })
    }]),
    ['chat', () => { threads.push({ id: id(1), kind: 'chat' }); return entry(1, { payload: { id: id(2) } }) }],
    ['running', () => { deps.scan.mockResolvedValue({ commands: [`codex exec resume ${id(1)}`], openPaths: [] }); return entry() }],
    ['in-use', () => { const path = entry(); deps.scan.mockResolvedValue({ commands: [], openPaths: [path] }); return path }],
    ['in-use', () => { const path = entry(); deps.scan.mockResolvedValue({ commands: [`cat '${path}'`], openPaths: [] }); return path }],
    ['too-large', () => { const path = entry(); truncateSync(path, CODEX_SESSIONS.maxBatchBytes + 1); utimesSync(path, (NOW - 31 * DAY) / 1000, (NOW - 31 * DAY) / 1000); return path }]
  ])('keeps %s outside the archive', async (reason, setup) => {
    const path = setup(), report = await run()
    expect(existsSync(path)).toBe(true)
    expect(domain(report).keptReasons[reason]).toBe(1)
    expect(report.homes[0]).toMatchObject({ filesBefore: lstatSync(path).isFile() ? 1 : 0, bytesBefore: lstatSync(path).isFile() ? lstatSync(path).blocks * 512 : 0 })
    expect(uploaded()).not.toContain(relative(root, path))
    expect(domain(report).deleted).toEqual([])
  })

  it.each([
    ['changed-after-manifest', path => { deps.uploadArchive.mockImplementation(async ({ prefix }) => { appendFileSync(path, 'new data\n'.repeat(8192)); return { objectName: `${prefix}/archive.tar.zst`, bytes: 10 } }) }],
    ['changed-after-manifest', path => { deps.refreshRefs.mockImplementation(async () => { appendFileSync(path, 'new data during refresh\n'); return refs() }) }],
    ['upload-failed', () => deps.uploadArchive.mockRejectedValue(new Error('completion upload failed'))],
    ['refs-refresh-failed', () => deps.refreshRefs.mockRejectedValue(new Error('daemon stopped'))],
    ['refs-refresh-failed', () => deps.refreshRefs.mockResolvedValue(refs({ generatedAt: NOW - 11 * 60_000 }))],
    ['refs-refresh-failed', () => deps.refreshRefs.mockResolvedValue(refs({ homes: [] }))],
    ['process-scan-failed', () => deps.scan.mockResolvedValueOnce({ commands: [], openPaths: [] }).mockRejectedValue(new Error('lsof failed'))],
    ['running', () => deps.scan.mockResolvedValueOnce({ commands: [], openPaths: [] }).mockResolvedValue({ commands: [`codex exec resume ${id(1)}`], openPaths: [] })],
    ['in-use', path => deps.scan.mockResolvedValueOnce({ commands: [], openPaths: [] }).mockResolvedValue({ commands: [], openPaths: [path] })]
  ])('keeps the uploaded file after %s', async (reason, setup) => {
    const path = entry(); setup(path)
    const report = await run()
    expect(existsSync(path)).toBe(true)
    expect(domain(report).keptReasons[reason]).toBe(1)
    expect(report.homes[0].bytesAfter).toBe(lstatSync(path).blocks * 512)
    expect(domain(report).deleted).toEqual([])
    expect(existsSync(retention('codex-sessions-run.json'))).toBe(false)
  })

  it.each(['recent', 'chat', 'unreadable-header'])('rechecks %s when a file changes before the initial manifest', async reason => {
    const path = entry()
    let initial = true
    const report = await run({}, { scanManifest: (root, members) => {
      if (initial) {
        initial = false
        writeFileSync(path, reason === 'unreadable-header' ? 'bad header\n' : JSON.stringify({ type: 'session_meta', payload: { id: id(1), session_id: id(99) } }) + '\n')
        if (reason === 'recent') utimesSync(path, NOW / 1000, NOW / 1000)
        else utimesSync(path, (NOW - 31 * DAY) / 1000, (NOW - 31 * DAY) / 1000)
        if (reason === 'chat') threads.push({ id: id(99), kind: 'chat' })
      }
      return scanManifest(root, members)
    } })
    expect(existsSync(path)).toBe(true)
    expect(domain(report).deleted).toEqual([])
    expect(domain(report).keptReasons).toEqual({ [reason]: 1 })
  })

  it.each(['regular', 'sparse'])('archives %s files in both homes, then deletes only session members and empty date directories', async kind => {
    const first = entry(1, { age: 30 * DAY }), second = entry(2, { home: homes[1].home }), kept = entry(3, { day: '2033/01/03', age: DAY })
    if (kind === 'sparse') for (const path of [first, second, kept]) {
      const age = lstatSync(path).mtime
      truncateSync(path, 1024 * 1024)
      utimesSync(path, age, age)
      expect(lstatSync(path).blocks * 512).toBeLessThan(lstatSync(path).size)
    }
    const allocated = path => lstatSync(path).blocks * 512
    const before = [allocated(first) + allocated(kept), allocated(second)]
    const freed = allocated(first) + allocated(second)
    const logicalBytes = lstatSync(first).size + lstatSync(second).size
    const dry = await run({ dryRun: true })
    expect(dry.homes).toEqual(homes.map((home, i) => ({ ...home, filesBefore: i === 0 ? 2 : 1, bytesBefore: before[i], bytesAfter: before[i] })))
    expect(domain(dry).plannedBytes).toBe(logicalBytes)
    expect(dry.freedBytes).toBe(0)
    for (const { home } of homes) for (const file of ['auth.json', 'config.toml', 'state_5.sqlite']) writeFileSync(join(home, file), 'untouched')
    const report = await run({ prefix: 'wrong/atelier-agent-outputs' })
    expect(uploaded().sort()).toEqual([first, second].map(path => relative(root, path)).sort())
    const manifest = deps.uploadArchive.mock.calls[0][0].manifest.toString('utf8').trim().split('\n').map(JSON.parse)
    expect(manifest.reduce((sum, file) => sum + file.size, 0)).toBe(logicalBytes)
    expect(domain(report).archive.prefix).toBe('host-a/atelier-codex-sessions/20330518T033320Z')
    expect(domain(report).deletedCount).toBe(2)
    expect([first, second].every(path => !existsSync(path))).toBe(true)
    expect(existsSync(kept)).toBe(true)
    expect(existsSync(join(homes[1].home, 'sessions/2033'))).toBe(false)
    for (const { home } of homes) {
      expect(existsSync(join(home, 'sessions'))).toBe(true)
      for (const file of ['auth.json', 'config.toml', 'state_5.sqlite']) expect(readFileSync(join(home, file), 'utf8')).toBe('untouched')
    }
    expect(report.homes).toEqual(homes.map((home, i) => ({ ...home, filesBefore: i === 0 ? 2 : 1, bytesBefore: before[i], bytesAfter: i === 0 ? allocated(kept) : 0 })))
    expect(report.freedBytes).toBe(freed)
    expect(report.homes.reduce((sum, home) => sum + home.bytesBefore - home.bytesAfter, 0)).toBe(freed)
    expect(report.homes[0].bytesAfter).toBe(lstatSync(kept).blocks * 512)
    expect(report.removedDirectories).toContain('.codex-atelier-2/sessions/2033')
    expect(JSON.parse(readFileSync(retention('history.jsonl'), 'utf8').trim())).toMatchObject({ domain: 'codex-sessions', deletedCount: 2, archive: { prefix: domain(report).archive.prefix } })
  })

  it('keeps a newly referenced member while deleting others in the same chunk', async () => {
    const first = entry(1), second = entry(2)
    deps.refreshRefs.mockResolvedValue(refs({ threads: [{ id: id(1), kind: 'chat' }] }))
    const report = await run()
    expect(existsSync(first)).toBe(true); expect(existsSync(second)).toBe(false)
    expect(domain(report).keptReasons).toEqual({ chat: 1 })
    expect(deps.scan).toHaveBeenCalledTimes(2); expect(deps.refreshRefs).toHaveBeenCalledTimes(1)
  })

  it('waits for completion acceptance before any deletion', async () => {
    const path = entry()
    let accept
    deps.uploadArchive.mockImplementation(({ prefix }) => new Promise(resolve => { accept = () => resolve({ objectName: `${prefix}/archive.tar.zst`, bytes: 5 }) }))
    const pending = run()
    await vi.waitFor(() => expect(accept).toBeTypeOf('function'))
    expect(existsSync(path)).toBe(true)
    expect(JSON.parse(readFileSync(retention('codex-sessions-run.json'))).state).toBe('uploading')
    accept(); await pending
    expect(existsSync(path)).toBe(false)
  })

  it('rechecks in chunks of at most 500 members grouped by date', async () => {
    for (let i = 0; i < 501; i++) entry(i + 1)
    entry(999, { day: '2033/01/03' })
    const report = await run()
    expect(domain(report).deletedCount).toBe(502)
    expect(deps.scan).toHaveBeenCalledTimes(4); expect(deps.refreshRefs).toHaveBeenCalledTimes(3)
  })

  it('refuses tar production when an ancestor changes during manifest upload', async () => {
    const path = entry(), outside = join(root, 'outside-day')
    deps.uploadArchive.mockImplementation(async ({ beforeProduce }) => {
      renameSync(dirname(path), outside); symlinkSync(outside, dirname(path))
      beforeProduce()
      throw new Error('must not reach archive production')
    })
    const report = await run()
    expect(existsSync(path)).toBe(true)
    expect(domain(report).reason).toBe('upload-failed')
    expect(domain(report).archive).toBeNull()
  })

  it('does not follow a day directory swapped during upload', async () => {
    const path = entry(), outside = join(root, 'outside-day')
    deps.uploadArchive.mockImplementation(async ({ prefix }) => {
      renameSync(dirname(path), outside); symlinkSync(outside, dirname(path))
      return { objectName: `${prefix}/archive.tar.zst`, bytes: 5 }
    })
    const report = await run()
    expect(existsSync(path)).toBe(true)
    expect(domain(report).keptReasons).toEqual({ 'changed-after-manifest': 1 })
    expect(lstatSync(dirname(path)).isSymbolicLink()).toBe(true)
  })

  it.each(['disabled', 'codex-sessions.disabled'])('honors %s before refs and locking', async name => {
    const path = entry(); mkdirSync(retention(''), { recursive: true }); writeFileSync(retention(name), '')
    expect((await run({ refs: null })).disabled).toBe(true)
    expect(existsSync(path)).toBe(true); expect(deps.lock).not.toHaveBeenCalled(); expect(deps.uploadArchive).not.toHaveBeenCalled()
  })
  it('plans a dry run without locks, upload, deletion or report writes', async () => {
    const path = entry(), report = await run({ dryRun: true })
    expect(domain(report).planned).toEqual([relative(root, path)])
    expect(existsSync(path)).toBe(true); expect(deps.lock).not.toHaveBeenCalled(); expect(deps.uploadArchive).not.toHaveBeenCalled()
    expect(existsSync(retention('codex-sessions-latest.json'))).toBe(false)
  })
  it.each([
    ['refs-stale', () => ({ generatedAt: NOW - 11 * 60_000 })],
    ['refs-invalid', () => ({ dataDir: root })],
    ['refs-invalid', () => ({ version: 2 })],
    ['refs-invalid', () => ({ homes: [{ lane: 'codex1', home: 'relative' }] })],
    ['refs-invalid', () => ({ threads: [{ id: 'not-uuid', kind: 'chat' }] })],
    ['refs-invalid', () => ({ threads: [{ id: id(1), kind: 'unknown' }] })]
  ])('rejects %s references', async (reason, extra) => {
    const path = entry(), report = await run({ refs: refs(extra()) })
    expect(domain(report).reason).toBe(reason); expect(existsSync(path)).toBe(true); expect(deps.lock).not.toHaveBeenCalled()
  })
  it.each(['symlink', 'nested', 'sessions-symlink', 'absent', 'sessions-absent'])('skips a %s home', async kind => {
    const original = homes[0].home, path = entry()
    if (kind === 'symlink') { const link = join(root, 'link'); symlinkSync(original, link); homes[0].home = link }
    if (kind === 'nested') { const nested = join(root, 'nested'); mkdirSync(nested); renameSync(original, join(nested, 'home')); homes[0].home = join(nested, 'home') }
    if (kind === 'sessions-symlink') { renameSync(join(original, 'sessions'), join(root, 'outside')); symlinkSync(join(root, 'outside'), join(original, 'sessions')) }
    if (kind === 'absent') homes[0].home = join(root, 'absent')
    if (kind === 'sessions-absent') { renameSync(join(original, 'sessions'), join(root, 'outside')) }
    const report = await run()
    expect(report.homes[0].skipped).toBe({ symlink: 'home-not-direct-child', nested: 'home-not-direct-child', 'sessions-symlink': 'sessions-not-directory', absent: 'absent', 'sessions-absent': 'sessions-absent' }[kind])
    expect(report.homes[0]).toMatchObject({ filesBefore: 0, bytesBefore: 0, bytesAfter: 0 })
    expect(domain(report).deleted).toEqual([]); expect(deps.uploadArchive).not.toHaveBeenCalled()
    if (kind === 'symlink' || kind === 'sessions-symlink' || kind === 'absent') expect(existsSync(path)).toBe(true)
  })

  it('leaves personal homes outside the supplied home set untouched', async () => {
    const path = entry(1, { home: join(root, '.codex') })
    await run()
    expect(existsSync(path)).toBe(true); expect(deps.uploadArchive).not.toHaveBeenCalled()
  })
  it('stops on an initial process scan failure and on an overlapping lock', async () => {
    const path = entry()
    expect(domain(await run({}, { scan: async () => { throw new Error('lsof') } })).reason).toBe('process-scan-failed')
    expect(domain(await run({}, { lock: () => null })).reason).toBe('already-running')
    expect(existsSync(path)).toBe(true); expect(deps.uploadArchive).not.toHaveBeenCalled()
  })
  it('recovers an interrupted upload and an accepted deletion journal in its own domain', async () => {
    const path = entry(), member = relative(root, path)
    mkdirSync(retention(''), { recursive: true })
    writeFileSync(retention('codex-sessions-run.json'), JSON.stringify({ state: 'uploading', fileId: 'old-upload' }))
    const report = await run()
    expect(deps.client.cancelLargeFile).toHaveBeenCalledWith('old-upload')
    expect(domain(report).deletedCount).toBe(1)
    writeFileSync(retention('codex-sessions-run.json'), JSON.stringify({ state: 'uploaded', prefix: 'old-prefix', objectName: 'old-prefix/archive.tar.zst', members: [{ name: member, bytes: 10 }] }))
    writeFileSync(retention('codex-sessions-run-deleted.jsonl'), JSON.stringify({ state: 'deleted', name: member, bytes: 10 }) + '\n')
    const recovered = await run()
    expect(domain(recovered).recovered.archived).toBe(1)
    const history = readFileSync(retention('history.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
    expect(history.find(row => row.recovered)).toMatchObject({ domain: 'codex-sessions', archive: { prefix: 'old-prefix' }, deletedCount: 1 })
  })
})
