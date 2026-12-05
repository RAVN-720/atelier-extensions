import { fork, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentOutputsHost, AgentOutputsRefs, AgentOutputsSummary, ArchiveOptions } from './host'

export type { AgentOutputsHost, AgentOutputsRefs, AgentOutputsSummary, ArchiveOptions } from './host'

export const AGENT_OUTPUTS_CHILD_TIMEOUT_MS = 2 * 3_600_000
export const AGENT_OUTPUTS_ADMISSION_WAIT_MS = 10_000
export const AGENT_OUTPUTS_STOP_GRACE_MS = 10_000
export const AGENT_OUTPUTS_MAX_STDOUT = 64 * 1024 ** 2

interface ChildReport {
  freedBytes: number
  availableBefore: number
  availableAfter: number
  disabled?: boolean
  error?: string
  domains: { 'agent-outputs': {
    status: 'archived' | 'skipped' | 'failed'; reason?: string; deleted: unknown[]; planned: unknown[]; failed: unknown[]; kept: unknown[]
    deletedCount?: number; keptCount?: number; plannedBytes?: number; deferred?: number
    archive: { bucket: string; prefix: string; objectName: string; bytes: number } | null
  } }
}
const count = (value: unknown, min = 0) => Number.isSafeInteger(value) && (value as number) >= min

/** Per-host values a profile package contributes for `atelier-agent-outputs` (SDK 1.17 `contributes.profiles`). */
export interface AgentOutputsProfile {
  /** Archives go under `<hostLabel>/atelier-agent-outputs` and record it as their source host; default the hostname. */
  hostLabel?: unknown
  /** Top-level output names other tools on this host own, kept besides the built-in list. */
  protectedNames?: unknown
}

/** The script flags a profile asks for; values the script would refuse are left out. */
export function profileArgs(profile: AgentOutputsProfile): string[] {
  const args: string[] = []
  if (typeof profile.hostLabel === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(profile.hostLabel)) args.push('--host-label', profile.hostLabel)
  for (const name of Array.isArray(profile.protectedNames) ? profile.protectedNames : []) {
    if (typeof name === 'string' && name && !name.startsWith('-') && name.length <= 255 && !name.includes('/')) args.push('--protect', name)
  }
  return args
}

