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
  createUsageAnalytics: () => createUsageAnalytics
});
module.exports = __toCommonJS(index_exports);

// src/efficiency/calibration.ts
var DAY_MS = 864e5;
var MIN_HISTORY = 10;
var NEIGHBORS = 8;
var dimensions = ["effort", "uncertainty", "scope", "verification"];
function valid(s) {
  return s.points > 0 && s.points <= 9 && s.created > 0 && s.assessed != null && s.assessed >= s.created && (s.credited == null || s.assessed < s.credited) && dimensions.every((k) => Number.isInteger(s[k]) && s[k] >= 0 && s[k] <= 2) && dimensions.reduce((n, k) => n + s[k], 1) === s.points;
}
function distance(s, t) {
  return Math.abs(s.points - t.points) + (s.workflow === t.workflow ? 0 : 2) + (s.project === t.project ? 0 : 2) + dimensions.reduce((n, k) => n + Math.abs(s[k] - t[k]), 0);
}
function medianRate(group) {
  const rates = group.map((t) => t.actual / t.points).sort((a, b) => a - b);
  const mid = Math.floor(rates.length / 2);
  return rates.length % 2 ? rates[mid] : (rates[mid - 1] + rates[mid]) / 2;
}
function forecast(task, history) {
  if (!valid(task)) return null;
  const prior = history.filter((s) => s.id !== task.id && s.credited != null && s.credited < task.created && s.credited >= task.created - 30 * DAY_MS && s.lastAt < task.created && s.actual > 0 && valid(s));
  if (prior.length < MIN_HISTORY) return null;
  const globalRate = medianRate(prior);
  const peers = prior.map((s) => ({ s, d: distance(s, task) })).sort((a, b) => a.d - b.d || b.s.credited - a.s.credited || a.s.id.localeCompare(b.s.id)).slice(0, NEIGHBORS).map((item) => item.s);
  const rate = (medianRate(peers) + globalRate) / 2;
  return {
    baseline: Math.round(task.points * globalRate),
    expected: Math.round(task.points * rate),
    calibratedPoints: task.points * rate / globalRate,
    samples: peers.length
  };
}
function calibrate(samples, from, to, eligible) {
  const rows = [], active = [];
  let actual = 0, expected = 0, error = 0, baselineError = 0, evaluated = 0, activeEvaluated = 0;
  const history = samples.filter((s) => s.credited != null && valid(s) && s.actual > 0);
  for (const s of samples) {
    if (s.created < to - 60 * DAY_MS || s.credited != null && (s.credited < from || s.credited > to) || s.actual <= 0 || s.lastAt > to || s.assessed == null || s.assessed > to) continue;
    const prediction = forecast(s, history);
    if (!prediction) continue;
    const { baseline, ...estimate } = prediction;
    if (s.credited !== null) {
      evaluated++;
      actual += s.actual;
      expected += estimate.expected;
      error += Math.abs(s.actual - estimate.expected);
      baselineError += Math.abs(s.actual - baseline);
    } else activeEvaluated++;
    if (s.actual <= estimate.expected) continue;
    const list = s.credited !== null ? rows : active;
    list.push({
      taskId: s.id,
      title: "",
      points: s.points,
      ...estimate,
      actual: s.actual,
      excess: s.actual - estimate.expected,
      rework: 0,
      retry: 0,
      unclassified: 0,
      step: null,
      stepTokens: 0
    });
  }
  const top = (list, n) => list.sort((a, b) => b.excess - a.excess || a.taskId.localeCompare(b.taskId)).slice(0, n);
  return {
    eligible,
    evaluated,
    actual,
    expected,
    wape: evaluated >= 5 ? error / actual : null,
    baselineWape: evaluated >= 5 ? baselineError / actual : null,
    overruns: rows.length,
    activeOverruns: active.length,
    activeEvaluated,
    rows: top(rows, 20),
    active: top(active, 10),
    trend: []
  };
}
function deliveryTrend(live, days, to) {
  return Array.from({ length: days }, (_, i) => {
    const at = to - (days - 1 - i) * DAY_MS;
    const batch = live.filter((t) => t.at > at - 7 * DAY_MS && t.at <= at);
    const points = batch.reduce((n, t) => n + t.points, 0);
    const tokens2 = batch.reduce((n, t) => n + t.tokens, 0);
    const tasks = batch.filter((t) => t.points > 0).length;
    return { at, points, tokens: tokens2, tasks, perPoint: tasks >= 5 && points > 0 && tokens2 > 0 ? tokens2 / points : null };
  });
}

