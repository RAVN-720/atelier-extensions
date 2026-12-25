var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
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
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/index.ts
var index_exports = {};
__export(index_exports, {
  COOLDOWN_MS: () => COOLDOWN_MS,
  DISK_CLEANUP_THRESHOLD_PERCENT: () => DISK_CLEANUP_THRESHOLD_PERCENT,
  DISK_POLL_MS: () => DISK_POLL_MS,
  ESCALATION_POINTS: () => ESCALATION_POINTS,
  MAX_TASKS_PER_DAY: () => MAX_TASKS_PER_DAY,
  PRUNE_INTERVAL_MS: () => PRUNE_INTERVAL_MS,
  SETTLE_GRACE_MS: () => SETTLE_GRACE_MS,
  SKILL_PATH: () => SKILL_PATH,
  activate: () => activate,
  combinePruneSummaries: () => combinePruneSummaries,
  createDiskCleanupService: () => createDiskCleanupService,
  meaningfulFreedBytes: () => meaningfulFreedBytes,
  sampleDisk: () => sampleDisk
});
module.exports = __toCommonJS(index_exports);
var import_node_fs = __toESM(require("node:fs"));
var import_node_child_process = require("node:child_process");
var import_node_util = require("node:util");
var import_node_path = require("node:path");
var import_node_crypto = require("node:crypto");

// src/accounting-wasm.json
var wasm = "AGFzbQEAAAABPAhgBHx8f3wBf2AAAXxgBXx8fHx8AXxgAXwBfGAGf398fHx8AXxgBn9/fHx8fAF/YAN8fHwBfGACfHwBfAMODQABAgEDAAQFAQYHBwcFAwEAAQYWA38BQYCABAt/AEGAgAQLfwBBgIAECweaAQ4GbWVtb3J5AgAFYmVsb3cAAAhjb29sZG93bgABCWRlZHVjdGlvbgACCmVzY2FsYXRpb24AAwptZWFuaW5nZnVsAAQIcHJlc3N1cmUABQlyZWNvdmVyZWQABgZyZW9wZW4ABwl0aHJlc2hvbGQACAV0b3RhbAAJBXVzYWdlAAoKX19kYXRhX2VuZAMBC19faGVhcF9iYXNlAwIKtgQNFgAgASADZiAARAAAAAAAgFZAYyACGwsLAEQAAAAAcJl0QQteAQF8RAAAAAAAAPh/IQUCQCAAIABiIAEgAWJyDQAgAyADYiACIAJicg0AIAQgBGINACADIAQgAhCMgICAAKAgASAAoUQAAAAAAAAAABCMgICAABCLgICAACEFCyAFCwsARAAAAAAAAAhACysAAkAgACAAYg0AIABEexSuR+F6hD+iRAAAAAAAAOBBEIyAgIAAIQALIAALFgAgASADYyAARAAAAAAAgFZAZiACGwtnAQF8RAAAAAAAAAAAIQYCQCAFRP///////z9DZUUNACAFRAAAAAAAAAAAZEUNACAEIANlRQ0AIABFDQAgAUUNACAEIAJmRQ0AAkAgBSAF/Ae6YQ0ARAAAAAAAAAAADwsgBSEGCyAGC0QAAkAgAA0AIAJEAAAAAHCZdEFmDwsCQCABRQ0AQQEPCwJAIAUgBEQAAAAAAAAIQKBmDQBBAA8LIANEAAAAAHCZdEFmCwsARAAAAAAAgFZAC2sBAnxEAAAAAAAA+H8hAwJAIAAgAqIiBET///////8/Q2VFDQAgASAAZUUNACABRAAAAAAAAAAAZkUNACAARAAAAAAAAAAAZEUNACACRAAAAAAAAAAAZEUNACAEIAT8B7piDQAgBCEDCyADCxQAIAAgAaEgAKNEAAAAAAAAWUCiCxQAIAAgACABIAAgAWMbIAEgAWIbCxQAIAEgASAAIAAgAWMbIAAgAGIbCw==";

