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
  WORKTREE_CHILD_TIMEOUT_MS: () => WORKTREE_CHILD_TIMEOUT_MS,
  activate: () => activate,
  buildWorktreeOwnersManifest: () => buildWorktreeOwnersManifest,
  createWorktreeCacheService: () => createWorktreeCacheService
});
module.exports = __toCommonJS(index_exports);
var import_node_child_process = require("node:child_process");
var import_node_fs = require("node:fs");
var import_node_path = require("node:path");
var import_node_util = require("node:util");
var WORKTREE_CHILD_TIMEOUT_MS = 30 * 6e4;
function normalized(value, home) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) return null;
  const expanded = value.startsWith("~/") ? (0, import_node_path.join)(home, value.slice(2)) : value;
  return (0, import_node_path.isAbsolute)(expanded) ? (0, import_node_path.resolve)(expanded) : null;
}
function buildWorktreeOwnersManifest(host, now = Date.now(), profile = {}) {
  const sql = host.db(), home = host.home(), source = host.sourceRepository();
  const repoRows = sql.prepare(`SELECT directory AS path FROM projects WHERE directory IS NOT NULL
    UNION SELECT path FROM project_resources WHERE kind='repo'`).all();
  const repositories = [...new Set([...repoRows.map((row) => normalized(row.path, home)), normalized(source, home)].filter((path) => path !== null))].sort();
  if (sql.prepare(`SELECT 1 FROM task_stage_records r JOIN tasks t ON t.id=r.task_id
    WHERE r.output IS NOT NULL AND NOT json_valid(r.output) LIMIT 1`).get()) {
    throw new Error("Invalid legacy worktree ownership record");
  }
  const rows = sql.prepare(`SELECT r.task_id, json_extract(r.output,'$.worktreePath') AS w,
    json_extract(r.output,'$.repositoryPath') AS p, t.status, t.completed_at, t.updated_at,
    EXISTS(SELECT 1 FROM task_node_visits v WHERE v.task_id=t.id AND v.status='active') AS active_visit
    FROM task_stage_records r JOIN tasks t ON t.id=r.task_id WHERE json_valid(r.output)`).all();
  const owned = /* @__PURE__ */ new Map();
  for (const row of rows) {
    for (const value of [row.w, row.p]) {
      const path = normalized(value, home);
      if (!path) continue;
      const active = !["done", "canceled"].includes(row.status) || !!row.active_visit;
      const at = row.completed_at ?? row.updated_at;
      const finished = Number.isFinite(at) && at >= 0;
      const current = owned.get(path) ?? { path, state: "finished", finishedAt: null, taskIds: [] };
      if (active || !finished) current.state = "active";
      if (finished) current.finishedAt = Math.max(current.finishedAt ?? 0, at);
      if (!current.taskIds.includes(row.task_id)) current.taskIds.push(row.task_id);
      owned.set(path, current);
    }
  }
  const stableCheckout = normalized(source, home);
  if (!stableCheckout) throw new Error("Stable checkout unavailable");
  const extraExcludedRoots = [...new Set((Array.isArray(profile.excludedRoots) ? profile.excludedRoots : []).map((path) => normalized(path, home)).filter((path) => path !== null))].sort();
  return {
    version: 1,
    generatedAt: now,
    home,
    dataDir: (0, import_node_path.resolve)(host.dataPath()),
    stableCheckout,
    repositories,
    ...extraExcludedRoots.length ? { extraExcludedRoots } : {},
    owned: [...owned.values()].sort((a, b) => a.path.localeCompare(b.path))
  };
}
var runChild = (0, import_node_util.promisify)(import_node_child_process.execFile);
var validDomain = (domain) => !!domain && Array.isArray(domain.deleted) && Array.isArray(domain.planned) && ["pruned", "skipped"].includes(domain.status) && [[domain.deletedCount, domain.deleted], [domain.plannedCount, domain.planned]].every(([count, paths]) => count === void 0 || Number.isSafeInteger(count) && count >= paths.length);
function createWorktreeCacheService(host, script, profile = () => ({})) {
  const errors = /* @__PURE__ */ new Set();
  const markerPath = () => (0, import_node_path.join)(host.retentionDirectory(), "worktree-caches-last-run.json");
  function logError(error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!errors.has(message)) {
      errors.add(message);
      console.warn("[worktree-caches]", message);
    }
  }
  async function prune(options) {
    try {
      if (!(0, import_node_fs.existsSync)(script)) throw new Error("Worktree cache script unavailable");
      const file = (0, import_node_path.join)(host.retentionDirectory(), "worktree-owners.json");
      host.writePrivateJson(file, buildWorktreeOwnersManifest(host, Date.now(), profile()));
      const { stdout } = await runChild(process.execPath, [
        script,
        "--json",
        "--data",
        host.dataPath(),
        "--owners-file",
        file,
        ...options.dryRun ? ["--dry-run"] : []
      ], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        timeout: WORKTREE_CHILD_TIMEOUT_MS,
        maxBuffer: 64 * 1024 ** 2
      });
      const report = JSON.parse(stdout.trim().split("\n").at(-1) ?? "");
      const domain = report.domains?.["worktree-caches"], removal = report.domains?.["worktree-removal"];
      if (!Number.isFinite(report.freedBytes) || report.freedBytes < 0 || !validDomain(domain) || removal !== void 0 && !validDomain(removal) || !Number.isFinite(report.availableBefore) || !Number.isFinite(report.availableAfter) || report.availableBefore < 0 || report.availableAfter < 0) throw new Error("Invalid worktree cache report");
      const removedWorktrees = removal ? removal.deletedCount ?? removal.deleted.length : 0;
      const plannedWorktrees = removal ? removal.plannedCount ?? removal.planned.length : 0;
      const summary = {
        freedBytes: report.freedBytes,
        deleted: (domain.deletedCount ?? domain.deleted.length) + removedWorktrees,
        skipped: domain.status === "skipped" ? { "worktree-caches": domain.reason ?? "unknown" } : {},
        availableBefore: report.availableBefore,
        availableAfter: report.availableAfter,
        dryRun: !!options.dryRun,
        reportPath: options.dryRun || report.disabled ? null : (0, import_node_path.join)(host.retentionDirectory(), "worktree-caches-latest.json"),
        planned: (domain.plannedCount ?? domain.planned.length) + plannedWorktrees,
        removedWorktrees,
        plannedWorktrees
      };
      if (!options.dryRun && !report.disabled) {
        try {
          host.writePrivateJson(markerPath(), { at: Date.now(), source: options.source, freedBytes: report.freedBytes });
        } catch (error) {
          logError(error);
        }
      }
      console.info(`[worktree-caches] source=${options.source} freed=${(summary.freedBytes / 1e9).toFixed(2)}GB deleted=${summary.deleted} worktrees=${removedWorktrees} skipped=${domain.reason ?? "-"} available ${summary.availableBefore} \u2192 ${summary.availableAfter}`);
      return summary;
    } catch (error) {
      logError(error);
      return null;
    }
  }
  let inFlight = null;
  async function run(options) {
    const dryRun = !!options.dryRun;
    while (inFlight) {
      if (inFlight.dryRun === dryRun) return inFlight.promise;
      await inFlight.promise;
    }
    const current = { dryRun, promise: prune(options) };
    inFlight = current;
    try {
      return await current.promise;
    } finally {
      if (inFlight === current) inFlight = null;
    }
  }
  return { marker: markerPath, run };
}
function activate(context) {
  context.features.register("worktree-caches", {
    createService(host) {
      return createWorktreeCacheService(host, (0, import_node_path.join)(__dirname, "bin", "worktree-caches.mjs"), () => context.profile?.() ?? {});
    }
  });
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  WORKTREE_CHILD_TIMEOUT_MS,
  activate,
  buildWorktreeOwnersManifest,
  createWorktreeCacheService
});
