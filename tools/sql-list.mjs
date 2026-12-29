// Parse shipped files as data, both in hosted CI and in the installed publisher.
// The publisher uses the reviewed parser beside this script, never a candidate dependency.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { calls, serverScript } from './sql-calls.mjs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fingerprint } from './public-dist.mjs'

const hash = value => createHash('sha256').update(value).digest('hex')
const json = path => JSON.parse(readFileSync(path, 'utf8'))

function observations(dir) {
  const records = new Map()
  if (dir) for (const file of readdirSync(dir).filter(name => name.endsWith('.jsonl'))) {
    for (const row of readFileSync(join(dir, file), 'utf8').split('\n')) {
      if (!row) continue
      const [location, sql] = JSON.parse(row)
      const key = JSON.stringify(location)
      if (!records.has(key)) records.set(key, new Set())
      records.get(key).add(sql)
    }
  }
  return records
}

export function packageSql(dir, recordings) {
  const records = recordings instanceof Map ? recordings : observations(recordings)
  const managed = existsSync(join(dir, 'extension.json'))
  const manifest = json(join(dir, managed ? 'extension.json' : 'package.json'))
  const id = managed ? manifest.id : manifest.name
  const version = manifest.version
  const match = typeof version === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(version)
  if (!match || version.length > 128 || !managed && match[4] || match.slice(1, 4).some(n => !Number.isSafeInteger(Number(n))) ||
      match[4]?.split('.').some(n => /^0\d+$/.test(n))) throw new Error('Invalid package version')
  const views = new Set((manifest.contributes?.views ?? []).map(view => view.script?.replace(/^\.\//, '')))
  const sites = []
  function visit(prefix) {
    for (const name of readdirSync(join(dir, prefix)).sort()) {
      const file = prefix + name
      const path = join(dir, file)
      const stat = lstatSync(path)
      if (stat.isDirectory()) { visit(file + '/'); continue }
      if (!stat.isFile()) throw new Error('Expected a plain file')
      if (views.has(file) || !serverScript(file)) continue
      const source = readFileSync(path, 'utf8')
      const digest = hash(source)
      for (const { line, key, offset, text } of calls(file, source)) {
        const observed = records.get(JSON.stringify([id, file, digest, offset]))
        const statements = new Set()
        // Slack prefixes physical tables with a random connection id. Use the
        // exact canonical names from its runtime statement contract.
        for (const sql of observed ?? []) statements.add(id === 'atelier-slack-triage'
          ? sql.replace(/\b(?:s[a-f0-9]{16}|secondary)_/g, '') : sql)
        if (text?.trim()) statements.add(text)
        const kind = text?.trim() ? 'static' : statements.size ? 'recorded' : 'unverified'
        sites.push({ file, line, key, kind, statements: [...statements].sort() })
      }
    }
  }
  visit('')
  return { id, version: manifest.version, sites }
}

export function sqlList(out, recordings) {
  const digest = fingerprint(out)
  const records = observations(recordings)
  const ids = json(join(out, 'index.json')).extensions
  const dirs = readdirSync(out).filter(name => name !== 'index.json').sort()
  if (!Array.isArray(ids) || JSON.stringify(ids) !== JSON.stringify(dirs)) throw new Error('SQL inventory does not match staged packages')
  const packages = ids.map(id => {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) throw new Error('Invalid package id')
    const pkg = packageSql(join(out, id), records)
    if (pkg.id !== id) throw new Error('Unexpected package id')
    return pkg
  })
  return { digest, packages }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , out, recordings, destination] = process.argv
  const list = sqlList(out, recordings)
  writeFileSync(destination, JSON.stringify(list) + '\n')
  for (const { id, version, sites } of list.packages) {
    const count = kind => sites.filter(site => site.kind === kind).length
    console.log(id, version, count('static'), 'static,', count('recorded'), 'recorded,', count('unverified'), 'unverified')
    for (const site of sites) if (site.kind === 'unverified') console.log(id, version, site.file + ':' + site.line, 'unverified SQL')
  }
}
