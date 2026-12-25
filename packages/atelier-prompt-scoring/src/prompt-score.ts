import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import type { CalibrationResult, Decide, PromptScoreHost, PromptScoreRun } from './contracts'
import type { Corpus } from './prompt-corpus'
import { calibrationFixtures, runCalibration } from './prompt-calibration'
import {
  scoreSchedule, confirmPrompt, parseConfirmReply, scoreCorpus, snapshotRules, shrunkTokenLimit, SCORER_VERSION, PROMPT_SCORE_LIMITS, VERDICT_VERSIONS,
  type ConfirmJudge, type JudgementCache, type PointerChecks, type PromptScores, type RequestBudget, type TokenLimit
} from './prompt-scorer'

type PendingTriggers = Record<string, number>
export interface PromptScoreDeps<DB> {
  decide?: Decide | null
  corpus?: (db: DB) => Promise<Corpus>
  pointers?: PointerChecks
  confirm?: ConfirmJudge | null
}

export const PROMPT_SCORE_TIMING = { debounceMs: scoreSchedule.limit(0), tickMs: 60_000, firstTickMs: 45_000, dailyMinuteOfDay: scoreSchedule.limit(2), failureBackoffMs: scoreSchedule.limit(1), keepUnitsRuns: 3, manualDebounceMs: 60_000 } as const
const run = promisify(execFile)
async function gitChangedFiles(repo: string, from: string, to: string): Promise<string[]> {
  const { stdout } = await run('git', ['-C', repo, 'diff', '--name-only', `${from}..${to}`], { timeout: 15_000, maxBuffer: 1024 * 1024 })
  return stdout.split('\n').map(line => line.trim()).filter(Boolean)
}

export interface BundleOptions { commit?: string | null; repo?: string | null; changedFiles?: (repo: string, from: string, to: string) => Promise<string[]> }

/** `profile`: this extension's profile (context.profile()); `calibrationFixtures` there replaces the shipped calibration set. */
export interface PromptScoreOptions { profile?: () => Readonly<Record<string, unknown>> }

