// @vitest-environment node
import { afterEach,beforeEach,expect,it,onTestFinished,vi } from 'vitest'
import { chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync } from 'node:fs'
import { createHash,randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { registerFixtureCommand } from '@atelier-test/isolation-fixtures'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createB2Client,encodeManifest,loadB2Config,locateZstd,scanManifest,uploadArchive } from '../bin/b2-archive.mjs'

const ZSTD = ['/opt/homebrew/bin/zstd', '/usr/local/bin/zstd', '/usr/bin/zstd'].find(path => existsSync(path))
const KEY = 'fixture-application-key-never-printed'
let root, config
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'b2 archive-')))
  config = join(root, 'b2'); mkdirSync(config, { mode: 0o700 })
  writeFileSync(join(config, 'credentials.json'), JSON.stringify({ keyID: 'fixture-key-id', applicationKey: KEY }), { mode: 0o600 })
  writeFileSync(join(config, 'archive.json'), JSON.stringify({ bucketId: 'bucket-id', bucketName: 'bucket-name' }), { mode: 0o600 })
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const sha1 = bytes => createHash('sha1').update(bytes).digest('hex')
/** A scripted B2 endpoint: each operation answers from `replies` in order, then succeeds. */
function fakeFetch(replies = {}) {
  const calls = []
  const fetch = vi.fn(async (url, init) => {
    const operation = url.endsWith('b2_authorize_account') ? 'authorize' : url.startsWith('https://upload.fixture') ? 'upload' : url.split('/').at(-1)
    calls.push({ operation, url, init })
    const scripted = replies[operation]?.shift()
    if (scripted) return new Response(JSON.stringify({ code: scripted.code ?? 'fixture' }), { status: scripted.status })
    if (operation === 'authorize') return Response.json({ apiUrl: 'https://api.fixture', authorizationToken: 'account-token' })
    if (operation === 'b2_get_upload_url' || operation === 'b2_get_upload_part_url') return Response.json({ uploadUrl: 'https://upload.fixture/u', authorizationToken: 'upload-token' })
    if (operation === 'upload') return Response.json({ fileId: 'file-1', contentSha1: init.headers['X-Bz-Content-Sha1'], contentLength: init.body.length })
    return Response.json({})
  })
  return { fetch, calls }
}

it('uploads with an upload URL token and checks the accepted checksum and length', async () => {
  const { fetch, calls } = fakeFetch()
  const client = createB2Client({ configDir: config, fetch, sleep: async () => {} })
  const bytes = Buffer.from('payload')
  await expect(client.uploadFile('bucket-id', 'prefix/a b.txt', bytes, { info: { source_host: 'daemon host' } })).resolves.toMatchObject({ fileId: 'file-1' })
  const upload = calls.find(call => call.operation === 'upload')
  expect(upload.init.headers).toMatchObject({ Authorization: 'upload-token', 'X-Bz-File-Name': 'prefix/a%20b.txt', 'X-Bz-Content-Sha1': sha1(bytes), 'X-Bz-Info-source_host': 'daemon%20host' })
  expect(calls.filter(call => call.operation === 'authorize')).toHaveLength(1)
  expect(loadB2Config(config)).toEqual({ bucketId: 'bucket-id', bucketName: 'bucket-name' })
})

it.each([
  ['retries a transient upload failure', { upload: [{ status: 503 }] }, 'resolves', 2]
])('%s and never exposes credentials', async (_name, replies, outcome, uploads) => {
  const { fetch, calls } = fakeFetch(replies)
  const client = createB2Client({ configDir: config, fetch, sleep: async () => {} })
  const result = client.uploadFile('bucket-id', 'x', Buffer.from('x'))
  if (outcome === 'resolves') await expect(result).resolves.toBeTruthy()
  else {
    const error = await result.catch(error => error)
    expect(error.message).toMatch(/^B2 upload HTTP \d+: /)
    expect(error.message).not.toMatch(new RegExp(`${KEY}|token|fixture-key-id|https?:`))
  }
  expect(calls.filter(call => call.operation === 'upload')).toHaveLength(uploads)
  for (const { init } of calls.filter(call => call.operation === 'authorize')) {
    expect(init.method).toBe('GET'); expect(init.body).toBeUndefined()
  }
  if (replies.b2_get_upload_url) expect(calls.filter(call => call.operation === 'authorize')).toHaveLength(2)
})

