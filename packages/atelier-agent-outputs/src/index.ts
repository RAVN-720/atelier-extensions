import { createHash } from 'node:crypto'
import { wasm } from './archive-wasm.json'
import { fork } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { existsSync, rmSync, statfsSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentOutputsHost, AgentOutputsRefs, AgentOutputsSummary, ArchiveOptions, CodexSessionsHost, CodexSessionsRefs, CodexSessionsSummary, CodexSessionHomeSummary } from './host'

export type { AgentOutputsHost, AgentOutputsRefs, AgentOutputsSummary, ArchiveOptions, CodexSessionsHost, CodexSessionsRefs, CodexSessionsSummary, CodexSessionHomeSummary } from './host'

interface ArchivePolicy {
  warn(a: bigint, b: bigint, c: bigint, d: bigint): number
  count(value: number, minimum: number): number
  output_size(previous: number, added: number): number
  line_action(first: number, trimmedEnd: number): number
  detach(units: number, parent: number): number
  report(status: number, deleted: number, deletedTotal: number, planned: number, failed: number, kept: number, keptTotal: number,
    archiveBytes: number, freed: number, before: number, after: number, outputs: boolean, pruned: number, prunedTotal: number,
    queued: number, prunedBytes: number, plannedBytes: number, nonzero: boolean, error: boolean, uploadFailed: boolean): number
  max_stdout(): number
  schedule(cancelled: boolean, busy: boolean, sameMode: boolean): number
  deadline_ms(index: number): number
  retry_ms(paused: boolean, remaining: number): number
}
const compiled = new WebAssembly.Module(Buffer.from(wasm, 'base64'))
const instance = () => new WebAssembly.Instance(compiled).exports as unknown as ArchivePolicy
const policy = instance()

export const AGENT_OUTPUTS_CHILD_TIMEOUT_MS = policy.deadline_ms(0)
export const AGENT_OUTPUTS_ADMISSION_WAIT_MS = policy.deadline_ms(1)
export const AGENT_OUTPUTS_STOP_GRACE_MS = policy.deadline_ms(2)
export const AGENT_OUTPUTS_MAX_STDOUT = policy.max_stdout()

interface ChildReport {
  freedBytes: number
  availableBefore: number
  availableAfter: number
  disabled?: boolean
  error?: string
  homes?: CodexSessionHomeSummary[]
  removedDirectories?: string[]
  domains: Record<string, {
    status: 'archived' | 'skipped' | 'failed'; reason?: string; deleted: unknown[]; planned: unknown[]; failed: unknown[]; kept: unknown[]
    deletedCount?: number; keptCount?: number; plannedBytes?: number; deferred?: number
    pruned?: unknown[]; prunePlanned?: unknown[]; prunedCount?: number; prunedBytes?: number; prunePlannedBytes?: number
    archive: { bucket: string; prefix: string; objectName: string; bytes: number } | null
  }>
}
const count = (value: unknown, min = 0) => typeof value === 'number' && !!policy.count(value, min)

const size = (rows: unknown) => Array.isArray(rows) ? rows.length : -1
const numeric = (value: unknown, fallback = NaN) => value === undefined ? fallback : typeof value === 'number' ? value : NaN
const retain = (line: string, parent: number) => policy.detach(line.length, parent) ? Buffer.from(line, 'utf16le').toString('utf16le') : line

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

interface ArchiveServiceSpec {
  domain: 'agent-outputs' | 'codex-sessions'
  script: string
  homes?: boolean
  lifetime?: AbortSignal
  profileArgs(): string[]
}

