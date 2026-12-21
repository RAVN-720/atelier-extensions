import { SOURCE, linkMatches, unavailable } from './import.mjs'

const writebackFields = 'gid,completed,workspace.gid,memberships.project.gid'

/**
 * Imported tasks whose rule has writeback on, waiting to be completed in Asana.
 * The rule must still exist, be enabled and use the account that imported the
 * task; a rule edited onto another account never writes with the new one. A
 * task a comment brought in belongs to someone else and is never completed.
 */
export function writebackCandidates(state) {
  const rules = new Map(state.rules.map(rule => [rule.id, rule]))
  return Object.entries(state.ownership).flatMap(([taskGid, entry]) => {
    const rule = rules.get(entry.ruleId)
    if (!entry.taskId || entry.pending || entry.mention || entry.writtenBackAt || !rule?.enabled || !rule.writeback || rule.accountId !== entry.accountId) return []
    return [{ taskGid, entry, rule }]
  })
}

/**
 * Completes the original Asana task of each done Atelier task, and nothing
 * else. Import skips completed and linked tasks, so the write cannot start an
 * import loop; `writtenBackAt` makes a retry a no-op, and an already complete
 * Asana task is recorded without writing.
 */
export async function writeBack({ state, clientFor, call, store, counts }) {
  const candidates = writebackCandidates(state)
  if (!candidates.length) return
  const links = new Map((await call('external.links', { source: SOURCE, externalIds: candidates.map(row => row.taskGid) }))
    .map(link => [link.externalId, link]))
  for (const { taskGid, entry, rule } of candidates) {
    counts.checked++
    const task = await call('task.get', { id: entry.taskId })
    if (task?.id !== entry.taskId || task.status !== 'done') continue
    const link = links.get(taskGid)
    if (!linkMatches(link, entry.atelierProjectId) || link.taskId !== entry.taskId) { counts.outOfScope++; continue }
    const asana = clientFor(entry.accountId)
    if (!asana) { counts.failed++; continue }
    try {
      const live = await asana.get(`/tasks/${taskGid}`, { opt_fields: writebackFields })
      const inScope = live?.gid === taskGid && live.workspace?.gid === entry.workspaceGid
        && (!rule.projectGid || live.memberships?.some(row => row?.project?.gid === rule.projectGid))
      if (!inScope) { counts.outOfScope++; continue }
      if (live.completed === true) counts.alreadyComplete++
      else {
        const written = await asana.put(`/tasks/${taskGid}`, { completed: true }, { opt_fields: 'gid,completed' })
        if (written?.gid !== taskGid || written.completed !== true) throw new Error('Asana did not confirm completion')
        counts.completed++
      }
      await store.update(current => {
        const row = current.ownership[taskGid]
        if (row?.taskId === entry.taskId) row.writtenBackAt = Date.now()
      })
    } catch (error) {
      if (unavailable(error)) { counts.unavailable++; continue }
      counts.failed++
      if (Number.isInteger(error?.status)) counts.httpStatus = error.status
    }
  }
}
