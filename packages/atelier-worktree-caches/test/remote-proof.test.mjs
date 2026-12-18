import { execFileSync } from 'node:child_process'
import { lstatSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { proveReconstructible } from '../bin/worktree-caches.mjs'

it('accepts a verified feature branch only for an explicitly finished owner and checks the live remote again', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'branch-proof-')))
  try {
    const remotePath = join(root, 'central.git'), path = join(root, 'topic'), common = join(root, '.git')
    const git = (args, cwd = root) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Fixture',
      '-c', 'user.email=fixture@example.invalid', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    git(['init', '-q', '-b', 'main'])
    git(['init', '-q', '-b', 'main', '--bare', remotePath])
    git(['remote', 'add', 'origin', remotePath])
    git(['commit', '--allow-empty', '-qm', 'Base'])
    git(['push', '-q', 'origin', 'main'])
    git(['worktree', 'add', '-qb', 'topic', path])
    git(['commit', '--allow-empty', '-qm', 'Change'], path)
    git(['push', '-q', 'origin', 'topic'])
    const tip = git(['rev-parse', 'main']).trim()
    const topic = git(['rev-parse', 'topic']).trim()
    const remote = { verified: true, live: { tip, ref: 'refs/heads/main', tracking: 'refs/remotes/origin/main' },
      heads: new Map([['refs/remotes/origin/topic', topic]]) }
    const stat = lstatSync(path, { bigint: true })
    const owner = { path, state: 'finished' }
    const prove = (owners, allowed = true) => proveReconstructible({ path, owners, key: stat.dev + ':' + stat.ino },
      {}, () => false, { git }, common, remote, true, allowed)
    expect(await prove([owner])).toMatchObject({ proof: 'remote-verified', head: topic, tracking: 'refs/remotes/origin/topic' })
    expect(await prove([owner], false)).toEqual({ reason: 'not-merged' })
    expect(await prove([])).toEqual({ reason: 'not-merged' })
    expect(await prove([{ ...owner, source: 'run-window' }])).toEqual({ reason: 'not-merged' })
    expect(await prove([owner, { path, state: 'active' }])).toEqual({ reason: 'not-merged' })
    git(['branch', '-D', 'topic'], remotePath)
    expect(await prove([owner])).toEqual({ reason: 'remote-unverified' })
  } finally { rmSync(root, { recursive: true, force: true }) }
}, 30000)