it('rejects an accepted upload whose checksum does not match', async () => {
  const fetch = vi.fn(async url => url.endsWith('b2_authorize_account') ? Response.json({ apiUrl: 'https://api.fixture', authorizationToken: 't' })
    : url.endsWith('b2_get_upload_url') ? Response.json({ uploadUrl: 'https://upload.fixture/u', authorizationToken: 'u' })
      : Response.json({ fileId: 'f', contentSha1: 'other', contentLength: 1 }))
  await expect(createB2Client({ configDir: config, fetch, sleep: async () => {} }).uploadFile('b', 'x', Buffer.from('x'))).rejects.toThrow('checksum_mismatch')
})

it('reads this host\'s archive location only under its own keys', () => {
  const write = value => writeFileSync(join(config, 'archive.json'), JSON.stringify({ bucketId: 'bucket-id', bucketName: 'bucket-name', ...value }), { mode: 0o600 })
  // Keys other backup jobs may keep in the same file are not read.
  write({ prefix: 'other-job', host: 'other-host' })
  expect(loadB2Config(config)).toEqual({ bucketId: 'bucket-id', bucketName: 'bucket-name' })
  write({ atelierPrefix: 'studio/atelier-agent-outputs', atelierHost: 'studio' })
  expect(loadB2Config(config)).toEqual({ bucketId: 'bucket-id', bucketName: 'bucket-name', prefix: 'studio/atelier-agent-outputs', host: 'studio' })
  for (const value of ['', '/x', 'x/', 'x/../y', 'a b', 7, null]) for (const key of ['atelierPrefix', 'atelierHost']) {
    write({ [key]: value })
    expect(() => loadB2Config(config)).toThrow('location invalid')
  }
})

it.each([
  'credentials.json'
])('refuses a group- or world-readable %s', async file => {
  chmodSync(join(config, file), 0o644)
  const { fetch } = fakeFetch()
  if (file === 'archive.json') expect(() => loadB2Config(config)).toThrow('private regular file')
  else await expect(createB2Client({ configDir: config, fetch }).uploadFile('b', 'x', Buffer.from('x'))).rejects.toThrow('private regular file')
  expect(fetch).not.toHaveBeenCalled()
})

/** Records every object a real upload would write, without any network. */
function fakeClient({ failPart } = {}) {
  const objects = new Map(), parts = []
  return {
    objects, parts,
    uploadFile: vi.fn(async (_bucket, name, bytes) => { objects.set(name, Buffer.from(bytes)); return { fileId: `small:${name}` } }),
    startLargeFile: vi.fn(async () => ({ fileId: 'large-1' })),
    uploadPart: vi.fn(async (_id, number, bytes) => {
      if (number === failPart) throw new Error('fixture part failure')
      parts[number - 1] = Buffer.from(bytes); return sha1(bytes)
    }),
    finishLargeFile: vi.fn(async () => ({ contentLength: parts.reduce((sum, part) => sum + part.length, 0) })),
    cancelLargeFile: vi.fn(async () => ({}))
  }
}
function fixtureTree(size = 64) {
  const outputs = join(root, 'outputs')
  mkdirSync(join(outputs, 'report/nested'), { recursive: true })
  writeFileSync(join(outputs, 'report/nested/data.bin'), randomBytes(size))
  writeFileSync(join(outputs, 'shot.png'), 'png')
  symlinkSync('nested/data.bin', join(outputs, 'report/link'))
  return outputs
}
/** Allow exactly the tar and zstd invocations the producer runs for `outputs`. */
function allowProducer(outputs) {
  const revoke = [['-n', '10', '/usr/bin/tar', '--no-xattrs', '--no-acls', '-cf', '-', '-C', outputs, '--null', '-T', '-'], ['-n', '10', ZSTD, '-3', '-T2', '-q', '-c']]
    .map(args => registerFixtureCommand('/usr/bin/nice', args))
  onTestFinished(() => revoke.forEach(done => done()))
}
function extract(archive, into) {
  mkdirSync(into)
  const tar = join(root, 'restore.tar'), args = [['-dc'], ['-xf', tar, '-C', into]]
  const revoke = [registerFixtureCommand(ZSTD, args[0]), registerFixtureCommand('/usr/bin/tar', args[1])]
  try { writeFileSync(tar, execFileSync(ZSTD, args[0], { input: archive })); execFileSync('/usr/bin/tar', args[1]) }
  finally { revoke.forEach(done => done()) }
}

