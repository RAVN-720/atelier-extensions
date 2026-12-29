// Developer check in a trusted checkout only. The installed publisher never runs tests.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyExemptions, sqlList } from './sql-list.mjs'
import { gate } from './sql-gate.mjs'
import { REPO_ROOT, stage } from './stage-dist.mjs'
import { startCheck } from './start-check.mjs'

const work = mkdtempSync(join(tmpdir(), 'extension-sql-'))
try {
  const dist = join(work, 'dist'), out = join(work, 'out'), records = join(work, 'records')
  const artifact = join(work, 'sql-list.json')
  mkdirSync(dist)
  mkdirSync(records)
  const git = (...args) => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' })
  const base = git('rev-parse', '--verify', 'origin/dist^{commit}').trim()
  if (!git('ls-tree', '-r', '-z', base).split('\0').filter(Boolean).every(line => /^100644 /.test(line))) {
    throw new Error('Expected regular published files')
  }
  git('archive', '-o', join(work, 'base.tar'), base)
  execFileSync('tar', ['-xf', join(work, 'base.tar'), '-C', dist])
  const hook = join(REPO_ROOT, 'tools/sql-record.cjs')
  const env = { ...process.env, ATELIER_SQL_RECORDINGS: records, NODE_OPTIONS: '--require=' + JSON.stringify(hook) }
  execFileSync('npm', ['run', 'test:affected'], { stdio: 'inherit', cwd: REPO_ROOT, env })
  stage({ out })
  // Same as the hosted build: start each package once and record its start-time SQL.
  const failures = startCheck({ out, env, log: () => {} })
  for (const failure of failures) console.error('blocked ' + failure)
  if (failures.length) throw new Error('Package start check failed')
  const exemptions = join(REPO_ROOT, 'tools/sql-exempt.json')
  writeFileSync(artifact, JSON.stringify(applyExemptions(sqlList(out, records), exemptions)))
  const cache = join(homedir(), '.local/share/atelier-public-dist/sql')
  if (await gate({ out, dist, artifact, exemptions, cache })) console.log('Extension SQL check passed')
  else process.exitCode = 1
} finally {
  rmSync(work, { recursive: true, force: true })
}
