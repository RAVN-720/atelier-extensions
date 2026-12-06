import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { verify } from './verify-dist.mjs'
import { checkJob } from './ci-policy.mjs'

export function publishDist({ root, sourceSha, beforePush = () => {} }) {
  const git = (args, cwd = root) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 }).trim()
  if (!/^[a-f0-9]{40}$/.test(sourceSha) || git(['rev-parse', 'HEAD']) !== sourceSha) throw new Error('Source commit mismatch')
  // Unique worktrees tolerate interruption and a persistent runner workspace.
  const temp = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'atelier-ci-dist-'))
  const candidate = join(temp, 'dist')
  const branch = `ci-dist-${temp.split('/').at(-1)}`
  try {
    let previous = git(['ls-remote', '--heads', 'origin', 'refs/heads/dist']).split(/\s/)[0]
    if (previous) {
      git(['fetch', '--no-tags', 'origin', 'refs/heads/dist'])
      git(['worktree', 'add', '--detach', candidate, 'FETCH_HEAD'])
      previous = git(['rev-parse', 'HEAD'], candidate)
    } else {
      git(['worktree', 'add', '--detach', '--no-checkout', candidate, 'HEAD'])
      git(['switch', '--orphan', branch], candidate)
    }
    const out = join(root, 'out')
    const failures = verify({ root, out, dist: candidate })
    if (failures.length) throw new Error(`Dist verification failed (${failures.length} problems)`)
    for (const name of readdirSync(candidate)) if (name !== '.git') rmSync(join(candidate, name), { recursive: true, force: true })
    for (const name of readdirSync(out)) cpSync(join(out, name), join(candidate, name), { recursive: true })
    git(['add', '-A'], candidate)
    if (!git(['diff', '--cached', '--name-only'], candidate)) return { status: 'unchanged', sourceSha, distSha: previous }
    git(['-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com',
      '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', `dist: ${sourceSha.slice(0, 7)}`, '-m', `Source-Commit: ${sourceSha}`], candidate)
    const distSha = git(['rev-parse', 'HEAD'], candidate)
    beforePush()
    // An explicit expected parent also refuses an unrelated writer advancing dist.
    // No force push; a concurrent update fails and must be verified again on rerun.
    const current = git(['ls-remote', '--heads', 'origin', 'refs/heads/dist']).split(/\s/)[0]
    if (current !== previous) throw new Error('Dist advanced during publication')
    git(['push', 'origin', 'HEAD:refs/heads/dist'], candidate)
    return { status: 'published', sourceSha, distSha }
  } finally {
    try { git(['worktree', 'remove', '--force', candidate]) } catch { /* No worktree if preparation failed. */ }
    try { git(['branch', '-D', branch]) } catch { /* Existing dist used detached HEAD, or unborn branch. */ }
    rmSync(temp, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    checkJob()
    console.log(JSON.stringify(publishDist({ root: process.cwd(), sourceSha: process.env.GITHUB_SHA })))
  } catch { console.error('Dist publication failed; no force push attempted'); process.exitCode = 1 }
}
