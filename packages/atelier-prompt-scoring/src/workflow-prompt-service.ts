import type Database from 'better-sqlite3'
import type { Decide } from './contracts'
import type { Corpus } from './prompt-corpus'
import { scorePassSize, scoreOrder, createScorePass, viewedMs, retainView, revisit, scorableScope, confirmPrompt, memoryTokenLimit, parseConfirmReply, PROMPT_SCORE_LIMITS, type ConfirmJudge, type PointerChecks, type RequestBudget } from './prompt-scorer'
import { MAX_FALSE_POSITIVES, runPlaceCalibration, type PlaceCalibration } from './workflow-prompt-calibration'
import { parsePlaceReply, placePrompt, scorePrompt, type PassStop, type PlaceJudge, type PromptScoreDeps } from './workflow-prompt-score'
import { WORKFLOW_PROMPT_SCORER_VERSION } from './workflow-prompt-rules'
import type { WorkflowPromptHost, PromptModel, PromptKind, StoredPrompt, ProposalRow, ScoreContext } from './contracts'

export const VIEWED_MS = viewedMs
export const viewedPrompts = new Map<string, number>()
export const policy = {
  judge: { available: true },
  scoringNow: new Set<string>(),
  noteViewed(key: string, now = Date.now()) {
    const last = viewedPrompts.get(key) ?? 0
    viewedPrompts.delete(key)
    viewedPrompts.set(key, now)
    for (const [old, at] of viewedPrompts) {
      if (retainView(now - at, viewedPrompts.size)) break
      viewedPrompts.delete(old)
    }
    return revisit(now - last)
  },
  scorable(db: Database.Database, prompt: StoredPrompt, { workflowId, nodeId }: { workflowId: string | null; nodeId: string | null }) {
    if (!scorableScope(!!workflowId, !!prompt.text.trim(), prompt.kind === 'skill', !!nodeId)) return false
    if (!db.prepare("SELECT 1 FROM workflows WHERE id = ? AND status = 'active' AND origin = 'library'").get(workflowId)) return false
    return prompt.kind !== 'step' || !!db.prepare("SELECT 1 FROM workflow_nodes WHERE id = ? AND assignee_type IN ('claude', 'codex')").get(prompt.id)
  }
}

export interface ScoreJob { kind: PromptKind; id: string; readonly prompt: StoredPrompt; nodeId: string | null; proposal: ProposalRow | null; viewed: boolean; inputSha: string }

