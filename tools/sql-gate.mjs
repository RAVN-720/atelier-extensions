// Installed code only. All candidate bytes (including the recording) are untrusted data.
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dataDir } from './ci-policy.mjs'
import { fingerprint } from './public-dist.mjs'
import { applyExemptions, packageSql, sqlList } from './sql-list.mjs'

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
    strings(row.missingTables) && strings(row.missingRights) &&
    (row.missingColumns === undefined || strings(row.missingColumns)) &&
    (row.reason === undefined || typeof row.reason === 'string'))
  return [
    ...(!row.approved ? ['unapproved'] : []),
    ...(row.unknown ? ['unknown operation or relation' + (row.reason ? ' (' + short(row.reason) + ')' : '')] : []),
    ...(row.missingColumns ?? []).map(name => 'missing column ' + short(name)),
    ...row.missingTables.map(name => 'missing table ' + short(name)),
    ...row.missingRights.map(name => 'missing right ' + short(name))
  ]
}

export async function compareSql(candidate, previous, check = production, log = console.error) {
  const { id, version, sites } = candidate
  const oldGaps = new Set(previous?.sites.filter(site => site.kind === 'unverified').map(site => site.key))
  // Compare the actual request values so a host slot never matches a literal.
  const known = new Set(previous?.sites.flatMap(site =>
    site.statements.map(sql => JSON.stringify(statement(id, site.kind, sql)))))
  const queries = new Map()
  let blocked = false, inherited = 0
  function problem(site, reason, sql) {
    blocked = true
    log(`blocked ${id}@${version} ${short(site.file)}:${site.line} ${reason} | ${short(sql) || '-'}`)
  }
  for (const site of sites) {
    if (site.kind === 'unverified') {
      if (oldGaps.has(site.key)) inherited++
      else problem(site, 'unverified call site', site.call)
    }
    for (const sql of site.statements) {
      const value = statement(id, site.kind, sql)
      const key = JSON.stringify(value)
      if (!known.has(key) && !queries.has(key)) queries.set(key, { site, sql, value })
    }
  }
  if (inherited) log(`existing ${id}@${version} unverified call sites ${inherited}`)

  // In the worst case every new statement needs the bounded EXPLAIN fallback.
  const batches = []
  let size = 0
  for (const [key, entry] of queries) {
    const { site, sql, value } = entry
    const bytes = typeof value === 'string' ? Buffer.byteLength(sql) : Buffer.byteLength(value.before + value.after) + 256
    if (bytes > 65536) {
      problem(site, 'statement exceeds check limit', sql)
      continue
    }
    const encoded = Buffer.byteLength(key)
    if (!batches.length || batches.at(-1).length >= 16 || size + encoded > 900_000) {
      batches.push([])
      size = 0
    }
    batches.at(-1).push(entry)
    size += encoded
  }
  for (const batch of batches) {
    try {
      const result = await check({ id, statements: batch.map(entry => entry.value) })
      requireValid(result.applicable === true && Array.isArray(result.results) && result.results.length === batch.length)
      const issues = result.results.map(findings)
      issues.forEach((reasons, index) => {
        const { site, sql } = batch[index]
        for (const reason of reasons) problem(site, reason, sql)
      })
    } catch {
      problem(batch[0].site, 'production SQL check unavailable or invalid', batch[0].sql)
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
  parsed.sites.forEach(({ file, line, key, kind, statements, call }, index) => {
    const site = candidate.sites[index]
    requireValid(site.file === file && site.line === line && site.key === key && site.call === call && Array.isArray(site.statements))
    if (kind === 'unverified' && site.kind === 'recorded') {
      requireValid(site.statements.length && site.statements.every(sql => typeof sql === 'string' && sql.trim()))
    } else if (kind === 'unverified' && (site.kind === 'nonSql' || site.kind === 'exempt')) {
      requireValid(!site.statements.length)
    } else {
      requireValid(site.kind === kind && JSON.stringify(site.statements) === JSON.stringify(statements))
    }
  })
}

export async function gate({ out, dist, artifact, exemptions, cache, check, log = console.error, readOnly = true }) {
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
    // Recompute exemptions after validating recordings. Two identical call
    // expressions can have different observations at different offsets.
    const claims = list.packages.flatMap(pkg => pkg.sites.filter(site => site.kind === 'exempt'))
    for (const site of claims) site.kind = 'unverified'
    if (exemptions) applyExemptions(list, exemptions)
    requireValid(claims.every(site => site.kind === 'exempt'))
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
        // A parser upgrade can invalidate older recordings. In that case
        // retain only the static baseline from the published files.
        try {
          const stored = json(file)
          validate(stored, previous)
          previous = stored
        } catch {
          log(`${pkg.id}@${pkg.version} using static baseline for incompatible cache`)
        }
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
