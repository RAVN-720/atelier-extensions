import { lstatSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { isDeepStrictEqual } from 'node:util'
import { inspectTestflightSource } from './lib/testflight-source.mjs'

// Treat ASAR files as files when the publisher uses Electron as Node.
process.noAsar = true

// Snapshot every ancestor before removing the first target. A changed
// parent can redirect even a perfectly ordinary node_modules directory.
function targetIdentity(run, target) {
  try {
    let path = run.dir
    const ids = []
    for (const segment of target.split('/')) {
      path = join(path, segment)
      const stat = lstatSync(path, { throwIfNoEntry: false })
      if (!stat) return null
      if (!stat.isDirectory() || stat.dev !== run.dev) return false
      ids.push(stat.ino)
    }
    return ids
  } catch { return false }
}

function sameRun(run) {
  try {
    const stat = lstatSync(run.dir)
    const record = join(run.dir, 'release.json')
    return stat.isDirectory() && stat.dev === run.dev && stat.ino === run.ino &&
      lstatSync(record).isFile() && readFileSync(record, 'utf8') === run.record &&
      isDeepStrictEqual(inspectTestflightSource(run.dir), run.source)
  } catch { return false }
}

// Caller holds release.lock. Keep records, counters and all source code forever.
// Only terminal, confirmed runs own disposable build artifacts.
export function cleanupTestflight(root, { now = Date.now(), processes = execFileSync('/bin/ps', ['-axo', 'command='], { encoding: 'utf8' }) + execFileSync('/usr/sbin/lsof', ['-d', 'cwd', '-Fn'], { encoding: 'utf8' }), remove = rmSync } = {}) {
  const runs = []
  for (const name of readdirSync(root)) {
    if (!/^\d+-[a-f0-9]{12}$/.test(name)) continue
    const dir = join(root, name)
    try {
      const stat = lstatSync(dir)
      if (!stat.isDirectory() || !lstatSync(join(dir, 'release.json')).isFile()) continue
      const record = readFileSync(join(dir, 'release.json'), 'utf8')
      const state = JSON.parse(record)
      if (!['uploaded', 'failed'].includes(state.status)) continue
      if (state.status === 'failed' && (!state.step || typeof state.step !== 'string' || state.step === 'upload')) continue
      const at = Date.parse(state.finishedAt || state.startedAt)
      if (!Number.isFinite(at) || at > now || processes.includes(dir)) continue
      runs.push({ dir, state, at, dev: stat.dev, ino: stat.ino, record, source: inspectTestflightSource(dir) })
    } catch { /* Unknown or malformed records are preserved. */ }
  }
  const keepArchives = new Set(runs.filter(r => r.state.status === 'uploaded').sort((a,b) => b.at-a.at).slice(0,3).map(r => r.dir))
  const report = { at: new Date(now).toISOString(), removed: [], skipped: [] }
  for (const run of runs) {
    if (run.state.status === 'failed' && now - run.at < 7 * 86400000) continue
    if (run.source.kind === 'unsafe' || !sameRun(run)) { report.skipped.push(run.dir); continue }
    const targets = []
    if (run.source.kind === 'found') {
      const name = basename(run.source.path)
      targets.push(join(name, 'node_modules'), join(name, 'apps/mobile/node_modules'))
    }
    targets.push('DerivedData', 'tmp', 'upload')
    if (!keepArchives.has(run.dir)) targets.push('App.xcarchive')
    const planned = targets.map(target => ({ target, ids: targetIdentity(run, target) }))
    for (const { target, ids } of planned) {
      if (ids === null) continue
      const path = join(run.dir, target)
      if (!ids || !sameRun(run) || !isDeepStrictEqual(ids, targetIdentity(run, target))) {
        report.skipped.push(path)
        continue
      }
      remove(path, { recursive: true, force: true })
      report.removed.push(path)
    }
  }
  writeFileSync(join(root, 'cleanup-latest.json'), JSON.stringify(report, null, 2)+'\n', { mode: 0o600 })
  return report
}
