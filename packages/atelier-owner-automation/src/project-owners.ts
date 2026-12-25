import type Database from 'better-sqlite3'
import type { OwnerPolicyHost } from '@atelier-main/owner-policy-host'
import { bootstrapPolicy } from './owners'

export function createProjectOwners(host: OwnerPolicyHost) {
const { createLoopOwnerRows } = host.__owner_create
const { defaultMetricsFor, insertBuiltinMetric } = host.__owner_metrics
const { projectOwnerHandle, projectOwnerId } = host.__project_owners
const { PROMPT_METRICS } = host.__prompt_score_store
const { OWNER_PROJECT } = host.__atelier_owner
const { efficiencyMetricRules } = host.__efficiency_metrics
const NAME_CHARS = bootstrapPolicy.owner_limit(5)

/** The loop text of a project's owner; the project's own brief and checkout carry the rest. */
const projectOwnerLoop = (projectName: string): string =>
  `Own the "${projectName}" project: answer the user about it, keep its tasks moving and coordinate its work. Your sessions start in the project's working directory.`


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
const PROMPTS_HANDLE = 'prompts'

/** Short on purpose; how the owner works lives in docs/prompts-owner.md. */
const PROMPTS_LOOP = `Keep every instruction Atelier's agents receive scored and fixed. Operating doc: docs/prompts-owner.md in the Atelier source checkout.
- Read \`promptScore.latest\` and fix the highest-impact findings first.
- Edit DB layers (node goals and roles, workflow descriptions, project rules) directly with \`workflow.nodeUpdate\`, \`workflow.update\` or \`project.update\`.
- Send fixes to code and repo files as \`owners.dispatch\` tasks on a development workflow. Name each finding's source and target.
- Edit the daemon host's ~/.codex/AGENTS.md and ~/.claude/CLAUDE.md directly, after saving a timestamped backup next to the file.
- Record each change with \`changeRecord.create\` (category instructions, expectedEffect naming the metric you expect to move).
- Move a rule instead of losing it: name its new home in the change record, or say why it is no longer needed.`


const DISPATCH_HANDLE = 'dispatch'

const LEGACY_DISPATCH_LOOP = "Raise delivered work per unit of quota across Atelier's workflows. Read `efficiency.report` daily. Own repeated execution errors and extract verified scripts, stage instructions or skills using docs/workflow-friction.md in the Atelier source checkout and existing wakes. You may change workflow stage nodes (runtime, model, fallback model, goal) with `workflow.nodeUpdate`, and the tier routing descriptions of the tier workflows with `workflow.update`. Record every change with `changeRecord.create` (category 'workflow', expectedEffect naming the metric you expect to move) before or right after making it. Never edit measurement files (MEASUREMENT_PATHS) or the price table. Judge a change only after its cell has at least 5 delivered tasks."

const DISPATCH_LOOP = LEGACY_DISPATCH_LOOP
  .replace('per unit of quota', 'per million tokens (uncached input + output)')
  .replace('efficiency.report', 'efficiency.tokens')
  .replace('Never edit measurement files (MEASUREMENT_PATHS) or the price table.', 'Never edit measurement files (MEASUREMENT_PATHS). Quota percent is for alerts and gates only; never judge efficiency by it or by prices.')


/** Upgrade once, retaining samples and the user's later manual choices. The transaction makes a restart safe. */
function upgradeDispatchMetrics(db: Database.Database, now = Date.now()): void {
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM efficiency_meta WHERE key='dispatch_metrics_v2'").get()) return
    const owner = db.prepare('SELECT id, loop FROM owners WHERE handle=?').get(DISPATCH_HANDLE) as { id: string; loop: string } | undefined
    if (!owner) return
    const retire = db.prepare("UPDATE owner_metrics SET status='retired' WHERE owner_id=? AND kind='builtin' AND key=? AND status='active'")
    for (const key of efficiencyMetricRules().RETIRED_EFFICIENCY_METRICS) retire.run(owner.id, key)
    for (const key of efficiencyMetricRules().EFFICIENCY_METRICS) {
      if (!db.prepare("SELECT 1 FROM owner_metrics WHERE owner_id=? AND kind='builtin' AND key=? AND status IN ('active','proposed')").get(owner.id, key)) {
        insertBuiltinMetric(db, owner.id, key, null, now)
      }
    }
    if (owner.loop === LEGACY_DISPATCH_LOOP) db.prepare('UPDATE owners SET loop=?, updated_at=? WHERE id=?').run(DISPATCH_LOOP, now, owner.id)
    db.prepare("INSERT INTO efficiency_meta (key, value) VALUES ('dispatch_metrics_v2', ?)").run(String(now))
  })()
  upgradeDispatchPointsV2(db, now)
}