/** The two sources share process lifetime and update admission, but no mutable run state. */
function createArchiveService<Admission extends object, Refs extends AgentOutputsRefs | CodexSessionsRefs>(
  host: Omit<AgentOutputsHost<Admission>, 'readRefs'> & { readRefs(): () => Refs; readHomes?(): CodexSessionsRefs['homes'] }, spec: ArchiveServiceSpec
) {
  const { domain, script } = spec
  const label = domain === 'codex-sessions' ? 'Codex sessions' : 'Agent outputs'
  /**
   * Runs the script with an IPC channel. Right before each deletion the child
   * asks the daemon (IPC path) or reads its local source, so a reference made
   * during the run still keeps its entry.
   */
  function runChild(signal: AbortSignal, args: string[], replies: { readRefs: () => Refs; readHomes?: () => unknown }): Promise<{ stdout: string; exitCode: number }> {
    return new Promise((resolvePromise, reject) => {
      signal.throwIfAborted()
      const forward = host.forwardDiagnostics
      const child = fork(script, args, { execPath: process.execPath, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['ignore', 'pipe', forward ? 'pipe' : 'inherit', 'ipc'], timeout: AGENT_OUTPUTS_CHILD_TIMEOUT_MS })
      let killTimer: ReturnType<typeof setTimeout> | undefined
      const terminate = () => {
        if (killTimer) return
        killTimer = setTimeout(() => child.kill('SIGKILL'), AGENT_OUTPUTS_STOP_GRACE_MS)
        child.kill('SIGTERM')
      }
      let stdout = '', partial = '', bytes = 0, failure: Error | null = null
      const read = (chunk: string) => {
        bytes = policy.output_size(bytes, Buffer.byteLength(chunk))
        if (bytes < 0) {
          stdout = partial = ''
          failure ??= new Error(`${label} report too large`)
          terminate()
          return
        }
        // Only the last nonblank line is the report. Keep the incomplete line
        // across chunks without retaining an array of diagnostics.
        const first = chunk.indexOf('\n'), last = chunk.lastIndexOf('\n')
        const complete = first < 0 ? '' : chunk.slice(0, last).trimEnd()
        const action = policy.line_action(first, complete.length)
        if (!action) { partial += chunk; return }
        const latest = action === 2 ? complete.slice(complete.lastIndexOf('\n') + 1) : (partial + chunk.slice(0, first)).trimEnd()
        if (latest) stdout = retain(latest, chunk.length + partial.length)
        partial = retain(chunk.slice(last + 1), chunk.length)
      }
      child.stdout!.setEncoding('utf8').on('data', read)
      const respond = (message: { type?: unknown; id?: unknown }) => {
        if (typeof message?.id !== 'string') return
        let reply: Record<string, unknown>
        if (message.type === `${domain}-refs-request`) {
          try { reply = { type: `${domain}-refs`, id: message.id, refs: replies.readRefs() } }
          catch (error) { logError(error); reply = { type: `${domain}-refs`, id: message.id, error: 'Reference refresh failed' } }
        } else if (message.type === `${domain}-homes-request` && replies.readHomes) {
          try { reply = { type: `${domain}-homes`, id: message.id, homes: replies.readHomes() } }
          catch (error) { logError(error); reply = { type: `${domain}-homes`, id: message.id, error: 'Homes request failed' } }
        } else return
        try { child.send(reply, error => { if (error) logError(error) }) } catch (error) { logError(error) }
      }
      const failed = (error: Error) => { failure ??= error }
      child.on('message', respond)
      child.on('error', failed)
      child.once('close', (code, exitSignal) => {
        clearTimeout(killTimer)
        signal.removeEventListener('abort', terminate)
        // A retained ChildProcess must not keep the resolved stdout promise or IPC readers.
        child.stdout!.off('data', read)
        child.off('message', respond)
        child.off('error', failed)
        if (failure) reject(failure)
        else if (code === 0 || code === 1) resolvePromise({ stdout: partial.trim() || stdout.trim(), exitCode: code })
        else reject(new Error(`${label} child exited with ${exitSignal ?? code}`))
        stdout = partial = ''
      })
      signal.addEventListener('abort', terminate, { once: true })
      if (signal.aborted) terminate()
      else if (forward) {
        try { forward.call(host, child.stderr!) }
        catch { failed(new Error(`${label} diagnostics unavailable`)); terminate() }
      }
    })
  }
  let warnings: ArchivePolicy | undefined
  function logError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error)
    const digest = createHash('sha256').update(message, 'utf16le').digest()
    warnings ??= instance()
    if (warnings.warn(digest.readBigInt64LE(0), digest.readBigInt64LE(8), digest.readBigInt64LE(16), digest.readBigInt64LE(24))) {
      console.warn(`[${domain}]`, message)
    }
  }
  const marker = () => join(host.retentionDirectory(), `${domain}-last-run.json`)
  async function admitArchive(signal: AbortSignal): Promise<Admission> {
    const deadline = Date.now() + AGENT_OUTPUTS_ADMISSION_WAIT_MS
    for (;;) {
      signal.throwIfAborted()
      try { return host.reserveScript() }
      catch (error) {
        if (!host.isUpdateAdmissionError(error)) throw error
        const wait = policy.retry_ms(host.isUpdatePausedError(error), deadline - Date.now())
        if (!wait) throw error
        await delay(wait, undefined, { signal })
      }
    }
  }
  async function archive(options: ArchiveOptions, signal: AbortSignal): Promise<AgentOutputsSummary | null> {
    const handle = options.dryRun ? null : await admitArchive(signal)
    const work = async (): Promise<AgentOutputsSummary> => {
      // A manual stop can arrive after admission but before the first fork.
      if (signal.aborted) throw new Error(`${label} archive stopped for update`)
      if (!existsSync(script)) throw new Error(`${label} script unavailable`)
      const source = host.refsSource?.()
      const local = source && (!spec.homes || typeof host.readHomes === 'function') ? source : undefined
      const file = join(host.retentionDirectory(), `${domain}-refs.json`)
      let refsArgs: string[]
      let replies: { readRefs: () => Refs; readHomes?: () => unknown }
      if (local) {
        // A stale snapshot must not look authoritative during a source-mode run.
        rmSync(file, { force: true })
        refsArgs = ['--refs-source', local.module, '--database', local.database]
        replies = { readRefs: () => { throw new Error('References come from the local source') },
          readHomes: spec.homes ? () => host.readHomes!() : undefined }
      } else {
        const readRefs = host.readRefs()
        host.writePrivateJson(file, readRefs())
        refsArgs = ['--refs-file', file]
        replies = { readRefs }
      }
      const { stdout, exitCode } = await runChild(signal, ['--json', '--data', host.dataPath(), ...refsArgs,
        ...(options.dryRun ? ['--dry-run'] : []), ...spec.profileArgs()], replies)
      const report = JSON.parse(stdout) as ChildReport
      const result = report.domains?.[domain]
      const archived = result?.archive
      if (!result) throw new Error(`Invalid ${domain} report`)
      const deleted = size(result.deleted), kept = size(result.kept), pruned = result.pruned === undefined ? 0 : size(result.pruned)
      const state = policy.report(['archived', 'skipped', 'failed'].indexOf(result.status),
        deleted, numeric(result.deletedCount, deleted), size(result.planned), size(result.failed), kept, numeric(result.keptCount, kept),
        archived == null ? 0 : typeof archived.prefix === 'string' && typeof archived.objectName === 'string' ? numeric(archived.bytes) : NaN,
        numeric(report.freedBytes), numeric(report.availableBefore), numeric(report.availableAfter), domain === 'agent-outputs',
        pruned, numeric(result.prunedCount, pruned), result.prunePlanned === undefined ? 0 : size(result.prunePlanned),
        numeric(result.prunedBytes, 0), numeric(result.prunePlannedBytes, 0), exitCode !== 0, !!report.error, result.reason === 'upload-failed')
      if (state === 0) throw new Error(`Invalid ${domain} report`)
      if (state === 1) throw new Error('Invalid agent-outputs prune report')
      if (state === 2) throw new Error(`${label} child exited with ${exitCode}`)
      const failure = state === 3
      const failures = failure ? { [domain]: result.reason ?? 'archive-failed' } : undefined
      // Disabled and preflight-failure reports may precede home inspection.
      const homes = report.homes ?? [], removedDirectories = report.removedDirectories ?? []
      if (domain === 'codex-sessions' && (!Array.isArray(homes) || !homes.every(home =>
        home && typeof home.lane === 'string' && typeof home.home === 'string' && count(home.filesBefore) && count(home.bytesBefore) && count(home.bytesAfter)
        && (home.skipped === undefined || typeof home.skipped === 'string'))
        || !Array.isArray(removedDirectories) || !removedDirectories.every(path => typeof path === 'string'))) {
        throw new Error('Invalid Codex sessions report')
      }
      const summary: AgentOutputsSummary | CodexSessionsSummary = {
        ...(domain === 'codex-sessions' ? { homes, removedDirectories } : {}),
        ...(domain === 'agent-outputs' && (result.pruned !== undefined || result.prunePlanned !== undefined) ? { pruned: {
          count: result.prunedCount ?? result.pruned?.length ?? 0, bytes: result.prunedBytes ?? 0,
          planned: result.prunePlanned?.length ?? 0, plannedBytes: result.prunePlannedBytes ?? 0
        } } : {}),
        freedBytes: report.freedBytes, deleted: result.deletedCount ?? result.deleted.length,
        skipped: !failure && result.reason ? { [domain]: result.reason } : {},
        ...(failures ? { failures } : {}),
        availableBefore: report.availableBefore, availableAfter: report.availableAfter, dryRun: !!options.dryRun,
        reportPath: options.dryRun || report.disabled ? null : join(host.retentionDirectory(), `${domain}-latest.json`),
        planned: result.planned.length, plannedBytes: count(result.plannedBytes) ? result.plannedBytes! : 0,
        kept: result.keptCount ?? result.kept.length, deferred: count(result.deferred) ? result.deferred! : 0, failed: result.failed.length,
        archive: archived ? { bucket: archived.bucket, prefix: archived.prefix, objectName: archived.objectName, bytes: archived.bytes } : null
      }
      if (!options.dryRun && !report.disabled) {
        try { host.writePrivateJson(marker(), { at: Date.now(), source: options.source, freedBytes: report.freedBytes, prefix: summary.archive?.prefix ?? null, ...(failures ? { failures } : {}) }) }
        catch (error) { logError(error) }
      }
      if (failures) logError(`Archive failed: ${failures[domain]}`)
      console.info(`[${domain}] source=${options.source} freed=${(summary.freedBytes / 1e9).toFixed(2)}GB deleted=${summary.deleted}${summary.pruned ? ` pruned=${summary.pruned.count}/${(summary.pruned.bytes / 1e9).toFixed(2)}GB` : ''} prefix=${summary.archive?.prefix ?? '-'} failed=${failures?.[domain] ?? '-'} skipped=${summary.skipped[domain] ?? '-'} available ${summary.availableBefore} → ${summary.availableAfter}`)
      return summary
    }
    try { return await (handle ? host.withAdmission(handle, work) : work()) }
    catch (error) { logError(error); return null }
  }
  /** An update refusal is a deferral, not an archive failure: sources stay and the next schedule retries. */
  function updateSkip(options: ArchiveOptions): AgentOutputsSummary {
    let available = 0
    try { const stats = statfsSync(host.dataPath()); available = stats.bavail * stats.bsize } catch { /* Report zero when unmeasurable. */ }
    return { ...(domain === 'codex-sessions' ? { homes: [], removedDirectories: [] } : {}), freedBytes: 0, deleted: 0, skipped: { [domain]: 'updater-busy' }, availableBefore: available, availableAfter: available,
      dryRun: !!options.dryRun, reportPath: null, planned: 0, plannedBytes: 0, kept: 0, deferred: 0, failed: 0, archive: null }
  }
  type Flight = { dryRun: boolean; stop: AbortController; signal: AbortSignal; promise: Promise<AgentOutputsSummary | null> }
  let inFlight: Flight | null = null
  async function run(options: ArchiveOptions): Promise<AgentOutputsSummary | null> {
    const dryRun = !!options.dryRun
    try {
      for (;;) {
        const previous: Flight | null = inFlight
        const action = policy.schedule(!!spec.lifetime?.aborted || !!previous?.signal.aborted, !!previous, previous?.dryRun === dryRun)
        if (action === 0) return null
        if (!previous) break
        if (action === 2) return await previous.promise
        // A refused real run must not block a dry run. A stop cancels both.
        try { await previous.promise }
        catch (error) { if (!host.isUpdateAdmissionError(error)) throw error }
        if (previous.signal.aborted) return null
      }
      const stop = new AbortController()
      const signal = spec.lifetime ? AbortSignal.any([stop.signal, spec.lifetime]) : stop.signal
      // Publish before calling any potentially reentrant host capability.
      const { promise, resolve, reject } = Promise.withResolvers<AgentOutputsSummary | null>()
      const current = { dryRun, stop, signal, promise }
      inFlight = current
      archive(options, signal).then(resolve, error => signal.aborted ? resolve(null) : reject(error))
      try { return await promise }
      finally { if (inFlight === current) inFlight = null }
    } catch (error) {
      // Shared admission still preserves each caller's refusal contract.
      if (!host.isUpdateAdmissionError(error) || options.source === 'host') throw error
      logError('skipped: update in progress')
      return updateSkip(options)
    }
  }

  /** Stop for a person-requested update; the next run recovers the upload journal. */
  async function stopForUpdate(): Promise<void> {
    const running = inFlight
    running?.stop.abort()
    // runChild settles on close, then the host releases the reservation.
    await running?.promise.catch(() => {})
  }

  return { marker, run, stopForUpdate }
}

