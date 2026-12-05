import { constants, openSync, readSync, closeSync, fstatSync, realpathSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type { IncidentEnd } from '@atelier-main/workflow-incident-types'

export const NATIVE_INCIDENT_SCOPE_VERSION = 1

export function createNativeScope(dataPath: () => string) {
  const dataDir = dataPath

  const HEADER_BYTES = 64 * 1024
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
    const child = metadata.thread_source === 'subagent' || !!record(metadata.source).subagent || !!metadata.parent_thread_id
    const helperDirectory = join(dataDir(), 'helper')
    const helper = !!cwd && isAbsolute(cwd) && (resolve(cwd) === resolve(helperDirectory)
      || canonicalDirectory(cwd) === canonicalDirectory(helperDirectory))
    return { sessionId, cwd, excluded: child || helper,
      ...(child ? { reason: 'Native child session is outside incident monitoring scope' }
        : helper ? { reason: 'Atelier internal helper session is outside incident monitoring scope' } : {}) }
  }

  /** One bounded metadata read upgrades old cursors/queue entries without replaying
   * their dialogue. Unknown, missing or identity-mismatched headers do not prove an
   * exclusion. No symlinked rollout, tool output, prompt or filename is used as scope evidence. */
  function readNativeIncidentScope(path: string, expectedSessionId: string | null): NativeIncidentScope | null {
    let fd: number | undefined
    try {
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
      if (!fstatSync(fd).isFile()) return null
      const bytes = Buffer.alloc(HEADER_BYTES)
      const count = readSync(fd, bytes, 0, bytes.length, 0)
      const newline = bytes.subarray(0, count).indexOf(10)
      if (newline < 0) return null
      const event = record(JSON.parse(bytes.subarray(0, newline).toString('utf8')))
      if (event.type !== 'session_meta') return null
      const scope = nativeMetadataScope(event.payload)
      if (!scope.sessionId || (expectedSessionId && scope.sessionId !== expectedSessionId)) return null
      return scope
    } catch { return null }
    finally { if (fd !== undefined) closeSync(fd) }
  }

  /** Also fences helper ends already queued by an older daemon before Jev runs. */
  function nativeIncidentExclusion(end: IncidentEnd): string | undefined {
    if (end.source !== 'codex') return undefined
    return readNativeIncidentScope(end.locator, end.sessionId)?.reason
  }

  return { nativeMetadataScope, readNativeIncidentScope, nativeIncidentExclusion }
}
