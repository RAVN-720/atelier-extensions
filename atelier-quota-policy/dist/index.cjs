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
var wasm = "AGFzbQEAAAABRAtgAX8BfGABfwF/YAF/AGAGfHx8fHx8AGACfH8AYAJ/fwBgA39/fABgBX9/fHx8AX9gAAF8YAV/fH9/fAF/YAN/f38AAo4BCwNlbnYKZXZlbnRfdGltZQAAA2VudgVkZWx0YQABA2VudgJhdAAAA2VudgloYXNfcmVzZXQAAQNlbnYFcmVzZXQAAANlbnYHcHJlcGFyZQACA2VudgRnYWluAAADZW52B2VsYXBzZWQAAANlbnYEdXNlZAAAA2VudgRlbWl0AAMDZW52B3B1Ymxpc2gABAMNDAIFBgcICQgIBAgFCgQFAXABAQEFAwEAAQYWA38BQYCAAQt/AEGUgQELfwBBoIEBCwdhCgZtZW1vcnkCAAZhY2NlcHQADgVjbGVhcgAPBmRlY2lkZQAQBGZpcmUAEQdtaW5pbXVtABIFcGVha3MAEwZ3aW5kb3cAFApfX2RhdGFfZW5kAwELX19oZWFwX2Jhc2UDAgqGDAwDAAALUQMBfgF/AXxCACECAkAgASgCACIDIAEoAgRPDQAgASADQQFqNgIAIAMQgICAgAAhBCAAIAMQgYCAgAA2AhAgACAEOQMIQgEhAgsgACACNwMAC8cCBgF+AX8EfAF/AXwCf0IAIQMCQCABRQ0AIAFBf2oiBBCCgICAACEFIAQQg4CAgABFDQAgBBCEgICAACIGIAVlDQAgARCFgICAACAFRAAAAABwmWTBoCEHRAAAAAAAAAAAIQhBASEJRAAAAAAAAAAAIQoCQANAIAEgCUYNASAJQX9qIQsgCUEBaiIMIQkgCxCCgICAACAHZEUNACAIIAxBf2oiCRCGgICAAKAhCCAKIAkQh4CAgACgIQogDCEJDAALCyAEEIiAgIAAIQcgCkQAAAAAQHdbQWMNACACIAehIgJEAAAAAAAAAABlDQAgACAKOQMwIAAgBzkDECAAIAU5AwggACAIIAqjRAAAAABAd0tBoiIHOQMYIAAgAiAGIAWhRAAAAABAd0tBo6MiBTkDICAAIAcgBaM5AyhCASEDCyAAIAM3AwALOAEBf0EAIQUCQCAARQ0AIAFFDQAgAkQAAAAAAABZQGUgAyAEZXEgAkQAAAAAAAAAAGZxIQULIAULCwBEAAAAAAAA+D8LvgICA38FfCOAgICAAEHwAGsiBSSAgICAAEF/IQYCQCAARQ0AIABBf2ohBwJAAkACQAJAAkAgA0UNACAHEIKAgIAAIARhDQEMBQsgBxCIgICAACABZg0BCyAFIAAgARCNgICAACAFKAIARQ0DIAUrAzAhCCAFKwMoIQQgBSsDICEJIAUrAxghCiAFKwMQIQsgBSsDCCEMQQAhBiADDQIgAg0BQQAhBkEAIQMCQCAHRQ0AIAchAyAAQX5qEIKAgIAAIAcQgoCAgABiDQAgACEDCyAFQThqIAMgARCNgICAACAERAAAAAAAAAhAZkUNAiAFKAI4IAUrA2BEAAAAAAAACEBmcSEGDAILQQIhBgwCCyAERAAAAAAAAPg/ZiEGCyAMIAsgCiAJIAQgCBCJgICAAAsgBUHwAGokgICAgAAgBgsLAEQAAAAAAAAIQAsLAEQAAAAAQHdbQQu2BAYFfwF8AX4CfwF8AX8jgICAgABBwABrIgIkgICAgAAgAiABNgIkQQAhAyACQQA2AiAgAkICNwMIIAJBKGpBCGohBCACQQhqQQhqIQUgAkEgaiEGQQAhAQJAA0AgA0EDRg0BIAAgA0GA3dsBbLigIQcDQCACKQMIIQggAkICNwMIAkACQCAIQgJRDQAgBCAFKQMANwMAIARBCGogBUEIaikDADcDACACIAg3AygMAQsgAkEoaiAGEIyAgIAAIAIpAyghCAsCQAJAAkAgCKdBAXFFDQAgAisDMCAHZQ0BCyACKQMIQgJRDQFBgICBgABBJ0GEgYGAABCWgICAAAALIAIoAjggAWohAQwBCwsgA0EBaiEDIAJBCGpBEGoiCSACQShqQRBqIgopAwA3AwAgBSAEKQMANwMAIAIgAikDKDcDCCAHRAAAAABAd0tBoCELIAEhDANAIAIpAwghCCACQgI3AwgCQAJAIAhCAlENACAEIAUpAwA3AwAgBEEIaiAFQQhqKQMANwMAIAIgCDcDKAwBCyACQShqIAYQjICAgAAgAikDKCEICwJAAkACQCAIp0EBcUUNACACKwMwIAtjDQELIAIpAwhCAlENAUGAgIGAAEEnQYSBgYAAEJaAgIAAAAsgAigCOCAMaiIMIAEgDCABShshAQwBCwsgCSAKKQMANwMAIAUgBCkDADcDACACIAIpAyg3AwggByABEIqAgIAAIAwhAQwACwsgAkHAAGokgICAgAALCwBEAAAAAHCZZEELNgEBfyOAgICAAEEQayICJICAgIAAIAJBATsBDCACIAE2AgggAiAANgIEIAJBBGoQi4CAgAAAC00BAX8jgICAgABBIGsiAySAgICAACADQQA2AhAgA0EBNgIEIANCBDcCCCADIAE2AhwgAyAANgIYIAMgA0EYajYCACADIAIQlYCAgAAACwudAQEAQYCAAQuUAWFzc2VydGlvbiBmYWlsZWQ6IHNlbGYucGVla2VkLmlzX25vbmUoKS9ydXN0Yy9lZDYxZTdkN2UyNDI0OTRmYjcwNTdmMjY1NzMwMGQ5ZTc3YmI0ZmNiL2xpYnJhcnkvY29yZS9zcmMvaXRlci9hZGFwdGVycy9wZWVrYWJsZS5ycwAAACdAAABaAAAAJAEAABEAAAA=";

