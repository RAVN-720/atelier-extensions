import { constants, openSync, readSync, closeSync, fstatSync, realpathSync } from 'node:fs'
import { open, readdir, realpath, lstat } from 'node:fs/promises'
import { join, isAbsolute, resolve } from 'node:path'
import { appendEvidence, incidentPolicy } from './assessment'
import type { WorkflowIncidentHost } from '@atelier-main/workflow-incident-host'
import type { IncidentDatabase, IncidentEnd } from '@atelier-main/workflow-incident-types'

export const NATIVE_INCIDENT_SCOPE_VERSION = 1

export function createNativeScope(dataPath: () => string) {
  let header: Buffer | undefined
  const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  const canonicalDirectory = (path: string) => {
    try { return realpathSync(path) } catch { return resolve(path) }
  }

  interface NativeIncidentScope {
    sessionId: string | null
    cwd: string | null
    excluded: boolean
    reason?: string
  }

  /** Scope comes from runtime metadata, never from quoted dialogue or task titles. */
  function nativeMetadataScope(value: unknown): NativeIncidentScope {
    const metadata = record(value)
    const sessionId = typeof metadata.id === 'string' && metadata.id ? metadata.id : typeof metadata.session_id === 'string' && metadata.session_id ? metadata.session_id : null
    const cwd = typeof metadata.cwd === 'string' ? metadata.cwd : null
    const helperDirectory = join(dataPath(), 'helper')
    const helper = !!cwd && isAbsolute(cwd) && (resolve(cwd) === resolve(helperDirectory)
      || canonicalDirectory(cwd) === canonicalDirectory(helperDirectory))
    const reason = incidentPolicy.nativeReason(metadata.thread_source === 'subagent',
      !!record(metadata.source).subagent, !!metadata.parent_thread_id, helper)
    return { sessionId, cwd, excluded: !!reason,
      ...(reason === 1 ? { reason: 'Native child session is outside incident monitoring scope' }
        : reason === 2 ? { reason: 'Atelier internal helper session is outside incident monitoring scope' } : {}) }
  }

  /** One bounded metadata read upgrades old cursors/queue entries without replaying
   * their dialogue. Unknown, missing or identity-mismatched headers do not prove an
   * exclusion. No symlinked rollout, tool output, prompt or filename is used as scope evidence. */
  function readNativeIncidentScope(path: string, expectedSessionId: string | null): NativeIncidentScope | null {
    let fd: number | undefined
    try {
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
      if (!fstatSync(fd).isFile()) return null
      const bytes = header ??= Buffer.alloc(incidentPolicy.headerBytes)
      const count = readSync(fd, bytes, 0, bytes.length, 0)
      const newline = bytes.subarray(0, count).indexOf(10)
      if (newline < 0) return null
      const event = record(JSON.parse(bytes.subarray(0, newline).toString('utf8')))
      if (event.type !== 'session_meta') return null
      const scope = nativeMetadataScope(event.payload)
      if (!incidentPolicy.provesScope(!!scope.sessionId, !!expectedSessionId, scope.sessionId === expectedSessionId)) return null
      return scope
    } catch { return null }
    finally {
      header?.fill(0)
      if (fd !== undefined) closeSync(fd)
    }
  }

  /** Also fences helper ends already queued by an older daemon before Jev runs. */
  function nativeIncidentExclusion(end: IncidentEnd): string | undefined {
    if (end.source !== 'codex') return undefined
    return readNativeIncidentScope(end.locator, end.sessionId)?.reason
  }

  return { nativeMetadataScope, readNativeIncidentScope, nativeIncidentExclusion }
}

const enum EventAction { Metadata = 1, Start = 2, Failure = 4, Message = 8, Command = 16, Mcp = 32, End = 64 }

export interface IncidentCursor {
  offset: number
  identity: string
  sessionId: string | null
  turnId: string | null
  history: string
  current: string
  incomplete: boolean
  droppingLine?: boolean
  excluded?: boolean
  sourceCwd?: string | null
  scopeVersion?: number
  providerRateLimited?: boolean
}
export const newIncidentCursor = (identity: string): IncidentCursor => ({ offset: 0, identity, sessionId: null, turnId: null, history: '', current: '', incomplete: false })

