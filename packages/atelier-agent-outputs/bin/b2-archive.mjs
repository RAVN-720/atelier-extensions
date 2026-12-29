import { spawn as nodeSpawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, constants, lstatSync, readFileSync, readdirSync, readlinkSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, sep } from 'node:path'

// Upload-only B2 archiving (~/.config/b2/README.md): objects are written and
// their acceptance metadata checked; object bodies are never downloaded.
export const B2_ARCHIVE = Object.freeze({ partBytes: 64 * 1024 ** 2, attempts: 6, maxBackoffMs: 30_000, requestTimeoutMs: 180_000, stderrBytes: 8192 })
export const B2_CONFIG_DIR = join(homedir(), '.config/b2')
const AUTHORIZE_URL = 'https://api.backblazeb2.com/b2api/v2/b2_authorize_account'
const RETRYABLE = new Set([408, 429, 500, 502, 503, 504])
const sha1 = bytes => createHash('sha1').update(bytes).digest('hex')
const pause = ms => new Promise(done => setTimeout(done, ms))

/** `path` with this platform's separators written as `/`, so a `..` part is caught however it is spelled. */
export const slashed = (path, separator = sep) => separator === '/' ? path : path.split(separator).join('/')
export const HOMEBREW_ZSTD = '/opt/homebrew/bin/zstd'
/**
 * Homebrew's zstd, else the first zstd (zstd.exe on Windows) in an absolute
 * PATH directory. Null when there is none: the caller reports zstd-missing.
 */
export function locateZstd({ preferred = HOMEBREW_ZSTD, env = process.env, platform = process.platform } = {}) {
  const windows = platform === 'win32', name = windows ? 'zstd.exe' : 'zstd'
  const dirs = String(env.PATH ?? env.Path ?? '').split(windows ? ';' : ':').filter(dir => dir && isAbsolute(dir))
  for (const path of [preferred, ...dirs.map(dir => join(dir, name))]) {
    try { accessSync(path, constants.X_OK); if (statSync(path).isFile()) return path } catch {}
  }
  return null
}

function privateJson(path) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077)) throw new Error(`B2 configuration must be a private regular file: ${path}`)
  return JSON.parse(readFileSync(path, 'utf8'))
}
/** Bucket settings only; the key is read by the client and never returned. */
export function loadB2Config(dir = B2_CONFIG_DIR) {
  const { bucketId, bucketName, atelierPrefix, atelierHost } = privateJson(join(dir, 'archive.json'))
  if (typeof bucketId !== 'string' || !bucketId || typeof bucketName !== 'string' || !bucketName) throw new Error('B2 bucket configuration incomplete')
  // Optional: where this host's archives go and the name recorded with them. An unusable value stops the run.
  for (const [value, pattern] of [[atelierPrefix, /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/], [atelierHost, /^[A-Za-z0-9][A-Za-z0-9._-]*$/]]) {
    if (value !== undefined && (typeof value !== 'string' || value.length > 200 || !pattern.test(value))) throw new Error('B2 archive location invalid')
  }
  return { bucketId, bucketName, ...(atelierPrefix ? { prefix: atelierPrefix } : {}), ...(atelierHost ? { host: atelierHost } : {}) }
}

class B2Error extends Error {
  constructor(operation, status, code) { super(`B2 ${operation} ${status ? `HTTP ${status}` : 'network'}: ${code}`); this.status = status; this.code = code }
}
/**
 * Native B2 API client. Errors carry the operation, HTTP status and B2 error
 * code only, never a URL, token or key.
 */
