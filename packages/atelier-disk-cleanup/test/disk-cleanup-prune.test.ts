// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { createDiskCleanupService, type DiskCleanupHost } from '../src'

const fixture = {
  repo: null as string | null,
  data: '',
  output: '',
  error: null as Error | null,
  commit: null as string | null,
  execFile: vi.fn<NonNullable<DiskCleanupHost['runChild']>>()
}
const runWorktreeCachePrune = vi.fn<DiskCleanupHost['pruneWorktrees']>()
const runAgentOutputsArchive = vi.fn<DiskCleanupHost['archiveAgentOutputs']>()
const unexpected = () => { throw new Error('Unexpected host access') }
const host: DiskCleanupHost = {
  sourceRepository: () => fixture.repo,
  dataPath: () => fixture.data,
  bundleCommit: () => fixture.commit,
  runChild: fixture.execFile,
  pruneWorktrees: runWorktreeCachePrune,
  archiveAgentOutputs: runAgentOutputsArchive,
  db: unexpected, createTask: unexpected, readTask: unexpected, updateTask: unexpected,
  scheduleTask: unexpected, closeTask: unexpected, taskUpdated: unexpected, hasPendingChatMessages: unexpected, notify: unexpected
}
const { pruneBeforeCleanup, pruneArtifactRoots } = createDiskCleanupService(host, 'darwin')

let directory: string
let warn: ReturnType<typeof vi.spyOn>
const validReport = () => ({
  freedBytes: 8192,
  domains: {
    'daemon-releases': { status: 'pruned', deleted: [{ name: 'old-release' }, { name: 'older-release' }] },
    testflight: { status: 'skipped', reason: 'release-running', deleted: [] },
    'testflight-ci': { status: 'pruned', deleted: [{ name: '123-1' }] }
  }
})
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'artifact-child-'))
  fixture.repo = join(directory, 'source checkout')
  fixture.data = join(directory, 'Application Support/atelier')
  mkdirSync(join(fixture.repo, 'scripts'), { recursive: true })
  writeFileSync(join(fixture.repo, 'scripts/artifact-retention.mjs'), '// fixture only\n')
  fixture.output = JSON.stringify(validReport()) + '\n'
  fixture.error = null
  fixture.commit = null
  fixture.execFile.mockReset().mockImplementation(async () => {
    if (fixture.error) throw fixture.error
    return { stdout: fixture.output }
  })
  runWorktreeCachePrune.mockReset().mockResolvedValue(null)
  runAgentOutputsArchive.mockReset().mockResolvedValue(null)
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  warn.mockRestore()
  rmSync(directory, { recursive: true, force: true })
})

it('uses only the final report after many diagnostics and trailing blank lines', async () => {
  fixture.output = 'progress\r\n'.repeat(250000) + fixture.output + '\n \t\r\n'
  await expect(pruneArtifactRoots()).resolves.toEqual({ freedBytes: 8192, deleted: 3, skipped: { testflight: 'release-running' } })
})