export function createWorkflowPromptService(host: WorkflowPromptHost) {
  const { ownerDateOf, readOwnerState, writeOwnerState, decideWithJev, instructionCorpus, tokenLimit, promptServiceWake, returnDaily, runPromptModel, takeDaily, proposedText, contextInputSha, contextOf, scoreContexts, targetKey, workflowPromptScoring, readPrompt, requirePrompt, pointerChecks } = host
const {judge:promptJudge,scoringNow}=policy
const scorable=(db:Database.Database,prompt:StoredPrompt,nodeId:string|null)=>policy.scorable(db,prompt,contextOf(db,prompt,nodeId))
/**
 * Scores and translates prompts in the background (docs/workflow-prompts.md). The
 * queue is what differs from its stored score, so a restart forgets nothing. It
 * shares the corpus scorer's daily requests and leaves the corpus its part.
 */

const PROMPT_SERVICE = {
  tickMs: 60_000, wakeMs: 1_500, settleMs: 60_000, retryMs: 10 * 60_000, perPass: 4, triedPerPass: scorePassSize, corpusMs: 10 * 60_000,
  /** Requests of the day left to the corpus scorer: by the queue, and by a prompt someone is looking at. */
  reserve: 20, viewedReserve: 5,
  placeCallsPerDay: 6, confirmCallsPerDay: 6,
  /** A prompt that could not be finished waits this long, then twice that, up to a day; without a lane to ask, always this long. */
  attemptMs: 10 * 60_000, attemptMaxMs: 24 * 60 * 60_000, laneMs: 30 * 60_000,
  /** Refused requests in a row before the service itself waits. */
  failuresInARow: 2, backoffMs: 30 * 60_000
} as const
const CALIBRATION_KEY = 'workflow-prompt:calibration', BACKOFF_KEY = 'workflow-prompt:jev-backoff'

/**
 * The corpus' daily requests (prompt-score.ts JEV_BUDGET): the same counter, after its daily run and down to a
 * reserve. Its backoff is respected and never written; a failure here waits under a key of its own.
 */
function sharedBudget(db: Database.Database, now: number, reserve: number = PROMPT_SERVICE.reserve): RequestBudget {
  const day = `prompt-score:jev-day:${ownerDateOf(now)}`
  return {
    take() {
      if (!host.active() || now < (readOwnerState<number>(db, 'prompt-score:jev-backoff') ?? 0) || now < (readOwnerState<number>(db, BACKOFF_KEY) ?? 0) || !corpusRanToday(db, now)) return false
      const count = readOwnerState<number>(db, day) ?? 0
      if (count >= PROMPT_SCORE_LIMITS.requestsPerDay - reserve) return false
      writeOwnerState(db, day, count + 1)
      return true
    },
    // Counted per prompt by the pass, which decides when the service itself waits.
    failed() {}
  }
}
const corpusRanToday = (db: Database.Database, now: number) =>
  !!db.prepare("SELECT 1 FROM prompt_score_runs WHERE date = ? AND (',' || trigger || ',') LIKE '%,daily,%'").get(ownerDateOf(now))

/** One call of a second judge, under a daily cap and backoff of its own: the corpus' contradiction judge keeps its calls. */
async function judgeCall<T>(db: Database.Database, now: number, name: 'place' | 'confirm', perDay: number, stop: PassStop | undefined, call: () => Promise<Record<string, T>>): Promise<Record<string, T>> {
  const backoff = `workflow-prompt:${name}-backoff`, until = readOwnerState<number>(db, backoff) ?? 0
  const waits = (next: number) => { if (stop) { stop.reason = 'lane'; stop.closed = true; stop.until = next } return {} }
  if (!host.active() || !host.confirmAllowed()) return waits(now + PROMPT_SERVICE.laneMs)
  if (now < until) return waits(until)
  if (!takeDaily(db, name, perDay, now)) return waits(nextDay(now))
  try {
    const answers = await call()
    if (!Object.keys(answers).length) writeOwnerState(db, backoff, now + PROMPT_SERVICE.backoffMs)
    return answers
  } catch (error) {
    // A blocked lane asked nothing.
    if (host.isBlocked(error)) returnDaily(db, name, now)
    else console.error(`[workflow-prompts] the ${name} judge failed:`, error)
    writeOwnerState(db, backoff, now + PROMPT_SERVICE.backoffMs)
    return waits(now + PROMPT_SERVICE.backoffMs)
  }
}
/** The start of the next owner day (the host zone), when the daily calls are back. */
const nextDay = (now: number) => {
  const today = ownerDateOf(now)
  let before = now, after = now + 60 * 60_000
  while (ownerDateOf(after) === today) { before = after; after += 60 * 60_000 }
  while (after - before > 1) { const mid = Math.floor((before + after) / 2); if (ownerDateOf(mid) === today) before = mid; else after = mid }
  return after
}
/** The second layer judge. */
const placeJudge = (db: Database.Database, now: number, run: PromptModel = runPromptModel): PlaceJudge => (rows, stop) =>
  judgeCall(db, now, 'place', PROMPT_SERVICE.placeCallsPerDay, stop, async () => parsePlaceReply(await run({ purpose: 'workflow-prompt-place', model: 'sonnet', prompt: placePrompt(rows), timeoutMs: 3 * 60_000 }), rows.map(row => row.id)))
/** The corpus' second contradiction judge (its prompt and its reading of the answer), on this service's own calls. */
const contradictionJudge = (db: Database.Database, now: number, run: PromptModel = runPromptModel, stop?: PassStop): ConfirmJudge => pairs =>
  judgeCall(db, now, 'confirm', PROMPT_SERVICE.confirmCallsPerDay, stop, async () => parseConfirmReply(await run({ purpose: 'workflow-prompt-confirm', model: 'sonnet', prompt: confirmPrompt(pairs), timeoutMs: 3 * 60_000 }), pairs.map(pair => pair.id)))

/** Judged layering counts only while the calibration of this scorer version passed; until one ran it is only shown. */
const latestPlaceCalibration = (db: Database.Database) => readOwnerState<PlaceCalibration>(db, CALIBRATION_KEY)
function layeringCounts(db: Database.Database): boolean {
  const result = latestPlaceCalibration(db)
  return !!result && result.version === WORKFLOW_PROMPT_SCORER_VERSION && result.missing === 0 && result.falsePositives <= MAX_FALSE_POSITIVES
}
/** `workflowPrompt.calibrate` (native host only): asks the real judges once and records what they said. */
async function calibratePlaces(db: Database.Database, decide: Decide = decideWithJev, run: PromptModel = runPromptModel, now = Date.now()): Promise<PlaceCalibration> {
  const result = await runPlaceCalibration(decide, async rows => parsePlaceReply(await run({ purpose: 'workflow-prompt-place', model: 'sonnet', prompt: placePrompt(rows), timeoutMs: 3 * 60_000 }), rows.map(row => row.id)), WORKFLOW_PROMPT_SCORER_VERSION, now)
  writeOwnerState(db, CALIBRATION_KEY, result)
  return result
}


const attemptNode = (job: Pick<ScoreJob, 'proposal' | 'nodeId' | 'kind'>) => job.proposal ? 'proposal' : job.kind === 'skill' ? job.nodeId ?? '' : ''

// The lazy loader should retain only this job's fields and the database, never the scan's maps.
function queuedJob(db: Database.Database, kind: PromptKind, id: string, nodeId: string | null,
  viewed: boolean, inputSha: string, at: number, tried: number): ScoreJob & { at: number; tried: number } {
  return { kind, id, get prompt() { return requirePrompt(db, { kind, id }) },
    nodeId, proposal: null, viewed, inputSha, at, tried }
}

/**
 * What waits for a score: proposals, then what someone has open, then the prompts whose text or surroundings changed,
 * newest write first. The complete queue remains available for inspection. A scheduled pass selects only its leading jobs.
 */
function scoreQueue(db: Database.Database, now = Date.now(), passOnly = false): ScoreJob[] {
  const attempts = new Map<string, { sha: string; nextAt: number }>()
  for (const row of db.prepare('SELECT kind, target_id AS id, node_id AS nodeId, input_sha AS sha, next_at AS nextAt FROM prompt_score_attempts')
    .iterate() as Iterable<{ kind: PromptKind; id: string; nodeId: string; sha: string; nextAt: number }>) {
    attempts.set(`${row.kind}:${row.id}:${row.nodeId}`, { sha: row.sha, nextAt: row.nextAt })
  }
  /** When a prompt that was tried as it is now may be tried again; 0 = it was not. */
  const again = (kind: PromptKind, id: string, node: string, sha: string) => { const row = attempts.get(`${kind}:${id}:${node}`); return row?.sha === sha ? row.nextAt : 0 }
  const waits = (kind: PromptKind, id: string, node: string, sha: string) => now < again(kind, id, node, sha)
  // Resolve eligibility using small identity rows. A scheduled pass never
  // fetches a proposal body it cannot try or retains the rest of the queue.
  const proposals: ScoreJob[] = []
  const detail = db.prepare('SELECT * FROM prompt_proposals WHERE id=?')
  const candidates = db.prepare(`SELECT id, kind, target_id, node_id, base_rev FROM prompt_proposals
    WHERE state = 'ready' AND score_after IS NULL ORDER BY created_at DESC`)
  for (const row of candidates.iterate() as Iterable<Pick<ProposalRow, 'id' | 'kind' | 'target_id' | 'node_id' | 'base_rev'>>) {
    if (waits(row.kind, row.target_id, 'proposal', row.id)) continue
    const prompt = readPrompt(db, row.kind, row.target_id)
    if (!prompt || prompt.rev !== row.base_rev || !scorable(db, prompt, row.node_id)) continue
    proposals.push({ kind: row.kind, id: row.target_id, prompt, nodeId: contextOf(db, prompt, row.node_id).nodeId,
      proposal: detail.get(row.id) as ProposalRow, viewed: true, inputSha: row.id })
    if (passOnly && proposals.length === PROMPT_SERVICE.triedPerPass) return proposals
  }
  const remaining = PROMPT_SERVICE.triedPerPass - proposals.length
  const offer = passOnly ? createScorePass() : null
  const stored = new Map<string, string>()
  for (const row of db.prepare('SELECT kind, target_id AS id, node_id AS nodeId, input_sha AS sha FROM prompt_scores')
    .iterate() as Iterable<{ kind: PromptKind; id: string; nodeId: string; sha: string }>) {
    stored.set(`${row.kind}:${row.id}:${row.nodeId}`, row.sha)
  }
  const written = db.prepare('SELECT MAX(created_at) AS at FROM prompt_revisions WHERE kind = ? AND target_id = ?')
  const jobs: Array<ScoreJob & { at: number; tried: number }> = []
  const add = (context: ScoreContext, kind: PromptKind, id: string, text: string, nodeId: string | null) => {
    if (!text.trim()) return
    const node = kind === 'skill' ? nodeId ?? '' : '', inputSha = contextInputSha(context, kind, id, text, nodeId)
    if (stored.get(`${kind}:${id}:${node}`) === inputSha || waits(kind, id, node, inputSha)) return
    const at = (written.get(kind, id) as { at: number | null }).at ?? 0
    if (now - at < PROMPT_SERVICE.settleMs) return
    const viewedAt = viewedPrompts.get(targetKey(kind, id, nodeId))
    const viewed = viewedAt !== undefined && now - viewedAt < VIEWED_MS
    const tried = again(kind, id, node, inputSha)
    const slot = offer ? offer(tried, viewed, at, remaining) : jobs.length + 1
    if (!slot) return
    jobs.splice(slot - 1, 0, queuedJob(db, kind, id, nodeId, viewed, inputSha, at, tried))
    if (offer && jobs.length > remaining) jobs.pop()
  }
  const active = new Set<string>()
  for (const id of db.prepare("SELECT id FROM workflows WHERE status = 'active' AND origin = 'library'").pluck().iterate() as Iterable<string>) active.add(id)
  for (const context of scoreContexts(db).values()) {
    if (!active.has(context.workflowId)) continue
    add(context, 'workflow', context.workflowId, context.prompt, null)
    for (const step of context.steps) if (step.assignee === 'claude' || step.assignee === 'codex') add(context, 'step', step.id, step.goal, step.id)
    for (const skill of context.skills) add(context, 'skill', skill.id, skill.text, skill.nodeId)
  }
  // What was tried and could not be finished goes last, longest waiting first: it must not keep the rest from their turn.
  if (!offer) jobs.sort((a, b) => scoreOrder(a.tried, a.viewed, a.at, b.tried, b.viewed, b.at))
  return [...proposals, ...jobs]
}

/** Score one job and keep the result; false when a verdict is still missing. */
async function runScoreJob(job: ScoreJob, deps: PromptScoreDeps, now = Date.now()): Promise<boolean> {
  const { db } = deps, { prompt, nodeId, proposal, inputSha } = job, key = targetKey(prompt.kind, prompt.id, nodeId)
  const text = proposal ? proposedText(db, proposal) : prompt.text
  if (text === null) return true
  if (!proposal) scoringNow.add(key)
  try {
    const result = await scorePrompt(prompt, nodeId, deps, text, now, host)
    if (!result) return false
    const current = readPrompt(db, prompt.kind, prompt.id)
    if (!current || current.rev !== prompt.rev || !host.active()) return true
    if (proposal) { db.prepare("UPDATE prompt_proposals SET score_after = ? WHERE id = ? AND state = 'ready' AND base_rev = ?").run(result.score.total, proposal.id, prompt.rev); return true }
    // The prompt may be gone by now; its scores went with it.
    const scope = contextOf(db, current, nodeId)
    const context = scope.workflowId ? scoreContexts(db).get(scope.workflowId) : undefined
    if (!context || contextInputSha(context, current.kind, current.id, current.text, nodeId) !== inputSha) return true
    db.prepare('INSERT OR REPLACE INTO prompt_scores (kind, target_id, node_id, input_sha, text, score, issues, scored_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(prompt.kind, prompt.id, prompt.kind === 'skill' ? nodeId ?? '' : '', inputSha, text, JSON.stringify(result.score), JSON.stringify(result.issues), now)
    db.prepare('UPDATE prompt_revisions SET score = ? WHERE kind = ? AND target_id = ? AND rev = ?').run(result.score.total, prompt.kind, prompt.id, prompt.rev)
    return true
  } finally { scoringNow.delete(key) }
}


/** The system, project and global blocks of the corpus, kept between passes: a pass reads the workflow's own texts live. */
let kept: { db: Database.Database; at: number; corpus: Promise<Corpus> } | null = null
function passCorpus(db: Database.Database, now: number): Promise<Corpus> {
  if (!kept || kept.db !== db || now - kept.at >= PROMPT_SERVICE.corpusMs) {
    const corpus = instructionCorpus(db)
    kept = { db, at: now, corpus }
    corpus.catch(() => { if (kept?.corpus === corpus) kept = null })
  }
  return kept.corpus
}
async function scoreDeps(db: Database.Database, now: number): Promise<PromptScoreDeps> {
  let decide: Decide | null
  decide = host.defaultDecide()
  promptJudge.available = !!decide
  return { db, corpus: await passCorpus(db, now), decide, confirm: null, placeJudge: null, budget: sharedBudget(db, now), tokens: memoryTokenLimit(tokenLimit(db).get()), pointers: await pointerChecks(), layeringCounts: layeringCounts(db) }
}

/** A prompt that could not be finished waits; what it is scored on changing forgets that. */
function noteAttempt(db: Database.Database, job: ScoreJob, { reason, until }: PassStop, now: number): void {
  const node = attemptNode(job)
  const before = db.prepare('SELECT attempts FROM prompt_score_attempts WHERE kind = ? AND target_id = ? AND node_id = ? AND input_sha = ?').get(job.kind, job.id, node, job.inputSha) as { attempts: number } | undefined
  const attempts = (before?.attempts ?? 0) + (reason === 'lane' ? 0 : 1)
  // The lane's own reset, so nothing asks before it can be answered.
  const wait = reason === 'lane' ? Math.max(60_000, (until ?? now + PROMPT_SERVICE.laneMs) - now) : Math.min(PROMPT_SERVICE.attemptMaxMs, PROMPT_SERVICE.attemptMs * 2 ** (attempts - 1))
  db.prepare('INSERT OR REPLACE INTO prompt_score_attempts (kind, target_id, node_id, input_sha, attempts, next_at) VALUES (?, ?, ?, ?, ?, ?)').run(job.kind, job.id, node, job.inputSha, attempts, now + wait)
}
const breathe = () => new Promise<void>(resolve => setImmediate(resolve))

/**
 * One pass over the queue. Only the day's requests stop it; a prompt that cannot be finished waits on its own and the
 * next one is tried, up to a number per pass. Once a second judge's lane is closed, no prompt of the pass asks it again.
 * Two refused requests in a row are the judge's trouble: the service waits, under its own key.
 */
async function scorePass(db: Database.Database, now = Date.now(), deps?: PromptScoreDeps, queue: readonly ScoreJob[] = workflowPromptScoring() ? scoreQueue(db, now, true) : []): Promise<number> {
  // Nothing to ask with yet today: the corpus is not read for nothing either.
  if (!host.active() || !workflowPromptScoring() || !queue.length || (!deps && !corpusRanToday(db, now))) return 0
  const used = deps ?? await scoreDeps(db, now), stop: PassStop = { reason: null, closed: false }
  let done = 0, failures = 0
  for (const job of queue.slice(0, PROMPT_SERVICE.triedPerPass)) {
    if (done >= PROMPT_SERVICE.perPass) break
    // Everything cached makes a score pure computation: the daemon answers between two of them.
    await breathe()
    if (!host.active()) break
    stop.reason = null
    const own = deps ? { ...used, stop } : { ...used, stop, confirm: contradictionJudge(db, now, runPromptModel, stop), placeJudge: placeJudge(db, now), budget: sharedBudget(db, now, job.viewed ? PROMPT_SERVICE.viewedReserve : PROMPT_SERVICE.reserve) }
    let finished = false
    try { finished = await runScoreJob(job, own, now) } catch (error) { console.error(`[workflow-prompts] scoring ${job.kind} ${job.id} failed:`, error) }
    if (finished) {
      done++
      failures = 0
      db.prepare('DELETE FROM prompt_score_attempts WHERE kind = ? AND target_id = ? AND node_id = ?').run(job.kind, job.id, attemptNode(job))
      continue
    }
    // Read again: the judges write it through the closure.
    const reason = stop.reason as PassStop['reason']
    if (reason === 'budget') break
    noteAttempt(db, job, stop, now)
    if (reason === 'failed' && ++failures >= PROMPT_SERVICE.failuresInARow) { writeOwnerState(db, BACKOFF_KEY, now + PROMPT_SERVICE.backoffMs); break }
  }
  return done
}

let started = false
/** Periodic and woken by writes and views; daemon only. Interrupted 優化 runs fail first. */
function startWorkflowPromptService(): () => void {
  if (started) return () => {}
  started = true
  
  let stopped = false, scoring = false, retryAt = 0, timer: ReturnType<typeof setTimeout> | undefined
  const tell = () => { try { host.changed() } catch { /* The next read shows it. */ } }
  const score = async () => {
    if (scoring || Date.now() < retryAt) return
    scoring = true
    try {
      const queue = workflowPromptScoring() ? scoreQueue(host.database(), Date.now(), true) : [], done = await scorePass(host.database(), Date.now(), undefined, queue)
      if (done) tell()
      // Nothing it needs comes back within a minute.
      retryAt = queue.length && !done ? Date.now() + PROMPT_SERVICE.retryMs : 0
    } catch (error) { console.error('[workflow-prompts] scoring failed:', error); retryAt = Date.now() + PROMPT_SERVICE.retryMs }
    finally { scoring = false }
  }
  const timers = new Set<ReturnType<typeof setTimeout>>()
  /** A wake already due is not pushed back by the next one. */
  const waker = (work: () => Promise<void>) => {
    let due: ReturnType<typeof setTimeout> | undefined
    return () => { if (stopped || due) return
      const timer = setTimeout(() => { due = undefined; timers.delete(timer); if (!stopped) void work() }, PROMPT_SERVICE.wakeMs)
      timer.unref()
      timers.add(due = timer)
    }
  }
  const tick = () => { timer = setTimeout(() => { if (stopped) return; void score(); tick() }, PROMPT_SERVICE.tickMs); timer.unref() }
  // Something new is looked at or written: what could not be finished before may be tried again.
  const wake = waker(() => { retryAt = 0; return score() })
  promptServiceWake.score = wake
  tick()
  return () => { stopped = true; started = false; clearTimeout(timer); for (const due of timers) clearTimeout(due); if (promptServiceWake.score === wake) promptServiceWake.score = () => undefined }
}

return { PROMPT_SERVICE, sharedBudget, placeJudge, contradictionJudge, latestPlaceCalibration, layeringCounts, calibratePlaces, scoreQueue, runScoreJob, scorePass, startWorkflowPromptService }
}