// src/pace.ts
var frame;
var compiled = new WebAssembly.Module(Buffer.from(wasm, "base64"));
var instantiate = (events, hours) => new WebAssembly.Instance(compiled, {
  env: {
    event_time: (i) => events[i].at,
    delta: (i) => events[i].delta,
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
var PACE_WINDOW_MS = pace.window();
var PACE_MIN_COVERAGE_MS = pace.minimum();
var PACE_FIRE_RATIO = pace.fire();
var PACE_CLEAR_RATIO = pace.clear();
function hourlyPeaks(from, events) {
  const hours = [];
  instantiate(events, hours).peaks(from, events.length);
  return hours;
}
function createPacePolicy(usedGains) {
  function evaluate(history, accountKey, now, cap, latched, exact) {
    const samples = history.filter(
      (s) => !!pace.accept(s.accountKey === accountKey, s.connected, typeof s.usedPercent === "number" ? s.usedPercent : NaN, s.at, now)
    ).sort((a, b) => a.at - b.at);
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
  function paceVerdict(samples, providerId, accountKey, now, latched, cap = automationCapPercent(providerId)) {
    return evaluate(samples, accountKey, now, cap, latched, false);
  }
  const paceKey = (providerId, accountKey) => `${providerId}:${accountKey}:pace`;
  function paceMessage(reading) {
    const rate = (value) => value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
    return `\u8FD1 3 \u5C0F\u6642\u6BCF\u5C0F\u6642\u7528\u6389 ${rate(reading.recentPerHour)}%\uFF0C\u662F\u53EF\u6301\u7E8C\u901F\u5EA6\uFF08\u6BCF\u5C0F\u6642 ${rate(reading.sustainablePerHour)}%\uFF09\u7684 ${rate(reading.ratio)} \u500D\u3002\u65B0\u7684\u81EA\u52D5\u5DE5\u4F5C\u5148\u66AB\u505C\uFF0C\u57F7\u884C\u4E2D\u7684\u4E0D\u53D7\u5F71\u97FF\u3002`;
  }
  return { paceKey, paceAt, paceVerdict, paceMessage };
}

// src/observations.ts
var QUOTA_POLL_MS = 5 * 6e4;
function createObservationPolicy(usedGains) {
  const { paceKey, paceMessage, paceVerdict } = createPacePolicy(usedGains);
  const UNREADABLE_WARN_MS = 30 * 6e4;
  const BURN_WINDOW_MS = 6 * 36e5;
  const validUsed = (used) => used != null && Number.isFinite(used) && used >= 0 && used <= 100;
  const timeLabel = (at) => new Date(at).toLocaleString("zh-TW", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
  function unreadableMessage(error, minutes) {
    const reason = /憑證已過期|token_expired/i.test(error ?? "") ? "\u767B\u5165\u6191\u8B49\u5DF2\u904E\u671F" : /信任|trust this folder|Quick safety check/i.test(error ?? "") ? "\u8CC7\u6599\u593E\u672A\u5B8C\u6210\u4FE1\u4EFB" : /尚未登入|not logged in|\/login/i.test(error ?? "") ? "\u5E33\u865F\u5C1A\u672A\u767B\u5165" : "\u672A\u53D6\u5F97\u7528\u91CF";
    return `\u5DF2\u9023\u7E8C ${minutes} \u5206\u9418\u8B80\u4E0D\u5230\u984D\u5EA6\uFF1A${reason}\u3002\u6253\u958B\u984D\u5EA6\u67E5\u770B\u8655\u7406\u65B9\u5F0F\u3002`;
  }
  function quotaObservations(snapshot, settings, now = Date.now(), history = [], latched = /* @__PURE__ */ new Set()) {
    if (snapshot.checkedAt > now || now - snapshot.checkedAt > QUOTA_POLL_MS) return [];
    const observations = [];
    const providers = snapshot.providers.filter((provider) => !provider.closing);
    for (const provider of providers) {
      const used = provider.weekly?.usedPercent, reset = provider.weekly?.resetAtMs;
      const readable2 = provider.connected && validUsed(used);
      const samples = history.filter((sample) => sample.providerId === provider.id && sample.at <= now).sort((a, b) => a.at - b.at);
      let unreadableSince = null;
      for (const sample of samples) {
        if (sample.connected && validUsed(sample.usedPercent)) unreadableSince = null;
        else unreadableSince ??= sample.at;
      }
      observations.push({
        key: `${provider.id}:unreadable`,
        accountName: provider.name,
        rule: "unreadable",
        active: !readable2 && unreadableSince != null && now - unreadableSince >= UNREADABLE_WARN_MS,
        usedPercent: null,
        remainingPercent: null,
        resetAtMs: null,
        episodeAtMs: unreadableSince ?? void 0,
        message: unreadableMessage(provider.error, Math.floor((now - (unreadableSince ?? now)) / 6e4))
      });
      const unreadableLong = observations.at(-1).active;
      for (const key of latched) {
        if (key.startsWith(`${provider.id}:`) && key.endsWith(":pace") && (provider.sprint?.active || unreadableLong || readable2 && provider.accountKey && key !== paceKey(provider.id, provider.accountKey))) {
          observations.push({ key, accountName: provider.name, rule: "pace", active: false, usedPercent: null, remainingPercent: null, resetAtMs: null });
        }
      }
      if (!readable2 || !provider.accountKey || reset == null || !Number.isFinite(reset) || reset <= now) continue;
      const pace2 = provider.sprint?.active ? null : paceVerdict(samples, provider.id, provider.accountKey, now, latched.has(paceKey(provider.id, provider.accountKey)), providerCap(provider));
      if (pace2) observations.push({
        key: paceKey(provider.id, provider.accountKey),
        accountName: provider.name,
        rule: "pace",
        active: pace2.active,
        usedPercent: used,
        remainingPercent: 100 - used,
        resetAtMs: reset,
        episodeAtMs: now,
        ...pace2.reading ? { message: paceMessage(pace2.reading) } : {}
      });
      const remaining = 100 - used;
      const rules = [
        ["lowUsage", settings.lowUsageEnabled && used < settings.lowUsagePercent],
        ["lowRemaining", settings.lowRemainingEnabled && remaining < settings.lowRemainingPercent],
        ["surplus", settings.surplusEnabled && remaining > settings.surplusPercent && reset - now <= settings.leadHours * 36e5]
      ];
      observations.push(...rules.map(([rule, active]) => ({
        key: `${provider.id}:${provider.accountKey}:${rule}`,
        active,
        accountName: provider.name,
        rule,
        usedPercent: used,
        remainingPercent: remaining,
        resetAtMs: reset
      })));
    }
    const readable = providers.filter((provider) => provider.connected && validUsed(provider.weekly?.usedPercent));
    if (readable.length) {
      const remaining = readable.reduce((sum, provider) => sum + Math.max(0, providerCap(provider) - provider.weekly.usedPercent), 0);
      const percent = remaining / readable.reduce((sum, provider) => sum + providerCap(provider), 0) * 100;
      const resets = readable.map((provider) => provider.weekly.resetAtMs).filter((at) => at != null && Number.isFinite(at) && at > now);
      const nextReset = resets.length ? Math.min(...resets) : null;
      let ratePerMs = 0, coverageMs = 0;
      for (const provider of readable) {
        const samples = history.filter((sample) => sample.providerId === provider.id && sample.at >= now - BURN_WINDOW_MS && sample.at <= now).sort((a, b) => a.at - b.at);
        let burn = 0, coverage = 0;
        for (let i = 1; i < samples.length; i++) {
          const prev = samples[i - 1], next = samples[i];
          if (!prev.connected || !next.connected || !validUsed(prev.usedPercent) || !validUsed(next.usedPercent) || !prev.accountKey || prev.accountKey !== next.accountKey || next.accountKey !== provider.accountKey) continue;
          const elapsed = next.at - prev.at;
          if (elapsed <= 0 || next.usedPercent < prev.usedPercent) continue;
          coverage += elapsed;
          burn += next.usedPercent - prev.usedPercent;
        }
        if (coverage >= 36e5) {
          ratePerMs += burn / coverage;
          coverageMs = Math.max(coverageMs, coverage);
        }
      }
      const eta = ratePerMs > 0 ? remaining / ratePerMs : null;
      const exhaustAt = eta != null && (nextReset == null || now + eta < nextReset) ? now + eta : null;
      observations.push({
        key: "pool:poolLow",
        accountName: "\u6240\u6709\u5E33\u865F",
        rule: "poolLow",
        active: settings.lowRemainingEnabled && (percent < settings.lowRemainingPercent || eta != null && eta <= 24 * 36e5 && nextReset != null && now + eta < nextReset),
        usedPercent: null,
        remainingPercent: percent,
        resetAtMs: nextReset,
        exhaustAtMs: exhaustAt,
        episodeAtMs: nextReset ?? now,
        message: `\u53EF\u7528\u81EA\u52D5\u5316\u984D\u5EA6\u5269 ${Math.round(percent)}%` + (exhaustAt == null ? "\u3002" : `\uFF1B\u7167\u8FD1 ${Math.round(coverageMs / 36e5 * 10) / 10} \u5C0F\u6642\u7684\u7528\u91CF\uFF0C\u7D04 ${timeLabel(exhaustAt)} \u7528\u5B8C\u3002`) + (nextReset == null ? "" : `\u6700\u65E9 ${timeLabel(nextReset)} \u91CD\u8A2D\u3002`)
      });
    }
    return observations;
  }
  function quotaNotices(snapshot, settings, now = Date.now(), history = []) {
    return quotaObservations(snapshot, settings, now, history).filter((item) => item.active).map(({ active: _, episodeAtMs: __, ...notice }) => notice);
  }
  return { quotaObservations, quotaNotices };
}

// src/cause.ts
function createCauseSnapshot(host) {
  const db = host.db, OWNER_TIME_ZONE = host.timeZone, ledgerCoverage = host.ledgerCoverage;
  const HOUR_MS = 36e5;
  const CHANGE_WINDOW_MS = 24 * HOUR_MS;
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
    const events = db2.prepare(`WITH runs AS (SELECT r.created_at AS start, CASE WHEN r.completed_at IS NOT NULL THEN r.completed_at
      WHEN r.status = 'running' THEN ? WHEN r.status = 'failed' THEN COALESCE(r.user_paused_at, CAST(r.output_submitted_at AS INTEGER), r.created_at) END AS "end"
    FROM task_stage_records r JOIN workflow_nodes n ON n.id = r.node_id WHERE r.created_at < ? AND n.assignee_type IN ('codex','claude')), valid AS (
      SELECT start, "end" FROM runs WHERE "end" > ? AND "end" > start
    ), events AS (
      SELECT MAX(start, ?) AS at, 1 AS delta FROM valid
      UNION ALL SELECT "end", -1 FROM valid WHERE "end" < ?
    ) SELECT at, SUM(delta) AS delta FROM events GROUP BY at ORDER BY at`).all(to, to, from, from, to);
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
    const changes = db.prepare(`SELECT occurred_at AS at, category, title FROM change_records WHERE occurred_at > ? AND occurred_at <= ? ORDER BY occurred_at`).all(to - CHANGE_WINDOW_MS, to);
    lines.push("Change records, last 24h:");
    if (!changes.length) lines.push("- none");
    for (const row of changes) lines.push(`- ${clock(row.at)} [${row.category}] ${row.title}`);
    const settings = SETTINGS_FILES.flatMap((file) => {
      try {
        const mtime = host.settingModifiedAt(file);
        return mtime > to - CHANGE_WINDOW_MS && mtime <= to ? [`- ${file} saved ${clock(mtime)}`] : [];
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
  autoStartsAt: (resetAt) => resetAt - 4 * 36e5,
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
