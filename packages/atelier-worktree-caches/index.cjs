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
  createWorktreeCacheService: () => createWorktreeCacheService
});
module.exports = __toCommonJS(index_exports);
var import_node_child_process = require("node:child_process");
var import_node_fs = require("node:fs");
var import_node_crypto = require("node:crypto");
var import_node_path2 = require("node:path");
var import_node_util = require("node:util");

// bin/worktree-owners.mjs
var import_node_path = require("node:path");
function normalized(value, home) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) return null;
  const expanded = value.startsWith("~/") ? (0, import_node_path.join)(home, value.slice(2)) : value;
  return (0, import_node_path.isAbsolute)(expanded) ? (0, import_node_path.resolve)(expanded) : null;
}
function manifestFromOwners(owners, { home, source, dataDir, excludedRoots, generatedAt }) {
  const stableCheckout = normalized(source, home);
  if (!stableCheckout) throw new Error("Stable checkout unavailable");
  if (!(0, import_node_path.isAbsolute)(home)) throw new Error("Absolute ownership paths required");
  const repositories = [...new Set([...owners.repositories.map((path) => normalized(path, home)), stableCheckout].filter((path) => path !== null))].sort();
  const owned = /* @__PURE__ */ new Map();
  for (const owner of owners.owned) {
    const path = normalized(owner.path, home);
    if (!path) continue;
    const current = owned.get(path) ?? { path, state: "finished", finishedAt: null, taskIds: /* @__PURE__ */ new Set() };
    if (owner.state === "active") current.state = "active";
    if (Number.isFinite(owner.finishedAt)) current.finishedAt = Math.max(current.finishedAt ?? owner.finishedAt, owner.finishedAt);
    for (const taskId of owner.taskIds) current.taskIds.add(taskId);
    owned.set(path, current);
  }
  const extraExcludedRoots = [...new Set((Array.isArray(excludedRoots) ? excludedRoots : []).map((path) => normalized(path, home)).filter((path) => path !== null))].sort();
  return {
    version: 1,
    generatedAt,
    home,
    dataDir: (0, import_node_path.resolve)(dataDir),
    stableCheckout,
    repositories,
    ...extraExcludedRoots.length ? { extraExcludedRoots } : {},
    owned: [...owned.values()].map((owner) => ({ ...owner, taskIds: [...owner.taskIds] })).sort((a, b) => a.path.localeCompare(b.path))
  };
}

