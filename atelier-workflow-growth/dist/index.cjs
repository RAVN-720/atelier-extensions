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
  proposal: () => proposal,
  workflowGrowth: () => workflowGrowth
});
module.exports = __toCommonJS(index_exports);

// src/policy.ts
function skillScore(evaluations) {
  const scored = evaluations.slice(-20).filter((e) => e.score !== null);
  return {
    score: scored.length ? Math.round(scored.reduce((sum, e) => sum + e.score, 0) / scored.length) : null,
    samples: scored.length
  };
}
function evaluationScore(input) {
  const sorted = input.baselines.filter((n) => n > 0).sort((a, b) => a - b), mid = Math.floor(sorted.length / 2);
  const baseline = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const efficiency = sorted.length >= 3 && input.durationMs && input.durationMs > 0 ? Math.round(100 * Math.min(1, baseline / input.durationMs)) : null;
  const attention = input.interventions === null ? null : Math.round(100 * Math.min(1, input.budget / Math.max(1, input.interventions)));
  const smoothness = !input.success ? 0 : input.visitsKnown ? Math.round(100 / (1 + input.retries + input.reworks)) : null;
  const parts = [
    [efficiency, 0.4],
    [attention, 0.3],
    [smoothness, 0.3]
  ];
  const weight = parts.reduce((s, [v, w]) => s + (v === null ? 0 : w), 0);
  return {
    efficiency,
    attention,
    smoothness,
    score: weight ? Math.round(parts.reduce((s, [v, w]) => s + (v ?? 0) * w, 0) / weight) : null,
    coverage: Math.round(weight * 100),
    missing: [
      efficiency === null ? "\u6548\u7387\uFF1A\u9700\u81F3\u5C11 3 \u7B46\u8F03\u65E9\u6210\u529F\u6A23\u672C\u8207\u6709\u6548\u5468\u8F49\u6642\u9593" : "",
      attention === null ? "\u6CE8\u610F\u529B\uFF1A\u6B77\u53F2\u4ECB\u5165\u7D00\u9304\u4E0D\u5B8C\u6574" : "",
      smoothness === null ? "\u9806\u66A2\u5EA6\uFF1A\u7F3A\u5C11 visit \u7D00\u9304" : ""
    ].filter(Boolean)
  };
}
function syncGrowthEvidence({ nodes, workflowTasks, records, interactions, observedSince, existing, budgetMap, insert }) {
  const nodeMap = new Map(nodes.filter((node) => node.kind === "stage").map((node) => [node.id, node]));
  const taskMap = new Map(workflowTasks.map((task) => [task.id, task]));
  records = records.filter((record) => nodeMap.has(record.nodeId));
  const known = new Set(existing.map((evaluation) => evaluation.recordId));
  const groups = /* @__PURE__ */ new Map();
  for (const r of records) {
    const key = JSON.stringify([r.taskId, r.nodeId]);
    const group = groups.get(key) ?? [];
    group.push(r);
    groups.set(key, group);
  }
  const byNode = /* @__PURE__ */ new Map();
  for (const e of existing) {
    const list = byNode.get(e.nodeId) ?? [];
    list.push(e);
    byNode.set(e.nodeId, list);
  }
  for (const r of records) {
    if (known.has(r.id) || !r.completedAt || r.status !== "done" && r.status !== "failed") continue;
    const prior = groups.get(JSON.stringify([r.taskId, r.nodeId])).filter((p) => p.completedAt !== null && p.completedAt <= r.completedAt);
    const visits = new Set(prior.map((p) => p.visitId).filter(Boolean));
    const retries = [...visits].reduce(
      (sum, id) => sum + Math.max(0, ...prior.filter((p) => p.visitId === id).map((p) => p.attempt - 1)),
      0
    );
    const earliest = Math.min(...prior.map((p) => p.createdAt));
    const interventions = earliest >= observedSince ? interactions.filter(
      (i) => i.taskId === r.taskId && i.nodeId === r.nodeId && i.answeredAt !== null && i.answeredAt <= r.completedAt
    ).length + prior.filter((p) => p.decidedBy === "human").length : null;
    const durationMs = r.completedAt > r.createdAt ? r.completedAt - r.createdAt : null;
    const budget = budgetMap.get(r.nodeId) ?? 1, success = r.status === "done";
    const nodeEvidence = byNode.get(r.nodeId) ?? [], baselineTasks = /* @__PURE__ */ new Map();
    for (let i = nodeEvidence.length - 1; i >= 0 && baselineTasks.size < 20; i--) {
      const e = nodeEvidence[i];
      if (e.taskId !== r.taskId && e.success && e.durationMs !== null && e.completedAt < r.completedAt && !baselineTasks.has(e.taskId))
        baselineTasks.set(e.taskId, e.durationMs);
    }
    const baselines = [...baselineTasks.values()];
    const score = evaluationScore({
      durationMs,
      baselines,
      interventions,
      budget,
      retries,
      reworks: Math.max(0, visits.size - 1),
      success,
      visitsKnown: prior.every((p) => !!p.visitId)
    });
    const snapshot = {
      recordId: r.id,
      taskId: r.taskId,
      taskTitle: taskMap.get(r.taskId).title,
      nodeId: r.nodeId,
      nodeName: nodeMap.get(r.nodeId).name,
      completedAt: r.completedAt,
      success,
      durationMs,
      model: r.model,
      interventions,
      budget,
      retries,
      reworks: Math.max(0, visits.size - 1),
      ...score,
      ruleVersion: 1
    };
    insert(snapshot);
    existing.push(snapshot);
    nodeEvidence.push(snapshot);
    byNode.set(r.nodeId, nodeEvidence);
  }
}