// src/efficiency/forecast-reads.ts
function readForecasts({ read, params, cte, taskKind, rework, version, days, eligible }) {
  const { from, to } = params;
  const headline = "(MAX(0,l.input_tokens-l.cached_input_tokens)+l.output_tokens)";
  const query = (sql, extra = {}) => read.all(cte + sql, [{ ...params, ...extra }]);
  const samples = query(`, candidates AS MATERIALIZED (
    SELECT w.task_id AS id, w.points, w.assessed_at AS assessed, w.credited_at AS credited,
      t.created_at AS created, t.project_id AS project, COALESCE(f.forked_from_workflow_id,t.workflow_id) AS workflow,
      CASE WHEN json_valid(w.assessment) THEN w.assessment END AS score
    FROM work_units w JOIN tasks t ON t.id=w.task_id LEFT JOIN workflows f ON f.id=t.workflow_id
    WHERE w.points BETWEEN 1 AND 9 AND w.assessed_at <= @to AND
      ((w.status='credited' AND w.credited_at BETWEEN @history AND @to)
        OR (w.status='open' AND t.status='in_progress' AND w.credited_at IS NULL AND t.created_at>=@oldest))
  ), costs AS (
    SELECT l.task_id, SUM(${headline}) AS actual, MAX(l.at) AS lastAt
    FROM ledger l
    WHERE l.task_id IN (SELECT id FROM candidates) AND ${taskKind} AND l.at<=COALESCE((SELECT w.credited_at FROM work_units w WHERE w.task_id=l.task_id),@to)
    GROUP BY l.task_id
  ) SELECT id,points,assessed,credited,created,project,workflow,actual,lastAt,
    json_extract(score,'$.dimensions.effort') AS effort, json_extract(score,'$.dimensions.scope') AS scope,
    json_extract(score,'$.dimensions.uncertainty') AS uncertainty, json_extract(score,'$.dimensions.verification') AS verification
    FROM candidates JOIN costs ON costs.task_id=candidates.id`, { history: to - 90 * DAY_MS, oldest: to - 60 * DAY_MS });
  const result = calibrate(samples, from, to, eligible);
  const selected = new Map([...result.rows, ...result.active].map((r) => [r.taskId, r]));
  if (selected.size) {
    const detail = query(`,
      detail AS MATERIALIZED (
        SELECT l.task_id AS id, COALESCE(l.node_id,r.node_id) AS node, ${headline} AS cost,
          ${rework} AS redo,l.attempt
        FROM ledger l LEFT JOIN task_stage_records r ON r.id=l.stage_record_id
        WHERE l.task_id IN (SELECT value FROM json_each(@ids)) AND ${taskKind}
          AND l.at<=COALESCE((SELECT w.credited_at FROM work_units w WHERE w.task_id=l.task_id),@to)
      )
      SELECT d.id,substr(t.title,1,240) AS title,n.name AS step,SUM(d.cost) AS cost,
        SUM(CASE WHEN d.redo=1 THEN d.cost ELSE 0 END) AS rework,
        SUM(CASE WHEN d.redo=0 AND d.attempt>1 THEN d.cost ELSE 0 END) AS retry,
        SUM(CASE WHEN d.redo IS NULL THEN d.cost ELSE 0 END) AS unknown
      FROM detail d JOIN tasks t ON t.id=d.id LEFT JOIN workflow_nodes n ON n.id=d.node
      GROUP BY d.id,d.node ORDER BY d.id,d.node`, { ids: JSON.stringify([...selected.keys()]) });
    for (const part of detail) {
      const row = selected.get(part.id);
      row.title = part.title;
      row.rework += part.rework;
      row.retry += part.retry;
      row.unclassified += part.unknown;
      if (part.step && part.cost > row.stepTokens) {
        row.step = part.step;
        row.stepTokens = part.cost;
      }
    }
  }
  const live = query(`, live AS (
    SELECT task_id,live_at AS at,CASE WHEN state='credited' THEN COALESCE(credited_points,0) ELSE 0 END AS points
    FROM work_points_v2 WHERE version=@version AND state IN ('credited','covered') AND live_at BETWEEN @start AND @to
  ), costs AS (
    SELECT l.task_id, SUM(${headline}) AS tokens FROM ledger l
    WHERE l.task_id IN (SELECT task_id FROM live) AND ${taskKind} AND l.at<=@to GROUP BY l.task_id
  ) SELECT live.at,live.points,COALESCE(costs.tokens,0) AS tokens
    FROM live LEFT JOIN costs ON costs.task_id=live.task_id`, { version, start: from - 6 * DAY_MS });
  result.trend = deliveryTrend(live, days, to);
  return result;
}

// src/efficiency/report.ts
var DAY = 864e5;
var THIN = 5;
var LABELS = { stage: "\u968E\u6BB5", subagent: "\u5B50\u4EE3\u7406", task_chat: "\u4EFB\u52D9\u5C0D\u8A71", user_chat: "\u5C0D\u8A71", helper: "\u8F14\u52A9\u547C\u53EB", schedule: "\u6392\u7A0B", owner: "Owner" };
var LANES = { claude: "Claude", codex1: "Codex 1", codex2: "Codex 2" };
var TIERS = { small: "\u5C0F\u578B", medium: "\u4E2D\u578B", large: "\u5927\u578B\uFF0F\u524D\u7AEF", other: "\u5176\u4ED6 workflow" };
var empty = () => ({ requests: 0, uncachedInput: 0, cacheWrite: 0, cachedInput: 0, output: 0, reasoning: 0, headline: 0 });
var add = (a, b) => {
  for (const key of Object.keys(a)) a[key] += b[key];
};
var ratio = (a, b) => b > 0 ? a / b : null;
var TASK_KIND = "(kind IN ('stage','task_chat') OR (kind = 'subagent' AND parent_kind IN ('stage','subagent','task_chat')))";
var TOKEN_SUM = `COUNT(*) AS requests, COALESCE(SUM(MAX(0,input_tokens-cached_input_tokens)),0) AS uncachedInput,
  COALESCE(SUM(cache_write_tokens),0) AS cacheWrite, COALESCE(SUM(cached_input_tokens),0) AS cachedInput,
  COALESCE(SUM(output_tokens),0) AS output, COALESCE(SUM(reasoning_tokens),0) AS reasoning,
  COALESCE(SUM(MAX(0,input_tokens-cached_input_tokens)+output_tokens),0) AS headline`;
