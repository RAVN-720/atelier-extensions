import { constants } from 'node:fs'
import { open, readdir, realpath, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { newIncidentCursor, type IncidentCursor } from './evidence'
import { NATIVE_INCIDENT_SCOPE_VERSION, type createNativeScope } from './scope'
import type { createIncidentDecoder } from './evidence'
import type { WorkflowIncidentHost } from '@atelier-main/workflow-incident-host'
import type { IncidentDatabase, IncidentEnd } from '@atelier-main/workflow-incident-types'

export function createNativeDiscovery(host: WorkflowIncidentHost, scope: ReturnType<typeof createNativeScope>, consumeIncidentEvent: ReturnType<typeof createIncidentDecoder>) {
  const { enqueueIncidentEnd, incidentState, saveIncidentState, isIncidentSession } = host.store
  const { workflowSettings, workflowMayRun } = host.policy
  const { readNativeIncidentScope } = scope

  const READ_BYTES = 1024 * 1024
  /** Incremental bounded reads, with cursor+queue committed together. No watchers
   * or child processes are installed, and no source session is written. */
  async function discoverNativeIncidentEnds(db: IncidentDatabase, roots: string[], host: string, since: number) {
    const generation = workflowSettings(db, host).generation
    const active = () => workflowMayRun(db, host, generation)
    const paths: string[] = [], issues: string[] = [], seen = new Set<string>()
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
      catch { issues.push(`Source unavailable: ${root}`) }
    }
    let processed = 0, pending = 0
    // Resume scan after the previous path so one giant rollout cannot starve others.
    const last = incidentState<string>(db, `native-position:${host}`) ?? ''
    paths.sort((a, b) => Number(a <= last) - Number(b <= last) || a.localeCompare(b))
    for (const path of paths) {
      if (!active()) break
      try {
        const info = await lstat(path)
        if (!active()) break
        if (!info.isFile() || info.mtimeMs < since) continue
        const key = `file:${host}:${path}`, identity = `${info.dev}:${info.ino}`
        let cursor = incidentState<IncidentCursor>(db, key)
        if (!cursor || cursor.identity !== identity || info.size < cursor.offset) cursor = newIncidentCursor(identity)
        if (cursor.offset > 0 && cursor.scopeVersion !== NATIVE_INCIDENT_SCOPE_VERSION) {
          if (processed >= 8) { pending++; continue }
          const scope = readNativeIncidentScope(path, cursor.sessionId)
          if (scope) {
            cursor.excluded = cursor.excluded || scope.excluded
            cursor.sourceCwd = scope.cwd
            cursor.scopeVersion = NATIVE_INCIDENT_SCOPE_VERSION
            saveIncidentState(db, key, cursor)
          } else issues.push(`Source scope metadata unavailable: ${path}`)
          processed++
          saveIncidentState(db, `native-position:${host}`, path)
        }
        if (info.size === cursor.offset) continue
        if (processed >= 8) { pending++; continue }
        const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
        let bytes: Buffer
        try {
          const opened = await file.stat()
          if (`${opened.dev}:${opened.ino}` !== identity) { issues.push('Source changed while opening'); continue }
          bytes = Buffer.alloc(Math.min(READ_BYTES, info.size - cursor.offset))
          const read = await file.read(bytes, 0, bytes.length, cursor.offset); bytes = bytes.subarray(0, read.bytesRead)
        } finally { await file.close() }
        if (!active()) break
        const ends: IncidentEnd[] = []
        let consumed = 0, start = 0
        for (;;) {
          const newline = bytes.indexOf(10, start)
          if (newline < 0) break // leave incomplete UTF-8/JSON line for the next append
          const line = bytes.subarray(start, newline).toString('utf8')
          if (cursor.droppingLine) { cursor.droppingLine = false; cursor.incomplete = true }
          else {
            try { const end = consumeIncidentEvent(cursor, JSON.parse(line), { host, path, since }); if (end) ends.push(end) }
            catch { cursor.incomplete = true }
          }
          consumed = newline + 1; start = consumed
        }
        if (!consumed && bytes.length === READ_BYTES) { consumed = bytes.length; cursor.droppingLine = true; cursor.incomplete = true; issues.push('Oversize source line omitted') }
        cursor.offset += consumed
        db.transaction(() => {
          if (!active()) return
          for (const end of ends) {
            if (end.sessionId && workflowSettings(db, host).excludedSessionIds.includes(end.sessionId)) continue
            if (isIncidentSession(db, end.sessionId)) continue
            // Atelier owns its own durable completion even if its CLI emitted an earlier terminal event.
            if (db.prepare('SELECT 1 FROM chat_turns WHERE session_id=? LIMIT 1').get(end.sessionId)) continue
            if (db.prepare('SELECT 1 FROM task_stage_records WHERE session_id=? LIMIT 1').get(end.sessionId)) continue
            enqueueIncidentEnd(db, end)
          }
          saveIncidentState(db, key, cursor)
          saveIncidentState(db, `native-position:${host}`, path)
        })()
        processed++
      } catch { issues.push(`Could not inspect source: ${path}`) }
    }
    return { processed, pending, issues: issues.slice(0, 30), checkedAt: Date.now() }
  }

  return discoverNativeIncidentEnds
}