// src/index.ts
function proposal({ source, node, targetTask, goal, evaluations }) {
  return {
    name: `\u512A\u5316\uFF1A${source.name}`,
    title: `\u512A\u5316 ${targetTask?.title ?? node?.name ?? source.name}`,
    notes: `\u4F86\u6E90 workflow: ${source.id}
\u4F86\u6E90 step: ${node?.id ?? "\u5168\u90E8"}
\u4F86\u6E90 task: ${targetTask?.id ?? "\u5168\u90E8"}
\u6539\u5584\u76EE\u6A19\uFF1A${goal.trim()}
\u8A55\u5206\u898F\u5247 v1\uFF1B\u6CE8\u610F\u529B\u70BA\u4ECB\u5165\u6B21\u6578\uFF0C\u8017\u6642\u70BA\u5468\u8F49\u6642\u9593\u3002
\u8A55\u5206\u5FEB\u7167\uFF1A
${JSON.stringify(evaluations.filter((e) => (!node || e.nodeId === node.id) && (!targetTask || e.taskId === targetTask.id)).slice(-20))}`,
    stage: {
      name: "\u5206\u6790\u8207\u6539\u5584\u65B9\u6848",
      role: "\u6D41\u7A0B\u512A\u5316\u5DE5\u7A0B\u5E2B",
      goal: "Read the source task/workflow and the evidence in task notes. Diagnose execution efficiency, human intervention and retry/rework friction. Produce a concrete optimization proposal, verification plan and measurable before/after acceptance criteria. Save long reports under outputs/. Do not mutate the source workflow or production state. Any application of the proposal requires explicit user approval through the durable ask-user helper after presenting a reviewable proposal. Do not create another optimization task. Report the proposal path and evidence honestly.",
      outputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["summary", "proposalPath"],
        properties: { summary: { type: "string" }, proposalPath: { type: "string" } }
      }
    }
  };
}
var workflowGrowth = {
  syncGrowthEvidence,
  skillScore,
  sampleLimit: 20,
  validateBudget: (budget) => Number.isInteger(budget) && budget >= 0 && budget <= 100,
  proposal
};
function activate(context) {
  context.features.register("workflow-growth", workflowGrowth);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  activate,
  proposal,
  workflowGrowth
});
