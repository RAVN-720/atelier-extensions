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
  activate: () => activate,
  quotaPolicy: () => quotaPolicy
});
module.exports = __toCommonJS(index_exports);

// src/shared/quota.ts
var quotaSprintProvider = (id) => id.startsWith("claude") ? "claude" : "codex";
var AUTOMATION_CAP = 90;
var CODEX_AUTOMATION_CAP = 95;
var automationCapPercent = (id) => quotaSprintProvider(id) === "claude" ? AUTOMATION_CAP : CODEX_AUTOMATION_CAP;
var providerCap = (provider) => provider.automationCapPercent ?? automationCapPercent(provider.id);
var QUOTA_SPRINT_LEAD_MS = 4 * 36e5;
var CODEX_DAY_MS = 864e5;
var CODEX_WEEK_MS = 7 * CODEX_DAY_MS;

// src/pace-wasm.json
var wasm = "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";

// src/pace.ts
var frame;
var compiled = new WebAssembly.Module(Buffer.from(wasm, "base64"));
var unavailable = () => {
  throw new Error("No quota poll in progress");
};
var noPoll = {
  select: unavailable,
  sample_time: unavailable,
  sample_usage: unavailable,
  same_account: unavailable,
  weekly_usage: unavailable,
  weekly_reset: unavailable,
  cap_percent: unavailable,
  has_account: unavailable,
  sprint: unavailable,
  report_account: unavailable,
  report_pool: unavailable
};
function eventReader(events) {
  let current;
  return {
    next_event_time() {
      const step = events.next();
      current = step.done ? void 0 : step.value;
      return current?.at ?? NaN;
    },
    delta: () => current.delta
  };
}
var instantiate = (events, hours, poll = noPoll) => new WebAssembly.Instance(compiled, {
  env: {
    ...poll,
    ...eventReader(events),
    publish: (hour, peak) => hours.push({ hour, peak }),
    at: (i) => frame.samples[i].at,
    used: (i) => frame.samples[i].usedPercent,
    has_reset: (i) => frame.samples[i].resetAtMs != null,
    reset: (i) => frame.samples[i].resetAtMs,
    prepare: (n) => {
      const { samples, usedGains } = frame;
      frame.gains = usedGains(samples.slice(0, n));
    },
    gain: (i) => frame.gains[i]?.gain ?? 0,
    elapsed: (i) => frame.gains[i]?.elapsedMs ?? 0,
    emit(at, usedPercent, recentPerHour, sustainablePerHour, ratio, coverageMs) {
      frame.reading = { at, usedPercent, recentPerHour, sustainablePerHour, ratio, coverageMs };
    }
  }
}).exports;
var pace = instantiate();
var autoStartsAt = (reset) => pace.auto_starts_at(reset);
var changesSince = (alarm) => pace.changes_since(alarm);
var PACE_WINDOW_MS = pace.window();
var PACE_MIN_COVERAGE_MS = pace.minimum();
var PACE_FIRE_RATIO = pace.fire();
var PACE_CLEAR_RATIO = pace.clear();
function hourlyPeaks(from, events) {
  const hours = [];
  const iterator = events[Symbol.iterator]();
  try {
    instantiate(iterator, hours).peaks(from);
    return hours;
  } finally {
    iterator.return?.();
  }
}
function createPacePolicy(usedGains) {
  function evaluate(history, accountKey, now, cap, latched, exact, provider) {
    const samples = history.filter(
      (s) => (provider == null || s.providerId === provider) && !!pace.accept(s.accountKey === accountKey, s.connected, typeof s.usedPercent === "number" ? s.usedPercent : NaN, s.at, now)
    );
    if (provider == null) samples.sort((a, b) => a.at - b.at);
    const previous = frame;
    const instance = previous ? instantiate() : pace;
    frame = { samples, usedGains, gains: [] };
    try {
      const status = instance.decide(samples.length, cap, latched, exact, now);
      if (status === -1) return void 0;
      if (status === 2) return { active: false, reading: null, overCap: true };
      return { active: status === 1, reading: frame.reading };
    } catch (error) {
      if (instance === pace) pace = instantiate();
      throw error;
    } finally {
      frame = previous;
    }
  }
  function paceAt(samples, providerId, accountKey, at, cap = automationCapPercent(providerId)) {
    return evaluate(samples, accountKey, at, cap, false, true)?.reading ?? null;
  }
  function paceVerdict(samples, providerId, accountKey, now, latched, cap = automationCapPercent(providerId), orderedPoll = false) {
    return evaluate(samples, accountKey, now, cap, latched, false, orderedPoll ? providerId : void 0);
  }
  const paceKey = (providerId, accountKey) => `${providerId}:${accountKey}:pace`;
  function paceMessage(reading) {
    const rate = (value) => value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
    return `\u8FD1 3 \u5C0F\u6642\u6BCF\u5C0F\u6642\u7528\u6389 ${rate(reading.recentPerHour)}%\uFF0C\u662F\u53EF\u6301\u7E8C\u901F\u5EA6\uFF08\u6BCF\u5C0F\u6642 ${rate(reading.sustainablePerHour)}%\uFF09\u7684 ${rate(reading.ratio)} \u500D\u3002\u65B0\u7684\u81EA\u52D5\u5DE5\u4F5C\u5148\u66AB\u505C\uFF0C\u57F7\u884C\u4E2D\u7684\u4E0D\u53D7\u5F71\u97FF\u3002`;
  }
  return { paceKey, paceAt, paceVerdict, paceMessage };
}
var timeLabel = (at) => new Date(at).toLocaleString("zh-TW", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
function unreadableMessage(error, minutes) {
  const reason = /憑證已過期|token_expired/i.test(error ?? "") ? "\u767B\u5165\u6191\u8B49\u5DF2\u904E\u671F" : /信任|trust this folder|Quick safety check/i.test(error ?? "") ? "\u8CC7\u6599\u593E\u672A\u5B8C\u6210\u4FE1\u4EFB" : /尚未登入|not logged in|\/login/i.test(error ?? "") ? "\u5E33\u865F\u5C1A\u672A\u767B\u5165" : "\u672A\u53D6\u5F97\u7528\u91CF";
  return `\u5DF2\u9023\u7E8C ${minutes} \u5206\u9418\u8B80\u4E0D\u5230\u984D\u5EA6\uFF1A${reason}\u3002\u6253\u958B\u984D\u5EA6\u67E5\u770B\u8655\u7406\u65B9\u5F0F\u3002`;
}
function chronological(history) {
  let previous = -Infinity;
  for (const sample of history) {
    if (sample.at < previous) return history.filter((s) => !Number.isNaN(s.at)).sort((a, b) => a.at - b.at);
    if (!Number.isNaN(sample.at)) previous = sample.at;
  }
  return history;
}
function createObservationPolicy(usedGains) {
  const { paceKey, paceMessage, paceVerdict } = createPacePolicy(usedGains);
  function quotaObservations(snapshot, settings, now = Date.now(), history = [], latched = /* @__PURE__ */ new Set()) {
    const out = [];
    let provider;
    let samples;
    const usage = (connected, used) => connected && typeof used === "number" ? used : NaN;
    const instance = instantiate(void 0, void 0, {
      select(i) {
        provider = snapshot.providers[i];
        samples ??= chronological(history);
        return !provider.closing;
      },
      sample_time: (i) => samples[i].providerId === provider.id ? samples[i].at : NaN,
      sample_usage: (i) => usage(samples[i].connected, samples[i].usedPercent),
      same_account: (i) => !!samples[i].accountKey && samples[i].accountKey === provider.accountKey,
      weekly_usage: () => usage(provider.connected, provider.weekly?.usedPercent),
      weekly_reset: () => typeof provider.weekly?.resetAtMs === "number" ? provider.weekly.resetAtMs : NaN,
      cap_percent: () => providerCap(provider),
      has_account: () => !!provider.accountKey,
      sprint: () => !!provider.sprint?.active,
      report_account(since, unreadable, releaseAll, releaseOther, eligible, pace2, lowUsage, lowRemaining, surplus) {
        const { id, name: accountName, accountKey, error } = provider;
        const episodeAtMs = Number.isNaN(since) ? void 0 : since;
        const empty = { accountName, usedPercent: null, remainingPercent: null, resetAtMs: null };
        out.push({
          ...empty,
          key: id + ":unreadable",
          rule: "unreadable",
          active: !!unreadable,
          episodeAtMs,
          message: unreadableMessage(error, Math.floor((now - (episodeAtMs ?? now)) / 6e4))
        });
        const key = paceKey(id, accountKey);
        for (const latch of latched) {
          if (latch.startsWith(id + ":") && latch.endsWith(":pace") && (releaseAll || releaseOther && latch !== key))
            out.push({ ...empty, key: latch, rule: "pace", active: false });
        }
        if (!eligible) return;
        const { usedPercent, resetAtMs } = provider.weekly;
        const details = { accountName, usedPercent, remainingPercent: 100 - usedPercent, resetAtMs };
        if (pace2) {
          const verdict = paceVerdict(samples, id, accountKey, now, latched.has(key), providerCap(provider), true);
          if (verdict) out.push({
            ...details,
            key,
            rule: "pace",
            active: verdict.active,
            episodeAtMs: now,
            ...verdict.reading ? { message: paceMessage(verdict.reading) } : {}
          });
        }
        const flags = { lowUsage, lowRemaining, surplus };
        for (const rule of Object.keys(flags))
          out.push({ ...details, key: id + ":" + accountKey + ":" + rule, rule, active: !!flags[rule] });
      },
      report_pool(percent, reset, exhaust, coverageMs, active) {
        const nextReset = Number.isNaN(reset) ? null : reset;
        const exhaustAt = Number.isNaN(exhaust) ? null : exhaust;
        out.push({
          key: "pool:poolLow",
          accountName: "\u6240\u6709\u5E33\u865F",
          rule: "poolLow",
          active: !!active,
          usedPercent: null,
          remainingPercent: percent,
          resetAtMs: nextReset,
          exhaustAtMs: exhaustAt,
          episodeAtMs: nextReset ?? now,
          message: `\u53EF\u7528\u81EA\u52D5\u5316\u984D\u5EA6\u5269 ${Math.round(percent)}%` + (exhaustAt == null ? "\u3002" : `\uFF1B\u7167\u8FD1 ${Math.round(coverageMs / 36e5 * 10) / 10} \u5C0F\u6642\u7684\u7528\u91CF\uFF0C\u7D04 ${timeLabel(exhaustAt)} \u7528\u5B8C\u3002`) + (nextReset == null ? "" : `\u6700\u65E9 ${timeLabel(nextReset)} \u91CD\u8A2D\u3002`)
        });
      }
    });
    instance.observe(
      now,
      snapshot.checkedAt,
      snapshot.providers.length,
      history.length,
      settings.lowUsageEnabled ? settings.lowUsagePercent : NaN,
      settings.lowRemainingEnabled ? settings.lowRemainingPercent : NaN,
      settings.surplusEnabled ? settings.surplusPercent : NaN,
      settings.leadHours,
      settings.lowRemainingEnabled
    );
    return out;
  }
  function quotaNotices(snapshot, settings, now = Date.now(), history = []) {
    return quotaObservations(snapshot, settings, now, history).filter((item) => item.active).map(({ active: _, episodeAtMs: __, ...notice }) => notice);
  }
  return { quotaObservations, quotaNotices };
}

// src/cause.ts
function rows(statement, ...params) {
  return statement.iterate ? statement.iterate(...params) : statement.all(...params);
}
function createCauseSnapshot(host) {
  const db = host.db, OWNER_TIME_ZONE = host.timeZone, ledgerCoverage = host.ledgerCoverage;
  const TOP = 5;
  const SETTINGS_FILES = ["execution-settings.json", "quota-settings.json"];
  const headline = (alias = "") => `MAX(0, ${alias}input_tokens - ${alias}cached_input_tokens) + ${alias}output_tokens`;
  const formatter = new Intl.DateTimeFormat("en-GB", { timeZone: OWNER_TIME_ZONE, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const clock = (at) => formatter.format(at);
  const tokens = (n) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1e3)}k`;
  function ledgerLine(from, to) {
    const ledger = ledgerCoverage(from, to);
    if (ledger.coverage == null) return "Token ledger: no readings in this window; token figures below are unavailable, not zero.";
    const caveats = [ledger.scanPending && "scan still catching up", ledger.scanBacklogBytes > 0 && `${Math.ceil(ledger.scanBacklogBytes / 1e6)} MB unread`].filter(Boolean);
    const partial = caveats.length || !ledger.met;
    return `Token ledger: ${Math.round(ledger.coverage * 100)}% of session tokens attributed to Atelier work${caveats.length ? ` (${caveats.join(", ")})` : ""}${partial ? "; figures below are partial." : "."}`;
  }
  function concurrentRuns(db2, from, to) {
    const events = rows(db2.prepare(`WITH runs AS (SELECT r.created_at AS start, CASE WHEN r.completed_at IS NOT NULL THEN r.completed_at
      WHEN r.status = 'running' THEN ? WHEN r.status = 'failed' THEN COALESCE(r.user_paused_at, CAST(r.output_submitted_at AS INTEGER), r.created_at) END AS "end"
    FROM task_stage_records r JOIN workflow_nodes n ON n.id = r.node_id WHERE r.created_at < ? AND n.assignee_type IN ('codex','claude')), valid AS (
      SELECT start, "end" FROM runs WHERE "end" > ? AND "end" > start
    ), events AS (
      SELECT MAX(start, ?) AS at, 1 AS delta FROM valid
      UNION ALL SELECT "end", -1 FROM valid WHERE "end" < ?
    ) SELECT at, SUM(delta) AS delta FROM events GROUP BY at ORDER BY at`), to, to, from, from, to);
    const hours = hourlyPeaks(from, events).map(({ hour, peak }) => `${clock(hour)} ${peak}`);
    return `Concurrent stage runs (peak per hour): ${hours.join("; ")}`;
  }
  function openRuns(db2, from, to) {
    const runs = db2.prepare(`SELECT t.title, COALESCE(n.name, r.node_id) AS node, e.started_at AS startedAt,
      (SELECT COALESCE(SUM(${headline("m.")}), 0) FROM model_requests m WHERE m.root_session_id = e.session_id AND m.at > ? AND m.at <= ?) AS tokens,
      EXISTS(SELECT 1 FROM task_node_visits v JOIN agent_interactions q ON q.scope_kind = 'workflow-stage' AND q.scope_id = r.task_id
        AND q.scope_version = v.node_id || ':' || v.arrived_at AND q.status = 'pending' WHERE v.id = r.visit_id) AS formPending
    FROM token_usage_events e NOT INDEXED JOIN task_stage_records r ON r.id = e.ref_id LEFT JOIN tasks t ON t.id = e.source_id
    LEFT JOIN workflow_nodes n ON n.id = r.node_id
    WHERE e.rowid IN (
      SELECT rowid FROM token_usage_events WHERE ended_at > ?
      UNION ALL
      SELECT rowid FROM token_usage_events WHERE source = 'task' AND ended_at IS NULL)
      AND e.source = 'task' AND e.started_at <= ?
      AND (e.ended_at > ? OR (e.ended_at IS NULL AND r.status = 'running'))
    ORDER BY tokens DESC, e.started_at, e.rowid`).all(from, to, to, to, to);
    return `Open stage runs at alarm: ${runs.length}${runs.map((run) => `; "${run.title ?? ""}" ${run.node ?? "-"} open since ${clock(run.startedAt)}, ${tokens(run.tokens)} in window${run.formPending ? ", form pending" : ""}`).join("")}`;
  }
  function paceCauseSnapshot(alarm) {
    const to = alarm.since, from = to - PACE_WINDOW_MS;
    const lines = [`Pace alarm ${alarm.providerId} (account ${alarm.accountKey}) fired ${clock(to)} Taipei. Window ${clock(from)}\u2013${clock(to)}.`];
    lines.push(ledgerLine(from, to));
    lines.push(concurrentRuns(db, from, to));
    lines.push(openRuns(db, from, to));
    const lanes = db.prepare(`SELECT COALESCE(lane, '-') AS lane, SUM(${headline()}) AS tokens FROM model_requests
    WHERE at > ? AND at <= ? GROUP BY lane ORDER BY tokens DESC`).all(from, to);
    lines.push(`Tokens by lane: ${lanes.map((row) => `${row.lane} ${tokens(row.tokens)}`).join("; ") || "none recorded"}`);
    const [summary] = db.prepare(`SELECT COUNT(*) AS runs, SUM(n) AS total, MAX(n) AS peak FROM (
    SELECT COUNT(DISTINCT CASE WHEN depth > 0 THEN thread_id END) AS n FROM model_requests
    WHERE at > ? AND at <= ? AND stage_record_id IS NOT NULL GROUP BY stage_record_id)`).all(from, to);
    if (summary.runs) {
      lines.push(`Sub-agents per stage run: ${summary.runs} runs, average ${(summary.total / summary.runs).toFixed(1)}, max ${summary.peak}`);
    } else lines.push("Sub-agents per stage run: no stage runs recorded");
    const topTasks = db.prepare(`SELECT r.task_id AS taskId, t.title, SUM(${headline("r.")}) AS tokens,
    COALESCE(w.rework_rounds, 0) AS rework FROM model_requests r LEFT JOIN tasks t ON t.id = r.task_id LEFT JOIN work_units w ON w.task_id = r.task_id
    WHERE r.at > ? AND r.at <= ? AND r.task_id IS NOT NULL GROUP BY r.task_id ORDER BY tokens DESC LIMIT ?`).all(from, to, TOP);
    lines.push("Top tasks by tokens:", ...topTasks.length ? topTasks.map((row) => `- ${row.taskId} "${row.title ?? ""}" ${tokens(row.tokens)}, rework rounds ${row.rework}`) : ["- none"]);
    const topStages = db.prepare(`SELECT COALESCE(n.name, r.node_id) AS name, COUNT(DISTINCT r.stage_record_id) AS runs, SUM(${headline("r.")}) AS tokens
    FROM model_requests r LEFT JOIN workflow_nodes n ON n.id = r.node_id
    WHERE r.at > ? AND r.at <= ? AND r.node_id IS NOT NULL GROUP BY COALESCE(n.name, r.node_id) ORDER BY tokens DESC LIMIT ?`).all(from, to, TOP);
    lines.push("Top stages by tokens:", ...topStages.length ? topStages.map((row) => `- ${row.name}: ${tokens(row.tokens)} over ${row.runs} runs`) : ["- none"]);
    const since = changesSince(to);
    const changes = rows(db.prepare(
      `SELECT occurred_at AS at, category, title FROM change_records WHERE occurred_at > ? AND occurred_at <= ? ORDER BY occurred_at`
    ), since, to);
    lines.push("Change records, last 24h:");
    const start = lines.length;
    for (const row of changes) lines.push(`- ${clock(row.at)} [${row.category}] ${row.title}`);
    if (start === lines.length) lines.push("- none");
    const settings = SETTINGS_FILES.flatMap((file) => {
      try {
        const mtime = host.settingModifiedAt(file);
        return mtime > since && mtime <= to ? [`- ${file} saved ${clock(mtime)}`] : [];
      } catch {
        return [];
      }
    });
    lines.push("Settings saved, last 24h:", ...settings.length ? settings : ["- none"]);
    return lines.join("\n");
  }
  return paceCauseSnapshot;
}

// src/index.ts
var quotaPolicy = {
  contractVersion: 1,
  autoStartsAt,
  observations: ({ snapshot, settings, now, history, latched, usedGains }) => createObservationPolicy(usedGains).quotaObservations(snapshot, settings, now, history, latched).map((item) => ({
    ...item,
    title: `${item.accountName} \xB7 ${{ lowRemaining: "\u5269\u9918\u984D\u5EA6\u504F\u4F4E", lowUsage: "\u7528\u91CF\u504F\u4F4E", surplus: "\u91CD\u8A2D\u524D\u5C1A\u6709\u5269\u9918\u984D\u5EA6", unreadable: "\u8B80\u4E0D\u5230\u984D\u5EA6", poolLow: "\u81EA\u52D5\u5316\u984D\u5EA6\u5FEB\u7528\u5B8C", pace: "\u984D\u5EA6\u6D88\u8017\u904E\u5FEB" }[item.rule]}`,
    message: item.message ?? `\u5DF2\u4F7F\u7528 ${item.usedPercent ?? "\u2014"}%\uFF0C\u5269\u9918 ${item.remainingPercent ?? "\u2014"}%\u3002`
  })),
  cause: ({ alarm, ...host }) => createCauseSnapshot(host)(alarm)
};
function activate(context) {
  context.features.register("quota-policy", quotaPolicy);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  activate,
  quotaPolicy
});