it.skipIf(!ZSTD).each([
  ['small', 1 << 20, 64]
])('archives a %s stream that restores byte for byte', async (_name, partBytes, size) => {
  const outputs = fixtureTree(size), members = ['report', 'shot.png'], client = fakeClient(), onLargeFile = vi.fn()
  allowProducer(outputs)
  const manifest = encodeManifest(scanManifest(outputs, members))
  const completion = await uploadArchive({ root: outputs, members, manifest, prefix: 'p/20261124T000000Z', bucketId: 'b', client, zstd: ZSTD, partBytes, onLargeFile, now: () => 0 })
  const archive = completion.fileId === 'large-1' ? Buffer.concat(client.parts) : client.objects.get('p/20261124T000000Z/archive.tar.zst')
  expect(completion).toMatchObject({ objectName: 'p/20261124T000000Z/archive.tar.zst', bytes: archive.length, members: 2, uploadAccepted: true, readbackVerified: false,
    sha256: createHash('sha256').update(archive).digest('hex'), manifestSha256: createHash('sha256').update(manifest).digest('hex') })
  expect([...client.objects.keys()].sort()).toEqual(['p/20261124T000000Z/SHA256SUMS', 'p/20261124T000000Z/completion.json', 'p/20261124T000000Z/manifest.jsonl',
    ...(completion.fileId === 'large-1' ? [] : ['p/20261124T000000Z/archive.tar.zst'])].sort())
  expect(String(client.objects.get('p/20261124T000000Z/SHA256SUMS'))).toBe(`${completion.sha256}  archive.tar.zst\n`)
  if (completion.fileId === 'large-1') { expect(client.parts.length).toBeGreaterThanOrEqual(2); expect(onLargeFile).toHaveBeenCalledWith('large-1') }
  else expect(onLargeFile).not.toHaveBeenCalled()
  const restored = join(root, 'restored')
  extract(archive, restored)
  expect(scanManifest(restored, members).map(({ mtimeNs, ...entry }) => entry)).toEqual(scanManifest(outputs, members).map(({ mtimeNs, ...entry }) => entry))
  expect(readFileSync(join(restored, 'report/nested/data.bin'))).toEqual(readFileSync(join(outputs, 'report/nested/data.bin')))
})

it.skipIf(!ZSTD).each([
  ['an unreadable member', {}, ['report', 'missing']]
])('cancels the unfinished archive after %s', async (_name, options, members) => {
  const outputs = fixtureTree(64 * 1024), client = fakeClient(options)
  allowProducer(outputs)
  await expect(uploadArchive({ root: outputs, members, manifest: Buffer.from('m'), prefix: 'p', bucketId: 'b', client, zstd: ZSTD, partBytes: 4096 })).rejects.toThrow()
  expect(client.finishLargeFile).not.toHaveBeenCalled()
  expect(client.objects.has('p/completion.json')).toBe(false)
  if (client.startLargeFile.mock.calls.length) expect(client.cancelLargeFile).toHaveBeenCalledWith('large-1')
})


it('refuses production after manifest acceptance when the source recheck fails', async () => {
  const outputs = fixtureTree(), members = ['report', 'shot.png'], client = fakeClient(), spawn = vi.fn()
  const manifest = encodeManifest(scanManifest(outputs, members))
  const beforeProduce = vi.fn(() => {
    expect(client.objects.get('p/manifest.jsonl')).toEqual(manifest)
    throw new Error('Source changed during manifest upload')
  })
  await expect(uploadArchive({ root: outputs, members, manifest, prefix: 'p', bucketId: 'b', client, spawn, beforeProduce }))
    .rejects.toThrow('Source changed during manifest upload')
  expect(beforeProduce).toHaveBeenCalledOnce()
  expect(spawn).not.toHaveBeenCalled()
  expect([...client.objects.keys()]).toEqual(['p/manifest.jsonl'])
  expect(client.startLargeFile).not.toHaveBeenCalled()
  expect(client.finishLargeFile).not.toHaveBeenCalled()
  expect(readFileSync(join(outputs, 'shot.png'), 'utf8')).toBe('png')
})