export function createAgentOutputsService<Admission extends object>(host: AgentOutputsHost<Admission>, script: string, profile: () => AgentOutputsProfile = () => ({})) {
  let stopRequested = false
  let activeChild: { child: ChildProcess; closed: Promise<void> } | null = null

  /**
   * Runs the script with an IPC channel. Right before each deletion the child
   * asks for references again, and the daemon answers from the database, so a
   * reference made during the run still keeps its entry.
   */
  function runChild(script: string, args: string[], readRefs: () => AgentOutputsRefs): Promise<{ stdout: string; exitCode: number }> {
    return new Promise((resolvePromise, reject) => {
      const forward = host.forwardDiagnostics
      const child = fork(script, args, { execPath: process.execPath, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['ignore', 'pipe', forward ? 'pipe' : 'inherit', 'ipc'], timeout: AGENT_OUTPUTS_CHILD_TIMEOUT_MS })
      if (forward) forward.call(host, child.stderr!)
      const closed = new Promise<void>(resolve => child.once('close', () => {
        if (activeChild?.child === child) activeChild = null
        resolve()
      }))
      activeChild = { child, closed }
      let stdout = '', bytes = 0, failure: Error | null = null
      child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
        bytes += Buffer.byteLength(chunk)
        if (bytes > AGENT_OUTPUTS_MAX_STDOUT) { failure ??= new Error('Agent outputs report too large'); child.kill() } else stdout += chunk
      })
      child.on('message', (message: { type?: unknown; id?: unknown }) => {
        if (message?.type !== 'agent-outputs-refs-request' || typeof message.id !== 'string') return
        let reply: Record<string, unknown>
        try { reply = { type: 'agent-outputs-refs', id: message.id, refs: readRefs() } }
        catch (error) { logError(error); reply = { type: 'agent-outputs-refs', id: message.id, error: 'Reference refresh failed' } }
        try { child.send(reply, error => { if (error) logError(error) }) } catch (error) { logError(error) }
      })
      child.on('error', error => { failure ??= error })
      child.on('close', (code, signal) => {
        if (failure) reject(failure)
        else if (code === 0 || code === 1) resolvePromise({ stdout, exitCode: code })
        else reject(new Error(`Agent outputs child exited with ${signal ?? code}`))
      })
    })
  }
  const errors = new Set<string>()
  function logError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error)
    if (!errors.has(message)) { errors.add(message); console.warn('[agent-outputs]', message) }
  }
  const marker = () => join(host.retentionDirectory(), 'agent-outputs-last-run.json')
  async function admitArchive(): Promise<Admission> {
    const deadline = Date.now() + AGENT_OUTPUTS_ADMISSION_WAIT_MS
    for (;;) {
      try { return host.reserveScript() }
      catch (error) {
        if (!host.isUpdateAdmissionError(error)) throw error
        if (host.isUpdatePausedError(error) || Date.now() >= deadline) throw error
        await new Promise(resolve => setTimeout(resolve, 250))
      }
    }
  }
  async function archive(options: ArchiveOptions): Promise<AgentOutputsSummary | null> {
    const handle = options.dryRun ? null : await admitArchive()
    const work = async (): Promise<AgentOutputsSummary> => {
      // A manual stop can arrive after admission but before the first fork.
      if (stopRequested) throw new Error('Agent outputs archive stopped for update')
      if (!existsSync(script)) throw new Error('Agent outputs script unavailable')
      const file = join(host.retentionDirectory(), 'agent-outputs-refs.json')
      const readRefs = host.readRefs()
      host.writePrivateJson(file, readRefs())
      const { stdout, exitCode } = await runChild(script, ['--json', '--data', host.dataPath(), '--refs-file', file,
        ...(options.dryRun ? ['--dry-run'] : []), ...profileArgs(profile())], readRefs)
      const report = JSON.parse(stdout.trim().split('\n').at(-1) ?? '') as ChildReport
      const domain = report.domains?.['agent-outputs']
      const archived = domain?.archive
      if (!Number.isFinite(report.freedBytes) || report.freedBytes < 0 || !domain || !['archived', 'skipped', 'failed'].includes(domain.status)
        || ![domain.deleted, domain.planned, domain.failed, domain.kept].every(Array.isArray)
        || (domain.deletedCount !== undefined && !count(domain.deletedCount, domain.deleted.length))
        || (domain.keptCount !== undefined && !count(domain.keptCount, domain.kept.length))
        || (archived != null && (typeof archived.prefix !== 'string' || typeof archived.objectName !== 'string' || !count(archived.bytes)))
        || ![report.availableBefore, report.availableAfter].every(value => Number.isFinite(value) && value >= 0)) throw new Error('Invalid agent outputs report')
      if (exitCode !== 0 && !report.error) throw new Error(`Agent outputs child exited with ${exitCode}`)
      // Older installed scripts reported upload failures as skips.
      const failure = domain.status === 'failed' || domain.reason === 'upload-failed' || !!report.error
      const failures = failure ? { 'agent-outputs': domain.reason ?? 'archive-failed' } : undefined
      const summary: AgentOutputsSummary = {
        freedBytes: report.freedBytes, deleted: domain.deletedCount ?? domain.deleted.length,
        skipped: !failure && domain.reason ? { 'agent-outputs': domain.reason } : {},
        ...(failures ? { failures } : {}),
        availableBefore: report.availableBefore, availableAfter: report.availableAfter, dryRun: !!options.dryRun,
        reportPath: options.dryRun || report.disabled ? null : join(host.retentionDirectory(), 'agent-outputs-latest.json'),
        planned: domain.planned.length, plannedBytes: count(domain.plannedBytes) ? domain.plannedBytes! : 0,
        kept: domain.keptCount ?? domain.kept.length, deferred: count(domain.deferred) ? domain.deferred! : 0, failed: domain.failed.length,
        archive: archived ? { bucket: archived.bucket, prefix: archived.prefix, objectName: archived.objectName, bytes: archived.bytes } : null
      }
      if (!options.dryRun && !report.disabled) {
        try { host.writePrivateJson(marker(), { at: Date.now(), source: options.source, freedBytes: report.freedBytes, prefix: summary.archive?.prefix ?? null, ...(failures ? { failures } : {}) }) }
        catch (error) { logError(error) }
      }
      if (failures) logError(`Archive failed: ${failures['agent-outputs']}`)
      console.info(`[agent-outputs] source=${options.source} freed=${(summary.freedBytes / 1e9).toFixed(2)}GB deleted=${summary.deleted} prefix=${summary.archive?.prefix ?? '-'} failed=${failures?.['agent-outputs'] ?? '-'} skipped=${summary.skipped['agent-outputs'] ?? '-'} available ${summary.availableBefore} → ${summary.availableAfter}`)
      return summary
    }
    try { return await (handle ? host.withAdmission(handle, work) : work()) }
    catch (error) { logError(error); return null }
  }
  let inFlight: { dryRun: boolean; promise: Promise<AgentOutputsSummary | null> } | null = null
  async function run(options: ArchiveOptions): Promise<AgentOutputsSummary | null> {
    const dryRun = !!options.dryRun
    try {
      while (inFlight) {
        if (inFlight.dryRun === dryRun) return await inFlight.promise
        // A real run must never silently become a dry run, or vice versa.
        try { await inFlight.promise }
        catch (error) {
          // A refused real run must not prevent a waiting dry run from starting.
          if (!host.isUpdateAdmissionError(error)) throw error
        }
      }
      const current = { dryRun, promise: archive(options) }
      inFlight = current
      try { return await current.promise }
      finally { if (inFlight === current) inFlight = null }
    } catch (error) {
      // Shared admission still preserves each caller's refusal contract.
      if (!host.isUpdateAdmissionError(error) || options.source === 'host') throw error
      logError('skipped: update in progress')
      return null
    }
  }

  /** Stop for a person-requested update; the next run recovers the upload journal. */
  async function stopForUpdate(): Promise<void> {
    const running = inFlight
    if (!running) return
    stopRequested = true
    const active = activeChild
    active?.child.kill('SIGTERM')
    const killed = active ? setTimeout(() => active.child.kill('SIGKILL'), AGENT_OUTPUTS_STOP_GRACE_MS) : undefined
    try {
      if (active) await active.closed
      // Child close alone precedes report handling and the reservation's finally.
      await running.promise.catch(() => {})
    } finally {
      clearTimeout(killed)
      stopRequested = false
    }
  }

  return { marker, run, stopForUpdate }
}

export function activate(context: { features: { register(id: string, implementation: object): void }; onDispose(dispose: () => void): void; profile?(): Readonly<Record<string, unknown>> }): void {
  const running = new Set<() => Promise<void>>()
  context.features.register('agent-outputs', {
    createService<Admission extends object>(host: AgentOutputsHost<Admission>) {
      // Read on every run: a profile package may load after this one.
      const service = createAgentOutputsService(host, join(__dirname, 'bin', 'agent-outputs.mjs'), () => context.profile?.() ?? {})
      running.add(service.stopForUpdate)
      return service
    }
  })
  context.onDispose(() => {
    for (const stop of running) void stop().catch(() => console.warn('[agent-outputs] Could not stop the archive on disposal'))
    running.clear()
  })
}