it('runs a bounded asynchronous Node child with paths as arguments and maps its last JSON line', async () => {
  const commit = 'a'.repeat(40)
  fixture.commit = commit
  fixture.output = `producer diagnostic\n${fixture.output}`
  const pending = pruneArtifactRoots()
  expect(fixture.execFile).toHaveBeenCalledOnce()
  const [command, args, options] = fixture.execFile.mock.calls[0]
  expect(command).toBe(process.execPath)
  expect(args).toEqual([join(fixture.repo!, 'scripts/artifact-retention.mjs'), '--json', '--data', fixture.data, '--repo', fixture.repo, '--live-commit', commit])
  expect(options).toMatchObject({ env: { ELECTRON_RUN_AS_NODE: '1' }, timeout: 20 * 60_000, maxBuffer: 16 * 1024 ** 2 })
  expect(options).not.toHaveProperty('shell')
  await expect(pending).resolves.toEqual({ freedBytes: 8192, deleted: 3, skipped: { testflight: 'release-running' } })
  expect(warn).not.toHaveBeenCalled()
})
it.each([
  { platform: 'win32', optional: undefined, expected: { freedBytes: 0, deleted: 0, skipped: { 'artifact-retention': 'data-path-missing' } } },
  { platform: 'darwin', optional: undefined, expected: null },
  { platform: 'win32', optional: true, expected: { freedBytes: 8192, deleted: 3, skipped: { testflight: 'release-running' } } },
  { platform: 'darwin', optional: true, expected: { freedBytes: 8192, deleted: 3, skipped: { testflight: 'release-running' } } }
] as const)('handles an unavailable repository on $platform (repository optional: $optional)', async ({ platform, optional, expected }) => {
  fixture.repo = null
  fixture.commit = 'b'.repeat(40)
  const service = createDiskCleanupService({ ...host, artifactRetentionRepositoryOptional: optional }, platform)
  await expect(service.pruneArtifactRoots()).resolves.toEqual(expected)
  if (!optional) { expect(fixture.execFile).not.toHaveBeenCalled(); return }
  expect(fixture.execFile).toHaveBeenCalledOnce()
  const [command, args] = fixture.execFile.mock.calls[0]
  expect(command).toBe(process.execPath)
  expect(args).toEqual(['scripts/artifact-retention.mjs', '--json', '--data', fixture.data])
})
it('keeps the repository arguments when a host with an optional repository still has one', async () => {
  fixture.commit = 'c'.repeat(40)
  await expect(createDiskCleanupService({ ...host, artifactRetentionRepositoryOptional: true }, 'win32').pruneArtifactRoots())
    .resolves.toEqual({ freedBytes: 8192, deleted: 3, skipped: { testflight: 'release-running' } })
  expect(fixture.execFile.mock.calls[0][1]).toEqual([join(fixture.repo!, 'scripts/artifact-retention.mjs'), '--json', '--data', fixture.data,
    '--repo', fixture.repo, '--live-commit', fixture.commit])
})
it('preserves both Windows skip reasons without reporting a missing worktree report', async () => {
  fixture.repo = null
  runWorktreeCachePrune.mockResolvedValue({ freedBytes: 0, deleted: 0, skipped: { 'worktree-caches': 'unsupported-platform' } })
  await expect(createDiskCleanupService(host, 'win32').pruneBeforeCleanup()).resolves.toEqual({
    freedBytes: 0, deleted: 0, skipped: { 'worktree-caches': 'unsupported-platform', 'artifact-retention': 'data-path-missing' }
  })
  expect(fixture.execFile).not.toHaveBeenCalled()
})
it.each([
  'not-json',
  JSON.stringify({ freedBytes: 0, domains: [] }),
  JSON.stringify({ freedBytes: 0, domains: { testflight: null } })
])('fails closed on malformed child output: %s', async output => {
  fixture.output = output
  await expect(pruneArtifactRoots()).resolves.toBeNull()
})
it('logs the same child failure once and still resolves null on repeated attempts', async () => {
  fixture.error = new Error('fixture child deadline exceeded')
  await expect(pruneArtifactRoots()).resolves.toBeNull()
  await expect(pruneArtifactRoots()).resolves.toBeNull()
  expect(fixture.execFile).toHaveBeenCalledTimes(2)
  expect(warn).toHaveBeenCalledOnce()
})

it('starts release and worktree retention before archiving outputs and combines their summaries, or reports none', async () => {
  runWorktreeCachePrune.mockImplementationOnce(async () => {
    expect(fixture.execFile).toHaveBeenCalledOnce()
    expect(runAgentOutputsArchive).not.toHaveBeenCalled()
    return { freedBytes: 4096, deleted: 1, skipped: { 'worktree-caches': 'owners-stale' }, availableBefore: 0, availableAfter: 4096, dryRun: false, reportPath: null, planned: 0, removedWorktrees: 0, plannedWorktrees: 0 }
  })
  runAgentOutputsArchive.mockImplementationOnce(async () => ({ freedBytes: 2048, deleted: 2, skipped: {}, failures: { 'agent-outputs': 'upload-failed' }, availableBefore: 0, availableAfter: 2048,
    dryRun: false, reportPath: null, planned: 0, plannedBytes: 0, kept: 0, deferred: 0, failed: 0, archive: null }))
  await expect(pruneBeforeCleanup()).resolves.toEqual({ freedBytes: 14336, deleted: 6, skipped: { testflight: 'release-running', 'worktree-caches': 'owners-stale' }, failures: { 'agent-outputs': 'upload-failed' } })
  expect(runWorktreeCachePrune).toHaveBeenCalledOnce()
  expect(runAgentOutputsArchive).toHaveBeenCalledOnce()
  runWorktreeCachePrune.mockResolvedValueOnce(null)
  runAgentOutputsArchive.mockResolvedValueOnce({ freedBytes: 2048, deleted: 1, skipped: {} })
  await expect(pruneBeforeCleanup()).resolves.toMatchObject({ freedBytes: 10240, failures: { 'worktree-caches': 'no-report' } })
  fixture.error = new Error('fixture child unavailable')
  await expect(pruneBeforeCleanup()).resolves.toBeNull()
})