// src/migration.ts
function migrateDiskCleanup(sqlite) {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS disk_cleanup_runs (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('task','notice')),
      task_id TEXT,
      triggered_at INTEGER NOT NULL,
      path TEXT NOT NULL,
      total_bytes INTEGER NOT NULL,
      available_bytes INTEGER NOT NULL,
      used_percent REAL NOT NULL,
      baseline_available_bytes INTEGER,
      latest_at INTEGER, latest_available_bytes INTEGER, latest_used_percent REAL,
      status TEXT NOT NULL CHECK (status IN ('open','closed')),
      outcome TEXT,
      finished_at INTEGER, final_available_bytes INTEGER, final_used_percent REAL, freed_bytes INTEGER,
      simulated INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS disk_cleanup_runs_one_open ON disk_cleanup_runs(kind) WHERE status = 'open';
    CREATE INDEX IF NOT EXISTS disk_cleanup_runs_triggered ON disk_cleanup_runs(triggered_at);
    CREATE TABLE IF NOT EXISTS disk_cleanup_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      enabled INTEGER NOT NULL DEFAULT 0,
      enabled_changed_at INTEGER,
      last_sample_at INTEGER, last_path TEXT, last_total_bytes INTEGER,
      last_available_bytes INTEGER, last_used_percent REAL, last_simulated INTEGER,
      last_below_at INTEGER
    );
    INSERT OR IGNORE INTO disk_cleanup_state (id, enabled) VALUES (1, 0);
    UPDATE disk_cleanup_runs SET outcome='below_threshold'
      WHERE kind='task' AND status='closed' AND outcome='nothing_freed' AND final_used_percent IS NOT NULL AND final_used_percent < 90;
  `);
  const columns = sqlite.prepare("PRAGMA table_info(disk_cleanup_runs)").all();
  if (!columns.some((column) => column.name === "pending_prune")) sqlite.exec("ALTER TABLE disk_cleanup_runs ADD COLUMN pending_prune TEXT");
  if (!columns.some((column) => column.name === "chat_wait")) sqlite.exec("ALTER TABLE disk_cleanup_runs ADD COLUMN chat_wait TEXT");
}

// src/index.ts
var policy = new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(wasm, "base64"))).exports;
var DISK_CLEANUP_THRESHOLD_PERCENT = policy.threshold();
var DISK_POLL_MS = 5 * 6e4;
var PRUNE_INTERVAL_MS = 30 * 6e4;
var SETTLE_GRACE_MS = 10 * 6e4;
var COOLDOWN_MS = policy.cooldown();
var ESCALATION_POINTS = policy.escalation();
var MAX_TASKS_PER_DAY = 4;
var SKILL_PATH = "~/.codex/skills/disk-space-recovery/SKILL.md";
var meaningfulFreedBytes = (total) => policy.meaningful(total);
var record = (r) => ({
  id: r.id,
  kind: r.kind,
  taskId: r.task_id,
  triggeredAt: r.triggered_at,
  usedPercent: r.used_percent,
  availableBytes: r.available_bytes,
  totalBytes: r.total_bytes,
  status: r.status,
  outcome: r.outcome,
  finishedAt: r.finished_at,
  freedBytes: r.freed_bytes,
  finalUsedPercent: r.final_used_percent,
  chatWait: r.kind === "task" && r.status === "open" && r.chat_wait ? JSON.parse(r.chat_wait) : null,
  chatFailed: !!r.chat_failed,
  simulated: !!r.simulated
});
var gb = (bytes) => (bytes / 1e9).toFixed(1);
var time = (at) => new Date(at).toLocaleString("zh-TW", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
var titleFor = (sample) => `\u78C1\u789F\u6E05\u7406\uFF1A\u4F7F\u7528\u7387 ${Math.round(sample.usedPercent)}%`;
var reading = (s) => `\u6700\u65B0\u91CF\u6E2C\uFF1A${time(s.at)} \u4F7F\u7528\u7387 ${Math.round(s.usedPercent)}%\uFF0C\u53EF\u7528 ${gb(s.availableBytes)} GB\u3002`;
function notesFor(s, line, pruned) {
  const skippedExtensions = [["artifact-retention", "\u5EFA\u7F6E\u7522\u7269\u6E05\u7406"], ["worktree-caches", "\u5DE5\u4F5C\u76EE\u9304\u5FEB\u53D6\u6E05\u7406"], ["agent-outputs", "\u4EE3\u7406\u8F38\u51FA\u5C01\u5B58"]].filter(([key]) => pruned?.skipped[key] === "extension-unavailable").map(([, label]) => label);
  let retention = "";
  if (s.simulated) retention = "\u6A21\u64EC\u91CF\u6E2C\u672A\u57F7\u884C\u81EA\u52D5\u6E05\u7406\u3002";
  else if (pruned) retention = skippedExtensions.length ? `\u672C\u8F2A\u81EA\u52D5\u4FDD\u7559\u4F5C\u696D\u56DE\u5831\u91CB\u51FA ${gb(pruned.freedBytes)} GB\u3002${skippedExtensions.join("\u3001")}\u64F4\u5145\u672A\u555F\u7528\uFF0C\u5DF2\u7565\u904E\u3002` : `Atelier \u5DF2\u5148\u81EA\u52D5\u6E05\u7406\u820A\u7684 daemon \u767C\u5E03\u7248\u672C\u3001TestFlight \u5EFA\u7F6E\u3001CI \u5DE5\u4F5C\u76EE\u9304\uFF0C\u5DF2\u7D50\u675F\u4EFB\u52D9\u5DE5\u4F5C\u76EE\u9304\u88E1\u53EF\u91CD\u5EFA\u7684\u4F9D\u8CF4\u8207\u5FEB\u53D6\uFF0C\u5DF2\u7D50\u675F\u3001\u9592\u7F6E\u4E14\u5DF2\u5B8C\u6574\u63A8\u9001\u7684\u6574\u500B\u5DE5\u4F5C\u76EE\u9304${pruned.failures?.["agent-outputs"] ? "" : "\uFF0C\u4EE5\u53CA\u5DF2\u7D50\u675F\u4E14\u8D85\u904E 14 \u5929\u7684\u4EE3\u7406\u8F38\u51FA\u6A94\uFF08\u5148\u5C01\u5B58\u5230 B2\uFF09"}\uFF0C\u91CB\u51FA ${gb(pruned.freedBytes)} GB\u3002`;
  return `Atelier \u5075\u6E2C\u5230\u9019\u53F0\u4E3B\u6A5F\u7684\u8CC7\u6599\u78C1\u789F\u4F7F\u7528\u7387\u9054 ${Math.round(s.usedPercent)}%\uFF08${line == null ? "\u9580\u6ABB 90%" : `\u53EF\u7528\u7A7A\u9593\u4F4E\u65BC\u8B66\u6212\u7DDA ${gb(line)} GB`}\uFF09${s.simulated ? "\uFF08\u6A21\u64EC\u91CF\u6E2C\uFF0C\u7528\u65BC\u9A57\u8B49\uFF09" : ""}\u3002
\u91CF\u6E2C\u6642\u9593 ${time(s.at)}\uFF1AAtelier \u8CC7\u6599\u593E\u6240\u5728\u78C1\u789F\uFF08${s.path}\uFF09\u7E3D\u5BB9\u91CF ${gb(s.totalBytes)} GB\uFF0C\u53EF\u7528 ${gb(s.availableBytes)} GB\u3002

\u8ACB\u4F9D ${SKILL_PATH} \u8655\u7406\uFF1A\u5148\u624B\u52D5\u57F7\u884C\u65E2\u6709\u7684 task-cache-recycler\uFF0C\u770B\u5B83\u7684\u5831\u544A\uFF1B\u4ECD\u4E0D\u8DB3\u518D\u505A\u6709\u7BC4\u570D\u7684\u8A3A\u65B7\uFF0C\u53EA\u6E05\u78BA\u8A8D\u53EF\u91CD\u5EFA\u3001\u800C\u4E14\u6C92\u6709\u5728\u4F7F\u7528\u7684\u8CC7\u6599\u3002