var COUNTS = ["requests", "uncachedInput", "cacheWrite", "cachedInput", "output", "reasoning", "headline"];
function tokens(row) {
  return Object.fromEntries(COUNTS.map((k) => [k, Number(row[k] ?? 0)]));
}
var modelKey = (runtime, model, effort) => JSON.stringify([runtime, model, effort]);
function buildTokenEfficiencyReport(host, input, now) {
  const read = host.reportReads();
  const days = input.days === 7 || input.days === 30 ? input.days : 14;
  const from = now - days * DAY, to = now;
  const fallback = read.fallbackLedger();
  const columns = [
    "runtime",
    "model",
    "reasoning_effort",
    "lane",
    "at",
    "input_tokens",
    "cached_input_tokens",
    "cache_write_tokens",
    "output_tokens",
    "reasoning_tokens",
    "kind",
    "parent_kind",
    "task_id",
    "stage_record_id",
    "visit_id",
    "node_id",
    "attempt",
    "is_rework",
    "helper_purpose"
  ];
  const cte = `WITH fallback_ledger AS (SELECT ${columns.map((k) => `json_extract(value,'$.${k}') AS ${k}`).join(",")} FROM json_each(@fallback)),
    ledger AS (SELECT ${columns.join(",")} FROM model_requests UNION ALL SELECT * FROM fallback_ledger),
    delivered AS (SELECT task_id FROM work_units WHERE status='credited' AND credited_at>=@from AND credited_at<=@to),
    task_ledger AS (SELECT ${columns.join(",")} FROM model_requests WHERE task_id IN (SELECT task_id FROM delivered) AND ${TASK_KIND}
      UNION ALL SELECT * FROM fallback_ledger WHERE task_id IN (SELECT task_id FROM delivered) AND ${TASK_KIND})`;
  const params = { fallback: JSON.stringify(fallback.map((row) => Object.fromEntries(columns.map((k) => [k, row[k]])))), from, to };
  const all = (sql) => read.all(`${cte} ${sql}`, [params]);
  const one = (sql) => read.one(`${cte} ${sql}`, [params]);
  const tasks = all(`SELECT d.task_id AS id, COALESCE(w.credited_points,0) AS points,
    t.project_id AS projectId,p.name AS projectName,wf.name AS workflowName,f.name AS forkedFromName
    FROM delivered d JOIN work_units w ON w.task_id=d.task_id LEFT JOIN tasks t ON t.id=d.task_id
    LEFT JOIN projects p ON p.id=t.project_id LEFT JOIN workflows wf ON wf.id=t.workflow_id LEFT JOIN workflows f ON f.id=wf.forked_from_workflow_id`);
  const parts = all(`SELECT task_id AS taskId, CASE WHEN lane IN ('codex1','codex2','claude') OR lane GLOB 'codex-*' OR lane GLOB 'claude-*' THEN lane ELSE 'unknown' END AS lane,
    COALESCE(runtime,'unknown') AS runtime,COALESCE(model,'unknown') AS model,reasoning_effort AS effort,${TOKEN_SUM}
    FROM task_ledger GROUP BY task_id,lane,runtime,model,reasoning_effort`);
  const groups = [];
  const byDimension = /* @__PURE__ */ new Map();
  const bucket = (dimension, key, label) => {
    let map = byDimension.get(dimension);
    if (!map) {
      map = /* @__PURE__ */ new Map();
      byDimension.set(dimension, map);
    }
    let a = map.get(key);
    if (!a) {
      a = { key, label, tasks: /* @__PURE__ */ new Set(), points: 0, tokens: empty() };
      map.set(key, a);
    }
    return a;
  };
  const labels = { ...LANES, ...host.accountLabels() };
  const totals = empty(), taskModels = /* @__PURE__ */ new Map();
  let creditedPoints = 0;
  const mergeModel = (map, p) => {
    const key = modelKey(p.runtime, p.model, p.effort);
    let m = map.get(key);
    if (!m) {
      m = { runtime: p.runtime, model: p.model, effort: p.effort, tokens: empty() };
      map.set(key, m);
    }
    add(m.tokens, tokens(p));
  };
  const partsByTask = /* @__PURE__ */ new Map();
  for (const p of parts) {
    const rows = partsByTask.get(p.taskId) ?? [];
    rows.push(p);
    partsByTask.set(p.taskId, rows);
    mergeModel(taskModels, p);
  }
  for (const task of tasks) {
    creditedPoints += task.points;
    const taskParts = partsByTask.get(task.id) ?? [], whole = empty();
    for (const p of taskParts) add(whole, tokens(p));
    add(totals, whole);
    const tier = host.tierForWorkflow(task.workflowName, task.forkedFromName);
    for (const a of [bucket("tier", tier, TIERS[tier]), bucket("project", task.projectId ?? "none", task.projectName ?? "\u672A\u5206\u5C08\u6848")]) {
      a.tasks.add(task.id);
      a.points += task.points;
      add(a.tokens, whole);
    }
    for (const dimension of ["lane", "model"]) {
      if (!taskParts.length || whole.headline === 0) {
        const a = bucket(dimension, "unknown", "\u672A\u77E5");
        a.tasks.add(task.id);
        a.points += task.points;
        if (!whole.headline) add(a.tokens, whole);
        continue;
      }
      for (const p of taskParts) {
        const key = dimension === "lane" ? p.lane : modelKey(p.runtime, p.model, p.effort);
        const label = dimension === "lane" ? labels[p.lane] ?? "\u672A\u77E5" : `${p.model}${p.effort ? ` \xB7 ${p.effort}` : ""}`;
        const a = bucket(dimension, key, label);
        a.tasks.add(task.id);
        a.points += task.points * p.headline / whole.headline;
        add(a.tokens, tokens(p));
      }
    }
  }
  for (const [dimension, map] of byDimension) for (const a of map.values()) groups.push({
    dimension,
    key: a.key,
    label: a.label,
    tasks: a.tasks.size,
    points: a.points,
    tokens: a.tokens,
    headlinePerTask: ratio(a.tokens.headline, a.tasks.size),
    pointsPerMTok: ratio(a.points, a.tokens.headline / 1e6),
    thin: a.tasks.size < THIN
  });
  groups.sort((a, b) => Number(a.thin) - Number(b.thin) || (b.pointsPerMTok ?? -1) - (a.pointsPerMTok ?? -1));
  const rework = `COALESCE(l.is_rework,(SELECT CASE WHEN ${host.reworkVisitSql} THEN 1 ELSE 0 END FROM task_node_visits v WHERE v.id=l.visit_id),
    CASE WHEN l.visit_id IS NULL AND (l.kind='task_chat' OR (l.kind='subagent' AND l.parent_kind='task_chat')) THEN 0 END)`;
  const shares = one(`SELECT COALESCE(SUM(CASE WHEN (${rework})=1 THEN MAX(0,input_tokens-cached_input_tokens)+output_tokens ELSE 0 END),0) AS rework,
    COALESCE(SUM(CASE WHEN attempt>1 AND (${rework})=0 THEN MAX(0,input_tokens-cached_input_tokens)+output_tokens ELSE 0 END),0) AS retry,
    COALESCE(SUM(CASE WHEN (${rework}) IS NULL THEN MAX(0,input_tokens-cached_input_tokens)+output_tokens ELSE 0 END),0) AS unclassified FROM task_ledger l`);
  const records = all(`SELECT r.task_id AS taskId,t.complexity AS assessment,r.id,r.node_id AS nodeId,COALESCE(r.visit_id,r.id) AS visitKey,
    COALESCE((SELECT MAX(l.is_rework) FROM task_ledger l WHERE l.stage_record_id=r.id),
      CASE WHEN v.id IS NOT NULL THEN CASE WHEN ${host.reworkVisitSql} THEN 1 ELSE 0 END END) AS rework,
    COALESCE(n.workflow_id,t.workflow_id,'') AS workflowId,COALESCE(w.name,'') AS workflowName,
    COALESCE(n.name,r.node_id) AS nodeName,COALESCE(n.assignee_type,'') AS runtime,0 AS retained
    FROM task_stage_records r JOIN delivered d ON d.task_id=r.task_id LEFT JOIN tasks t ON t.id=r.task_id
    LEFT JOIN task_node_visits v ON v.id=r.visit_id LEFT JOIN workflow_nodes n ON n.id=r.node_id LEFT JOIN workflows w ON w.id=COALESCE(n.workflow_id,t.workflow_id)
    UNION ALL
    SELECT l.task_id AS taskId,t.complexity AS assessment,l.stage_record_id AS id,l.node_id AS nodeId,COALESCE(l.visit_id,l.stage_record_id) AS visitKey,MAX(l.is_rework) AS rework,
      COALESCE(n.workflow_id,'') AS workflowId,COALESCE(w.name,'') AS workflowName,COALESCE(n.name,l.node_id) AS nodeName,
      COALESCE(n.assignee_type,MAX(CASE WHEN l.kind<>'subagent' THEN l.runtime END),MAX(l.runtime),'') AS runtime,1 AS retained
    FROM task_ledger l LEFT JOIN tasks t ON t.id=l.task_id LEFT JOIN workflow_nodes n ON n.id=l.node_id LEFT JOIN workflows w ON w.id=n.workflow_id
    WHERE l.stage_record_id IS NOT NULL AND l.node_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM task_stage_records r WHERE r.id=l.stage_record_id)
    GROUP BY l.stage_record_id,l.node_id,COALESCE(l.visit_id,l.stage_record_id)`);
  const recordUsage = all(`SELECT stage_record_id AS stageRecordId,COALESCE(runtime,'unknown') AS runtime,
    COALESCE(model,'unknown') AS model,reasoning_effort AS effort,${TOKEN_SUM},
    SUM(CASE WHEN kind='subagent' THEN MAX(0,input_tokens-cached_input_tokens)+output_tokens ELSE 0 END) AS subagent,
    SUM(CASE WHEN attempt>1 THEN MAX(0,input_tokens-cached_input_tokens)+output_tokens ELSE 0 END) AS retry
    FROM task_ledger WHERE stage_record_id IS NOT NULL GROUP BY stage_record_id,runtime,model,reasoning_effort`);
  const emissions = new Map(all(`SELECT s.node_id AS nodeId,SUM(CASE WHEN EXISTS
    (SELECT 1 FROM task_node_visits p WHERE p.task_id=k.task_id AND p.node_id=k.to_node_id AND p.created_at<k.created_at) THEN 1 ELSE 0 END) AS rejections
    FROM workflow_tokens k JOIN workflow_edges g ON g.id=k.edge_id JOIN task_node_visits s ON s.id=k.source_visit_id
    WHERE k.task_id IN (SELECT task_id FROM delivered) AND ${host.guardedEmissionSql}
      AND k.source_visit_id IN (SELECT visit_id FROM task_stage_records WHERE task_id IN (SELECT task_id FROM delivered)) GROUP BY s.node_id`).map((r) => [r.nodeId, r.rejections]));
  const usageByRecord = /* @__PURE__ */ new Map();
  for (const p of recordUsage) {
    const list = usageByRecord.get(p.stageRecordId) ?? [];
    list.push(p);
    usageByRecord.set(p.stageRecordId, list);
  }
  const stepAccs = /* @__PURE__ */ new Map();
  for (const r of records) {
    const key = JSON.stringify([r.workflowId, r.nodeId]);
    let s = stepAccs.get(key);
    if (!s) {
      s = { meta: r, visits: /* @__PURE__ */ new Set(), reworkVisits: /* @__PURE__ */ new Set(), unknownVisits: /* @__PURE__ */ new Set(), retained: false, attempts: 0, tokens: empty(), subagent: 0, retry: 0, rework: 0, unclassified: 0, models: /* @__PURE__ */ new Map() };
      stepAccs.set(key, s);
    }
    s.retained ||= Boolean(r.retained);
    s.visits.add(r.visitKey);
    s.attempts++;
    if (r.rework === 1) s.reworkVisits.add(r.visitKey);
    if (r.rework === null) s.unknownVisits.add(r.visitKey);
    for (const p of usageByRecord.get(r.id) ?? []) {
      add(s.tokens, tokens(p));
      s.subagent += p.subagent;
      s.retry += p.retry;
      if (r.rework === 1) s.rework += p.headline;
      if (r.rework === null) s.unclassified += p.headline;
      mergeModel(s.models, p);
    }
  }
  const steps = [...stepAccs.values()].map((s) => ({
    workflowId: s.meta.workflowId,
    workflowName: s.meta.workflowName,
    nodeId: s.meta.nodeId,
    nodeName: s.meta.nodeName,
    runtime: s.meta.runtime,
    visits: s.visits.size,
    attempts: s.attempts,
    tokensPerVisit: Object.fromEntries(COUNTS.map((k) => [k, Math.round(s.tokens[k] / s.visits.size)])),
    subagentShare: ratio(s.subagent, s.tokens.headline) ?? 0,
    reworkShare: s.unknownVisits.size ? null : s.reworkVisits.size / s.visits.size,
    reworkTokenShare: ratio(s.rework, s.tokens.headline) ?? 0,
    retryTokenShare: ratio(s.retry, s.tokens.headline) ?? 0,
    unclassifiedTokenShare: ratio(s.unclassified, s.tokens.headline) ?? 0,
    rejectionRate: !s.retained && emissions.has(s.meta.nodeId) ? emissions.get(s.meta.nodeId) / s.visits.size : null,
    models: [...s.models.values()],
    thin: s.visits.size < THIN
  })).sort((a, b) => b.reworkTokenShare - a.reworkTokenShare);
  const routedByRecord = /* @__PURE__ */ new Map(), routedByVisit = /* @__PURE__ */ new Map(), routedByNode = /* @__PURE__ */ new Map();
  const vectorKey = (...parts2) => JSON.stringify(parts2);
  for (const a of all(`SELECT task_id AS taskId,node_id AS nodeId,
    record_id AS recordId,visit_id AS visitId,cell_json AS cell FROM model_routing_assignments
    WHERE task_id IN (SELECT task_id FROM delivered) ORDER BY created_at,id`)) {
    routedByRecord.set(vectorKey(a.taskId, a.nodeId, a.recordId), a.cell);
    const visitKey = vectorKey(a.taskId, a.nodeId, a.visitId);
    if (!routedByVisit.has(visitKey)) routedByVisit.set(visitKey, a.cell);
    routedByNode.set(vectorKey(a.taskId, a.nodeId), a.cell);
  }
  const profiles = new Map(all(`SELECT task_id AS taskId,node_id AS nodeId,cell_json AS cell
    FROM model_task_profiles WHERE task_id IN (SELECT task_id FROM delivered)`).map((p) => [vectorKey(p.taskId, p.nodeId), p.cell]));
  const cellAccs = /* @__PURE__ */ new Map();
  for (const r of records) {
    const saved = routedByVisit.get(vectorKey(r.taskId, r.nodeId, r.visitKey)) ?? routedByRecord.get(vectorKey(r.taskId, r.nodeId, r.id)) ?? routedByNode.get(vectorKey(r.taskId, r.nodeId)) ?? profiles.get(vectorKey(r.taskId, r.nodeId));
    const vector = host.selectedCell(saved, r.assessment);
    const complexity = vector?.complexity ?? null, workload = vector?.workload ?? null;
    const key = vectorKey(r.workflowId, r.nodeId, String(complexity), String(workload));
    let c = cellAccs.get(key);
    if (!c) {
      c = { meta: r, complexity, workload, visits: /* @__PURE__ */ new Set(), tasks: /* @__PURE__ */ new Set(), tokens: empty(), rework: 0, retry: 0 };
      cellAccs.set(key, c);
    }
    c.visits.add(r.visitKey);
    c.tasks.add(r.taskId);
    for (const p of usageByRecord.get(r.id) ?? []) {
      add(c.tokens, tokens(p));
      c.retry += p.retry;
      if (r.rework === 1) c.rework += p.headline;
    }
  }
  const stepCells = [...cellAccs.values()].map((c) => ({
    workflowId: c.meta.workflowId,
    workflowName: c.meta.workflowName,
    nodeId: c.meta.nodeId,
    nodeName: c.meta.nodeName,
    complexity: c.complexity,
    workload: c.workload,
    visits: c.visits.size,
    tasks: c.tasks.size,
    tokensPerVisit: Object.fromEntries(COUNTS.map((k) => [k, Math.round(c.tokens[k] / c.visits.size)])),
    reworkTokenShare: ratio(c.rework, c.tokens.headline) ?? 0,
    retryTokenShare: ratio(c.retry, c.tokens.headline) ?? 0,
    thin: c.tasks.size < THIN
  }));
  const stepCellCoverage = { visits: 0, knownVisits: 0, visitShare: null, tokens: 0, knownTokens: 0, tokenShare: null };
  for (const c of cellAccs.values()) {
    stepCellCoverage.visits += c.visits.size;
    stepCellCoverage.tokens += c.tokens.headline;
    if (c.complexity !== null && c.workload !== null) {
      stepCellCoverage.knownVisits += c.visits.size;
      stepCellCoverage.knownTokens += c.tokens.headline;
    }
  }
  stepCellCoverage.visitShare = ratio(stepCellCoverage.knownVisits, stepCellCoverage.visits);
  stepCellCoverage.tokenShare = ratio(stepCellCoverage.knownTokens, stepCellCoverage.tokens);
  const windowRows = all(`SELECT kind,CASE WHEN ${TASK_KIND} THEN 1 ELSE 0 END AS task,
    CASE WHEN kind='helper' THEN COALESCE(NULLIF(helper_purpose,''),'\u8F14\u52A9\u547C\u53EB') ELSE kind END AS label,${TOKEN_SUM}
    FROM ledger WHERE at>=@from AND at<=@to AND kind NOT IN ('outside','unknown') GROUP BY kind,task,label`);
  const windowHeadline = windowRows.reduce((n, r) => n + r.headline, 0);
  const kinds = [];
  const overhead = [];
  for (const kind of Object.keys(LABELS)) {
    const rows = windowRows.filter((r) => r.kind === kind);
    for (const task of kind === "subagent" ? [true, false] : [kind === "stage" || kind === "task_chat"]) {
      const tt = empty();
      for (const r of rows.filter((r2) => Boolean(r2.task) === task)) add(tt, tokens(r));
      if (kind === "subagent" && !tt.requests && task === false) continue;
      kinds.push({ kind, label: LABELS[kind], task, tokens: tt, share: ratio(tt.headline, windowHeadline) ?? 0 });
    }
  }
  for (const r of windowRows.filter((r2) => !r2.task)) overhead.push({ kind: r.kind, label: r.kind === "helper" ? r.label : LABELS[r.kind], tokens: tokens(r), share: ratio(r.headline, windowHeadline) ?? 0 });
  overhead.sort((a, b) => b.tokens.headline - a.tokens.headline);
  const models = all(`SELECT COALESCE(runtime,'unknown') AS runtime,COALESCE(model,'unknown') AS model,reasoning_effort AS effort,${TOKEN_SUM}
    FROM ledger WHERE at>=@from AND at<=@to AND kind NOT IN ('unknown','outside') GROUP BY runtime,model,reasoning_effort`).map((r) => ({ runtime: r.runtime, model: r.model, effort: r.effort, tokens: tokens(r) }));
  const coverage = host.ledgerCoverage(from, to);
  coverage.runTotalTokens = fallback.filter((r) => Number(r.at) >= from && Number(r.at) <= to).reduce((n, r) => n + Math.max(0, Number(r.input_tokens) - Number(r.cached_input_tokens)) + Number(r.output_tokens), 0);
  const scored = read.one(`SELECT COUNT(*) AS n,COUNT(w.points) AS scored FROM tasks t LEFT JOIN work_units w ON w.task_id=t.id
    WHERE t.status='done' AND t.completed_at>=? AND t.completed_at<=?`, [from, to]);
  coverage.deliveredTasks = scored.n;
  coverage.deliveredTasksScored = scored.scored;
  const v2 = read.one(
    `${cte}, live AS (SELECT task_id,credited_points,state FROM work_points_v2 WHERE version=@v2 AND state IN ('credited','covered') AND live_at>=@from AND live_at<=@to)
    SELECT (SELECT COALESCE(SUM(credited_points),0) FROM live WHERE state='credited') AS points,
    (SELECT COALESCE(SUM(MAX(0,input_tokens-cached_input_tokens)+output_tokens),0) FROM ledger WHERE task_id IN (SELECT task_id FROM live) AND ${TASK_KIND}) AS headline`,
    [{ ...params, v2: host.workPointsVersion }]
  );
  const calibration = readForecasts({ read, params, cte, taskKind: TASK_KIND, rework, version: host.workPointsVersion, days, eligible: tasks.length });
  return { days, from, to, calibration, totals: {
    tasksDelivered: tasks.length,
    creditedPoints,
    tokens: totals,
    headlinePerTask: ratio(totals.headline, tasks.length),
    pointsPerMTok: ratio(creditedPoints, totals.headline / 1e6),
    pointsV2: v2.points,
    pointsV2PerMTok: ratio(v2.points, v2.headline / 1e6),
    firstPassShare: totals.headline > 0 ? 1 - (shares.rework + shares.retry + shares.unclassified) / totals.headline : 0,
    reworkTokenShare: ratio(shares.rework, totals.headline) ?? 0,
    retryTokenShare: ratio(shares.retry, totals.headline) ?? 0,
    unclassifiedTokenShare: ratio(shares.unclassified, totals.headline) ?? 0,
    overheadTokenShare: ratio(overhead.reduce((n, r) => n + r.tokens.headline, 0), windowHeadline),
    models: [...taskModels.values()]
  }, groups, steps, stepCells, stepCellCoverage, kinds, overhead, models, coverage };
}

