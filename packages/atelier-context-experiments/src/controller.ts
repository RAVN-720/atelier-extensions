import type Database from 'better-sqlite3'
import type { ContextExperiment, ExperimentEnqueueInput, ExperimentRegisterInput, ExperimentScope, ExperimentMeasurement, ExperimentGuardrailEvaluation, ExperimentPrimaryEvaluation } from '@atelier-shared/contracts/context-experiments'
import type { ContextExperimentHost, ExperimentDeps } from '@atelier-main/context-experiments'
import { createVerdict } from './verdict'
/** One seeded experiment: an enqueue input, or a register input when `startedAt` says the switch
 * already went live. Each `switch` entry names a host switch constant (such as
 * `STAGE_OUTPUTS_WINDOW_ON_FILE`) or a switch file. */
export type SeedExperiment = Omit<ExperimentEnqueueInput, 'switch'> & { switch: string[]; startedAt?: number }

export interface ControllerOptions {
  profile(): Readonly<Record<string, unknown>>
  stops?: Set<() => void>
}
const noStop = () => {}
const NO_PROFILE: ControllerOptions = { profile: () => ({}) }
export function createController(host: ContextExperimentHost, options: ControllerOptions = NO_PROFILE) {
const { listContextExperiments, enqueueContextExperiment, registerContextExperiment, save, record, revert, applySwitch, switchState, overlaps, defaultDeps, startQueuedExperiment, recoverExperimentSwitches } = host
const { EXPERIMENT_RULES, describe, evaluateGuardrails, evaluatePrimary } = createVerdict(host.verdict)
const HOUR = 3_600_000, DAY = 24 * HOUR
const EXPERIMENT_TIMING = { firstSweepMs: 2 * 60_000, sweepMs: HOUR } as const
const HOLDING = ['running']
/** The last overlapping switch change before `at` (another experiment's start, or its revert):
 * the baseline begins there. Null when none, so the baseline cap applies. */
function baselineFor(db: Database.Database, exp: Pick<ContextExperiment, 'id' | 'scope'>, at: number): number | null {
  let last: number | null = null
  for (const other of listContextExperiments(db)) {
    if (other.id === exp.id || other.startedAt === null || !overlaps(other.scope, exp.scope)) continue
    for (const changed of [other.startedAt, other.status === 'reverted' ? other.settledAt : null]) {
      if (changed !== null && changed < at && (last === null || changed > last)) last = changed
    }
  }
  return last
}

const note = (exp: ContextExperiment, text: string): ContextExperiment => ({ ...exp, notes: [...exp.notes, text] })
const iso = (at: number) => new Date(at).toISOString()

async function startExperiment(db: Database.Database, exp: ContextExperiment, now: number, deps: ExperimentDeps): Promise<ContextExperiment> {
  const stamps = await deps.stamps()
  if (!host.active()) return exp
  return startQueuedExperiment(db, exp, stamps.experiment, now, deps)
}

const withVerdict = (exp: ContextExperiment, patch: Partial<ExperimentMeasurement>): ContextExperiment =>
  ({ ...exp, verdict: { primary: exp.verdict?.primary ?? null, guardrails: exp.verdict?.guardrails ?? null, ...patch } })

/** A running experiment's primary: keep at once when improved (watching starts, its scope frees
 * up), otherwise revert. Pending saves the progress. */
function settlePrimary(db: Database.Database, exp: ContextExperiment, now: number, deps: ExperimentDeps): ContextExperiment {
  const evaluation = evaluatePrimary(db, exp, baselineFor(db, exp, exp.startedAt!), now)
  let next = withVerdict(exp, { primary: evaluation })
  if (evaluation.primary.baselineContaminated && !exp.notes.some(n => n.includes('baselineContaminated'))) next = note(next, `${iso(now)} baselineContaminated: a group's baseline reached past the last overlapping switch change.`)
  if (evaluation.decision === 'pending') return save(db, next, now)
  if (evaluation.decision === 'keep') {
    next = { ...next, status: 'kept_watching', keptAt: now, watchFrom: next.watchFrom ?? next.startedAt }
    deps.log('kept', { id: exp.id })
    return record(db, next, 'kept', `${evaluation.reason} Guardrails are watched until each has ${EXPERIMENT_RULES.minEvents} events per side.`, now, now)
  }
  return revert(db, next, `${evaluation.decision}: ${evaluation.reason}`, now, deps, `實驗「${exp.title}」已自動回復，開關改回實驗前的狀態。\n${evaluation.reason}\n（experiment.get ${exp.id}）`)
}

/** The live numbers with progress toward the minimums (no decision is applied). */
function experimentInterim(db: Database.Database, exp: ContextExperiment, now = Date.now()): { primary?: ExperimentPrimaryEvaluation; guardrails?: ExperimentGuardrailEvaluation } | null {
  if (exp.startedAt === null) return null
  const baseline = baselineFor(db, exp, exp.startedAt)
  if (exp.status === 'running') return { primary: evaluatePrimary(db, exp, baseline, now) }
  if (exp.status === 'kept_watching') return { guardrails: evaluateGuardrails(db, exp, baseline, exp.watchFrom ?? exp.startedAt, now) }
  return null
}

// ─── Seed ────────────────────────────────────────────────────────────────────

/** Seeds come from the host's profile (`seedExperiments`); the package ships none. */
function seedExperiments(): Array<ExperimentEnqueueInput & { startedAt?: number }> {
  const seeds = options.profile().seedExperiments
  if (!Array.isArray(seeds)) return []
  const constants = host as unknown as Record<string, unknown>
  const file = (name: string) => typeof constants[name] === 'string' && /^[A-Z][A-Z0-9_]*_FILE$/.test(name) ? constants[name] as string : name
  return (seeds as SeedExperiment[]).filter(seed => seed && typeof seed.requestId === 'string' && Array.isArray(seed.switch))
    .map(seed => ({ ...seed, switch: seed.switch.map(file) }))
}

/** Idempotent by requestId: a seed that was canceled or settled is never recreated. A live
 * seed whose switch is not in effect waits for a later sweep. */
async function seedContextExperiments(db: Database.Database, now: number, deps: ExperimentDeps, active: () => boolean = host.active): Promise<void> {
  for (const seed of seedExperiments()) {
    if (!active()) return
    if (db.prepare('SELECT 1 FROM context_experiments WHERE request_id = ?').get(seed.requestId)) continue
    try {
      if (seed.startedAt !== undefined) await registerContextExperiment(db, seed as ExperimentRegisterInput, now, deps)
      else enqueueContextExperiment(db, seed, now)
    } catch (error) { deps.log('seed skipped', { slug: seed.slug, error: error instanceof Error ? error.message : String(error) }) }
  }
}

// ─── Sweep ───────────────────────────────────────────────────────────────────

/** Guardrails of every kept_watching experiment. A hard regression reverts the most recently
 * started overlapping watched experiment and restarts the others' windows; a soft one notifies
 * once per window; all guardrails sufficient (or the watch cap) ends the watch as kept. */
function watchGuardrails(db: Database.Database, now: number, deps: ExperimentDeps, stamp: string | null): void {
  const watching = listContextExperiments(db, 'kept_watching').map(exp => exp.measurementCommit === stamp ? exp
    // Counting code changed: compare only from now on.
    : save(db, note({ ...exp, measurementCommit: stamp, watchFrom: now }, `${iso(now)} experiment stamp ${exp.measurementCommit ?? 'unknown'} -> ${stamp ?? 'unknown'}; guardrail window restarted.`), now))
  const evaluations = new Map<string, ExperimentGuardrailEvaluation>()
  for (const exp of watching) {
    try { evaluations.set(exp.id, evaluateGuardrails(db, exp, baselineFor(db, exp, exp.startedAt!), exp.watchFrom ?? exp.startedAt!, now)) }
    catch (error) { deps.log('guardrails failed', { id: exp.id, error: error instanceof Error ? error.message : String(error) }) }
  }
  const handled = new Set<string>()
  const regressing = watching.filter(exp => evaluations.get(exp.id)?.hardRegressed.length).sort((a, b) => b.startedAt! - a.startedAt!)
  for (const seen of regressing) {
    if (handled.has(seen.id)) continue
    const group = watching.filter(exp => !handled.has(exp.id) && overlaps(exp.scope, seen.scope))
    const target = group.reduce((latest, exp) => exp.startedAt! > latest.startedAt! ? exp : latest)
    const hard = evaluations.get(seen.id)!.hardRegressed.join('; ')
    const attribution = target.id === seen.id ? '' : ` (measured on ${seen.slug}; the most recently started overlapping experiment is reverted)`
    try {
      revert(db, withVerdict(target, { guardrails: evaluations.get(target.id) ?? null }), `hard guardrail regressed: ${hard}${attribution}`, now, deps,
        `實驗「${target.title}」已自動回復：硬性指標變差。\n${hard}${attribution}\n（experiment.get ${target.id}）`)
    } catch (error) { deps.log('revert failed', { id: target.id, error: error instanceof Error ? error.message : String(error) }) }
    for (const exp of group) {
      handled.add(exp.id)
      if (exp.id !== target.id) save(db, note({ ...withVerdict(exp, { guardrails: evaluations.get(exp.id) ?? null }), watchFrom: now }, `${iso(now)} guardrail window restarted: overlapping ${target.slug} was reverted for ${hard}.`), now)
    }
  }
  for (const exp of watching) {
    const evaluation = evaluations.get(exp.id)
    if (handled.has(exp.id) || !evaluation) continue
    let next = withVerdict(exp, { guardrails: evaluation })
    for (const g of evaluation.guardrails.filter(g => g.regressed && g.class === 'soft')) {
      const key = `soft:${g.key}:${next.watchFrom}`
      if (next.notices.includes(key)) continue
      deps.notify(db, next, key, `實驗「${exp.title}」保留中，軟性指標變差，不會自動回復：\n${describe(g)}\n要回復請用 experiment.revert（experiment.get ${exp.id}）`, now)
      next = { ...next, notices: [...next.notices, key] }
    }
    if (evaluation.allSufficient) next = note({ ...next, status: 'kept', settledAt: now }, `${iso(now)} watch complete: every guardrail has enough events${evaluation.softRegressed.length ? `; soft regressions: ${evaluation.softRegressed.join('; ')}` : ''}.`)
    else if (now - (exp.keptAt ?? exp.startedAt!) >= EXPERIMENT_RULES.watchMaxDays * DAY) {
      const short = evaluation.guardrails.filter(g => !g.sufficient).map(g => g.key).join(', ')
      next = note({ ...next, status: 'kept', settledAt: now }, `${iso(now)} watch ended after ${EXPERIMENT_RULES.watchMaxDays} days; insufficient guardrails: ${short}.`)
    }
    save(db, next, now)
  }
}

/** One pass: seed; revert any running or watched experiment whose switch was changed outside the
 * queue; settle running primaries; watch kept guardrails; then start queued experiments in order.
 * A queued experiment that cannot start reserves its scope, so a later one never jumps ahead of
 * an overlapping earlier one. A keep frees its scope for the same sweep. */
let sweepEpoch = 0
let inFlight: Promise<void> | null = null
function sweepContextExperiments(db: Database.Database, now = Date.now(), deps: ExperimentDeps = defaultDeps): Promise<void> {
  if (inFlight) return inFlight
  const epoch = sweepEpoch
  const active = () => host.active() && epoch === sweepEpoch
  const guarded = { ...deps, stamps: async () => {
    const stamps = await deps.stamps()
    if (!active()) throw new Error('Experiment scheduler stopped')
    return stamps
  } }
  inFlight = runSweep(db, now, guarded, active).finally(() => { inFlight = null })
  return inFlight
}
async function runSweep(db: Database.Database, now: number, deps: ExperimentDeps, active: () => boolean): Promise<void> {
  if (!active()) return
  recoverExperimentSwitches(db, deps)
  await seedContextExperiments(db, now, deps, active)
  if (!active()) return
  const stamps = await deps.stamps()
  if (!active()) return
  for (const exp of [...listContextExperiments(db, 'running'), ...listContextExperiments(db, 'kept_watching')]) {
    const state = switchState(exp, deps.dir())
    if (state === 'on') continue
    const reason = `switch changed outside the queue (${exp.switch.files.join(', ')} now ${state})`
    try { revert(db, exp, reason, now, deps, `實驗「${exp.title}」的開關被手動改動，已記為回復。\n${reason}\n（experiment.get ${exp.id}）`) }
    catch (error) { deps.log('revert failed', { id: exp.id, error: error instanceof Error ? error.message : String(error) }) }
  }
  // Unknown provenance never authorizes an automatic verdict or a new sample.
  if (!stamps.experiment) return
  for (const exp of listContextExperiments(db, 'running')) {
    const current = exp.measurementCommit === stamps.experiment ? exp
      : save(db, note({ ...exp, measurementCommit: stamps.experiment }, `${iso(now)} experiment stamp ${exp.measurementCommit ?? 'unknown'} -> ${stamps.experiment ?? 'unknown'}.`), now)
    try { settlePrimary(db, current, now, deps) }
    catch (error) { deps.log('primary failed', { id: exp.id, error: error instanceof Error ? error.message : String(error) }) }
  }
  watchGuardrails(db, now, deps, stamps.experiment)
  const reserved: ExperimentScope[] = listContextExperiments(db).filter(e => HOLDING.includes(e.status)).map(e => e.scope)
  for (const exp of listContextExperiments(db, 'queued')) {
    const blocked = reserved.some(scope => overlaps(scope, exp.scope))
    reserved.push(exp.scope)
    if (blocked) continue
    if (!active()) return
    try { await startExperiment(db, exp, now, deps) }
    catch (error) { deps.log('start failed', { id: exp.id, error: error instanceof Error ? error.message : String(error) }) }
  }
}

let started = false
/** Daemon only: hourly, single-flight, unref'd. */
function startContextExperiments(getDb: () => Database.Database): () => void {
  if (started || !host.active()) return noStop
  started = true
  let stopped = false, busy = false, timer: ReturnType<typeof setTimeout> | undefined
  const loop = async () => {
    if (stopped || busy) return
    busy = true
    try { await sweepContextExperiments(getDb(), Date.now()) }
    catch (error) { console.warn('[context-experiments] sweep failed:', error instanceof Error ? error.message : error) }
    finally {
      busy = false
      if (!stopped) { timer = setTimeout(() => void loop(), EXPERIMENT_TIMING.sweepMs); timer.unref() }
    }
  }
  timer = setTimeout(() => void loop(), EXPERIMENT_TIMING.firstSweepMs); timer.unref()
  const stop = () => {
    if (stopped) return
    stopped = true
    sweepEpoch++
    clearTimeout(timer)
    options.stops?.delete(stop)
    started = false
  }
  options.stops?.add(stop)
  return stop
}

return { baselineFor, experimentInterim, seedContextExperiments, sweepContextExperiments, startContextExperiments }
}