${retention}\u9019\u4E9B\u7531 Atelier \u81EA\u5DF1\u7BA1\u7406\uFF0C\u8ACB\u4E0D\u8981\u624B\u52D5\u522A\u9664\u3002${pruned?.failures?.["agent-outputs"] ? "\n\u4EE3\u7406\u8F38\u51FA\u5C01\u5B58\u5931\u6557\uFF0C\u4F86\u6E90\u6A94\u4ECD\u4FDD\u7559\uFF1B\u8ACB\u67E5\u770B\u5C01\u5B58\u5831\u544A\u4E26\u4FEE\u5FA9\u5C01\u5B58\u6D41\u7A0B\u3002" : ""}

\u4F7F\u7528\u8005\u958B\u555F\u81EA\u52D5\u6E05\u7406\u6642\u5DF2\u6388\u6B0A\uFF1A\u78BA\u8A8D\u53EF\u91CD\u5EFA\u4E14\u672A\u4F7F\u7528\u7684\u8CC7\u6599\u53EF\u4EE5\u76F4\u63A5\u6E05\uFF0C\u4E0D\u5FC5\u5148\u554F\u3002\u539F\u59CB\u78BC\u3001\u672A\u63D0\u4EA4\u7684\u5DE5\u4F5C\u3001\u5C0D\u8A71\u8207\u5E33\u865F\u8CC7\u6599\u3001\u6191\u8B49\u3001Simulator \u8CC7\u6599\u548C\u5099\u4EFD\u4E00\u5F8B\u4E0D\u52D5\u3002

\u4E0D\u8981\u7B49\u4F7F\u7528\u8005\u56DE\u8986\uFF1B\u4E0D\u78BA\u5B9A\u7684\u9805\u76EE\u8DF3\u904E\uFF0C\u5217\u5728\u6700\u5F8C\u7684\u5831\u544A\u3002\u6700\u5F8C\u7528\u7E41\u9AD4\u4E2D\u6587\u56DE\u5831\uFF1A\u5404\u5927\u985E\u7684\u5927\u5C0F\u3001\u5BE6\u969B\u6E05\u6389\u54EA\u4E9B\u985E\u5225\u3001\u6E05\u7406\u524D\u5F8C\u7684 df \u53EF\u7528\u7A7A\u9593\u3001\u6C92\u8655\u7406\u7684\u9805\u76EE\u8207\u539F\u56E0\u3002\u5C0D\u8A71\u7D50\u675F 10 \u5206\u9418\u5F8C\uFF0CAtelier \u6703\u81EA\u5DF1\u91CF\u6E2C\u7D50\u679C\u4E26\u95DC\u9589\u9019\u500B\u4EFB\u52D9\u3002