// src/index.ts
var WORKTREE_CHILD_TIMEOUT_MS = 30 * 6e4;
function normalized2(value, home) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) return null;
  const expanded = value.startsWith("~/") ? (0, import_node_path2.join)(home, value.slice(2)) : value;
  return (0, import_node_path2.isAbsolute)(expanded) ? (0, import_node_path2.resolve)(expanded) : null;
}
var runChild = (0, import_node_util.promisify)(import_node_child_process.execFile);
var validDomain = (domain) => !!domain && Array.isArray(domain.deleted) && Array.isArray(domain.planned) && ["pruned", "skipped"].includes(domain.status) && [[domain.deletedCount, domain.deleted], [domain.plannedCount, domain.planned]].every(([count, paths]) => count === void 0 || Number.isSafeInteger(count) && count >= paths.length);
function createWorktreeCacheService(host, script, profile = () => ({})) {
  const errors = /* @__PURE__ */ new Set();
  const markerPath = () => (0, import_node_path2.join)(host.retentionDirectory(), "worktree-caches-last-run.json");
  function logError(error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!errors.has(message)) {
      errors.add(message);
      console.warn("[worktree-caches]", message);
    }
  }
  async function prune(options) {
    let requestFile;
    try {
      if (!(0, import_node_fs.existsSync)(script)) throw new Error("Worktree cache script unavailable");
      let ownersArgument;
      if (typeof host.worktreeOwners === "function") {
        const owners = await host.worktreeOwners();
        if (!owners) return {
          freedBytes: 0,
          deleted: 0,
          skipped: { "worktree-caches": "refs-unavailable" },
          availableBefore: 0,
          availableAfter: 0,
          dryRun: !!options.dryRun,
          reportPath: null,
          planned: 0,
          removedWorktrees: 0,
          plannedWorktrees: 0
        };
        const manifest = manifestFromOwners(owners, {
          home: host.home(),
          source: host.sourceRepository(),
          dataDir: host.dataPath(),
          excludedRoots: profile().excludedRoots,
          generatedAt: owners.generatedAt
        });
        requestFile = (0, import_node_path2.join)(host.retentionDirectory(), `worktree-owners-${(0, import_node_crypto.randomUUID)()}.json`);
        host.writePrivateJson(requestFile, manifest);
        ownersArgument = "--owners-file";
      } else {
        const source = normalized2(host.sourceRepository(), host.home());
        if (!source) throw new Error("Stable checkout unavailable");
        const database = host.db().name;
        if (!database || database === ":memory:") throw new Error("File-backed ownership database required");
        requestFile = (0, import_node_path2.join)(host.retentionDirectory(), `worktree-owners-${(0, import_node_crypto.randomUUID)()}.request.json`);
        host.writePrivateJson(requestFile, {
          database: (0, import_node_path2.resolve)(database),
          home: host.home(),
          source,
          excludedRoots: profile().excludedRoots
        });
        ownersArgument = "--owners-request";
      }
      const { stdout } = await runChild(process.versions.electron ? "node" : process.execPath, [
        script,
        "--json",
        "--data",
        host.dataPath(),
        ownersArgument,
        requestFile,
        ...options.dryRun ? ["--dry-run"] : []
      ], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        timeout: WORKTREE_CHILD_TIMEOUT_MS,
        maxBuffer: 64 * 1024 ** 2
      });
      const report = JSON.parse(stdout.trim().split("\n").at(-1) ?? "");
      const domain = report.domains?.["worktree-caches"], removal = report.domains?.["worktree-removal"];
      if (!Number.isFinite(report.freedBytes) || report.freedBytes < 0 || !validDomain(domain) || removal !== void 0 && !validDomain(removal) || !Number.isFinite(report.availableBefore) || !Number.isFinite(report.availableAfter) || report.availableBefore < 0 || report.availableAfter < 0) throw new Error("Invalid worktree cache report");
      if (report.error) throw new Error(report.error);
      const incomplete = ["cleanup-busy", "owners-invalid", "owners-stale", "inspection-failed"].includes(domain.reason ?? "");
      const removedWorktrees = removal ? removal.deletedCount ?? removal.deleted.length : 0;
      const plannedWorktrees = removal ? removal.plannedCount ?? removal.planned.length : 0;
      const summary = {
        freedBytes: report.freedBytes,
        deleted: (domain.deletedCount ?? domain.deleted.length) + removedWorktrees,
        skipped: domain.status === "skipped" ? { "worktree-caches": domain.reason ?? "unknown" } : {},
        availableBefore: report.availableBefore,
        availableAfter: report.availableAfter,
        dryRun: !!options.dryRun,
        reportPath: options.dryRun || report.disabled || incomplete ? null : (0, import_node_path2.join)(host.retentionDirectory(), "worktree-caches-latest.json"),
        planned: (domain.plannedCount ?? domain.planned.length) + plannedWorktrees,
        removedWorktrees,
        plannedWorktrees
      };
      if (!options.dryRun && !report.disabled && !incomplete) {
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
    } finally {
      if (requestFile) {
        try {
          (0, import_node_fs.rmSync)(requestFile, { force: true });
        } catch (error) {
          logError(error);
        }
      }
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
      return createWorktreeCacheService(host, (0, import_node_path2.join)(__dirname, "bin", "worktree-caches.mjs"), () => context.profile?.() ?? {});
    }
  });
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  WORKTREE_CHILD_TIMEOUT_MS,
  activate,
  createWorktreeCacheService
});
