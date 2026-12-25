var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/index.ts
var index_exports = {};
__export(index_exports, {
  activate: () => activate
});
module.exports = __toCommonJS(index_exports);

// src/verdict-wasm.json
var verdict_wasm_default = "AGFzbQEAAAABJwZgB3x8fHx8fHwAYAABfGACf3wBf2AEfHx8fAF/YAAAYAN8fHwBfAMMCwABAQIBAwEBBAUBBAUBcAEBAQUDAQACBhYDfwFBgIAEC38AQaCABAt/AEGggAQLB5wBDwZtZW1vcnkCAANhZGQAAAVhZnRlcgABBmJlZm9yZQACCGRlY2lzaW9uAAMFZXJyb3IABAVqdWRnZQAFCm1pbl9ldmVudHMABgtyZWFkeV9zaGFyZQAHBXJlc2V0AAgCc2QACQ9zdGFuZGFyZF9lcnJvcnMACghtaW5fcnVucwAGCl9fZGF0YV9lbmQDAQtfX2hlYXBfYmFzZQMCCssJC5MDAQZ8AkACQEEAKAKAgISAAEEBRw0AQQArA5iAhIAAIQdBACsDkICEgAAhCEEAKwOIgISAACEJDAELQQBCATcDgICEgABEAAAAAAAAAAAhB0QAAAAAAAAAACEIRAAAAAAAAAAAIQkLRAAAAAAAAAAAIQpEAAAAAAAAAAAhCwJAIAFEAAAAAAAA8D9lDQBEAAAAAAAAAAAhCyADIAIgAaMiDCABIAyioqEgAUQAAAAAAADwv6CjIgNEAAAAAAAAAABjDQAgA58hCwsgBSAEoyEDAkAgBEQAAAAAAADwP2UNAEQAAAAAAAAAACEKIAYgAyAEIAOioqEgBEQAAAAAAADwv6CjIgVEAAAAAAAAAABjDQAgBZ8hCgtBACABIASgIACjIgVEAAAAAAAAAAAgAyAERAAAAAAAAAAAYRuiIAigOQOQgISAAEEARAAAAAAAAAAAIAIgAaMgAUQAAAAAAAAAAGEbIAWiIAmgOQOIgISAAEEAIAcgBSAFoiALIAuiIAGjIAogCqIgBKOgoqA5A5iAhIAAC1IAAkBBACgCgICEgABBAUcNAEEAKwOQgISAAA8LQQBCADcDiICEgABBAEIBNwOAgISAAEEAQgA3A5CAhIAAQQBCADcDmICEgABEAAAAAAAAAAALUgACQEEAKAKAgISAAEEBRw0AQQArA4iAhIAADwtBAEIANwOIgISAAEEAQgE3A4CAhIAAQQBCADcDkICEgABBAEIANwOYgISAAEQAAAAAAAAAAAu8AQIBfwN8AkBBACgCgICEgAANAEEAQgA3A4iAhIAAQQBCATcDgICEgABBAEIANwOQgISAAEEAQgA3A5iAhIAAQQAPC0EAIQICQEEAKwOIgISAACIDRAAAAAAAAAAAYQ0AQQArA5CAhIAAIAOhIgREAAAAAAAAAABhDQBBACECIASZQQArA5iAhIAAnyIFIAWgZkUNACAEIAOjmSABZkUNAEF/QQEgBEQAAAAAAAAAAGMgAEEAR3MbIQILIAILXwEBfAJAAkBBACgCgICEgABBAUcNAEEAKwOYgISAACEADAELQQBCADcDiICEgABBAEIBNwOAgISAAEEAQgA3A5CAhIAAQQBCADcDmICEgABEAAAAAAAAAAAhAAsgAJ8LsAECAX8CfEEAIQQCQCACIAOgRAAAAAAAADRAZkUNACAAIAGgRAAAAAAAADRAZkUNACABRAAAAAAAAAAAZEUNACADRAAAAAAAAAAAZEUNAEEBIQQgAiADoyIFIAAgAaMiBmRFDQBBAkEBIAUgBqEiBSAAIAEgAaKjIAIgAyADoqOgnyIDIAOgZhsiBEEBIAUgBqNEMzMzMzMz0z9mGyAEIAZEAAAAAAAAAABiGyEECyAECwsARAAAAAAAADRACwsARM3MzMzMzOw/CzwAAkBBACgCgICEgAANAEEAQgE3A4CAhIAAC0EAQgA3A5iAhIAAQQBCADcDkICEgABBAEIANwOIgISAAAtdAQF8RAAAAAAAAAAAIQMCQCAARAAAAAAAAPA/ZQ0ARAAAAAAAAAAAIQMgAiABIACjIgEgACABoqKhIABEAAAAAAAA8L+goyIARAAAAAAAAAAAYw0AIACfIQMLIAMLCwBEAAAAAAAAAEAL";

