// Installed by a maintainer outside any checkout. Never load code from a release candidate.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { scanDist } from './ci-scan.mjs'
import { fingerprint } from './public-dist.mjs'
import { gate } from './sql-gate.mjs'

const repo = 'RAVN-720/atelier-extensions'
const repoId = 1484715650
const prepare = 'prepare-dist.yml'
const publish = 'public-dist.yml'
function requireCheck(ok) {
  if (!ok) throw new Error('Public distribution check failed')
}

export function eligible(run, head, workflow) {
  return Number.isSafeInteger(run.id) && run.id > 0 && run.repository?.id === repoId &&
    run.head_repository?.id === repoId && run.head_branch === 'main' && run.head_sha === head &&
    run.path === '.github/workflows/' + workflow && (run.event === 'workflow_dispatch' ||
      (workflow === prepare && run.event === 'push'))
}

// Depend only on the host's installed git and authenticated gh. Keep the token in Keychain.
function host(command, args, cwd) {
  const env = { PATH: '/opt/homebrew/bin:/usr/bin:/bin', HOME: homedir(), GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' }
  return execFileSync(command, args, { encoding: 'utf8', cwd, env, timeout: 120_000,
    maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

export async function checkRelease({ run = host, scan = scanDist, checkOnly = false, check, log = console.error,
  cache = join(homedir(), '.local/share/atelier-public-dist/sql') } = {}) {
  const gh = (...args) => run('gh', args)
  const api = path => JSON.parse(gh('api', 'repos/' + repo + path))
  const repository = api('')
  requireCheck(repository.id === repoId && repository.owner?.id === 96278763 &&
    repository.full_name === repo && repository.private === false && repository.fork === false)
  const tip = () => api('/commits/main').sha
  const head = tip()
  requireCheck(/^[0-9a-f]{40}$/.test(head))
  const runs = workflow => api('/actions/workflows/' + workflow + '/runs?branch=main&head_sha=' + head +
    '&per_page=10').workflow_runs.filter(item => eligible(item, head, workflow))
  const done = item => item.status === 'completed' && item.conclusion === 'success'
  const published = runs(publish)
  if (!checkOnly && published.some(done)) return 'published ' + head
  if (!checkOnly && published.some(item => item.status !== 'completed')) return 'publishing ' + head
  if (!checkOnly && published.length >= 3) return 'retry limit reached ' + head
  // Only prepare has both artifacts from the same run.
  const build = runs(prepare)[0]
  if (!build || !done(build)) return 'waiting for a successful build ' + head
  const work = mkdtempSync(join(tmpdir(), 'public-dist-check-'))
  try {
    const root = join(work, 'source')
    const out = join(root, 'out')
    run('git', ['-c', 'core.hooksPath=/dev/null', 'clone', '--no-tags', '--depth=1', '--branch=main',
      '--', 'https://github.com/' + repo + '.git', root], work)
    const git = (...args) => run('git', ['-c', 'core.hooksPath=/dev/null', ...args], root)
    const clean = () => git('rev-parse', 'HEAD') === head && !git('status', '--porcelain', '--untracked-files=no')
    requireCheck(clean() && !existsSync(out))
    requireCheck(git('ls-files', '--stage', '-z').split('\0').filter(Boolean).every(line => /^100(644|755) /.test(line)))
    gh('run', 'download', String(build.id), '--repo', repo, '--name', 'staged', '--dir', out)
    const output = fingerprint(out)
    requireCheck(existsSync(join(out, 'index.json')))
    await scan({ root, core: join(homedir(), 'atelier') })
    requireCheck(clean() && fingerprint(out) === output && tip() === head)
    const dist = join(work, 'dist')
    run('git', ['-c', 'core.hooksPath=/dev/null', 'clone', '--no-tags', '--depth=1', '--branch=dist',
      '--', 'https://github.com/' + repo + '.git', dist], work)
    const publishedHead = run('git', ['rev-parse', 'HEAD'], dist)
    requireCheck(/^[0-9a-f]{40}$/.test(publishedHead) &&
      run('git', ['ls-files', '--stage', '-z'], dist).split('\0').filter(Boolean).every(line => /^100644 /.test(line)))
    const dir = join(work, 'inventory')
    try {
      gh('run', 'download', String(build.id), '--repo', repo, '--name', 'sql-list', '--dir', dir)
    } catch {
      // The gate diagnoses missing artifacts per version. Never accept a partial download.
      rmSync(dir, { recursive: true, force: true })
    }
    const exemptions = join(root, 'tools/sql-exempt.json')
    if (!await gate({ out, dist, exemptions, artifact: join(dir, 'sql-list.json'), cache, check, log, readOnly: checkOnly })) {
      throw new Error('SQL publication blocked')
    }
    requireCheck(clean() && fingerprint(out) === output && tip() === head && api('/commits/dist').sha === publishedHead)
    if (checkOnly) return 'scan passed ' + head + ' ' + output
    const latest = runs(publish)
    if (latest.some(item => done(item) || item.status !== 'completed')) return 'already requested ' + head
    if (latest.length >= 3) return 'retry limit reached ' + head
    gh('workflow', 'run', publish, '--repo', repo, '--ref', 'main', '-f', 'source=' + head, '-f', 'output=' + output)
    return 'requested ' + head + ' ' + output
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.umask(0o077)
  try {
    const mode = process.argv[2]
    requireCheck(mode === '--check' || mode === '--publish')
    console.log(new Date().toISOString(), await checkRelease({ checkOnly: mode === '--check' }))
  } catch {
    console.error(new Date().toISOString(), 'Public distribution check failed. Inspect the hosted checks and the local scanner.')
    process.exitCode = 1
  }
}