export function createB2Client({ configDir = B2_CONFIG_DIR, fetch = globalThis.fetch, sleep = pause } = {}) {
  let auth = null
  async function request(operation, url, { method = 'POST', body, headers }) {
    let response
    try { response = await fetch(url, { method, body, headers, signal: AbortSignal.timeout(B2_ARCHIVE.requestTimeoutMs) }) }
    catch { throw new B2Error(operation, 0, 'request_failed') }
    const text = await response.text().catch(() => '')
    let value = null
    try { value = JSON.parse(text) } catch { /* Error bodies are not always JSON. */ }
    if (!response.ok) throw new B2Error(operation, response.status, typeof value?.code === 'string' ? value.code.slice(0, 80) : 'http_error')
    if (!value || typeof value !== 'object') throw new B2Error(operation, response.status, 'invalid_response')
    return value
  }
  const retryable = error => error.status === 0 || RETRYABLE.has(error.status) || error.code === 'expired_auth_token' || error.code === 'bad_auth_token'
  async function retry(operation, attempt) {
    for (let n = 0; ; n++) {
      try { return await attempt() } catch (error) {
        if (!(error instanceof B2Error) || !retryable(error) || n === B2_ARCHIVE.attempts - 1) throw error
        // An expired account token needs a fresh authorization; upload URL
        // tokens are refreshed by fetching a new upload URL on the next attempt.
        if (error.code === 'expired_auth_token' && operation !== 'upload') auth = null
        await sleep(Math.min(2 ** n * 1000, B2_ARCHIVE.maxBackoffMs))
      }
    }
  }
  async function authorize() {
    if (auth) return auth
    const { keyID, applicationKey } = privateJson(join(configDir, 'credentials.json'))
    if (typeof keyID !== 'string' || typeof applicationKey !== 'string') throw new Error('B2 credentials incomplete')
    const basic = Buffer.from(`${keyID}:${applicationKey}`).toString('base64')
    const value = await request('b2_authorize_account', AUTHORIZE_URL, { method: 'GET', headers: { Authorization: `Basic ${basic}` } })
    if (typeof value.apiUrl !== 'string' || typeof value.authorizationToken !== 'string') throw new B2Error('b2_authorize_account', 200, 'invalid_response')
    auth = { apiUrl: value.apiUrl, token: value.authorizationToken }
    return auth
  }
  const call = (name, body) => retry(name, async () => {
    const { apiUrl, token } = await authorize()
    return request(name, `${apiUrl}/b2api/v2/${name}`, { body: JSON.stringify(body), headers: { Authorization: token, 'Content-Type': 'application/json' } })
  })
  function accepted(value, bytes, digest) {
    if (value.contentSha1 !== digest || value.contentLength !== bytes.length) throw new B2Error('upload', 200, 'checksum_mismatch')
    return value
  }
  return {
    call,
    /** One-request upload for anything smaller than two large-file parts. */
    uploadFile: (bucketId, fileName, bytes, { contentType = 'application/octet-stream', info = {} } = {}) => retry('upload', async () => {
      const target = await call('b2_get_upload_url', { bucketId }), digest = sha1(bytes)
      const headers = { Authorization: target.authorizationToken, 'X-Bz-File-Name': encodeURIComponent(fileName).replaceAll('%2F', '/'),
        'Content-Type': contentType, 'Content-Length': String(bytes.length), 'X-Bz-Content-Sha1': digest }
      for (const [key, value] of Object.entries(info)) headers[`X-Bz-Info-${key}`] = encodeURIComponent(value)
      return accepted(await request('upload', target.uploadUrl, { body: bytes, headers }), bytes, digest)
    }),
    startLargeFile: (bucketId, fileName, { contentType = 'application/octet-stream', info = {} } = {}) => call('b2_start_large_file', { bucketId, fileName, contentType, fileInfo: info }),
    uploadPart: (fileId, number, bytes) => retry('upload', async () => {
      const target = await call('b2_get_upload_part_url', { fileId }), digest = sha1(bytes)
      const value = await request('upload', target.uploadUrl, { body: bytes, headers: { Authorization: target.authorizationToken,
        'X-Bz-Part-Number': String(number), 'Content-Length': String(bytes.length), 'X-Bz-Content-Sha1': digest } })
      accepted(value, bytes, digest)
      return digest
    }),
    finishLargeFile: (fileId, partSha1Array) => call('b2_finish_large_file', { fileId, partSha1Array }),
    cancelLargeFile: fileId => call('b2_cancel_large_file', { fileId })
  }
}

/**
 * Lstat-only inventory of `members` (root-relative top-level names), sorted by
 * path. The same scan before upload and before deletion proves the source is
 * unchanged. Symlinks are recorded, never followed.
 */
export function scanManifest(root, members) {
  const entries = []
  const visit = path => {
    const stat = lstatSync(join(root, path), { bigint: true })
    const type = stat.isSymbolicLink() ? 'symlink' : stat.isDirectory() ? 'dir' : stat.isFile() ? 'file' : 'other'
    const entry = { path, type, size: type === 'file' ? Number(stat.size) : 0, mtimeNs: String(stat.mtimeNs) }
    if (type === 'symlink') entry.target = readlinkSync(join(root, path))
    entries.push(entry)
    if (type === 'dir') for (const child of readdirSync(join(root, path)).sort()) visit(`${path}/${child}`)
  }
  for (const member of members) visit(member)
  return entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
}
export const encodeManifest = entries => Buffer.from(entries.map(entry => JSON.stringify(entry) + '\n').join(''))
/** Throws when tar could not read a member, before any upload starts. */
export function assertReadable(root, entries) {
  for (const entry of entries) if (entry.type === 'file' || entry.type === 'dir') accessSync(join(root, entry.path), entry.type === 'dir' ? constants.R_OK | constants.X_OK : constants.R_OK)
}