// src/verdict.ts
var compiled = new WebAssembly.Module(Buffer.from(verdict_wasm_default, "base64"));
function createVerdict(host) {
  const { dayEnd, dayStart, ownerCounterDays, ownerDateOf, shiftDate } = host;
  const policy = new WebAssembly.Instance(compiled).exports;
  const DAY = 864e5;
  const EXPERIMENT_RULES = {
    /** Runs per side a runtime×kind group needs before it enters the primary comparison. */
    minRuns: policy.min_runs(),
    /** The primary settles once ready groups hold this share of the after-window runs, so a rare group cannot hold the decision. */
    readyShare: policy.ready_share(),
    /** Default smallest relative primary change that counts as an improvement. */
    minRelativeChange: 0.05,
    standardErrors: policy.standard_errors(),
    /** Guardrail events (numerator + denominator) per side. */
    minEvents: policy.min_events(),
    /** Farthest a baseline reaches back before the start when it is short since the last switch change. */
    baselineMaxDays: 30,
    /** Longest a kept experiment's guardrails are watched before it is kept with what it has. */
    watchMaxDays: 30,
    /** Hard guardrails revert on regression while watching; soft ones (noisy week to week) only notify. */
    guardrailClass: {
      stage_failures: "hard",
      stage_retries: "hard",
      asks: "hard",
      chat_asks: "hard",
      review_rounds: "soft",
      task_reworks: "soft"
    }
  };
  const SCOPE_KINDS = {
    stage: ["stage"],
    chat: ["user_chat", "task_chat", "schedule"],
    owner: ["owner"],
    all: ["stage", "user_chat", "task_chat", "schedule", "owner"]
  };
  const DEFAULT_GUARDRAILS = {
    stage: ["stage_failures", "stage_retries", "task_reworks", "review_rounds", "asks"],
    chat: ["chat_asks"],
    /** No counter covers owner runs alone; a kept owner experiment ends its watch at once. */
    owner: [],
    all: ["stage_failures", "stage_retries", "task_reworks", "review_rounds", "asks", "chat_asks"]
  };
  const RATE_LABELS = {
    stage_failures: "failed stage records per stage record",
    stage_retries: "retry attempts per stage record",
    task_reworks: "extra stage visits per finished task",
    review_rounds: "guarded send-backs (Dev\u2194Review rounds) per credited task",
    asks: "asks per stage record",
    chat_asks: "chat-turn asks per chat turn"
  };
  const side = (m) => {
    if (!m || !m.n) return { n: 0, mean: null, sd: null };
    return { n: m.n, mean: m.sum / m.n, sd: policy.sd(m.n, m.sum, m.squares) };
  };
  const momentsOf = (values) => ({ n: values.length, sum: values.reduce((a, b) => a + b, 0), squares: values.reduce((a, b) => a + b * b, 0) });
  function valuesSql(scope, filter, metric, from, to) {
    const kinds = SCOPE_KINDS[scope];
    let where = `depth = 0 AND kind IN (${kinds.map(() => "?").join(",")})`;
    const base = [...kinds];
    if (filter?.ownerId) {
      where += " AND owner_id = ?";
      base.push(filter.ownerId);
    }
    if (metric === "input_per_request") {
      return { sql: `SELECT runtime || '/' || kind AS stratum, at, input_tokens AS value FROM model_requests WHERE ${where} AND at >= ? AND at < ?`, params: [...base, from, to] };
    }
    return {
      sql: `SELECT stratum, at, value FROM (
        SELECT runtime || '/' || kind AS stratum, at, input_tokens AS value,
          ROW_NUMBER() OVER (PARTITION BY kind, CASE WHEN kind = 'stage' THEN stage_record_id ELSE chat_turn_id END ORDER BY at, id) AS rn
        FROM model_requests WHERE ${where} AND at >= ? AND at < ? AND (CASE WHEN kind = 'stage' THEN stage_record_id ELSE chat_turn_id END) IS NOT NULL
      ) WHERE rn = 1 AND at >= ?`,
      params: [...base, from - DAY, to, from]
    };
  }
  function inputMoments(db, scope, filter, metric, from, to) {
    const out = /* @__PURE__ */ new Map();
    if (to <= from) return out;
    const q = valuesSql(scope, filter, metric, from, to);
    const rows = db.prepare(`SELECT stratum, COUNT(*) AS n, SUM(value) AS total, SUM(CAST(value AS REAL) * value) AS squares FROM (${q.sql}) GROUP BY stratum`).all(...q.params);
    for (const row of rows) out.set(row.stratum, { n: row.n, sum: row.total, squares: row.squares });
    return out;
  }
  function latestValues(db, exp, metric, stratum, from, to, limit) {
    const q = valuesSql(exp.scope, exp.filter, metric, from, to);
    return db.prepare(`SELECT value FROM (${q.sql}) WHERE stratum = ? ORDER BY at DESC LIMIT ?`).all(...q.params, stratum, limit).map((row) => row.value);
  }
  function compareGroups(before, after, direction, minRelativeChange) {
    let total = 0, matched = false;
    for (const [key, b] of before) {
      const a = after.get(key);
      if (!a) continue;
      total += b.n + a.n;
      matched = true;
    }
    if (!matched) return { before: null, after: null, relativeChange: null, standardError: null, improved: false, worsened: false };
    policy.reset();
    for (const [key, b] of before) {
      const a = after.get(key);
      if (a) policy.add(total, b.n, b.sum, b.squares, a.n, a.sum, a.squares);
    }
    const base = policy.before(), treated = policy.after();
    const decision = policy.decision(Number(direction === "down"), minRelativeChange);
    return {
      before: base,
      after: treated,
      relativeChange: base ? (treated - base) / base : null,
      standardError: policy.error(),
      improved: decision === 1,
      worsened: decision === -1
    };
  }
  function primaryResult(db, exp, metric, baselineFrom, now) {
    const start = exp.startedAt;
    const floor = start - EXPERIMENT_RULES.baselineMaxDays * DAY;
    const from = baselineFrom === null ? floor : Math.max(baselineFrom, floor);
    const before = inputMoments(db, exp.scope, exp.filter, metric, from, start);
    const after = inputMoments(db, exp.scope, exp.filter, metric, start, now);
    const min = EXPERIMENT_RULES.minRuns;
    const strata = [];
    const readyBefore = /* @__PURE__ */ new Map(), readyAfter = /* @__PURE__ */ new Map();
    for (const key of [...after.keys()].sort()) {
      let b = before.get(key), contaminated = false;
      if ((b?.n ?? 0) < min && from > floor) {
        const values = latestValues(db, exp, metric, key, floor, start, min);
        if (values.length > (b?.n ?? 0)) {
          b = momentsOf(values);
          contaminated = true;
        }
      }
      const a = after.get(key);
      const noBaseline = (b?.n ?? 0) < min;
      const ready = !noBaseline && a.n >= min;
      if (ready) {
        readyBefore.set(key, b);
        readyAfter.set(key, a);
      }
      strata.push({ key, before: side(b), after: side(a), ready, noBaseline, contaminated });
    }
    const eligible = strata.filter((s) => !s.noBaseline).reduce((sum2, s) => sum2 + s.after.n, 0);
    const readyRuns = strata.filter((s) => s.ready).reduce((sum2, s) => sum2 + s.after.n, 0);
    const readyShare = eligible ? readyRuns / eligible : null;
    const settled = readyRuns > 0 && readyShare >= EXPERIMENT_RULES.readyShare;
    return {
      metric,
      strata,
      minRuns: min,
      readyShare,
      settled,
      baselineContaminated: strata.some((s) => s.ready && s.contaminated),
      ...compareGroups(readyBefore, readyAfter, exp.expectedDirection, exp.minRelativeChange)
    };
  }
  const pct = (value) => value === null ? "n/a" : `${(value * 100).toFixed(1)}%`;
  const progress = (p) => p.strata.map((s) => `${s.key} ${s.before.n}/${s.after.n}${s.ready ? "" : s.noBaseline ? " (no baseline)" : ""}`).join(", ") || "no runs yet";
  function evaluatePrimary(db, exp, baselineFrom, now) {
    if (exp.startedAt === null) throw new Error("Experiment has not started");
    const primary = primaryResult(db, exp, exp.primaryMetric, baselineFrom, now);
    const secondary = primaryResult(db, exp, exp.primaryMetric === "first_request_input" ? "input_per_request" : "first_request_input", baselineFrom, now);
    const base = { computedAt: now, baselineFrom, primary, secondary };
    const summary = `${primary.metric} ${primary.before?.toFixed(0) ?? "n/a"} -> ${primary.after?.toFixed(0) ?? "n/a"} (${pct(primary.relativeChange)}); runs before/after: ${progress(primary)}${primary.baselineContaminated ? "; baseline reached past the last switch change" : ""}`;
    if (!primary.settled) return { ...base, decision: "pending", reason: `Collecting runs (need ${primary.minRuns} per side in groups holding ${pct(EXPERIMENT_RULES.readyShare)} of after runs; now ${pct(primary.readyShare)}): ${progress(primary)}.` };
    if (primary.improved) return { ...base, decision: "keep", reason: `Primary improved >= ${pct(exp.minRelativeChange)} and >= ${EXPERIMENT_RULES.standardErrors} SE: ${summary}.` };
    if (primary.worsened) return { ...base, decision: "worse", reason: `Primary worse by the same bar: ${summary}.` };
    return { ...base, decision: "ineffective", reason: `No significant primary improvement: ${summary}.` };
  }
  const rate = (numerator, denominator) => ({ numerator, denominator, rate: denominator ? numerator / denominator : null });
  function dailyCounts(db, keys, from, to) {
    const out = new Map(keys.map((key) => [key, /* @__PURE__ */ new Map()]));
    if (to < from || !keys.length) return out;
    const add = (key, date, numerator, denominator) => {
      const day = out.get(key)?.get(date) ?? { numerator: 0, denominator: 0 };
      day.numerator += numerator;
      day.denominator += denominator;
      out.get(key)?.set(date, day);
    };
    const start = dayStart(from), end = dayEnd(to);
    if (keys.some((key) => key === "stage_failures" || key === "stage_retries" || key === "asks" || key === "task_reworks")) {
      const counters = ownerCounterDays(db, from, to);
      for (const days of [counters.user, counters.owner]) for (const day of days) {
        add("stage_failures", day.date, day.stageFailures, day.stageRecords);
        add("stage_retries", day.date, day.stageRetries, day.stageRecords);
        add("asks", day.date, day.asks, day.stageRecords);
        add("task_reworks", day.date, day.taskReworks, day.tasksDone);
      }
    }
    if (out.has("review_rounds")) {
      for (const row of db.prepare("SELECT credited_at, rework_rounds FROM work_units WHERE status = 'credited' AND credited_at >= ? AND credited_at < ?").iterate(start, end)) {
        add("review_rounds", ownerDateOf(row.credited_at), row.rework_rounds, 1);
      }
    }
    if (out.has("chat_asks")) {
      for (const row of db.prepare("SELECT created_at FROM agent_interactions WHERE scope_kind = 'chat-turn' AND created_at >= ? AND created_at < ?").iterate(start, end)) add("chat_asks", ownerDateOf(row.created_at), 1, 0);
      for (const row of db.prepare(`SELECT MIN(at) AS at FROM model_requests WHERE depth = 0 AND kind IN ('user_chat','task_chat') AND chat_turn_id IS NOT NULL AND at >= ? AND at < ? GROUP BY chat_turn_id`).iterate(start, end)) add("chat_asks", ownerDateOf(row.at), 0, 1);
    }
    return out;
  }
  function judgeRate(before, after) {
    const result = policy.judge(before.numerator, before.denominator, after.numerator, after.denominator);
    return { sufficient: result !== 0, regressed: result === 2 };
  }
  const sum = (days, from, to) => {
    let numerator = 0, denominator = 0;
    for (const [date, c] of days) if (date >= from && date <= to) {
      numerator += c.numerator;
      denominator += c.denominator;
    }
    return rate(numerator, denominator);
  };
  function evaluateGuardrails(db, exp, baselineFrom, watchFrom, now) {
    const startDate = ownerDateOf(exp.startedAt), beforeTo = shiftDate(startDate, -1);
    const floor = shiftDate(startDate, -EXPERIMENT_RULES.baselineMaxDays);
    const clean = baselineFrom === null ? floor : [shiftDate(ownerDateOf(baselineFrom), 1), floor].sort().reverse()[0];
    const after = { from: shiftDate(ownerDateOf(watchFrom), 1), to: shiftDate(ownerDateOf(now), -1) };
    const beforeDays = dailyCounts(db, exp.guardrails, floor, beforeTo), afterDays = dailyCounts(db, exp.guardrails, after.from, after.to);
    const guardrails = exp.guardrails.map((key) => {
      const cls = EXPERIMENT_RULES.guardrailClass[key];
      const a = sum(afterDays.get(key), after.from, after.to);
      let from = clean, b = sum(beforeDays.get(key), from, beforeTo);
      while (b.numerator + b.denominator < EXPERIMENT_RULES.minEvents && from > floor) {
        from = shiftDate(from, -1);
        b = sum(beforeDays.get(key), from, beforeTo);
      }
      return { key, class: cls, label: RATE_LABELS[key], before: b, after: a, minEvents: EXPERIMENT_RULES.minEvents, beforeFrom: from, contaminated: from < clean, ...judgeRate(b, a) };
    });
    const named = (cls) => guardrails.filter((g) => g.regressed && g.class === cls).map(describe);
    return { computedAt: now, after, guardrails, allSufficient: guardrails.every((g) => g.sufficient), hardRegressed: named("hard"), softRegressed: named("soft") };
  }
  const num = (value, digits) => value === null ? "n/a" : value.toFixed(digits);
  function describe(g) {
    return `${g.key} ${num(g.before.rate, 3)} (${g.before.numerator}/${g.before.denominator}) -> ${num(g.after.rate, 3)} (${g.after.numerator}/${g.after.denominator})`;
  }
  return { EXPERIMENT_RULES, SCOPE_KINDS, DEFAULT_GUARDRAILS, inputMoments, compareGroups, primaryResult, evaluatePrimary, judgeRate, evaluateGuardrails, describe };
}