export function createPromptScoreService<DB extends object>(host: PromptScoreHost<DB>, options: PromptScoreOptions = {}) {
  const current = () => { if (!host.enabled()) throw new Error('Prompt scoring policy is unavailable') }
  const BUNDLE_KEY = 'prompt-score:bundle-commit'
  const FAILED_KEY = 'prompt-score:failed-at'
  const TOKENS_KEY = 'prompt-score:jev-tokens'
  const CALIBRATION_KEY = 'prompt-score:calibration'
  /** Jev and the second judge each have their own daily cap and backoff: a failure of one never pauses the other. */
  const JEV_BUDGET: BudgetKeys = { dayKey: now => `prompt-score:jev-day:${host.ownerDateOf(now)}`, backoffKey: 'prompt-score:jev-backoff', perDay: PROMPT_SCORE_LIMITS.requestsPerDay }
  const CONFIRM_BUDGET: BudgetKeys = { dayKey: now => `prompt-score:confirm-day:${host.ownerDateOf(now)}`, backoffKey: 'prompt-score:confirm-backoff', perDay: PROMPT_SCORE_LIMITS.confirmCallsPerDay }

  function judgementCache(db: DB): JudgementCache {
    return {
      get: (kind, key) => host.getVerdict(db, kind, key, VERDICT_VERSIONS[kind]),
      set: (kind, key, verdict) => host.putVerdict(db, kind, key, VERDICT_VERSIONS[kind], verdict, Date.now())
    }
  }

  interface BudgetKeys { dayKey: (now: number) => string; backoffKey: string; perDay: number }

  /** Charged before I/O, failures included; one 30-minute backoff after a failed request. */
  function requestBudget(db: DB, now: number, keys: BudgetKeys): RequestBudget {
    return {
      take() {
        if (!host.enabled()) return false
        if (now < (host.readState<number>(db, keys.backoffKey) ?? 0)) return false
        const count = host.readState<number>(db, keys.dayKey(now)) ?? 0
        if (count >= keys.perDay) return false
        host.writeState(db, keys.dayKey(now), count + 1)
        return true
      },
      failed() { host.writeState(db, keys.backoffKey, now + PROMPT_SCORE_LIMITS.backoffMs) }
    }
  }

  /**
   * The second contradiction judge: Claude Sonnet, text-only, under its own daily cap and backoff, skipped while the
   * Claude lane is quota-blocked or `ATELIER_PROMPT_CONFIRM=off`. It never throws: a skipped or failed call answers
   * nothing, so the pairs stay pending and contradiction stays partial.
   */
  function claudeConfirm(db: DB, now: number, run = host.confirm): ConfirmJudge {
    const budget = requestBudget(db, now, CONFIRM_BUDGET)
    return async pairs => {
      if (!host.enabled() || !host.confirmAllowed(now)) return {}
      if (!budget.take()) return {}
      try {
        const reply = await run(confirmPrompt(pairs))
        current()
        const verdicts = parseConfirmReply(reply, pairs.map(pair => pair.id))
        if (!Object.keys(verdicts).length) budget.failed()
        return verdicts
      } catch (error) {
        console.error('[prompt-score] second contradiction judge failed:', error)
        budget.failed()
        return {}
      }
    }
  }

  /** The request size Jev accepted, learned across passes; it only shrinks. Delete the owner state to start over. */
  function tokenLimit(db: DB): TokenLimit {
    const get = () => {
      const stored = host.readState<number>(db, TOKENS_KEY)
      return typeof stored === 'number' && stored > 0 ? stored : PROMPT_SCORE_LIMITS.tokenLimitStart
    }
    return { get, exceeded(size) { host.writeState(db, TOKENS_KEY, shrunkTokenLimit(get(), size)) } }
  }

  const running = new WeakMap<DB, Promise<PromptScoreRun>>()

  /** One scoring run; concurrent callers share the run in flight. */
  function runPromptScore(db: DB, trigger: string, now = Date.now(), deps: PromptScoreDeps<DB> = {}): Promise<PromptScoreRun> {
    const existing = running.get(db)
    if (existing) return existing
    const pass = scorePass(db, trigger, now, deps).finally(() => running.delete(db))
    running.set(db, pass)
    return pass
  }

  async function scorePass(db: DB, trigger: string, now: number, deps: PromptScoreDeps<DB>): Promise<PromptScoreRun> {
    current()
    const wallStart = Date.now()
    const corpus = await (deps.corpus ?? host.corpus)(db)
    current()
    const previous = host.latestRun(db)
    const previousUnits = previous ? host.previousUnits(db, previous.id) : null
    const selectedDecide = deps.decide !== undefined ? deps.decide : host.defaultDecide()
    const guardedDecide: Decide | null = selectedDecide ? async (...args) => { current(); const value = await selectedDecide(...args); current(); return value } : null
    const pointers = deps.pointers ?? await host.pointers(corpus)
    const result = await scoreCorpus({
      corpus,
      decide: guardedDecide,
      confirm: deps.confirm !== undefined ? deps.confirm : claudeConfirm(db, now),
      cache: judgementCache(db),
      budget: requestBudget(db, now, JEV_BUDGET),
      tokens: tokenLimit(db),
      pointers,
      previous: previous ? { scores: (previous.scorerVersion === SCORER_VERSION ? previous.scores : {}) as PromptScores, units: previousUnits ? JSON.parse(previousUnits) : null } : null
    })
    // The daily run is where a change to the user's global files is seen.
    const reasons = trigger.split(',')
    if (previous && Object.keys(corpus.globalHashes).some(path => previous.globalHashes[path] !== 'unavailable' && corpus.globalHashes[path] !== 'unavailable' && previous.globalHashes[path] !== corpus.globalHashes[path])) reasons.push('global_files')
    const id = randomUUID(), finishedAt = now + Math.max(0, Date.now() - wallStart)
    current()
    host.writeRun(db, {
      id, trigger: [...new Set(reasons)].join(','), scorerVersion: SCORER_VERSION, date: host.ownerDateOf(finishedAt),
      scores: { ...result.scores, contradictionSearch: result.stats }, findings: result.findings,
      unitsJson: JSON.stringify([...snapshotRules(corpus.units), ...result.held]), globalHashes: corpus.globalHashes,
      rulesLost: result.rulesLost, partial: result.partial, requests: result.requests,
      startedAt: now, finishedAt, keepUnitsRuns: PROMPT_SCORE_TIMING.keepUnitsRuns
    })
    return host.getRun(db, id) as PromptScoreRun
  }

  const taipeiMinuteOfDay = (now: number) => {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: host.ownerTimeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now)
    const part = (type: string) => Number(parts.find(item => item.type === type)?.value ?? 0)
    return part('hour') * 60 + part('minute')
  }

  /** After a self-update, queue an immediate rescore when the diff between the old and new bundle touches the corpus. */
  async function notePromptBundleCommit(db: DB, now: number, options: BundleOptions = {}): Promise<boolean> {
    const commit = options.commit !== undefined ? options.commit : host.bundleCommit()
    if (!commit || !/^[0-9a-f]{7,40}$/.test(commit)) return false
    const stored = host.readState<string>(db, BUNDLE_KEY)
    if (stored === commit) return false
    host.writeState(db, BUNDLE_KEY, commit)
    if (!stored) return false
    let touched = true
    try {
      const repo = options.repo !== undefined ? options.repo : await host.sourceRepo()
      // Unknown history counts as touched: a rescore of unchanged units costs no Jev calls.
      if (repo) touched = (await (options.changedFiles ?? gitChangedFiles)(repo, stored, commit)).some(host.touchesCorpus)
    } catch { touched = true }
    if (touched) host.enqueue(db, 'self_update', now - PROMPT_SCORE_TIMING.debounceMs)
    return touched
  }

  /** One service tick: runs when the daily slot or a debounced trigger is due. */
  async function promptScoreTick(db: DB, now = Date.now(), deps: PromptScoreDeps<DB> & { bundle?: BundleOptions } = {}): Promise<PromptScoreRun | null> {
    if (!host.enabled()) return null
    try { await notePromptBundleCommit(db, now, deps.bundle) } catch (error) { console.error('[prompt-score] bundle check failed:', error) }
    const failedAt = host.readState<number>(db, FAILED_KEY)
    if (failedAt && scoreSchedule.blocked(now, failedAt)) return null
    const reasons: string[] = []
    const today = host.ownerDateOf(now)
    if (scoreSchedule.daily(taipeiMinuteOfDay(now))
      && !host.ranDaily(db, today)) reasons.push('daily')
    const pending = host.readState<PendingTriggers>(db, host.pendingKey) ?? {}
    const first = reasons.length, observed: number[] = []
    for (const reason of Object.keys(pending)) {
      const at = pending[reason]
      if (scoreSchedule.due(now, at)) { reasons.push(reason); observed.push(at) }
    }
    if (!reasons.length) return null
    try {
      const result = await runPromptScore(db, reasons.join(','), now, deps)
      // A write seen during the run keeps its reason for the next debounce.
      const latest = host.readState<PendingTriggers>(db, host.pendingKey) ?? {}
      for (let i = first; i < reasons.length; i++) {
        const reason = reasons[i]
        if (latest[reason] === observed[i - first]) delete latest[reason]
      }
      host.writeState(db, host.pendingKey, latest)
      host.writeState(db, FAILED_KEY, null)
      return result
    } catch (error) {
      host.writeState(db, FAILED_KEY, now)
      throw error
    }
  }

  /** Manual run (`promptScore.run`): idempotent by requestId, and a run finished in the last minute is returned as is. */
  async function runPromptScoreNow(db: DB, requestId: string, now = Date.now(), deps: PromptScoreDeps<DB> = {}): Promise<PromptScoreRun> {
    const key = `prompt-score:request:${requestId}`
    const done = host.readState<string>(db, key)
    if (done) { const run = host.getRun(db, done); if (run) return run }
    const latest = host.latestRun(db)
    const result = latest && scoreSchedule.reuse(now, latest.finishedAt) ? latest : await runPromptScore(db, 'manual', now, deps)
    host.writeState(db, key, result.id)
    return result
  }

  /** Asks Jev and the second judge the audit fixtures once and records the cascade's recall, precision and clarity (`promptScore.calibrate`, native host only). */
  async function calibratePromptScore(db: DB, decide: Decide = host.decide, now = Date.now(), deps: Pick<PromptScoreDeps<DB>, 'corpus' | 'confirm'> = {}): Promise<CalibrationResult> {
    current()
    // Searched against the live bundles, so recall is measured with real distractors.
    const guardedDecide: Decide = async (...args) => { current(); const value = await decide(...args); current(); return value }
    const result = await runCalibration(guardedDecide, now, await (deps.corpus ?? host.corpus)(db), tokenLimit(db), deps.confirm ?? claudeConfirm(db, now), calibrationFixtures(options.profile?.()))
    current()
    host.writeState(db, CALIBRATION_KEY, result)
    return result
  }
  let started = false
  /** Periodic, single-flight, unref'd; daemon only. */
  function startPromptScoreService(): () => void {
    if (started) return () => {}
    started = true
    let stopped = false, busy = false, timer: ReturnType<typeof setTimeout> | undefined
    const loop = async () => {
      if (stopped || busy) return
      busy = true
      try { await promptScoreTick(host.database(), Date.now()) }
      catch (error) { console.error('[prompt-score] scoring run failed:', error) }
      finally {
        busy = false
        if (!stopped) { timer = setTimeout(() => void loop(), PROMPT_SCORE_TIMING.tickMs); timer.unref() }
      }
    }
    timer = setTimeout(() => void loop(), PROMPT_SCORE_TIMING.firstTickMs); timer.unref()
    return () => {
      if (stopped) return
      stopped = true
      clearTimeout(timer)
      started = false
    }
  }
  return { calibratePromptScore, claudeConfirm, notePromptBundleCommit, promptScoreTick, runPromptScoreNow, startPromptScoreService, tokenLimit }
}