${reading(s)}`;
}
var runChild = (0, import_node_util.promisify)(import_node_child_process.execFile);
function combinePruneSummaries(...summaries) {
  const available = summaries.filter((summary) => summary !== null);
  if (!available.length) return null;
  return available.reduce((total, summary) => ({
    freedBytes: total.freedBytes + summary.freedBytes,
    deleted: total.deleted + summary.deleted,
    skipped: { ...total.skipped, ...summary.skipped },
    ...total.failures || summary.failures ? { failures: { ...total.failures, ...summary.failures } } : {}
  }), { freedBytes: 0, deleted: 0, skipped: {} });
}
function sampleDisk(deps, simulateUsedPercent) {
  validateSimulation(simulateUsedPercent);
  const path = deps.path(), { blocks, bavail, bsize } = deps.statfs(path);
  const totalBytes = [blocks, bavail, bsize].every(Number.isFinite) ? policy.total(blocks, bavail, bsize) : NaN;
  if (!Number.isFinite(totalBytes)) throw new Error("Invalid disk capacity sample");
  return {
    at: deps.now(),
    path,
    totalBytes,
    availableBytes: simulateUsedPercent == null ? bavail * bsize : Math.round(totalBytes * (1 - simulateUsedPercent / 100)),
    usedPercent: simulateUsedPercent ?? policy.usage(blocks, bavail),
    ...simulateUsedPercent == null ? {} : { simulated: true }
  };
}
function validateSimulation(value) {
  if (value !== void 0 && (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100)) throw new TypeError("\u6A21\u64EC\u4F7F\u7528\u7387\u5FC5\u9808\u4ECB\u65BC 0 \u5230 100\u3002");
}
function noticeText(r) {
  if (r.outcome === "waiting_account") {
    const wait = r.chat_wait ? JSON.parse(r.chat_wait) : null;
    return { title: "\u78C1\u789F\u6E05\u7406\u5728\u7B49\u53EF\u7528\u5E33\u865F", message: `\u6E05\u7406\u5C0D\u8A71\u6B63\u5728\u7B49\u5F85\u53EF\u7528\u984D\u5EA6\uFF0C\u7B49 ${wait?.accounts.join("\u3001") || "\u5E33\u865F"} \u6709\u984D\u5EA6\u5F8C\u6703\u81EA\u52D5\u7E7C\u7E8C${wait?.resumeAt != null ? `\uFF08\u7D04 ${time(wait.resumeAt)}\uFF09` : ""}\u3002` };
  }
  return r.outcome === "cap" ? { title: "\u78C1\u789F\u6E05\u7406\u5DF2\u9054\u4ECA\u65E5\u4E0A\u9650", message: `24 \u5C0F\u6642\u5167\u5DF2\u958B 4 \u6B21\u6E05\u7406\u4EFB\u52D9\uFF0C\u4F7F\u7528\u7387\u4ECD ${Math.round(r.used_percent)}%\u3002\u66AB\u505C\u81EA\u52D5\u6E05\u7406\uFF0C\u8ACB\u67E5\u770B\u6700\u8FD1\u4E00\u6B21\u7684\u6E05\u7406\u7D50\u679C\u3002` } : { title: "\u78C1\u789F\u6E05\u7406\u6C92\u6709\u91CB\u51FA\u7A7A\u9593", message: `\u4F7F\u7528\u7387 ${Math.round(r.used_percent)}%\uFF0C\u5269 ${gb(r.available_bytes)} GB\u3002\u4E0A\u6B21\u6E05\u7406\u627E\u4E0D\u5230\u53EF\u5B89\u5168\u522A\u9664\u7684\u8CC7\u6599\uFF0C\u66AB\u4E0D\u518D\u81EA\u52D5\u958B\u6E05\u7406\u4EFB\u52D9\uFF1B\u51B7\u537B 6 \u5C0F\u6642\u5F8C\uFF0C\u78C1\u789F\u56DE\u5230\u6E05\u7406\u9580\u6ABB\u4EE5\u4E0B\u518D\u5347\u9AD8\u3001\u6216\u4F7F\u7528\u7387\u518D\u5347\u9AD8 3 \u500B\u767E\u5206\u9EDE\u6642\u6703\u518D\u8A66\u3002` };
}
function measured(run, sample, below) {
  const base = run.baseline_available_bytes ?? run.available_bytes, freed = sample.availableBytes - base;
  const outcome = freed >= meaningfulFreedBytes(sample.totalBytes) ? "freed" : below ? "below_threshold" : "nothing_freed";
  const summary = outcome === "freed" ? `\u6E05\u7406\u5B8C\u6210\uFF1A\u53EF\u7528\u7A7A\u9593 ${gb(base)} GB \u2192 ${gb(sample.availableBytes)} GB\uFF08\u91CB\u51FA ${gb(freed)} GB\uFF09\uFF0C\u4F7F\u7528\u7387 ${Math.round(100 - base / run.total_bytes * 100)}% \u2192 ${Math.round(sample.usedPercent)}%\u3002` : outcome === "below_threshold" ? `\u6E05\u7406\u7D50\u675F\uFF1A\u4F7F\u7528\u7387 ${Math.round(run.used_percent)}% \u2192 ${Math.round(sample.usedPercent)}%\uFF0C\u5DF2\u56DE\u5230\u6E05\u7406\u9580\u6ABB\u4EE5\u4E0B\uFF08\u53EF\u7528 ${gb(run.available_bytes)} GB \u2192 ${gb(sample.availableBytes)} GB\uFF09\u3002\u6E05\u7406\u5C0D\u8A71\u958B\u59CB\u5F8C\u7684\u8B8A\u5316 ${freed >= 0 ? "+" : ""}${gb(freed)} GB\u3002` : `\u6E05\u7406\u7D50\u675F\uFF0C\u4F46\u6C92\u6709\u91CB\u51FA\u660E\u986F\u7A7A\u9593\uFF08${freed >= 0 ? "+" : ""}${gb(freed)} GB\uFF09\u3002\u4F7F\u7528\u7387 ${Math.round(sample.usedPercent)}%\u3002`;
  return { freed, outcome, summary };
}
function recoveredBytes(root, start, end) {
  let bytes = 0;
  for (const file of ["history.1.jsonl", "history.jsonl"]) {
    const path = (0, import_node_path.join)(root, "artifact-retention", file);
    let data;
    try {
      const stat = import_node_fs.default.lstatSync(path);
      if (!stat.isFile() || stat.size > 4 * 1024 ** 2) continue;
      data = import_node_fs.default.readFileSync(path);
    } catch {
      continue;
    }
    for (let pos = 0; pos < data.length; ) {
      while (pos < data.length && data[pos] === 10) pos++;
      if (pos === data.length) break;
      const next = data.indexOf(10, pos);
      const line = data.toString("utf8", pos, next < 0 ? data.length : next);
      pos = next < 0 ? data.length : next + 1;
      try {
        const row = JSON.parse(line);
        if (typeof row.freedBytes !== "number") continue;
        bytes += policy.recovered(
          row.domain === "worktree-caches",
          row.source === "disk-check",
          start,
          end,
          Date.parse(row.at),
          row.freedBytes
        );
      } catch {
      }
    }
  }
  return bytes;
}
function pruneAccounting(host, sample, starting, onWriteFailure) {
  const sql = host.db;
  const row = sql().prepare(`SELECT id,pending_prune,latest_used_percent FROM disk_cleanup_runs
    WHERE kind='task' AND status='open'`).get();
  if (!row || !starting && !row.pending_prune) return;
  const { id } = row;
  let previous = row.pending_prune;
  const recovering = !!previous;
  const pending = previous ? JSON.parse(previous) : {
    at: sample.at,
    before: sample.availableBytes,
    worktrees: 0,
    other: 0
  };
  function save() {
    const value = JSON.stringify(pending);
    try {
      if (sql().prepare(`UPDATE disk_cleanup_runs SET pending_prune=?
        WHERE id=? AND status='open' AND pending_prune IS ?`).run(value, id, previous).changes) previous = value;
    } catch (error) {
      onWriteFailure(error);
    }
  }
  if (!recovering) save();
  return {
    recovering,
    previousUsage: row.latest_used_percent,
    record(domain, bytes) {
      if (!bytes) return;
      pending[domain] += bytes;
      save();
    },
    settle(after) {
      const history = recovering ? recoveredBytes(host.dataPath(), pending.at, after.at) : 0;
      const gain = policy.deduction(pending.before, after.availableBytes, pending.worktrees, pending.other, history);
      return sql().prepare(`UPDATE disk_cleanup_runs SET pending_prune=NULL,
        baseline_available_bytes=COALESCE(baseline_available_bytes,available_bytes)+?,
        latest_at=?,latest_available_bytes=?,latest_used_percent=?
        WHERE id=? AND status='open' AND pending_prune IS ?`).run(gain, after.at, after.availableBytes, after.usedPercent, id, previous).changes === 1;
    }
  };
}
function diskFull(error) {
  const code = error?.code;
  return code === "SQLITE_FULL" || code === "ENOSPC";
}
function pressureThrottle(host, deps) {
  const dir = (0, import_node_path.join)(host.dataPath(), "artifact-retention");
  const marker = (0, import_node_path.join)(dir, "disk-pressure-prune.json");
  let lastStartedAt;
  let consecutiveErrors = 0;
  let warned = false;
  const recent = (at, time2) => time2 != null && Number.isSafeInteger(time2) && time2 > 0 && time2 <= at && at - time2 < PRUNE_INTERVAL_MS;
  return {
    due(at) {
      if (recent(at, lastStartedAt)) return false;
      try {
        return !recent(at, JSON.parse(import_node_fs.default.readFileSync(marker, "utf8")).finishedAt);
      } catch {
        return true;
      }
    },
    failed(start) {
      if (++consecutiveErrors >= 2) lastStartedAt = start;
    },
    finished(start, summary) {
      if (summary.failures?.["worktree-caches"] === "no-report") return this.failed(start);
      consecutiveErrors = 0;
      const skipped = summary.skipped["worktree-caches"];
      if (skipped === "cleanup-busy" || skipped === "refs-unavailable" || skipped === "extension-unavailable" || summary.failures?.["worktree-caches"] === "stopped") return;
      const temp = marker + "." + (0, import_node_crypto.randomUUID)() + ".tmp";
      try {
        import_node_fs.default.mkdirSync(dir, { recursive: true });
        import_node_fs.default.writeFileSync(temp, JSON.stringify({ finishedAt: deps.now() }), { mode: 384, flag: "wx" });
        import_node_fs.default.renameSync(temp, marker);
        lastStartedAt = void 0;
      } catch (error) {
        try {
          import_node_fs.default.unlinkSync(temp);
        } catch {
        }
        lastStartedAt = start;
        if (!warned) {
          warned = true;
          deps.log("pressure marker unavailable", error.code);
        }
      }
    }
  };
}
function createDiskCleanupService(host) {
  const sql = host.db;
  const taskLine = (sample) => host.taskFreeBytes?.(sample.totalBytes);
  const belowTaskLine = (sample) => {
    const line = taskLine(sample);
    return !!policy.below(sample.usedPercent, sample.availableBytes, line != null, line ?? 0);
  };
  const state = () => sql().prepare("SELECT * FROM disk_cleanup_state WHERE id=1").get();
  const latestTask = () => sql().prepare("SELECT rowid,* FROM disk_cleanup_runs WHERE kind='task' ORDER BY rowid DESC LIMIT 1").get();
  async function pruneBeforeCleanup(prune = () => host.pruneWorktrees(), saveOther = (_bytes) => {
  }, active = () => true) {
    const [artifacts, worktrees] = await Promise.all([
      pruneArtifactRoots().then((result) => {
        saveOther(result?.freedBytes ?? 0);
        return result;
      }),
      prune()
    ]);
    const outputs = active() ? await host.archiveAgentOutputs().catch(() => ({
      freedBytes: 0,
      deleted: 0,
      skipped: {},
      failures: { "agent-outputs": "archive-failed" }
    })) : null;
    saveOther(outputs?.freedBytes ?? 0);
    const combined = combinePruneSummaries(artifacts, worktrees, outputs);
    if (!worktrees && combined) combined.failures = { ...combined.failures, "worktree-caches": "no-report" };
    return combined;
  }
  const pruneErrors = /* @__PURE__ */ new Set();
  async function pruneArtifactRoots() {
    try {
      const repo = host.sourceRepository();
      if (!repo || !(0, import_node_fs.existsSync)((0, import_node_path.join)(repo, "scripts/artifact-retention.mjs"))) throw new Error("Artifact retention script unavailable");
      const liveCommit = host.bundleCommit();
      const { stdout } = await (host.runChild ?? runChild)(process.execPath, [
        (0, import_node_path.join)(repo, "scripts/artifact-retention.mjs"),
        "--json",
        "--data",
        host.dataPath(),
        "--repo",
        repo,
        ...liveCommit ? ["--live-commit", liveCommit] : []
      ], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        timeout: 20 * 6e4,
        maxBuffer: 16 * 1024 ** 2
      });
      const report = JSON.parse(stdout.trim().split("\n").at(-1) ?? "");
      if (!Number.isFinite(report.freedBytes) || report.freedBytes < 0 || !report.domains || typeof report.domains !== "object" || Array.isArray(report.domains)) throw new Error("Invalid artifact retention report");
      const summary = { freedBytes: report.freedBytes, deleted: 0, skipped: {} };
      for (const [domain, result] of Object.entries(report.domains)) {
        if (!Array.isArray(result.deleted)) throw new Error("Invalid artifact retention report");
        summary.deleted += result.deleted.length;
        if (result.status === "skipped") summary.skipped[domain] = result.reason ?? "unknown";
      }
      return summary;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!pruneErrors.has(message)) {
        pruneErrors.add(message);
        console.warn("[disk-cleanup]", "artifact prune failed", message);
      }
      return null;
    }
  }
  function recordSample(sample) {
    sql().prepare(`UPDATE disk_cleanup_state SET last_sample_at=?,last_path=?,last_total_bytes=?,last_available_bytes=?,last_used_percent=?,last_simulated=?,last_below_at=CASE WHEN ?=1 THEN ? ELSE last_below_at END WHERE id=1`).run(sample.at, sample.path, sample.totalBytes, sample.availableBytes, sample.usedPercent, Number(!!sample.simulated), Number(belowTaskLine(sample)), sample.at);
  }
  const defaults = {
    statfs: import_node_fs.statfsSync,
    path: host.dataPath,
    now: Date.now,
    createTask: host.createTask,
    prune: () => host.pruneWorktrees(),
    close: host.closeTask,
    notify: host.notify,
    log: (message, detail) => console.info("[disk-cleanup]", message, detail ?? "")
  };
  function taskChats(taskId) {
    return sql().prepare("SELECT id,rail_state FROM conversations WHERE task_id=? AND task_record_id IS NULL").all(taskId);
  }
  function latestTurnState(conversationId) {
    return sql().prepare(`SELECT t.interrupted_at, EXISTS(SELECT 1 FROM token_usage_events u WHERE u.source='chat' AND u.ref_id=t.draft_message_id AND u.status='failed') AS failed
      FROM chat_turns t WHERE t.conversation_id=? ORDER BY t.started_at DESC,t.rowid DESC LIMIT 1`).get(conversationId);
  }
  function getDiskCleanupStatus() {
    const s = state();
    const rows = sql().prepare("SELECT * FROM disk_cleanup_runs ORDER BY rowid DESC LIMIT 20").all();
    return {
      enabled: !!s.enabled,
      thresholdPercent: DISK_CLEANUP_THRESHOLD_PERCENT,
      lastSample: s.last_sample_at == null ? null : { at: s.last_sample_at, path: s.last_path, totalBytes: s.last_total_bytes, availableBytes: s.last_available_bytes, usedPercent: s.last_used_percent, ...s.last_simulated ? { simulated: true } : {} },
      records: rows.map((r) => record({ ...r, chat_failed: Number(r.status === "open" && !!r.task_id && taskChats(r.task_id).some((c) => c.rail_state === "failed" || latestTurnState(c.id)?.failed)) }))
    };
  }
  function saveDiskCleanupSettings(input) {
    if (!input || typeof input.enabled !== "boolean" || Object.keys(input).some((key) => key !== "enabled")) throw new TypeError("\u81EA\u52D5\u6E05\u7406\u958B\u95DC\u5FC5\u9808\u662F\u5E03\u6797\u503C\u3002");
    sql().prepare("UPDATE disk_cleanup_state SET enabled=?,enabled_changed_at=? WHERE id=1").run(Number(input.enabled), Date.now());
    console.info("[disk-cleanup]", `enabled=${input.enabled}`);
    return getDiskCleanupStatus();
  }
  function diskCleanupAttention() {
    const s = state();
    if (!s.enabled) return null;
    const last = latestTask();
    if (!last) return null;
    const notice = sql().prepare("SELECT rowid,* FROM disk_cleanup_runs WHERE kind='notice' AND rowid>? ORDER BY rowid DESC LIMIT 1").get(last.rowid);
    if (notice?.outcome === "waiting_account" && (last.status !== "open" || !last.chat_wait)) return null;
    if (!notice || s.last_below_at != null && s.last_below_at >= notice.triggered_at) return null;
    return {
      key: `disk-cleanup:${notice.id}`,
      version: "v1",
      taskId: notice.task_id,
      ...noticeText(notice.outcome === "waiting_account" ? { ...notice, chat_wait: last.chat_wait } : notice)
    };
  }
  function finish(run, sample, outcome) {
    sql().prepare(`UPDATE disk_cleanup_runs SET status='closed',outcome=?,finished_at=?,final_available_bytes=?,final_used_percent=?,freed_bytes=? WHERE id=? AND status='open'`).run(outcome, sample.at, sample.availableBytes, sample.usedPercent, measured(run, sample, belowTaskLine(sample)).freed, run.id);
  }
  function insertRun(kind, taskId, sample, outcome) {
    const id = (0, import_node_crypto.randomUUID)();
    sql().prepare(`INSERT INTO disk_cleanup_runs(id,kind,task_id,triggered_at,path,total_bytes,available_bytes,used_percent,baseline_available_bytes,latest_at,latest_available_bytes,latest_used_percent,status,outcome,finished_at,simulated)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id,
      kind,
      taskId,
      sample.at,
      sample.path,
      sample.totalBytes,
      sample.availableBytes,
      sample.usedPercent,
      sample.availableBytes,
      sample.at,
      sample.availableBytes,
      sample.usedPercent,
      kind === "task" ? "open" : "closed",
      outcome,
      kind === "notice" ? sample.at : null,
      Number(!!sample.simulated)
    );
    return sql().prepare("SELECT rowid,* FROM disk_cleanup_runs WHERE id=?").get(id);
  }
  let generation = 0;
  function createDiskCleanupMonitor(overrides = {}) {
    const deps = { ...defaults, ...overrides };
    const throttle = pressureThrottle(host, deps);
    const startedIn = generation;
    const active = () => startedIn === generation && !!state().enabled;
    let running = false;
    let lastOtherStart;
    let worktree;
    let retry;
    const due = (sample) => {
      const line = host.pressureFreeBytes?.(sample.totalBytes);
      return !sample.simulated && !!policy.pressure(sample.usedPercent, sample.availableBytes, line != null, line ?? 0) && throttle.due(sample.at);
    };
    async function pressurePass(at, accounting) {
      async function attempt(start) {
        try {
          const result = await deps.prune();
          if (result) {
            accounting?.record("worktrees", result.freedBytes);
            if (active()) throttle.finished(start, result);
          } else throttle.failed(start);
          return result;
        } catch (error) {
          throttle.failed(start);
          deps.log("worktree prune failed", error instanceof Error ? error.message : String(error));
          return null;
        }
      }
      function worktrees(start) {
        worktree = attempt(start).finally(() => {
          worktree = void 0;
        });
        return worktree;
      }
      const retries = [];
      retry = async (start) => {
        const result = await worktrees(start);
        if (result) retries.push(result);
      };
      let first = null;
      try {
        const recent = lastOtherStart != null && at >= lastOtherStart && at - lastOtherStart < PRUNE_INTERVAL_MS;
        if (overrides.prune || recent) first = await worktrees(at);
        else {
          lastOtherStart = at;
          first = await pruneBeforeCleanup(() => worktrees(at), (bytes) => accounting?.record("other", bytes), active);
        }
      } catch (error) {
        deps.log("artifact prune failed", error instanceof Error ? error.message : String(error));
      } finally {
        retry = void 0;
        if (worktree) await worktree;
      }
      return combinePruneSummaries(first, ...retries);
    }
    const sampleErrors = /* @__PURE__ */ new Set();
    const log = (decision, s, r) => deps.log(JSON.stringify({ decision, usedPercent: s.usedPercent, availableBytes: s.availableBytes, runId: r.id, taskId: r.task_id }));
    return async (options = {}) => {
      validateSimulation(options.simulateUsedPercent);
      if (!active()) return getDiskCleanupStatus();
      if (running) {
        if (retry && !worktree && options.simulateUsedPercent == null) {
          try {
            const sample = sampleDisk(deps);
            if (due(sample)) await retry(sample.at);
          } catch (error) {
            deps.log("pressure retry failed", error);
          }
        }
        return getDiskCleanupStatus();
      }
      running = true;
      try {
        let sample;
        try {
          sample = sampleDisk(deps, options.simulateUsedPercent);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (!sampleErrors.has(message)) {
            sampleErrors.add(message);
            deps.log("sample failed", message);
          }
          return getDiskCleanupStatus();
        }
        try {
          recordSample(sample);
        } catch (error) {
          if (!diskFull(error)) throw error;
          deps.log("disk full while saving sample");
        }
        let pruned = null;
        const starting = due(sample);
        const accounting = sample.simulated ? void 0 : pruneAccounting(
          host,
          sample,
          starting,
          (error) => deps.log("could not save retention result", error.code)
        );
        if (starting) {
          const before = sample;
          pruned = await pressurePass(before.at, accounting);
          if (!active()) return getDiskCleanupStatus();
          if (pruned) deps.log(pruned.failures && Object.keys(pruned.failures).length ? "artifact prune failed" : "artifact prune", JSON.stringify(pruned));
          if (accounting?.recovering && pruned?.skipped["worktree-caches"] === "cleanup-busy") return getDiskCleanupStatus();
          if (pruned?.freedBytes || accounting?.recovering || deps.now() - before.at >= DISK_POLL_MS) {
            try {
              sample = sampleDisk(deps);
            } catch (error) {
              deps.log("sample after artifact prune failed", error instanceof Error ? error.message : String(error));
              return getDiskCleanupStatus();
            }
            recordSample(sample);
          }
        }
        if (accounting && !accounting.settle(sample)) return getDiskCleanupStatus();
        const open = sql().prepare("SELECT rowid,* FROM disk_cleanup_runs WHERE status='open' AND kind='task'").get();
        if (open) {
          if (open.pending_prune) return getDiskCleanupStatus();
          const task = host.readTask(open.task_id);
          if (!task || task.status === "canceled") {
            sql().transaction(() => finish(open, sample, task ? "canceled" : "deleted"))();
            log(task ? "canceled" : "deleted", sample, open);
          } else {
            const chats = taskChats(task.id);
            const turns = sql().prepare(`SELECT COUNT(*) AS count, SUM(t.completed_at IS NULL) AS running, MAX(t.completed_at) AS completed
              FROM chat_turns t JOIN conversations c ON c.id=t.conversation_id WHERE c.task_id=? AND c.task_record_id IS NULL`).get(task.id);
            const settled = !task.workflowId && chats.length > 0 && turns.count > 0 && !turns.running && turns.completed != null && turns.completed + SETTLE_GRACE_MS <= sample.at && chats.every((chat) => {
              const latest = latestTurnState(chat.id);
              return !["running", "awaiting_user", "failed"].includes(chat.rail_state ?? "") && !host.hasPendingChatMessages(chat.id) && !latest?.failed && !latest?.interrupted_at && !sql().prepare("SELECT 1 FROM agent_interactions WHERE scope_id=? AND status='pending'").get(chat.id);
            }) && !sql().prepare("SELECT 1 FROM agent_interactions WHERE (task_id=? OR scope_id=?) AND status='pending'").get(task.id, task.id);
            if (task.status === "done" || settled) {
              const result = measured(open, sample, belowTaskLine(sample));
              try {
                if (task.status !== "done") deps.close(task.id, result.summary);
              } catch (error) {
                deps.log("close failed", error instanceof Error ? error.message : String(error));
                return getDiskCleanupStatus();
              }
              sql().transaction(() => finish(open, sample, result.outcome))();
              log(result.outcome, sample, open);
            } else {
              let updated = false, waitChanged = false, waitCleared = false, notice2;
              sql().transaction(() => {
                const current = sql().prepare("SELECT chat_wait FROM disk_cleanup_runs WHERE id=?").get(open.id);
                const wait = host.chatQuotaWait?.(task.id);
                if (wait !== void 0) {
                  const stored = wait === null ? null : JSON.stringify(wait);
                  if (stored !== current.chat_wait) {
                    sql().prepare("UPDATE disk_cleanup_runs SET chat_wait=? WHERE id=?").run(stored, open.id);
                    waitChanged = true;
                    waitCleared = wait === null;
                    if (!current.chat_wait && wait !== null) {
                      notice2 = insertRun("notice", task.id, sample, "waiting_account");
                      sql().prepare("UPDATE disk_cleanup_runs SET chat_wait=? WHERE id=?").run(stored, notice2.id);
                      notice2.chat_wait = stored;
                    }
                  }
                }
                if (!turns?.count) sql().prepare("UPDATE disk_cleanup_runs SET baseline_available_bytes=? WHERE id=?").run(sample.availableBytes, open.id);
                sql().prepare("UPDATE disk_cleanup_runs SET latest_at=?,latest_available_bytes=?,latest_used_percent=? WHERE id=?").run(sample.at, sample.availableBytes, sample.usedPercent, open.id);
                if (Math.round(sample.usedPercent) !== Math.round(accounting?.previousUsage ?? open.latest_used_percent ?? open.used_percent)) {
                  const notes = task.notes ?? "", lines = notes.split("\n");
                  let last = lines.length - 1;
                  while (last >= 0 && !lines[last].startsWith("\u6700\u65B0\u91CF\u6E2C\uFF1A")) last--;
                  if (last >= 0) lines[last] = reading(sample);
                  else lines.push(reading(sample));
                  host.updateTask(task.id, { title: titleFor(sample), notes: lines.join("\n"), updatedAt: sample.at });
                  updated = true;
                }
              })();
              if (updated || waitChanged) host.taskUpdated(task.id);
              if (updated) log("updated", sample, open);
              if (notice2) {
                const text = noticeText(notice2);
                deps.notify(record(notice2), text.title, text.message);
                log("waiting_account", sample, notice2);
              } else if (waitCleared) log("account_available", sample, open);
              return getDiskCleanupStatus();
            }
          }
        }
        if (belowTaskLine(sample)) return getDiskCleanupStatus();
        let created, notice;
        try {
          sql().transaction(() => {
            const s = state();
            if (!s.enabled) return;
            if (sql().prepare("SELECT 1 FROM disk_cleanup_runs WHERE status='open'").get()) return;
            if (sql().prepare("SELECT 1 FROM disk_cleanup_runs r JOIN tasks t ON t.id=r.task_id WHERE r.kind='task' AND t.status NOT IN ('done','canceled')").get()) return;
            const last = latestTask();
            let shouldOpen = !last;
            if (last) {
              const notices = sql().prepare("SELECT rowid,* FROM disk_cleanup_runs WHERE kind='notice' AND outcome!='waiting_account' AND rowid>? ORDER BY rowid DESC").all(last.rowid);
              const continuous = s.last_below_at == null || s.last_below_at < last.triggered_at;
              const finished = last.finished_at ?? sample.at;
              shouldOpen = !!policy.reopen(
                continuous,
                last.outcome === "freed",
                sample.at - finished,
                sample.at - (notices[0]?.triggered_at ?? finished),
                last.final_used_percent ?? last.used_percent,
                sample.usedPercent
              );
              if (!shouldOpen) {
                if (continuous && last.outcome === "nothing_freed" && !notices.some((n) => n.outcome === "nothing_freed")) notice = insertRun("notice", last.task_id, sample, "nothing_freed");
                return;
              }
            }
            if (!shouldOpen) return;
            const count = sql().prepare("SELECT COUNT(*) AS count FROM disk_cleanup_runs WHERE kind='task' AND triggered_at>?").get(sample.at - 24 * 36e5);
            if (count.count >= MAX_TASKS_PER_DAY) {
              if (last && !sql().prepare("SELECT 1 FROM disk_cleanup_runs WHERE kind='notice' AND outcome='cap' AND rowid>?").get(last.rowid)) notice = insertRun("notice", last.task_id, sample, "cap");
              return;
            }
            const taskId = deps.createTask({ title: titleFor(sample), notes: notesFor(sample, taskLine(sample), pruned) });
            created = insertRun("task", taskId, sample, null);
          }).immediate();
        } catch (error) {
          if (error.code !== "SQLITE_CONSTRAINT_UNIQUE" || !(error instanceof Error) || !error.message.includes("disk_cleanup_runs.kind") || !sql().prepare("SELECT 1 FROM disk_cleanup_runs WHERE kind='task' AND status='open'").get()) throw error;
          return getDiskCleanupStatus();
        }
        if (created) {
          host.scheduleTask(created.task_id, titleFor(sample));
          host.taskUpdated(created.task_id);
          log("opened", sample, created);
        }
        if (notice) {
          const text = noticeText(notice);
          deps.notify(record(notice), text.title, text.message);
          log(notice.outcome, sample, notice);
        }
        return getDiskCleanupStatus();
      } catch (error) {
        if (!diskFull(error)) throw error;
        deps.log("disk full while saving cleanup state");
        return getDiskCleanupStatus();
      } finally {
        running = false;
      }
    };
  }
  let monitor;
  let timer;
  function runDiskCleanupCheck(options = {}) {
    validateSimulation(options.simulateUsedPercent);
    monitor ??= createDiskCleanupMonitor();
    return monitor(options);
  }
  function startDiskCleanupMonitor() {
    if (!timer) {
      const run = () => {
        void runDiskCleanupCheck().catch((error) => console.warn("[disk-cleanup]", error instanceof Error ? error.message : "Monitor failed"));
      };
      run();
      timer = setInterval(run, DISK_POLL_MS);
      timer.unref();
    }
    return stopDiskCleanupMonitor;
  }
  function stopDiskCleanupMonitor() {
    generation++;
    monitor = void 0;
    clearInterval(timer);
    timer = void 0;
  }
  return {
    status: getDiskCleanupStatus,
    saveSettings: saveDiskCleanupSettings,
    attention: diskCleanupAttention,
    check: runDiskCleanupCheck,
    start: startDiskCleanupMonitor,
    stop: stopDiskCleanupMonitor,
    createMonitor: createDiskCleanupMonitor,
    pruneBeforeCleanup,
    pruneArtifactRoots
  };
}
function activate(context) {
  const services = /* @__PURE__ */ new Set();
  context.features.register("disk-cleanup", {
    createService(host) {
      const service = createDiskCleanupService(host);
      services.add(service);
      return service;
    },
    migrate: migrateDiskCleanup
  });
  context.onDispose(() => {
    for (const service of services) service.stop();
    services.clear();
  });
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  COOLDOWN_MS,
  DISK_CLEANUP_THRESHOLD_PERCENT,
  DISK_POLL_MS,
  ESCALATION_POINTS,
  MAX_TASKS_PER_DAY,
  PRUNE_INTERVAL_MS,
  SETTLE_GRACE_MS,
  SKILL_PATH,
  activate,
  combinePruneSummaries,
  createDiskCleanupService,
  meaningfulFreedBytes,
  sampleDisk
});