export function createIncidentDecoder(host: WorkflowIncidentHost, scope: ReturnType<typeof createNativeScope>) {
  const { redactIncidentText } = host.provenance
  const { isProviderRateLimit } = host.policy
  const { nativeMetadataScope } = scope
  const { tag, action, visible, terminal } = incidentPolicy

  const record = (v: unknown): Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
  const text = (v: unknown) => typeof v === 'string' ? v : ''

  function append(cursor: IncidentCursor, value: string) {
    const updated = appendEvidence(cursor.current, redactIncidentText(value))
    if (updated.clipped) cursor.incomplete = true
    cursor.current = updated.value
  }

  /** Explicit terminal records only. No "idle for N minutes" inference. */
  function consumeIncidentEvent(cursor: IncidentCursor, event: unknown, context: { host: string; path: string; since: number }): IncidentEnd | null {
    const e = record(event), p = record(e.payload)
    const item = record(p.item), code = item.exit_code ?? item.exitCode
    const flags = action(tag(e.type), tag(p.type), tag(p.role), tag(p.channel), tag(item.type), tag(item.status), typeof code === 'number' && code !== 0)
    if (flags & EventAction.Metadata) {
      const scope = nativeMetadataScope(p)
      cursor.sessionId = scope.sessionId
      cursor.sourceCwd = scope.cwd
      cursor.scopeVersion = NATIVE_INCIDENT_SCOPE_VERSION
      // Child tasks duplicate their parent's evidence and must not recursively
      // turn monitoring or repair work into another repair.
      cursor.excluded = scope.excluded
      return null
    }
    if (flags & EventAction.Start) {
      cursor.turnId = text(p.turn_id) || null
      cursor.current = ''; cursor.incomplete = false; cursor.providerRateLimited = false
    }
    if (flags & EventAction.Failure) {
      const envelope = e.type === 'error' ? e : p, failure = record(envelope.error)
      if (isProviderRateLimit(text(failure.message) || text(envelope.message) || text(envelope.error))) cursor.providerRateLimited = true
    }
    if (flags & EventAction.Message) {
      let body = '', separator = ''
      if (Array.isArray(p.content)) for (const raw of p.content) {
        const part = record(raw)
        if (visible(tag(part.type))) { body += separator + text(part.text); separator = '\n' }
      }
      // Injected machine instructions are not human intent or incident evidence.
      if (body && !body.startsWith('# AGENTS.md instructions') && !body.startsWith('<environment_context>')) append(cursor, `${p.role}: ${body}`)
    }
    if (flags & EventAction.Command) append(cursor, `Tool outcome: command exit=${code}; status=${text(item.status)}. Inspect source locator for details; arguments/output intentionally omitted.`)
    if (flags & EventAction.Mcp) append(cursor, 'Tool outcome: MCP call failed; inspect source locator.')
    if (!(flags & EventAction.End)) return null
    const turnId = text(p.turn_id) || cursor.turnId
    const endedAt = Date.parse(text(e.timestamp))
    const result = terminal(!!(turnId && cursor.sessionId), !!cursor.turnId && cursor.turnId !== turnId, !!cursor.excluded, endedAt, context.since)
    if (result < 0) cursor.incomplete = true
    if (result <= 0 || !turnId || !cursor.sessionId) return null
    const final = text(p.last_agent_message)
    if (final && !cursor.current.includes(final)) append(cursor, `final: ${final}`)
    const evidence = `${cursor.history ? `Earlier session context (bounded):\n${cursor.history}\n` : ''}Current execution:\n${cursor.current}`
    const end: IncidentEnd = { id: `codex:${context.host}:${cursor.sessionId}:${turnId}`, host: context.host, source: 'codex', sessionId: cursor.sessionId,
      turnId, endedAt, outcome: text(p.type), locator: context.path, evidence, incomplete: cursor.incomplete, providerRateLimited: cursor.providerRateLimited }
    cursor.history = appendEvidence(cursor.history, cursor.current, true).value
    cursor.current = ''; cursor.turnId = null
    return result === 2 ? end : null
  }

  return consumeIncidentEvent
}