function producer(root, members, spawn, zstd, platform) {
  const env = { ...process.env, COPYFILE_DISABLE: '1' }, errors = [], options = { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
  const tarArgs = ['--no-xattrs', '--no-acls', '-cf', '-', '-C', root, '--null', '-T', '-'], zstdArgs = ['-3', '-T2', '-q', '-c']
  // Windows has no nice or /usr/bin/tar. Its own bsdtar takes the same
  // arguments; a PATH lookup could find a Git tar that reads C: as a host.
  const windows = platform === 'win32'
  const tar = windows ? spawn(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), tarArgs, options) : spawn('/usr/bin/nice', ['-n', '10', '/usr/bin/tar', ...tarArgs], options)
  const compress = windows ? spawn(zstd, zstdArgs, options) : spawn('/usr/bin/nice', ['-n', '10', zstd, ...zstdArgs], options)
  const exited = child => new Promise(done => { child.once('error', () => done(-1)); child.once('close', code => done(code)) })
  const codes = Promise.all([exited(tar), exited(compress)])
  for (const child of [tar, compress]) child.stderr.on('data', chunk => { if (errors.join('').length < B2_ARCHIVE.stderrBytes) errors.push(String(chunk)) })
  tar.stdout.pipe(compress.stdin)
  tar.stdin.on('error', () => {}); compress.stdin.on('error', () => {})
  tar.stdin.end(Buffer.concat(members.map(name => Buffer.from(`${name}\0`))))
  return { stream: compress.stdout, codes, stderr: () => errors.join('').slice(0, B2_ARCHIVE.stderrBytes).trim(), kill: () => { tar.kill(); compress.kill() } }
}

/**
 * Archive `members` of `root` as `<prefix>/archive.tar.zst` with
 * `manifest.jsonl`, `SHA256SUMS` and `completion.json` beside it. Resolves only
 * after B2 accepted every object; any failure rejects and cancels an
 * unfinished large file. `onLargeFile` receives the file id as soon as one
 * exists so an interrupted run can cancel it later.
 */
export async function uploadArchive({ root, members, manifest, prefix, bucketId, client, spawn = nodeSpawn, platform = process.platform, zstd = locateZstd({ platform }), partBytes = B2_ARCHIVE.partBytes, host = 'host', onLargeFile = () => {}, beforeProduce = () => {}, now = Date.now }) {
  if (!members.length) throw new Error('Nothing to archive')
  const manifestSha256 = createHash('sha256').update(manifest).digest('hex')
  const objectName = `${prefix}/archive.tar.zst`, info = { source_host: host, manifest_sha256: manifestSha256 }
  await client.uploadFile(bucketId, `${prefix}/manifest.jsonl`, manifest, { contentType: 'application/x-ndjson' })
  // A source may revalidate paths after the network wait, before tar resolves
  // them. Keep this hook synchronous: no await separates it from production.
  beforeProduce()
  if (!zstd) throw new Error('zstd not found')
  const output = producer(root, members, spawn, zstd, platform), digest = createHash('sha256'), hashes = []
  let large = null, pending = [], pendingBytes = 0, first = null, total = 0
  const flush = async bytes => {
    if (!large) {
      large = await client.startLargeFile(bucketId, objectName, { contentType: 'application/zstd', info })
      onLargeFile(large.fileId)
      hashes.push(await client.uploadPart(large.fileId, 1, first))
    }
    hashes.push(await client.uploadPart(large.fileId, hashes.length + 1, bytes))
  }
  try {
    for await (const chunk of output.stream) {
      digest.update(chunk); total += chunk.length; pending.push(chunk); pendingBytes += chunk.length
      if (pendingBytes < partBytes) continue
      const part = Buffer.concat(pending); pending = []; pendingBytes = 0
      // B2 large files need at least two parts, so the first part waits until
      // a second one exists; a shorter stream becomes one plain upload.
      if (first === null) first = part
      else await flush(part)
    }
    const [tarCode, zstdCode] = await output.codes
    if (tarCode !== 0 || zstdCode !== 0) throw new Error(`Archive producer failed (tar ${tarCode}, zstd ${zstdCode})${output.stderr() ? `: ${output.stderr()}` : ''}`)
    const rest = Buffer.concat(pending)
    let fileId
    if (first === null || (!large && !rest.length)) fileId = (await client.uploadFile(bucketId, objectName, first ?? rest, { contentType: 'application/zstd', info })).fileId
    else {
      if (rest.length) await flush(rest)
      const finished = await client.finishLargeFile(large.fileId, hashes)
      if (finished.contentLength !== total) throw new Error('Uploaded archive length mismatch')
      fileId = large.fileId
    }
    const sha256 = digest.digest('hex')
    await client.uploadFile(bucketId, `${prefix}/SHA256SUMS`, Buffer.from(`${sha256}  archive.tar.zst\n`), { contentType: 'text/plain' })
    const completion = { completedAt: new Date(now()).toISOString(), objectName, fileId, sha256, bytes: total, manifestSha256, members: members.length,
      uploadAccepted: true, readbackVerified: false, verificationPolicy: 'upload-only: no download verification' }
    await client.uploadFile(bucketId, `${prefix}/completion.json`, Buffer.from(JSON.stringify(completion, null, 2) + '\n'), { contentType: 'application/json' })
    return completion
  } catch (error) {
    output.kill()
    if (large) await client.cancelLargeFile(large.fileId).catch(() => {})
    throw error
  }
}