/** Points per million tokens moves to work points v2 once, as a new metric: the v1 metric is
 * retired with its samples kept, so the two series are never compared as one. */
function upgradeDispatchPointsV2(db: Database.Database, now: number): void {
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM efficiency_meta WHERE key='dispatch_metrics_points_v2'").get()) return
    const owner = db.prepare('SELECT id FROM owners WHERE handle=?').get(DISPATCH_HANDLE) as { id: string } | undefined
    if (!owner) return
    const retired = db.prepare("UPDATE owner_metrics SET status='retired' WHERE owner_id=? AND kind='builtin' AND key=? AND status IN ('active','proposed')").run(owner.id, efficiencyMetricRules().POINTS_V1_METRIC)
    const key = 'eff_points_v2_per_mtok' as const
    if (retired.changes && !db.prepare("SELECT 1 FROM owner_metrics WHERE owner_id=? AND kind='builtin' AND key=? AND status IN ('active','proposed')").get(owner.id, key)) {
      insertBuiltinMetric(db, owner.id, key, null, now)
    }
    db.prepare("INSERT INTO efficiency_meta (key, value) VALUES ('dispatch_metrics_points_v2', ?)").run(String(now))
  })()
}



// Both built-ins preserve an archived owner. Only dispatch has a preferred
// project identity that may disambiguate duplicate Atelier project names.
function seedBuiltIn(db: Database.Database, handle: typeof DISPATCH_HANDLE | typeof PROMPTS_HANDLE, now: number) {
  if (db.prepare('SELECT 1 FROM owners WHERE handle=?').get(handle)) return null
  const dispatch = handle === DISPATCH_HANDLE
  const ownerId = db.transaction(() => {
    const preferred = dispatch ? OWNER_PROJECT.id : null
    const rows = db.prepare('SELECT id FROM projects WHERE name=? ORDER BY (id=?) DESC LIMIT 2')
      .all(dispatch ? OWNER_PROJECT.name : 'Atelier', preferred) as Array<{ id: string }>
    const projectId = bootstrapPolicy.project_match(rows.length, preferred !== null && rows[0]?.id === preferred) ? rows[0].id : null
    return createLoopOwnerRows(db, {
      name: dispatch ? '派工效率' : '指令品質', handle, loop: dispatch ? DISPATCH_LOOP : PROMPTS_LOOP, projectId, scope: 'loop',
      metrics: dispatch ? efficiencyMetricRules().EFFICIENCY_METRICS : PROMPT_METRICS
    }, now)
  })()
  void host.draftCreatedOwner(ownerId).catch(error => console.error(`[owners] ${handle} owner persona draft failed:`, error))
  return ownerId
}

function seedPromptsOwner(db: Database.Database, now = Date.now()) {
  return seedBuiltIn(db, PROMPTS_HANDLE, now)
}

function seedDispatchOwner(db: Database.Database, now = Date.now()): string | null {
  return db.transaction(() => {
    const created = seedBuiltIn(db, DISPATCH_HANDLE, now)
    if (created || !db.prepare("SELECT 1 FROM efficiency_meta WHERE key='dispatch_project_cleared'").get()) {
      const updated = db.prepare("UPDATE owners SET project_id=NULL WHERE handle='dispatch' AND kind='loop'").run()
      if (updated.changes) db.prepare("INSERT OR IGNORE INTO efficiency_meta (key,value) VALUES ('dispatch_project_cleared',?)").run(String(now))
    }
    return created
  })()
}

return {
  projectOwnerLoop, seedProjectOwners, PROMPTS_HANDLE, PROMPTS_LOOP, seedPromptsOwner,
  DISPATCH_HANDLE, LEGACY_DISPATCH_LOOP, DISPATCH_LOOP, upgradeDispatchMetrics, seedDispatchOwner
}
}
