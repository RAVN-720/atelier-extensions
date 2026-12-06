import { existsSync, lstatSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

// Treat ASAR files as files when the publisher uses Electron as Node.
process.noAsar = true

// Caller holds release.lock. Keep records, counters and all source code forever.
// Only terminal, confirmed runs own disposable build artifacts.
export function cleanupTestflight(root, { now = Date.now(), processes = execFileSync('/bin/ps', ['-axo', 'command='], { encoding: 'utf8' }) + execFileSync('/usr/sbin/lsof', ['-d', 'cwd', '-Fn'], { encoding: 'utf8' }), remove = rmSync } = {}) {
  const runs = []
  for (const name of readdirSync(root)) {
    if (!/^\d+-[a-f0-9]{12}$/.test(name)) continue
    const dir = join(root, name)
    if (lstatSync(dir).isSymbolicLink()) continue
    try {
      const state = JSON.parse(readFileSync(join(dir, 'release.json'), 'utf8'))
      if (!['uploaded', 'failed'].includes(state.status)) continue
      if (state.status === 'failed' && state.step === 'upload') continue
      const at = Date.parse(state.finishedAt || state.startedAt)
      if (!Number.isFinite(at) || at > now || processes.includes(dir)) continue
      runs.push({ dir, state, at })
    } catch { /* Unknown or malformed records are preserved. */ }
  }
  const keepArchives = new Set(runs.filter(r => r.state.status === 'uploaded').sort((a,b) => b.at-a.at).slice(0,3).map(r => r.dir))
  const report = { at: new Date(now).toISOString(), removed: [], skipped: [] }
  for (const run of runs) {
    const targets = run.state.status === 'uploaded' || now-run.at >= 7*86400000
      ? ['source/node_modules', 'source/apps/mobile/node_modules', 'DerivedData', 'tmp', 'upload'] : []
    if ((run.state.status === 'uploaded' && !keepArchives.has(run.dir)) || (run.state.status === 'failed' && now-run.at >= 7*86400000)) targets.push('App.xcarchive')
    for (const target of targets) {
      // Refuse symlink ancestors so cleanup cannot escape the owned run.
      const segments = target.split('/'); let path = run.dir; let unsafe = false
      for (const segment of segments) { path = join(path, segment); if (existsSync(path) && lstatSync(path).isSymbolicLink()) unsafe = true }
      if (unsafe) { report.skipped.push(path); continue }
      if (existsSync(path)) { remove(path, { recursive: true, force: true }); report.removed.push(path) }
    }
  }
  writeFileSync(join(root, 'cleanup-latest.json'), JSON.stringify(report, null, 2)+'\n', { mode: 0o600 })
  return report
}
