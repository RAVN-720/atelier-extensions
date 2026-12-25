import { bootstrapPolicy } from './owners'
import type Database from 'better-sqlite3'
import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { OwnerAutomationHost } from '@atelier-main/owner-automation-host'
import type { Delivery, MonitorCreateInput, OwnerMonitor, ScriptTarget, TaskTarget } from '@atelier-main/owner-monitors'
import type { OwnerTaskState } from '@atelier-main/owner-task-state'

// Older hosts would kill an unlimited script on the first tick.
export function scriptTimeout(value: unknown, limits: { minTimeoutMinutes?: number; timeoutMinutes: number }, ErrorType: new (message: string) => Error): number {
  const min = limits.minTimeoutMinutes ?? 1
  if (typeof value !== 'number' || !bootstrapPolicy.monitor_timeout(value, min, limits.timeoutMinutes)) {
    throw new ErrorType(min === 0
      ? 'script.timeoutMinutes must be a positive safe integer or 0 for no timeout'
      : `script.timeoutMinutes must be a whole number from ${min} to ${limits.timeoutMinutes}`)
  }
  return value
}

/** A persisted task or script monitor advances its trigger cursor before dispatching any effect. */
export function createMonitors(host: OwnerAutomationHost['monitors']) {
  const { client, ValidationError, ownerReceipt, requestIdOf,
    monitorView, objectInput, only, text, readOwnerMonitor, OWNER_MONITOR_LIMITS,
    launchScript, stageArrival, kickOwnerMonitors, startOwnerMonitors, ownerMonitorTick } = host
  const TASK_STATES: OwnerTaskState[] = ['done', 'canceled', 'failed', 'waiting', 'active', 'missing']

  function taskTargetOf(raw: unknown): TaskTarget {
    const input = objectInput(raw, 'task'); only(input, ['taskId', 'states', 'stageNodeId', 'repeat'])
    const states = input.states === undefined ? [] : input.states
    if (!Array.isArray(states) || states.some(state => !TASK_STATES.includes(state as OwnerTaskState))) throw new ValidationError(`task.states must list states from ${TASK_STATES.join(', ')}`)
    const stageNodeId = input.stageNodeId === undefined || input.stageNodeId === null ? null : text(input.stageNodeId, 'task.stageNodeId', 200)
    if (!states.length && !stageNodeId) throw new ValidationError('task needs states, stageNodeId or both')
    if (input.repeat !== undefined && typeof input.repeat !== 'boolean') throw new ValidationError('task.repeat must be a boolean')
    return { kind: 'task', taskId: text(input.taskId, 'task.taskId', 200), states: [...new Set(states as OwnerTaskState[])], stageNodeId, repeat: input.repeat === true }
  }

  function scriptTargetOf(raw: unknown): ScriptTarget {
    const input = objectInput(raw, 'script'); only(input, ['command', 'cwd', 'timeoutMinutes', 'on'])
    const cwd = text(input.cwd, 'script.cwd', 1000)
    let directory = false
    try { directory = isAbsolute(cwd) && statSync(cwd).isDirectory() } catch { /* reported below */ }
    if (!directory) throw new ValidationError('script.cwd must be an absolute path to an existing directory')
    const timeoutMinutes = scriptTimeout(input.timeoutMinutes, OWNER_MONITOR_LIMITS, ValidationError)
    const on = input.on ?? 'exit'
    if (on !== 'exit' && on !== 'success' && on !== 'failure') throw new ValidationError('script.on must be exit, success or failure')
    return { kind: 'script', command: text(input.command, 'script.command', OWNER_MONITOR_LIMITS.command), cwd, timeoutMinutes, on }
  }

  /** The creating turn must be live in an Atelier Owner chat or run conversation; the monitor answers to that conversation. */
  function requireLiveOwnerTurn(db: Database.Database, sourceTurnId: string): string {
    const row = db.prepare(`SELECT t.conversation_id AS conversationId FROM chat_turns t
      JOIN conversations c ON c.id=t.conversation_id AND c.rail_turn_id=t.id
      WHERE t.id=? AND t.completed_at IS NULL AND t.interrupted_at IS NULL
        AND (t.conversation_id IN (SELECT conversation_id FROM owner_chats WHERE owner_id='atelier')
          OR t.conversation_id IN (SELECT conversation_id FROM owner_runs WHERE owner_id='atelier'))`).get(sourceTurnId) as { conversationId: string } | undefined
    if (!row) throw new ValidationError('sourceTurnId must be the Atelier Owner turn that is running now ($ATELIER_CHAT_TURN_ID)')
    return row.conversationId
  }

  function createMonitor(raw: MonitorCreateInput) {
    const input = objectInput(raw); only(input, ['requestId', 'sourceTurnId', 'note', 'delivery', 'task', 'script'])
    const requestId = requestIdOf(input.requestId)
    if (input.delivery !== 'same_session' && input.delivery !== 'new_session') throw new ValidationError('delivery must be same_session or new_session')
    if ((input.task === undefined) === (input.script === undefined)) throw new ValidationError('Give exactly one of task or script')
    const target = input.task !== undefined ? taskTargetOf(input.task) : scriptTargetOf(input.script)
    const payload = { sourceTurnId: text(input.sourceTurnId, 'sourceTurnId', 200), delivery: input.delivery as Delivery, note: text(input.note, 'note', OWNER_MONITOR_LIMITS.note), target }
    const db = client(), now = Date.now()
    const id = db.transaction(() => ownerReceipt(db, 'owner.monitor.create', requestId, payload, () => {
      const conversationId = requireLiveOwnerTurn(db, payload.sourceTurnId)
      const active = (db.prepare("SELECT count(*) AS n FROM owner_monitors WHERE owner_id='atelier' AND status='active'").get() as { n: number }).n
      if (active >= OWNER_MONITOR_LIMITS.active) throw new ValidationError(`At most ${OWNER_MONITOR_LIMITS.active} active monitors; cancel one with owner.monitor.cancel first`)
      let cursor: OwnerMonitor['cursor'] = {}
      if (target.kind === 'task') {
        const task = db.prepare('SELECT workflow_id AS workflowId FROM tasks WHERE id=?').get(target.taskId) as { workflowId: string | null } | undefined
        if (!task) throw new ValidationError(`Task ${target.taskId} does not exist`)
        if (target.stageNodeId && !db.prepare('SELECT 1 FROM workflow_nodes WHERE id=? AND workflow_id=?').get(target.stageNodeId, task.workflowId)) {
          throw new ValidationError(`stageNodeId ${target.stageNodeId} is not a node of this task's workflow (see task.workflowState)`)
        }
        // No last state: a task already in a watched state fires at the first check.
        cursor = { task: { lastState: null, stageSeenAt: target.stageNodeId ? stageArrival(db, target.taskId, target.stageNodeId, true) : 0 } }
      }
      const monitorId = crypto.randomUUID()
      db.prepare(`INSERT INTO owner_monitors (id, owner_id, request_id, status, conversation_id, source_turn_id, delivery, note, target, cursor, fired, created_at, updated_at)
        VALUES (?, 'atelier', ?, 'active', ?, ?, ?, ?, ?, ?, 0, ?, ?)`)
        .run(monitorId, requestId, conversationId, payload.sourceTurnId, payload.delivery, payload.note, JSON.stringify(target), JSON.stringify(cursor), now, now)
      return { refs: { monitorId }, result: monitorId }
    }, refs => refs.monitorId, now)).immediate()
    if (target.kind === 'script') launchScript(db, id, now)
    else kickOwnerMonitors()
    return monitorView(db, readOwnerMonitor(db, id)!)
  }

  return { startOwnerMonitors, tickMonitors: ownerMonitorTick, createMonitor }
}
