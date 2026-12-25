"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PROMPT_SCORE_TIMING = void 0;
exports.createPromptScoreService = createPromptScoreService;
const node_child_process_1 = require("node:child_process");
const node_crypto_1 = require("node:crypto");
const node_util_1 = require("node:util");
const prompt_calibration_1 = require("./prompt-calibration");
const prompt_scorer_1 = require("./prompt-scorer");
exports.PROMPT_SCORE_TIMING = { debounceMs: prompt_scorer_1.scoreSchedule.limit(0), tickMs: 60_000, firstTickMs: 45_000, dailyMinuteOfDay: prompt_scorer_1.scoreSchedule.limit(2), failureBackoffMs: prompt_scorer_1.scoreSchedule.limit(1), keepUnitsRuns: 3, manualDebounceMs: 60_000 };
const run = (0, node_util_1.promisify)(node_child_process_1.execFile);
async function gitChangedFiles(repo, from, to) {
    const { stdout } = await run('git', ['-C', repo, 'diff', '--name-only', `${from}..${to}`], { timeout: 15_000, maxBuffer: 1024 * 1024 });
    return stdout.split('\n').map(line => line.trim()).filter(Boolean);
}
function createPromptScoreService(host, options = {}) {
    const current = () => { if (!host.enabled())
        throw new Error('Prompt scoring policy is unavailable'); };
    const BUNDLE_KEY = 'prompt-score:bundle-commit';
    const FAILED_KEY = 'prompt-score:failed-at';
    const TOKENS_KEY = 'prompt-score:jev-tokens';
    const CALIBRATION_KEY = 'prompt-score:calibration';
    /** Jev and the second judge each have their own daily cap and backoff: a failure of one never pauses the other. */
    const JEV_BUDGET = { dayKey: now => `prompt-score:jev-day:${host.ownerDateOf(now)}`, backoffKey: 'prompt-score:jev-backoff', perDay: prompt_scorer_1.PROMPT_SCORE_LIMITS.requestsPerDay };
    const CONFIRM_BUDGET = { dayKey: now => `prompt-score:confirm-day:${host.ownerDateOf(now)}`, backoffKey: 'prompt-score:confirm-backoff', perDay: prompt_scorer_1.PROMPT_SCORE_LIMITS.confirmCallsPerDay };
    function judgementCache(db) {
        return {
            get: (kind, key) => host.getVerdict(db, kind, key, prompt_scorer_1.VERDICT_VERSIONS[kind]),
            set: (kind, key, verdict) => host.putVerdict(db, kind, key, prompt_scorer_1.VERDICT_VERSIONS[kind], verdict, Date.now())
        };
    }
    /** Charged before I/O, failures included; one 30-minute backoff after a failed request. */
    function requestBudget(db, now, keys) {
        return {
            take() {
                if (!host.enabled())
                    return false;
                if (now < (host.readState(db, keys.backoffKey) ?? 0))
                    return false;
                const count = host.readState(db, keys.dayKey(now)) ?? 0;
                if (count >= keys.perDay)
                    return false;
                host.writeState(db, keys.dayKey(now), count + 1);
                return true;
            },
            failed() { host.writeState(db, keys.backoffKey, now + prompt_scorer_1.PROMPT_SCORE_LIMITS.backoffMs); }
        };
    }
    /**
     * The second contradiction judge: Claude Sonnet, text-only, under its own daily cap and backoff, skipped while the
     * Claude lane is quota-blocked or `ATELIER_PROMPT_CONFIRM=off`. It never throws: a skipped or failed call answers
     * nothing, so the pairs stay pending and contradiction stays partial.
     */
    function claudeConfirm(db, now, run = host.confirm) {
        const budget = requestBudget(db, now, CONFIRM_BUDGET);
        return async (pairs) => {
            if (!host.enabled() || !host.confirmAllowed(now))
                return {};
            if (!budget.take())
                return {};
            try {
                const reply = await run((0, prompt_scorer_1.confirmPrompt)(pairs));
                current();
                const verdicts = (0, prompt_scorer_1.parseConfirmReply)(reply, pairs.map(pair => pair.id));
                if (!Object.keys(verdicts).length)
                    budget.failed();
                return verdicts;
            }
            catch (error) {
                console.error('[prompt-score] second contradiction judge failed:', error);
                budget.failed();
                return {};
            }
        };
    }
    /** The request size Jev accepted, learned across passes; it only shrinks. Delete the owner state to start over. */
    function tokenLimit(db) {
        const get = () => {
            const stored = host.readState(db, TOKENS_KEY);
            return typeof stored === 'number' && stored > 0 ? stored : prompt_scorer_1.PROMPT_SCORE_LIMITS.tokenLimitStart;
        };
        return { get, exceeded(size) { host.writeState(db, TOKENS_KEY, (0, prompt_scorer_1.shrunkTokenLimit)(get(), size)); } };
    }
    const running = new WeakMap();
    /** One scoring run; concurrent callers share the run in flight. */
    function runPromptScore(db, trigger, now = Date.now(), deps = {}) {
        const existing = running.get(db);
        if (existing)
            return existing;
        const pass = scorePass(db, trigger, now, deps).finally(() => running.delete(db));
        running.set(db, pass);
        return pass;
    }
    async function scorePass(db, trigger, now, deps) {
        current();
        const wallStart = Date.now();
        const corpus = await (deps.corpus ?? host.corpus)(db);
        current();
        const previous = host.latestRun(db);
        const previousUnits = previous ? host.previousUnits(db, previous.id) : null;
        const selectedDecide = deps.decide !== undefined ? deps.decide : host.defaultDecide();
        const guardedDecide = selectedDecide ? async (...args) => { current(); const value = await selectedDecide(...args); current(); return value; } : null;
        const pointers = deps.pointers ?? await host.pointers(corpus);
        const result = await (0, prompt_scorer_1.scoreCorpus)({
            corpus,
            decide: guardedDecide,
            confirm: deps.confirm !== undefined ? deps.confirm : claudeConfirm(db, now),
            cache: judgementCache(db),
            budget: requestBudget(db, now, JEV_BUDGET),
            tokens: tokenLimit(db),
            pointers,
            previous: previous ? { scores: (previous.scorerVersion === prompt_scorer_1.SCORER_VERSION ? previous.scores : {}), units: previousUnits ? JSON.parse(previousUnits) : null } : null
        });
        // The daily run is where a change to the user's global files is seen.
        const reasons = trigger.split(',');
        if (previous && Object.keys(corpus.globalHashes).some(path => previous.globalHashes[path] !== 'unavailable' && corpus.globalHashes[path] !== 'unavailable' && previous.globalHashes[path] !== corpus.globalHashes[path]))
            reasons.push('global_files');
        const id = (0, node_crypto_1.randomUUID)(), finishedAt = now + Math.max(0, Date.now() - wallStart);
        current();
        host.writeRun(db, {
            id, trigger: [...new Set(reasons)].join(','), scorerVersion: prompt_scorer_1.SCORER_VERSION, date: host.ownerDateOf(finishedAt),
            scores: { ...result.scores, contradictionSearch: result.stats }, findings: result.findings,
            unitsJson: JSON.stringify([...(0, prompt_scorer_1.snapshotRules)(corpus.units), ...result.held]), globalHashes: corpus.globalHashes,
            rulesLost: result.rulesLost, partial: result.partial, requests: result.requests,
            startedAt: now, finishedAt, keepUnitsRuns: exports.PROMPT_SCORE_TIMING.keepUnitsRuns
        });
        return host.getRun(db, id);
    }
    const taipeiMinuteOfDay = (now) => {
        const parts = new Intl.DateTimeFormat('en-GB', { timeZone: host.ownerTimeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
        const part = (type) => Number(parts.find(item => item.type === type)?.value ?? 0);
        return part('hour') * 60 + part('minute');
    };
    /** After a self-update, queue an immediate rescore when the diff between the old and new bundle touches the corpus. */
    async function notePromptBundleCommit(db, now, options = {}) {
        const commit = options.commit !== undefined ? options.commit : host.bundleCommit();
        if (!commit || !/^[0-9a-f]{7,40}$/.test(commit))
            return false;
        const stored = host.readState(db, BUNDLE_KEY);
        if (stored === commit)
            return false;
        host.writeState(db, BUNDLE_KEY, commit);
        if (!stored)
            return false;
        let touched = true;
        try {
            const repo = options.repo !== undefined ? options.repo : await host.sourceRepo();
            // Unknown history counts as touched: a rescore of unchanged units costs no Jev calls.
            if (repo)
                touched = (await (options.changedFiles ?? gitChangedFiles)(repo, stored, commit)).some(host.touchesCorpus);
        }
        catch {
            touched = true;
        }
        if (touched)
            host.enqueue(db, 'self_update', now - exports.PROMPT_SCORE_TIMING.debounceMs);
        return touched;
    }
    /** One service tick: runs when the daily slot or a debounced trigger is due. */
    async function promptScoreTick(db, now = Date.now(), deps = {}) {
        if (!host.enabled())
            return null;
        try {
            await notePromptBundleCommit(db, now, deps.bundle);
        }
        catch (error) {
            console.error('[prompt-score] bundle check failed:', error);
        }
        const failedAt = host.readState(db, FAILED_KEY);
        if (failedAt && prompt_scorer_1.scoreSchedule.blocked(now, failedAt))
            return null;
        const reasons = [];
        const today = host.ownerDateOf(now);
        if (prompt_scorer_1.scoreSchedule.daily(taipeiMinuteOfDay(now))
            && !host.ranDaily(db, today))
            reasons.push('daily');
        const pending = host.readState(db, host.pendingKey) ?? {};
        const first = reasons.length, observed = [];
        for (const reason of Object.keys(pending)) {
            const at = pending[reason];
            if (prompt_scorer_1.scoreSchedule.due(now, at)) {
                reasons.push(reason);
                observed.push(at);
            }
        }
        if (!reasons.length)
            return null;
        try {
            const result = await runPromptScore(db, reasons.join(','), now, deps);
            // A write seen during the run keeps its reason for the next debounce.
            const latest = host.readState(db, host.pendingKey) ?? {};
            for (let i = first; i < reasons.length; i++) {
                const reason = reasons[i];
                if (latest[reason] === observed[i - first])
                    delete latest[reason];
            }
            host.writeState(db, host.pendingKey, latest);
            host.writeState(db, FAILED_KEY, null);
            return result;
        }
        catch (error) {
            host.writeState(db, FAILED_KEY, now);
            throw error;
        }
    }
    /** Manual run (`promptScore.run`): idempotent by requestId, and a run finished in the last minute is returned as is. */
    async function runPromptScoreNow(db, requestId, now = Date.now(), deps = {}) {
        const key = `prompt-score:request:${requestId}`;
        const done = host.readState(db, key);
        if (done) {
            const run = host.getRun(db, done);
            if (run)
                return run;
        }
        const latest = host.latestRun(db);
        const result = latest && prompt_scorer_1.scoreSchedule.reuse(now, latest.finishedAt) ? latest : await runPromptScore(db, 'manual', now, deps);
        host.writeState(db, key, result.id);
        return result;
    }
    /** Asks Jev and the second judge the audit fixtures once and records the cascade's recall, precision and clarity (`promptScore.calibrate`, native host only). */
    async function calibratePromptScore(db, decide = host.decide, now = Date.now(), deps = {}) {
        current();
        // Searched against the live bundles, so recall is measured with real distractors.
        const guardedDecide = async (...args) => { current(); const value = await decide(...args); current(); return value; };
        const result = await (0, prompt_calibration_1.runCalibration)(guardedDecide, now, await (deps.corpus ?? host.corpus)(db), tokenLimit(db), deps.confirm ?? claudeConfirm(db, now), (0, prompt_calibration_1.calibrationFixtures)(options.profile?.()));
        current();
        host.writeState(db, CALIBRATION_KEY, result);
        return result;
    }
    let started = false;
    /** Periodic, single-flight, unref'd; daemon only. */
    function startPromptScoreService() {
        if (started)
            return () => { };
        started = true;
        let stopped = false, busy = false, timer;
        const loop = async () => {
            if (stopped || busy)
                return;
            busy = true;
            try {
                await promptScoreTick(host.database(), Date.now());
            }
            catch (error) {
                console.error('[prompt-score] scoring run failed:', error);
            }
            finally {
                busy = false;
                if (!stopped) {
                    timer = setTimeout(() => void loop(), exports.PROMPT_SCORE_TIMING.tickMs);
                    timer.unref();
                }
            }
        };
        timer = setTimeout(() => void loop(), exports.PROMPT_SCORE_TIMING.firstTickMs);
        timer.unref();
        return () => {
            if (stopped)
                return;
            stopped = true;
            clearTimeout(timer);
            started = false;
        };
    }
    return { calibratePromptScore, claudeConfirm, notePromptBundleCommit, promptScoreTick, runPromptScoreNow, startPromptScoreService, tokenLimit };
}
