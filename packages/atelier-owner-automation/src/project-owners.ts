import type Database from 'better-sqlite3'
import type { OwnerPolicyHost } from '@atelier-main/owner-policy-host'
export function createProjectOwners(host:OwnerPolicyHost){
const { createLoopOwnerRows, RESERVED_OWNER_HANDLE } = host['__owner_create']
const { defaultMetricsFor } = host['__owner_metrics']
const { projectOwnerHandle, projectOwnerId } = host['__project_owners']


const NAME_CHARS = 40

const HANDLE_CHARS = 24


/** The loop text of a project's owner; the project's own brief and checkout carry the rest. */
const projectOwnerLoop = (projectName: string): string =>
  `Own the "${projectName}" project: answer the user about it, keep its tasks moving and coordinate its work. Your sessions start in the project's working directory.`


/** A free handle for a project's owner: its ASCII name slug, numbered on a clash. */

/** The owner Atelier created for a project, in any status, or null. */

/** The project Atelier created this owner for, or null. */


/**
 * Creates the owner of every active standard project that never had one.
 * Returns the new owners' ids. A project keeps its first owner for good: an
 * archived one stays archived and is not replaced. Persona and avatar drafting
 * start in the background, as for owners.create.
 */
function seedProjectOwners(db: Database.Database, now = Date.now()): string[] {
  const missing = db.prepare(`SELECT id, name FROM projects p WHERE kind='standard' AND status='active'
    AND NOT EXISTS (SELECT 1 FROM project_owners po WHERE po.project_id=p.id) ORDER BY sort_order, created_at, id`).all() as Array<{ id: string; name: string }>
  const created: string[] = []
  for (const project of missing) {
    const ownerId = db.transaction(() => {
      // Re-checked inside the write lock: a concurrent sweep may have just created it.
      if (projectOwnerId(db, project.id)) return null
      const ownerId = createLoopOwnerRows(db, {
        name: `${project.name} 負責人`.slice(0, NAME_CHARS), handle: projectOwnerHandle(db, project.name),
        loop: projectOwnerLoop(project.name), projectId: project.id, scope: 'loop', metrics: defaultMetricsFor('loop')
      }, now)
      db.prepare('INSERT INTO project_owners (project_id, owner_id, created_at) VALUES (?, ?, ?)').run(project.id, ownerId, now)
      return ownerId
    }).immediate()
    if (ownerId) created.push(ownerId)
  }
  if (created.length) {
    // One persona run at a time, in project order, as before the move.
    void (async () => { for (const ownerId of created) await host.draftCreatedOwner(ownerId) })()
      .catch(error => console.error('[owners] project owner persona draft failed:', error))
  }
  return created
}
return { projectOwnerLoop, seedProjectOwners }
}