// src/controller.ts
var NO_PROFILE = { profile: () => ({}) };
function createController(host, options = NO_PROFILE) {
  const { listContextExperiments, enqueueContextExperiment, registerContextExperiment, save, record, revert, applySwitch, switchState, overlaps, defaultDeps, startQueuedExperiment, recoverExperimentSwitches } = host;
  const { EXPERIMENT_RULES, describe, evaluateGuardrails, evaluatePrimary } = createVerdict(host.verdict);
  const HOUR = 36e5, DAY = 24 * HOUR;
  const EXPERIMENT_TIMING = { firstSweepMs: 2 * 6e4, sweepMs: HOUR };
  const HOLDING = ["running"];
  function baselineFor(db, exp, at) {
    let last = null;
    for (const other of listContextExperiments(db)) {
      if (other.id === exp.id || other.startedAt === null || !overlaps(other.scope, exp.scope)) continue;
      for (const changed of [other.startedAt, other.status === "reverted" ? other.settledAt : null]) {
        if (changed !== null && changed < at && (last === null || changed > last)) last = changed;
      }
    }
    return last;
  }
  const note = (exp, text) => ({ ...exp, notes: [...exp.notes, text] });
  const iso = (at) => new Date(at).toISOString();
  async function startExperiment(db, exp, now, deps) {
    const stamps = await deps.stamps();
    if (!host.active()) return exp;
    return startQueuedExperiment(db, exp, stamps.experiment, now, deps);
  }
  const withVerdict = (exp, patch) => ({ ...exp, verdict: { primary: exp.verdict?.primary ?? null, guardrails: exp.verdict?.guardrails ?? null, ...patch } });
  function settlePrimary(db, exp, now, deps) {
    const evaluation = evaluatePrimary(db, exp, baselineFor(db, exp, exp.startedAt), now);
    let next = withVerdict(exp, { primary: evaluation });
    if (evaluation.primary.baselineContaminated && !exp.notes.some((n) => n.includes("baselineContaminated"))) next = note(next, `${iso(now)} baselineContaminated: a group's baseline reached past the last overlapping switch change.`);
    if (evaluation.decision === "pending") return save(db, next, now);
    if (evaluation.decision === "keep") {
      next = { ...next, status: "kept_watching", keptAt: now, watchFrom: next.watchFrom ?? next.startedAt };
      deps.log("kept", { id: exp.id });
      return record(db, next, "kept", `${evaluation.reason} Guardrails are watched until each has ${EXPERIMENT_RULES.minEvents} events per side.`, now, now);
    }
    return revert(db, next, `${evaluation.decision}: ${evaluation.reason}`, now, deps, `\u5BE6\u9A57\u300C${exp.title}\u300D\u5DF2\u81EA\u52D5\u56DE\u5FA9\uFF0C\u958B\u95DC\u6539\u56DE\u5BE6\u9A57\u524D\u7684\u72C0\u614B\u3002
${evaluation.reason}
\uFF08experiment.get ${exp.id}\uFF09`);
  }
  function experimentInterim(db, exp, now = Date.now()) {
    if (exp.startedAt === null) return null;
    const baseline = baselineFor(db, exp, exp.startedAt);
    if (exp.status === "running") return { primary: evaluatePrimary(db, exp, baseline, now) };
    if (exp.status === "kept_watching") return { guardrails: evaluateGuardrails(db, exp, baseline, exp.watchFrom ?? exp.startedAt, now) };
    return null;
  }
  function seedExperiments() {
    const seeds = options.profile().seedExperiments;
    if (!Array.isArray(seeds)) return [];
    const constants = host;
    const file = (name) => typeof constants[name] === "string" && /^[A-Z][A-Z0-9_]*_FILE$/.test(name) ? constants[name] : name;
    return seeds.filter((seed) => seed && typeof seed.requestId === "string" && Array.isArray(seed.switch)).map((seed) => ({ ...seed, switch: seed.switch.map(file) }));
  }
  async function seedContextExperiments(db, now, deps, active = host.active) {
    for (const seed of seedExperiments()) {
      if (!active()) return;
      if (db.prepare("SELECT 1 FROM context_experiments WHERE request_id = ?").get(seed.requestId)) continue;
      try {
        if (seed.startedAt !== void 0) await registerContextExperiment(db, seed, now, deps);
        else enqueueContextExperiment(db, seed, now);
      } catch (error) {
        deps.log("seed skipped", { slug: seed.slug, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  function watchGuardrails(db, now, deps, stamp) {
    const watching = listContextExperiments(db, "kept_watching").map((exp) => exp.measurementCommit === stamp ? exp : save(db, note({ ...exp, measurementCommit: stamp, watchFrom: now }, `${iso(now)} experiment stamp ${exp.measurementCommit ?? "unknown"} -> ${stamp ?? "unknown"}; guardrail window restarted.`), now));
    const evaluations = /* @__PURE__ */ new Map();
    for (const exp of watching) {
      try {
        evaluations.set(exp.id, evaluateGuardrails(db, exp, baselineFor(db, exp, exp.startedAt), exp.watchFrom ?? exp.startedAt, now));
      } catch (error) {
        deps.log("guardrails failed", { id: exp.id, error: error instanceof Error ? error.message : String(error) });
      }
    }
    const handled = /* @__PURE__ */ new Set();
    const regressing = watching.filter((exp) => evaluations.get(exp.id)?.hardRegressed.length).sort((a, b) => b.startedAt - a.startedAt);
    for (const seen of regressing) {
      if (handled.has(seen.id)) continue;
      const group = watching.filter((exp) => !handled.has(exp.id) && overlaps(exp.scope, seen.scope));
      const target = group.reduce((latest, exp) => exp.startedAt > latest.startedAt ? exp : latest);
      const hard = evaluations.get(seen.id).hardRegressed.join("; ");
      const attribution = target.id === seen.id ? "" : ` (measured on ${seen.slug}; the most recently started overlapping experiment is reverted)`;
      try {
        revert(
          db,
          withVerdict(target, { guardrails: evaluations.get(target.id) ?? null }),
          `hard guardrail regressed: ${hard}${attribution}`,
          now,
          deps,
          `\u5BE6\u9A57\u300C${target.title}\u300D\u5DF2\u81EA\u52D5\u56DE\u5FA9\uFF1A\u786C\u6027\u6307\u6A19\u8B8A\u5DEE\u3002
${hard}${attribution}
\uFF08experiment.get ${target.id}\uFF09`
        );
      } catch (error) {
        deps.log("revert failed", { id: target.id, error: error instanceof Error ? error.message : String(error) });
      }
      for (const exp of group) {
        handled.add(exp.id);
        if (exp.id !== target.id) save(db, note({ ...withVerdict(exp, { guardrails: evaluations.get(exp.id) ?? null }), watchFrom: now }, `${iso(now)} guardrail window restarted: overlapping ${target.slug} was reverted for ${hard}.`), now);
      }
    }
    for (const exp of watching) {
      const evaluation = evaluations.get(exp.id);
      if (handled.has(exp.id) || !evaluation) continue;
      let next = withVerdict(exp, { guardrails: evaluation });
      for (const g of evaluation.guardrails.filter((g2) => g2.regressed && g2.class === "soft")) {
        const key = `soft:${g.key}:${next.watchFrom}`;
        if (next.notices.includes(key)) continue;
        deps.notify(db, next, key, `\u5BE6\u9A57\u300C${exp.title}\u300D\u4FDD\u7559\u4E2D\uFF0C\u8EDF\u6027\u6307\u6A19\u8B8A\u5DEE\uFF0C\u4E0D\u6703\u81EA\u52D5\u56DE\u5FA9\uFF1A
${describe(g)}
\u8981\u56DE\u5FA9\u8ACB\u7528 experiment.revert\uFF08experiment.get ${exp.id}\uFF09`, now);
        next = { ...next, notices: [...next.notices, key] };
      }
      if (evaluation.allSufficient) next = note({ ...next, status: "kept", settledAt: now }, `${iso(now)} watch complete: every guardrail has enough events${evaluation.softRegressed.length ? `; soft regressions: ${evaluation.softRegressed.join("; ")}` : ""}.`);
      else if (now - (exp.keptAt ?? exp.startedAt) >= EXPERIMENT_RULES.watchMaxDays * DAY) {
        const short = evaluation.guardrails.filter((g) => !g.sufficient).map((g) => g.key).join(", ");
        next = note({ ...next, status: "kept", settledAt: now }, `${iso(now)} watch ended after ${EXPERIMENT_RULES.watchMaxDays} days; insufficient guardrails: ${short}.`);
      }
      save(db, next, now);
    }
  }
  let sweepEpoch = 0;
  let inFlight = null;
  function sweepContextExperiments(db, now = Date.now(), deps = defaultDeps) {
    if (inFlight) return inFlight;
    const epoch = sweepEpoch;
    const active = () => host.active() && epoch === sweepEpoch;
    const guarded = { ...deps, stamps: async () => {
      const stamps = await deps.stamps();
      if (!active()) throw new Error("Experiment scheduler stopped");
      return stamps;
    } };
    inFlight = runSweep(db, now, guarded, active).finally(() => {
      inFlight = null;
    });
    return inFlight;
  }
  async function runSweep(db, now, deps, active) {
    if (!active()) return;
    recoverExperimentSwitches(db, deps);
    await seedContextExperiments(db, now, deps, active);
    if (!active()) return;
    const stamps = await deps.stamps();
    if (!active()) return;
    for (const exp of [...listContextExperiments(db, "running"), ...listContextExperiments(db, "kept_watching")]) {
      const state = switchState(exp, deps.dir());
      if (state === "on") continue;
      const reason = `switch changed outside the queue (${exp.switch.files.join(", ")} now ${state})`;
      try {
        revert(db, exp, reason, now, deps, `\u5BE6\u9A57\u300C${exp.title}\u300D\u7684\u958B\u95DC\u88AB\u624B\u52D5\u6539\u52D5\uFF0C\u5DF2\u8A18\u70BA\u56DE\u5FA9\u3002
${reason}
\uFF08experiment.get ${exp.id}\uFF09`);
      } catch (error) {
        deps.log("revert failed", { id: exp.id, error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (!stamps.experiment) return;
    for (const exp of listContextExperiments(db, "running")) {
      const current = exp.measurementCommit === stamps.experiment ? exp : save(db, note({ ...exp, measurementCommit: stamps.experiment }, `${iso(now)} experiment stamp ${exp.measurementCommit ?? "unknown"} -> ${stamps.experiment ?? "unknown"}.`), now);
      try {
        settlePrimary(db, current, now, deps);
      } catch (error) {
        deps.log("primary failed", { id: exp.id, error: error instanceof Error ? error.message : String(error) });
      }
    }
    watchGuardrails(db, now, deps, stamps.experiment);
    const reserved = listContextExperiments(db).filter((e) => HOLDING.includes(e.status)).map((e) => e.scope);
    for (const exp of listContextExperiments(db, "queued")) {
      const blocked = reserved.some((scope) => overlaps(scope, exp.scope));
      reserved.push(exp.scope);
      if (blocked) continue;
      if (!active()) return;
      try {
        await startExperiment(db, exp, now, deps);
      } catch (error) {
        deps.log("start failed", { id: exp.id, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  let started = false;
  function startContextExperiments(getDb) {
    if (started) return () => {
    };
    started = true;
    let stopped = false, busy = false, timer;
    const loop = async () => {
      if (stopped || busy) return;
      busy = true;
      try {
        await sweepContextExperiments(getDb(), Date.now());
      } catch (error) {
        console.warn("[context-experiments] sweep failed:", error instanceof Error ? error.message : error);
      } finally {
        busy = false;
        if (!stopped) {
          timer = setTimeout(() => void loop(), EXPERIMENT_TIMING.sweepMs);
          timer.unref();
        }
      }
    };
    timer = setTimeout(() => void loop(), EXPERIMENT_TIMING.firstSweepMs);
    timer.unref();
    return () => {
      stopped = true;
      sweepEpoch++;
      clearTimeout(timer);
      started = false;
    };
  }
  return { baselineFor, experimentInterim, seedContextExperiments, sweepContextExperiments, startContextExperiments };
}

// src/index.ts
function activate(context) {
  let disposed = false;
  const controllers = /* @__PURE__ */ new WeakMap();
  const stops = /* @__PURE__ */ new Set();
  context.features.register("context-experiments", {
    controller(host) {
      let controller = controllers.get(host);
      if (!controller) {
        controller = createController({ ...host, active: () => !disposed && host.active() }, { profile: () => context.profile?.() ?? {} });
        const start = controller.startContextExperiments;
        controller.startContextExperiments = (getDb) => {
          if (disposed) return () => {
          };
          const stop = start(getDb);
          stops.add(stop);
          return () => {
            stops.delete(stop);
            stop();
          };
        };
        controllers.set(host, controller);
      }
      return controller;
    }
  });
  context.onDispose(() => {
    disposed = true;
    for (const stop of stops) stop();
    stops.clear();
  });
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  activate
});
