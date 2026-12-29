// Installed code only. All candidate bytes (including the recording) are untrusted data.
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dataDir } from './ci-policy.mjs'
import { fingerprint } from './public-dist.mjs'
import { packageSql, sqlList } from './sql-list.mjs'

const json = path => JSON.parse(readFileSync(path, 'utf8'))
const short = text => text.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 90)
function requireValid(value) {
  if (!value) throw new Error('Invalid SQL check data')
}

// Only a recording of the host-driven sync test uses this typed host slot.
// Literal SQL, including literal braces, is always sent verbatim.
function statement(id, kind, sql) {
  const parts = sql.split('{{host.OWNER_TASK_IDS_SQL}}')
  if (kind === 'recorded' && id === 'atelier-owner-metrics' && parts.length === 2) {
    return { before: parts[0], host: 'OWNER_TASK_IDS_SQL', after: parts[1] }
  }
  return sql
}

export async function production(input, { request = fetch, config = join(dataDir, 'daemon.json') } = {}) {
  // Never forward a credential on redirect or include response text/errors in diagnostics.
  try {
    const { url, token } = json(config)
    const endpoint = new URL(url.replace(/\/+$/, '') + '/call')
    requireValid(endpoint.protocol === 'https:' && !endpoint.username && !endpoint.password &&
      !endpoint.search && !endpoint.hash && typeof token === 'string' && token.trim())
    const response = await request(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'extensions.checkSql', input })
    })
    requireValid(response.ok)
    const body = await response.json()
    requireValid(body.ok === true && !JSON.stringify(body.result).includes(token))
    return body.result
  } catch {
    throw new Error('Production SQL check unavailable')
  }
}

function findings(row) {
  const strings = list => Array.isArray(list) && list.every(item => typeof item === 'string' && item.trim())
  requireValid(typeof row.approved === 'boolean' && typeof row.unknown === 'boolean' &&
    strings(row.missingTables) && strings(row.missingRights))
  return [
    ...(!row.approved ? ['unapproved'] : []),
    ...(row.unknown ? ['unknown operation or relation'] : []),
    ...row.missingTables.map(name => 'missing table ' + short(name)),
    ...row.missingRights.map(name => 'missing right ' + short(name))
  ]
}

export async function compareSql(candidate, previous, check = production, log = console.error) {
  const { id, version, sites } = candidate
  const oldGaps = new Set(previous?.sites.filter(site => site.kind === 'unverified').map(site => site.key))
  const known = new Set(previous?.sites.flatMap(site => site.statements))
  const queries = new Map()
  let blocked = false
  function problem(site, reason, sql, existing = false) {
    if (!existing) blocked = true
    const location = site ? short(site.file) + ':' + site.line : 'package.json:1'
    log(`${existing ? 'existing' : 'blocked'} ${id}@${version} ${location} ${reason} | ${short(sql) || '-'}`)
  }
  for (const site of sites) {
    if (site.kind === 'unverified') problem(site, 'unverified call site', '', oldGaps.has(site.key))
    for (const sql of site.statements) if (!queries.has(sql)) queries.set(sql, site)
  }

  // Include existing statements for diagnostics. An unavailable or malformed
  // check always blocks, even a version bump with zero SQL.
  const batches = [[]]
  let size = 0
  for (const [sql, site] of queries) {
    const bytes = Buffer.byteLength(sql)
    if (bytes > 65536) {
      problem(site, 'statement exceeds check limit', sql, known.has(sql))
      continue
    }
    if (batches.at(-1).length >= 256 || size + bytes > 900_000) {
      batches.push([])
      size = 0
    }
    batches.at(-1).push(sql)
    size += bytes
  }
  for (const batch of batches) {
    try {
      const result = await check({ id, statements: batch.map(sql => statement(id, queries.get(sql).kind, sql)) })
      requireValid(result.applicable === true && Array.isArray(result.results) && result.results.length === batch.length)
      const issues = result.results.map(findings)
      issues.forEach((reasons, index) => {
        const sql = batch[index]
        for (const reason of reasons) problem(queries.get(sql), reason, sql, known.has(sql))
      })
    } catch {
      problem(queries.get(batch[0]), 'production SQL check unavailable or invalid', batch[0] ?? '')
      break
    }
  }
  return !blocked
}

// Recompute the complete call-site inventory from the scanned bytes. A missing
// package/site, changed literal, or empty recording must never pass as coverage.
function validate(candidate, parsed) {
  requireValid(candidate.id === parsed.id && candidate.version === parsed.version &&
    Array.isArray(candidate.sites) && candidate.sites.length === parsed.sites.length)
  parsed.sites.forEach(({ file, line, key, kind, statements }, index) => {
    const site = candidate.sites[index]
    requireValid(site.file === file && site.line === line && site.key === key && Array.isArray(site.statements))
    if (kind === 'unverified' && site.kind === 'recorded') {
      requireValid(site.statements.length && site.statements.every(sql => typeof sql === 'string' && sql.trim()))
    } else {
      requireValid(site.kind === kind && JSON.stringify(site.statements) === JSON.stringify(statements))
    }
  })
}

export async function gate({ out, dist, artifact, cache, check, log = console.error, readOnly = true }) {
  const parsed = sqlList(out)
  const changed = parsed.packages.filter(({ id, version }) => {
    const dir = join(dist, id)
    if (!existsSync(dir)) return true
    const managed = join(dir, 'extension.json')
    const published = json(existsSync(managed) ? managed : join(dir, 'package.json'))
    requireValid(typeof published.version === 'string')
    return version !== published.version
  })
  let list
  try {
    const stat = lstatSync(artifact)
    requireValid(stat.isFile() && stat.size <= 32 * 1024 * 1024)
    list = json(artifact)
    requireValid(list.digest === parsed.digest && Array.isArray(list.packages) && list.packages.length === parsed.packages.length)
    parsed.packages.forEach((pkg, index) => validate(list.packages[index], pkg))
  } catch {
    for (const pkg of changed.length ? changed : [{ id: 'distribution', version: '-' }]) {
      log(`blocked ${pkg.id}@${pkg.version} sql-list.json:1 missing or invalid SQL artifact | -`)
    }
    return false
  }

  let passed = true
  const pending = []
  for (const pkg of changed) {
    const candidate = list.packages.find(item => item.id === pkg.id)
    const published = join(dist, pkg.id)
    let previous
    if (existsSync(published)) {
      previous = packageSql(published)
      const file = cache && join(cache, fingerprint(published) + '.json')
      if (file && existsSync(file)) {
        const stored = json(file)
        validate(stored, previous)
        previous = stored
      }
    }
    if (!await compareSql(candidate, previous, check, log)) passed = false
    pending.push(candidate)
  }
  // A candidate cannot become a baseline until these exact bytes appear on dist.
  if (passed && pending.length && !readOnly && cache) {
    mkdirSync(cache, { recursive: true, mode: 0o700 })
    for (const pkg of pending) {
      const file = join(cache, fingerprint(join(out, pkg.id)) + '.json')
      writeFileSync(file + '.' + process.pid, JSON.stringify(pkg), { mode: 0o600 })
      renameSync(file + '.' + process.pid, file)
    }
  }
  return passed
}