// src/pacing.ts
var HOUR_MS = 36e5;
function calculatePacing(window, now, host) {
  const { rangeStart, rangeEnd, account, cap } = window;
  const providerId = host.quotaAccountId(account);
  const samples = host.pacingSamples(providerId, now, rangeStart);
  const { work, points } = host.pacingWork(account, rangeStart, rangeEnd);
  const gains = host.usedGains(samples.map((sample) => ({ at: sample.at, usedPercent: sample.used, resetAtMs: sample.resetAt, accountKey: sample.accountKey })));
  const hours = [];
  for (let at = rangeStart, bucket = 0; at < rangeEnd; at += HOUR_MS, bucket++) {
    const inHour = samples.filter((sample) => sample.at >= at && sample.at < at + HOUR_MS);
    const last = inHour.at(-1);
    const burn = last ? inHour.reduce((sum, sample) => sum + (gains[samples.indexOf(sample)]?.gain ?? 0), 0) : null;
    const sustainable = last && last.resetAt != null && last.resetAt > last.at ? Math.max(0, cap - last.used) / ((last.resetAt - last.at) / HOUR_MS) : null;
    const rows = work.filter((row) => row.bucket === bucket);
    const tokens2 = rows.reduce((sum, row) => sum + row.tokens, 0);
    const hourPoints = rows.reduce((sum, row) => sum + (points.get(row.taskId) ?? 0), 0);
    const scoredTokens = rows.reduce((sum, row) => sum + ((points.get(row.taskId) ?? 0) > 0 ? row.tokens : 0), 0);
    hours.push({ at, usedPercent: last?.used ?? null, burnPercent: burn, sustainablePercent: sustainable, tasks: rows.length, points: hourPoints, tokens: tokens2, tokensPerPoint: hourPoints > 0 ? scoredTokens / hourPoints : null });
  }
  const accountKey = samples.at(-1)?.accountKey;
  return { ...window, hours, alarmSince: accountKey ? host.paceAlarmSince(providerId, accountKey) : null };
}