export function createNativeDiscovery(host: WorkflowIncidentHost, scope: ReturnType<typeof createNativeScope>, consumeIncidentEvent: ReturnType<typeof createIncidentDecoder>) {
  const { enqueueIncidentEnd, incidentState, saveIncidentState, isIncidentSession } = host.store
  const { workflowSettings, workflowMayRun } = host.policy
  const { readNativeIncidentScope } = scope

  const enum Read { Pending = -1, Scope = -2 }
  /** Incremental bounded reads, with cursor+queue committed together. No watchers
   * or child processes are installed, and no source session is written. */
  async function discoverNativeIncidentEnds(db: IncidentDatabase, roots: string[], host: string, since: number) {
    const generation = workflowSettings(db, host).generation
    const active = () => workflowMayRun(db, host, generation)
    const paths: string[] = [], issues: string[] = [], seen = new Set<string>()
    const issue = (reason: string) => { if (issues.length < incidentPolicy.maxIssues) issues.push(reason) }
    async function walk(path: string): Promise<void> {
      for (const entry of await readdir(path, { withFileTypes: true })) {
        if (!active()) return
        if (entry.isDirectory()) await walk(join(path, entry.name))
        else if (entry.isFile() && entry.name.endsWith('.jsonl')) paths.push(join(path, entry.name))
      }
    }
    for (const root of roots) {
      if (!active()) break
      try { const path = await realpath(root); if (!seen.has(path)) { seen.add(path); await walk(path) } }
      catch { issue(`Source unavailable: ${root}`) }
    }
    let processed = 0, pending = 0
    // Resume scan after the previous path so one giant rollout cannot starve others.
    const last = incidentState<string>(db, `native-position:${host}`) ?? ''
    paths.sort((a, b) => Number(a <= last) - Number(b <= last) || a.localeCompare(b))
    // Local to this pass. Never retain file data on the detector or share
    // it across concurrent scans, and wipe it even on rollback or cancellation.
    let scratch: Buffer | undefined
    for (const path of paths) {
      if (!active()) break
      let dirty = 0
      try {
        const info = await lstat(path)
        if (!active()) break
        if (!info.isFile() || info.mtimeMs < since) continue
        const key = `file:${host}:${path}`, identity = `${info.dev}:${info.ino}`
        let cursor = incidentState<IncidentCursor>(db, key)
        if (!cursor || cursor.identity !== identity || info.size < cursor.offset) cursor = newIncidentCursor(identity)
        const remaining = info.size - cursor.offset, atEnd = info.size === cursor.offset
        let size = incidentPolicy.readPlan(processed, cursor.offset > 0 && cursor.scopeVersion !== NATIVE_INCIDENT_SCOPE_VERSION, atEnd, remaining)
        if (size === Read.Scope) {
          const scope = readNativeIncidentScope(path, cursor.sessionId)
          if (scope) {
            cursor.excluded = cursor.excluded || scope.excluded
            cursor.sourceCwd = scope.cwd
            cursor.scopeVersion = NATIVE_INCIDENT_SCOPE_VERSION
            saveIncidentState(db, key, cursor)
          } else issue(`Source scope metadata unavailable: ${path}`)
          processed++
          saveIncidentState(db, `native-position:${host}`, path)
          size = incidentPolicy.readPlan(processed, false, atEnd, remaining)
        }
        if (size === Read.Pending) { pending++; continue }
        if (size < 0) throw new RangeError('Invalid source offset')
        if (!size) continue
        const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
        let bytes: Buffer
        try {
          const opened = await file.stat()
          if (`${opened.dev}:${opened.ino}` !== identity) { issue('Source changed while opening'); continue }
          if (!scratch || scratch.length < size) scratch = Buffer.alloc(size)
          dirty = size
          const read = await file.read(scratch, 0, size, cursor.offset)
          bytes = scratch.subarray(0, read.bytesRead)
        } finally { await file.close() }
        if (!active()) break
        // Read up to the first end before opening a transaction. Chunks with
        // no terminal event still parse entirely outside the database lock.
        let consumed = 0
        const nextEnd = (): IncidentEnd | null => {
          for (;;) {
            const newline = bytes.indexOf(10, consumed)
            if (newline < 0) return null // leave partial UTF-8 for the next append
            const start = consumed
            consumed = newline + 1
            if (cursor.droppingLine) { cursor.droppingLine = false; cursor.incomplete = true; continue }
            let end: IncidentEnd | null
            try { end = consumeIncidentEvent(cursor, JSON.parse(bytes.toString('utf8', start, newline)), { host, path, since }) }
            catch { cursor.incomplete = true; continue }
            if (end) return end
          }
        }
        const first = nextEnd()
        db.transaction(() => {
          if (!active()) return
          // Save the queue and cursor together. Keep only the first and
          // current event instead of retaining all earlier session histories.
          for (let end = first; end; end = nextEnd()) {
            if (end.sessionId && workflowSettings(db, host).excludedSessionIds.includes(end.sessionId)) continue
            if (isIncidentSession(db, end.sessionId)) continue
            // Atelier owns its own durable completion even if its CLI emitted an earlier terminal event.
            if (db.prepare('SELECT 1 FROM chat_turns WHERE session_id=? LIMIT 1').get(end.sessionId)) continue
            if (db.prepare('SELECT 1 FROM task_stage_records WHERE session_id=? LIMIT 1').get(end.sessionId)) continue
            enqueueIncidentEnd(db, end)
          }
          if (incidentPolicy.oversize(consumed, bytes.length)) { consumed = bytes.length; cursor.droppingLine = true; cursor.incomplete = true; issue('Oversize source line omitted') }
          cursor.offset += consumed
          saveIncidentState(db, key, cursor)
          saveIncidentState(db, `native-position:${host}`, path)
        })()
        processed++
      } catch { issue(`Could not inspect source: ${path}`) }
      finally { if (dirty) scratch?.fill(0, 0, dirty) }
    }
    return { processed, pending, issues, checkedAt: Date.now() }
  }

  return discoverNativeIncidentEnds
}