/** A child process stand-in whose stdout carries `bytes` and which exits 0. */
function fakeChild(bytes = '') {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() })
  child.stdin.resume()
  setImmediate(() => { child.stdout.end(bytes); child.stderr.end(); setImmediate(() => child.emit('close', 0)) })
  return child
}

it.each([
  ['win32', calls => {
    expect(calls[0][0]).toMatch(/System32[\\/]tar\.exe$/)
    expect(calls[0][1]).toEqual(['--no-xattrs', '--no-acls', '-cf', '-', '-C', 'ROOT', '--null', '-T', '-'])
    expect(calls[1].slice(0, 2)).toEqual(['C:\\Tools\\zstd.exe', ['-3', '-T2', '-q', '-c']])
  }],
  ['darwin', calls => {
    expect(calls[0].slice(0, 2)).toEqual(['/usr/bin/nice', ['-n', '10', '/usr/bin/tar', '--no-xattrs', '--no-acls', '-cf', '-', '-C', 'ROOT', '--null', '-T', '-']])
    expect(calls[1].slice(0, 2)).toEqual(['/usr/bin/nice', ['-n', '10', 'C:\\Tools\\zstd.exe', '-3', '-T2', '-q', '-c']])
  }]
])('runs the archive producer for %s', async (platform, check) => {
  const outputs = fixtureTree(), members = ['report', 'shot.png'], client = fakeClient()
  const spawn = vi.fn((_command, args) => fakeChild(args.includes('-q') ? 'compressed' : 'tar-bytes'))
  await uploadArchive({ root: outputs, members, manifest: Buffer.from('m'), prefix: 'p', bucketId: 'b', client, spawn, platform, zstd: 'C:\\Tools\\zstd.exe' })
  const calls = spawn.mock.calls.map(([command, args, options]) => [command, args.map(arg => arg === outputs ? 'ROOT' : arg), options])
  expect(calls).toHaveLength(2)
  check(calls)
  for (const [, , options] of calls) expect(options).toMatchObject({ windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  expect(client.objects.get('p/archive.tar.zst')).toEqual(Buffer.from('compressed'))
})

it('refuses to produce an archive when no zstd was found', async () => {
  const outputs = fixtureTree(), client = fakeClient(), spawn = vi.fn()
  await expect(uploadArchive({ root: outputs, members: ['shot.png'], manifest: Buffer.from('m'), prefix: 'p', bucketId: 'b', client, spawn, zstd: null }))
    .rejects.toThrow('zstd not found')
  expect(spawn).not.toHaveBeenCalled()
  expect([...client.objects.keys()]).toEqual(['p/manifest.jsonl'])
})

it.each([
  ['darwin', 'zstd', ':'],
  ['linux', 'zstd', ':'],
  ['win32', 'zstd.exe', ';']
])('finds zstd on PATH on %s', (platform, name, delimiter) => {
  const empty = join(root, 'empty'), tools = join(root, 'tools'), decoy = join(root, 'decoy')
  for (const dir of [empty, tools, decoy]) mkdirSync(dir)
  writeFileSync(join(tools, name), '#!/bin/sh\n', { mode: 0o755 })
  mkdirSync(join(decoy, name))
  const PATH = ['relative-dir', empty, decoy, tools].join(delimiter)
  expect(locateZstd({ preferred: join(root, 'missing'), env: { PATH }, platform })).toBe(join(tools, name))
  expect(locateZstd({ preferred: join(root, 'missing'), env: { Path: PATH }, platform })).toBe(join(tools, name))
  expect(locateZstd({ preferred: join(root, 'missing'), env: { PATH: [empty, decoy].join(delimiter) }, platform })).toBeNull()
  expect(locateZstd({ preferred: join(root, 'missing'), env: {}, platform })).toBeNull()
})

it('prefers the configured zstd over PATH', () => {
  const preferred = join(root, 'preferred-zstd'), tools = join(root, 'tools')
  mkdirSync(tools)
  for (const path of [preferred, join(tools, 'zstd')]) writeFileSync(path, '#!/bin/sh\n', { mode: 0o755 })
  expect(locateZstd({ preferred, env: { PATH: tools }, platform: 'darwin' })).toBe(preferred)
})
