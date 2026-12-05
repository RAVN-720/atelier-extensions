import type Database from 'better-sqlite3'
import type { OwnerPolicyHost } from '@atelier-main/owner-policy-host'
export function createDispatchOwner(host:OwnerPolicyHost){
const { OWNER_PROJECT } = host['__atelier_owner']
const { createLoopOwnerRows } = host['__owner_create']
const { efficiencyMetricRules } = host['__efficiency_metrics']
const { insertBuiltinMetric } = host['__owner_metrics']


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



/** The Atelier project's id, or null when it is missing or ambiguous. */
function atelierProjectId(db: Database.Database): string | null {
  const rows = db.prepare('SELECT id FROM projects WHERE name=?').all(OWNER_PROJECT.name) as Array<{ id: string }>
  if (rows.some(row => row.id === OWNER_PROJECT.id)) return OWNER_PROJECT.id
  return rows.length === 1 ? rows[0].id : null
}


/** Creates the @dispatch efficiency owner once, unless a dispatch owner exists in any status
 * (an archived one stays archived). Returns the new owner's id, or null when nothing was created.
 * Persona and avatar drafting start in the background, as for owners.create. */
function seedDispatchOwnerBase(db: Database.Database, now = Date.now()): string | null {
  if (db.prepare('SELECT 1 FROM owners WHERE handle=?').get(DISPATCH_HANDLE)) return null
  const ownerId = db.transaction(() => createLoopOwnerRows(db,
    { name: '派工效率', handle: DISPATCH_HANDLE, loop: DISPATCH_LOOP, projectId: atelierProjectId(db), scope: 'loop', metrics: efficiencyMetricRules().EFFICIENCY_METRICS }, now))()
  // Lazy: owners-handlers imports owners.ts, which calls this from its sweep.
  void host.draftCreatedOwner(ownerId).catch(error => console.error('[owners] dispatch owner persona draft failed:', error))
  return ownerId
}
function seedDispatchOwner(db:Database.Database,now=Date.now()):string|null {
 return db.transaction(()=>{const created=seedDispatchOwnerBase(db,now)
 if(created||!db.prepare("SELECT 1 FROM efficiency_meta WHERE key='dispatch_project_cleared'").get()) {
 const updated=db.prepare("UPDATE owners SET project_id=NULL WHERE handle='dispatch' AND kind='loop'").run()
 if(updated.changes)db.prepare("INSERT OR IGNORE INTO efficiency_meta (key,value) VALUES ('dispatch_project_cleared',?)").run(String(now))
 }return created})()
}
return { DISPATCH_HANDLE, LEGACY_DISPATCH_LOOP, DISPATCH_LOOP, upgradeDispatchMetrics, seedDispatchOwner }
}
