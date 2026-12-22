'use strict'

const valid = (ok, message = '請確認輸入內容與專案設定。') => {
  if (!ok) throw new Error(message)
}
/** Projects a route sent work to before and that still have some of it open. */
const earlier = (r) => (r.previous || []).filter((p) => !p.closed)
/** Null when the task or the project cannot be reached any more. */
function taskStatus(intake, projectId, taskId) {
  try {
    return intake.status({ projectId, taskId }).status
  } catch {
    return null
  }
}
const linked = (x) => x.state === 'linked' || x.state === 'done'

/**
 * Reports versions 1.6 and earlier kept for channel messages and mentions. Version 1.7 writes no new ones:
 * they stay as history, so a later reply in their thread reaches the task they opened, and so a project
 * with such a task keeps its intake access while that task is open.
 */
function createHistory({ db, intake }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS events(mid TEXT PRIMARY KEY, root TEXT NOT NULL, rev TEXT, deleted INTEGER, refs TEXT, stamp TEXT);
    CREATE INDEX IF NOT EXISTS by_thread ON events(root);
    CREATE TABLE IF NOT EXISTS cases(id TEXT PRIMARY KEY,mid TEXT,root TEXT,updated INTEGER,payload TEXT);
    CREATE INDEX IF NOT EXISTS by_message ON cases(mid);
    CREATE INDEX IF NOT EXISTS by_root ON cases(root);
  `)
  const decode = (rows) => rows.map((r) => JSON.parse(r.payload))
  const list = () => decode(db.prepare('SELECT payload FROM cases ORDER BY updated DESC').all())
  const inThread = db.prepare('SELECT payload FROM cases WHERE root=? ORDER BY updated DESC')
  /** The task an earlier report of this thread opened in a project, if it is still reachable. */
  function task(projectId, root, open) {
    return decode(inThread.all(root)).find(
      (x) =>
        x.projectId === projectId &&
        x.taskId &&
        x.state === 'linked' &&
        (open ? ['in_progress'] : ['done', 'in_progress']).includes(taskStatus(intake, projectId, x.taskId)),
    )?.taskId
  }
  /** Whether a channel's earlier reports still have an open task, or recent work, in a project. */
  const needs = (projectId, channel, recent) =>
    list().some(
      (x) =>
        x.projectId === projectId &&
        (x.routeKey || x.channel) === channel &&
        linked(x) &&
        (x.updatedAt >= recent ||
          (x.state === 'linked' && ['backlog', 'in_progress'].includes(taskStatus(intake, projectId, x.taskId)))),
    )
  const seen = db.prepare('SELECT 1 FROM events WHERE mid=?')
  /** Whether an earlier version already took this message in. */
  const known = (m) => !!seen.get([m.teamId, m.channel, m.ts].join(':'))
  return { list, task, needs, known }
}

module.exports = { createHistory, earlier, taskStatus, valid }