// src/ranking.ts
var CACHE_WEIGHT = 0.1;
var OUTPUT_WEIGHT = { codex: 8, claude: 5 };
var PER_KIND = 30;
var isClaude = (runtime) => !!runtime && runtime.startsWith("claude");
function runWeight(row) {
  const input = Math.max(0, row.inputTokens ?? 0);
  const cached = Math.min(input, Math.max(0, row.cachedInputTokens ?? 0));
  const output = Math.max(0, row.outputTokens ?? 0);
  const llm = row.runtime === "codex" || isClaude(row.runtime);
  return {
    weight: input - cached + cached * CACHE_WEIGHT + output * (isClaude(row.runtime) ? OUTPUT_WEIGHT.claude : OUTPUT_WEIGHT.codex),
    estimated: llm && row.cachedInputTokens == null && input > 0
  };
}
function accountOf(row, isAccountId) {
  if (isAccountId(row.account)) return row.account;
  return isClaude(row.runtime) ? "claude" : null;
}
function owner(row) {
  if (row.source === "task") return row.taskTitle != null ? { kind: "task", id: row.sourceId, label: row.taskTitle, detail: row.projectName, openable: true } : { kind: "task", id: row.sourceId, label: "\u5DF2\u522A\u9664\u7684\u4EFB\u52D9", detail: row.sourceId.slice(0, 8), openable: false };
  if (row.source === "chat") {
    if (row.chatTaskId && row.chatTaskTitle != null) return { kind: "task", id: row.chatTaskId, label: row.chatTaskTitle, detail: row.chatProjectName, openable: true };
    if (row.ownerName) return { kind: "session", id: row.sourceId, label: `\u8CA0\u8CAC\u4EBA\uFF1A${row.ownerName}`, detail: "\u8CA0\u8CAC\u4EBA\u5C0D\u8A71", openable: true };
    return row.chatTitle != null ? { kind: "chat", id: row.sourceId, label: row.chatTitle, detail: row.chatProjectName, openable: true } : { kind: "chat", id: row.sourceId, label: "\u5DF2\u522A\u9664\u7684\u5C0D\u8A71", detail: row.sourceId.slice(0, 8), openable: false };
  }
  const label = row.label || (row.source === "voice" ? "\u8A9E\u97F3" : row.source === "narration" ? "\u65C1\u767D" : "\u5176\u4ED6\u81EA\u52D5\u5316");
  return { kind: "session", id: `label:${label}`, label, detail: row.source === "voice" || row.source === "narration" ? "\u8A9E\u97F3" : "\u81EA\u52D5\u5316", openable: false };
}
function rankUsage(window, { rankingRows, isAccountId, seededAccounts }) {
  const { rangeStart, rangeEnd, account } = window;
  const rows = rankingRows(rangeStart, rangeEnd);
  const inOrder = (accounts) => {
    const present = new Set(accounts);
    return [...seededAccounts.filter((id) => present.has(id)), ...[...present].filter((id) => !seededAccounts.includes(id)).sort()];
  };
  const groups = /* @__PURE__ */ new Map();
  const perAccount = /* @__PURE__ */ new Map();
  let total = 0;
  for (const row of rows) {
    const runAccount = accountOf(row, isAccountId);
    if (account && runAccount !== account) continue;
    const { weight, estimated } = runWeight(row);
    total += weight;
    perAccount.set(runAccount ?? "unknown", (perAccount.get(runAccount ?? "unknown") ?? 0) + weight);
    const who = owner(row);
    const key = `${who.kind}:${who.id}`;
    let entry = groups.get(key);
    if (!entry) {
      entry = { ...who, accounts: [], runs: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, weightedTokens: 0, lastAt: row.at, estimated: false };
      groups.set(key, entry);
    }
    if (runAccount && !entry.accounts.includes(runAccount)) entry.accounts.push(runAccount);
    entry.runs += 1;
    entry.inputTokens += row.inputTokens ?? 0;
    entry.cachedInputTokens += row.cachedInputTokens ?? 0;
    entry.outputTokens += row.outputTokens ?? 0;
    entry.weightedTokens += weight;
    entry.lastAt = Math.max(entry.lastAt, row.at);
    entry.estimated ||= estimated;
  }
  const share = (value) => total > 0 ? Math.round(value / total * 1e3) / 10 : 0;
  const ranked = [...groups.values()].filter((entry) => entry.weightedTokens > 0).sort((a, b) => b.weightedTokens - a.weightedTokens || b.lastAt - a.lastAt);
  const entries = ["task", "chat", "session"].flatMap((kind) => ranked.filter((entry) => entry.kind === kind).slice(0, PER_KIND)).sort((a, b) => b.weightedTokens - a.weightedTokens || b.lastAt - a.lastAt).map((entry) => ({ ...entry, accounts: inOrder(entry.accounts).filter((id) => seededAccounts.includes(id)), allAccounts: inOrder(entry.accounts), weightedTokens: Math.round(entry.weightedTokens), share: share(entry.weightedTokens) }));
  const rowsOf = (weights) => [...inOrder([...weights.keys()].filter(isAccountId)), "unknown"].filter((value) => (weights.get(value) ?? 0) > 0).map((value) => ({ account: value, weightedTokens: Math.round(weights.get(value)), share: share(weights.get(value)) }));
  const known = /* @__PURE__ */ new Map();
  for (const [id, weight] of perAccount) {
    const row = id === "unknown" || seededAccounts.includes(id) ? id : "unknown";
    known.set(row, (known.get(row) ?? 0) + weight);
  }
  return { ...window, totalWeightedTokens: Math.round(total), accounts: rowsOf(known), allAccounts: rowsOf(perAccount), entries };
}

// src/index.ts
function createUsageAnalytics(host) {
  return {
    ranking: (window) => rankUsage(window, host),
    pacing: (window, now) => calculatePacing(window, now, host),
    efficiency: (input, now) => buildTokenEfficiencyReport(host.efficiency, input, now)
  };
}
function activate(context) {
  context.features.register("usage-analytics", { createService: createUsageAnalytics });
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  activate,
  createUsageAnalytics
});