export function createAgentOutputsService<Admission extends object>(host: AgentOutputsHost<Admission>, script: string, profile: () => AgentOutputsProfile = () => ({}), lifetime?: AbortSignal) {
  return createArchiveService(host, { domain: 'agent-outputs', script, lifetime, profileArgs: () => profileArgs(profile()) })
}

export function createCodexSessionsService<Admission extends object>(host: CodexSessionsHost<Admission>, script: string, profile: () => AgentOutputsProfile = () => ({}), lifetime?: AbortSignal) {
  const service = createArchiveService(host, { domain: 'codex-sessions', script, lifetime, homes: true,
    profileArgs: () => profileArgs({ hostLabel: profile().hostLabel }) })
  return { ...service, run: service.run as (options: ArchiveOptions) => Promise<CodexSessionsSummary | null> }
}

export function activate(context: { features: { register(id: string, implementation: object): void }; onDispose(dispose: () => void): void; profile?(): Readonly<Record<string, unknown>> }): void {
  const lifetime = new AbortController()
  const profile = () => context.profile?.() ?? {}
  context.onDispose(() => lifetime.abort())
  context.features.register('agent-outputs', {
    createService: <T extends object>(host: AgentOutputsHost<T>) =>
      createAgentOutputsService(host, join(__dirname, 'bin', 'agent-outputs.mjs'), profile, lifetime.signal)
  })
  context.features.register('codex-sessions', {
    createService: <T extends object>(host: CodexSessionsHost<T>) =>
      createCodexSessionsService(host, join(__dirname, 'bin', 'codex-sessions.mjs'), profile, lifetime.signal)
  })
}
