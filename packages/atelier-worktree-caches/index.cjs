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
var import_node_fs = require("node:fs");
var import_node_crypto = require("node:crypto");
var import_node_path2 = require("node:path");

// src/child.mjs
var import_node_child_process = require("node:child_process");

// src/report-wasm.json
var report_wasm_default = { wasm: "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CyACQQZqIANBf2oiA2ogAEEBdC0AiYWEgAA6AAALIAFBAUEBQQAgAkEGaiADakEKIANrEJaAgIAAIQAgAkEQaiSAgICAACAAC7EGAgh/AX4CQAJAIAENACAFQQFqIQYgACgCCCEHQS0hCAwBC0ErQYCAxAAgACgCCCIHQYCAgAFxIgEbIQggAUEVdiAFaiEGCwJAAkAgB0GAgIAEcQ0AQQAhAgwBCwJAAkAgA0EQSQ0AIAIgAxCagICAACEBDAELAkAgAw0AQQAhAQwBCyADQQNxIQkCQAJAIANBBE8NAEEAIQFBACEKDAELIANBDHEhC0EAIQFBACEKA0AgASACIApqIgwsAABBv39KaiAMQQFqLAAAQb9/SmogDEECaiwAAEG/f0pqIAxBA2osAABBv39KaiEBIAsgCkEEaiIKRw0ACwsgCUUNACACIApqIQwDQCABIAwsAABBv39KaiEBIAxBAWohDCAJQX9qIgkNAAsLIAEgBmohBgsCQAJAIAYgAC8BDCILTw0AAkACQAJAIAdBgICACHENACALIAZrIQ1BACEBQQAhCwJAAkACQCAHQR12QQNxDgQCAAEAAgsgDSELDAELIA1B/v8DcUEBdiELCyAHQf///wBxIQYgACgCBCEJIAAoAgAhCgNAIAFB//8DcSALQf//A3FPDQJBASEMIAFBAWohASAKIAYgCSgCEBGAgICAAICAgIAARQ0ADAULCyAAIAApAggiDqdBgICA/3lxQbCAgIACcjYCCEEBIQwgACgCACIKIAAoAgQiCSAIIAIgAxCZgICAAA0DQQAhASALIAZrQf//A3EhAgNAIAFB//8DcSACTw0CQQEhDCABQQFqIQEgCkEwIAkoAhARgICAgACAgICAAEUNAAwECwtBASEMIAogCSAIIAIgAxCZgICAAA0CIAogBCAFIAkoAgwRgYCAgACAgICAAA0CQQAhASANIAtrQf//A3EhAANAIAFB//8DcSICIABJIQwgAiAATw0DIAFBAWohASAKIAYgCSgCEBGAgICAAICAgIAARQ0ADAMLC0EBIQwgCiAEIAUgCSgCDBGBgICAAICAgIAADQEgACAONwIIQQAPC0EBIQwgACgCACIBIAAoAgQiCiAIIAIgAxCZgICAAA0AIAEgBCAFIAooAgwRgYCAgACAgICAACEMCyAMCzYBAX8jgICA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IAVrIQMLIAMLFAAgACAAIAEgACABYxsgASABYhsLC/EHAQBBgIAEC+gHZGVzdCBpcyBvdXQgb2YgYm91bmRzAAAAAAABABUAAABydXN0L3N0cmVhbS5ycwAAIAABAA4AAAAwAAAAJgAAACAAAQAOAAAAPgAAABEAAAAgAAEADgAAAEEAAAANAAAAIAABAA4AAAA2AAAAJQAAACAAAQAOAAAADwAAABUAAABjbGVhbnVwLWJ1c3kgb3duZXJzLWludmFsaWQgb3duZXJzLXN0YWxlIGluc3BlY3Rpb24tZmFpbGVkIHByb2Nlc3Mtc2Nhbi1mYWlsZWQgY2FsbGVyLWV4Y2x1ZGVkIG5vLWNhbmRpZGF0ZXMgZGlzYWJsZWQgb3JkaW5hcnktaW5jb21wbGV0ZSBpbnZhbGlkLXZvbHVtZSBiZWxvdy10aHJlc2hvbGQgcmVsaWVmIGJ1ZGdldCBwcm9jZXNzLWV4cGlyZWQgcmVmcmVzaC1lcnJvciBwYXJ0aWFsLWZhaWx1cmUgd2Fsay1saW1pdCB0YXJnZXQtY2FwIGNvbXBsZXRlZCBwcm9vZi1yZWplY3RlZAp1bmNvbW1pdHRlZC1jaGFuZ2VzIHVudHJhY2tlZC1maWxlcyB1bnB1c2hlZC1jb21taXRzIG5vdC1tZXJnZWQgaGlkZGVuLWluZGV4LWZsYWdzIHN0YXNoCm91dHB1dHMtZXZpZGVuY2UgcHJvdGVjdGVkLWNvbnRlbnQgbmVzdGVkLXJlcG9zaXRvcnkgZ2l0LWluLXByb2dyZXNzIHdvcmt0cmVlLXJlZnNWMVYyIDFWMiAyQVRFTElFUl9SRUZSRVNIX09XTkVSU19iZWxvdy10aHJlc2hvbGRyZWxpZWZvcmRpbmFyeS1pbmNvbXBsZXRlMDAwMTAyMDMwNDA1MDYwNzA4MDkxMDExMTIxMzE0MTUxNjE3MTgxOTIwMjEyMjIzMjQyNTI2MjcyODI5MzAzMTMyMzMzNDM1MzYzNzM4Mzk0MDQxNDI0MzQ0NDU0NjQ3NDg0OTUwNTE1MjUzNTQ1NTU2NTc1ODU5NjA2MTYyNjM2NDY1NjY2NzY4Njk3MDcxNzI3Mzc0NzU3Njc3Nzg3OTgwODE4MjgzODQ4NTg2ODc4ODg5OTA5MTkyOTM5NDk1OTY5Nzk4OTlyYW5nZSBzdGFydCBpbmRleCAgb3V0IG9mIHJhbmdlIGZvciBzbGljZSBvZiBsZW5ndGggUAMBABIAAABiAwEAIgAAAHJhbmdlIGVuZCBpbmRleCCUAwEAEAAAAGIDAQAiAAAAc2xpY2UgaW5kZXggc3RhcnRzIGF0ICBidXQgZW5kcyBhdCAAtAMBABYAAADKAwEADQAAAA==" };

// src/child.mjs
var compiled = new WebAssembly.Module(Buffer.from(report_wasm_default.wasm, "base64"));
function reportStream(maxBuffer) {
  let reader = new WebAssembly.Instance(compiled).exports;
  const start = reader.start(maxBuffer), size = 65536;
  const discard = () => {
    reader = void 0;
  };
  return {
    discard,
    write(chunk) {
      if (!reader) return false;
      for (let at = 0; at < chunk.length; at += size) {
        const n = Math.min(size, chunk.length - at);
        const pos = reader.reserve(n);
        if (!pos) {
          discard();
          return false;
        }
        chunk.copy(Buffer.from(reader.memory.buffer, pos, n), 0, at, at + n);
        reader.consume(false);
      }
      return true;
    },
    finish() {
      if (!reader) return null;
      const n = reader.consume(true);
      const report = Buffer.from(reader.memory.buffer, start, n).toString();
      discard();
      return report;
    }
  };
}
function runChild(command, args, options) {
  const windows = (options.platform ?? process.platform) === "win32";
  const child = (0, import_node_child_process.spawn)(command, args, { env: options.env, detached: !windows, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  const stream = reportStream(options.maxBuffer);
  let terminated = false;
  let grace;
  function signal(name) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    try {
      if (windows) child.kill(name);
      else process.kill(-child.pid, name);
    } catch {
    }
  }
  function terminate(ms) {
    if (!terminated) signal("SIGTERM");
    terminated = true;
    clearTimeout(grace);
    grace = setTimeout(() => signal("SIGKILL"), ms);
  }
  const timeout = setTimeout(() => terminate(3e4), options.timeout);
  const output = new Promise((resolve3, reject) => {
    function receive(chunk) {
      if (!stream.write(chunk) && !terminated) terminate(3e3);
    }
    function finish(code) {
      child.off("error", reject);
      child.stdout.off("data", receive);
      const report = code === 0 ? stream.finish() : null;
      if (report !== null) resolve3(report);
      else reject(new Error("Worktree cache child failed"));
    }
    child.stdout.on("data", receive);
    child.once("error", reject);
    child.once("close", finish);
  }).finally(() => {
    stream.discard();
    clearTimeout(timeout);
    clearTimeout(grace);
  });
  return { child, output, stop: async () => {
    clearTimeout(timeout);
    terminate(3e3);
    await output.catch(() => {
    });
  } };
}

// bin/worktree-owners.mjs
var import_node_path = require("node:path");
function normalized(value, home) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) return null;
  const expanded = value.startsWith("~/") ? (0, import_node_path.join)(home, value.slice(2)) : value;
  return (0, import_node_path.isAbsolute)(expanded) ? (0, import_node_path.resolve)(expanded) : null;
}
function normalizeRuns({ runs, runsStatus, generatedAt }, home, disabled = false) {
  const invalid = { runs: null, runsStatus: (
    /** @type {const} */
    "invalid"
  ) };
  if (disabled || runsStatus === "disabled") return { runs: null, runsStatus: (
    /** @type {const} */
    "disabled"
  ) };
  if (runs == null && (runsStatus === "absent" || runsStatus === void 0 && runs === void 0)) {
    return { runs: null, runsStatus: (
      /** @type {const} */
      "absent"
    ) };
  }
  const time = (value) => Number.isFinite(value) && value >= 0;
  if (!runs || runsStatus !== void 0 && runsStatus !== "ok" || typeof runs.complete !== "boolean" || (runs.complete ? runs.from !== null : !time(runs.from)) || !time(runs.marginMs) || runs.marginMs > 12e4 || !runs.tasks || typeof runs.tasks !== "object" || Array.isArray(runs.tasks) || !Array.isArray(runs.windows) || runs.windows.length > 2e4) return invalid;
  const tasks = /* @__PURE__ */ Object.create(null);
  for (const [id, task] of Object.entries(runs.tasks)) {
    if (!id.trim() || !task || !["active", "finished"].includes(task.state) || !(task.state === "active" && task.finishedAt === null || time(task.finishedAt) && (task.state === "active" || task.finishedAt <= generatedAt)) || !Array.isArray(task.repositories) || !task.repositories.length) return invalid;
    const repositories = task.repositories.map((path) => normalized(path, home));
    if (repositories.includes(null)) return invalid;
    tasks[id] = { state: task.state, finishedAt: task.finishedAt, repositories };
  }
  if (!runs.windows.every((w) => w && typeof w.taskId === "string" && Object.hasOwn(tasks, w.taskId) && time(w.startedAt) && (w.endedAt === null || time(w.endedAt) && w.endedAt >= w.startedAt))) return invalid;
  return { runs: { ...runs, tasks }, runsStatus: (
    /** @type {const} */
    "ok"
  ) };
}
function manifestFromOwners(owners, settings) {
  const { home, dataDir, generatedAt } = settings;
  const timestamp = (value) => Number.isFinite(value) && value >= 0;
  const absolute = (value) => typeof value === "string" && (0, import_node_path.isAbsolute)(value) && !value.includes("\0");
  const portable = (value) => normalized(value, home) !== null;
  if (!absolute(home) || !absolute(dataDir) || owners?.version !== 1 || !timestamp(owners.generatedAt) || owners.generatedAt !== generatedAt || !Array.isArray(owners.repositories) || !owners.repositories.every(portable) || !Array.isArray(owners.owned) || !owners.owned.every((row) => row && portable(row.path) && ["active", "finished"].includes(row.state) && (row.state === "active" && row.finishedAt === null || timestamp(row.finishedAt) && row.finishedAt <= generatedAt) && Array.isArray(row.taskIds) && row.taskIds.length && row.taskIds.every((id) => typeof id === "string" && id.trim()) && validEvidence(row))) {
    throw new Error("Invalid coordinator ownership snapshot");
  }
  return foldOwners(owners, settings);
}
var EVIDENCE = (
  /** @type {const} */
  ["activeTaskIds", "unclearTaskIds", "inUseTaskIds"]
);
function ownerEvidence(owner) {
  const none = { activeTaskIds: [], unclearTaskIds: [], inUseTaskIds: [] };
  if (owner.state !== "active") return none;
  if (EVIDENCE.some((key) => owner[key] !== void 0)) {
    const active = owner.activeTaskIds ?? [], unclear = (owner.unclearTaskIds ?? []).filter((id) => !active.includes(id));
    return {
      activeTaskIds: active,
      unclearTaskIds: unclear,
      inUseTaskIds: (owner.inUseTaskIds ?? []).filter((id) => !active.includes(id) && !unclear.includes(id))
    };
  }
  return { ...none, unclearTaskIds: owner.taskIds };
}
function evidenceFields(evidence) {
  const { activeTaskIds, unclearTaskIds, inUseTaskIds } = ownerEvidence({
    state: "active",
    ...Object.fromEntries(EVIDENCE.map((key) => [key, [...evidence[key]]]))
  });
  return Object.fromEntries(Object.entries({ activeTaskIds, unclearTaskIds, inUseTaskIds }).filter(([, ids]) => ids.length));
}
function validEvidence(owner) {
  return EVIDENCE.every((key) => owner[key] === void 0 || owner.state === "active" && Array.isArray(owner[key]) && owner[key].length > 0 && owner[key].every((id) => typeof id === "string" && owner.taskIds.includes(id)));
}
function foldOwners(owners, { home, source, dataDir, excludedRoots, maxIdleWorktrees, generatedAt }) {
  const stableCheckout = source === null ? null : normalized(source, home);
  if (source !== null && !stableCheckout) throw new Error("Stable checkout unavailable");
  if (!(0, import_node_path.isAbsolute)(home)) throw new Error("Absolute ownership paths required");
  const repositories = [...new Set([...owners.repositories.map((path) => normalized(path, home)), ...stableCheckout ? [stableCheckout] : []].filter((path) => path !== null))].sort();
  const owned = /* @__PURE__ */ new Map();
  for (const owner of owners.owned) {
    const path = normalized(owner.path, home);
    if (!path) continue;
    const current = owned.get(path) ?? {
      path,
      state: "finished",
      finishedAt: null,
      taskIds: /* @__PURE__ */ new Set(),
      evidence: { activeTaskIds: /* @__PURE__ */ new Set(), unclearTaskIds: /* @__PURE__ */ new Set(), inUseTaskIds: /* @__PURE__ */ new Set() }
    };
    if (owner.state === "active") current.state = "active";
    if (Number.isFinite(owner.finishedAt)) current.finishedAt = Math.max(current.finishedAt ?? owner.finishedAt, owner.finishedAt);
    for (const taskId of owner.taskIds) current.taskIds.add(taskId);
    const evidence = ownerEvidence(owner);
    for (const key of EVIDENCE) for (const taskId of evidence[key]) current.evidence[key].add(taskId);
    owned.set(path, current);
  }
  const extraExcludedRoots = [...new Set((Array.isArray(excludedRoots) ? excludedRoots : []).map((path) => normalized(path, home)).filter((path) => path !== null))].sort();
  return {
    version: (
      /** @type {const} */
      1
    ),
    generatedAt,
    home,
    dataDir: (0, import_node_path.resolve)(dataDir),
    stableCheckout,
    repositories,
    ...normalizeRuns(owners, home),
    ...extraExcludedRoots.length ? { extraExcludedRoots } : {},
    ...Number.isSafeInteger(maxIdleWorktrees) && maxIdleWorktrees >= 0 && maxIdleWorktrees <= 1e3 ? { maxIdleWorktrees } : {},
    owned: [...owned.values()].map(({ evidence, ...owner }) => ({
      ...owner,
      taskIds: [...owner.taskIds],
      ...owner.state === "active" ? evidenceFields(evidence) : {}
    })).sort((a, b) => a.path.localeCompare(b.path))
  };
}

// src/index.ts
var policy = new WebAssembly.Instance(compiled).exports;
var numeric = (value) => typeof value === "number" ? value : NaN;
var count = (value, minimum = 0) => !!policy.count(numeric(value), minimum);
function normalized2(value, home) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) return null;
  const expanded = value.startsWith("~/") ? (0, import_node_path2.join)(home, value.slice(2)) : value;
  return (0, import_node_path2.isAbsolute)(expanded) ? (0, import_node_path2.resolve)(expanded) : null;
}
var validDomain = (domain) => !!domain && Array.isArray(domain.deleted) && Array.isArray(domain.planned) && ["pruned", "checked", "skipped"].includes(domain.status) && (domain.deletedCount === void 0 || count(domain.deletedCount, domain.deleted.length)) && (domain.plannedCount === void 0 || count(domain.plannedCount, domain.planned.length));
var exclusions = /* @__PURE__ */ new Set(["stale-gitdir", "stale-registration", "missing-repository", "main-checkout", "protected-group"]);
var blockers = /* @__PURE__ */ new Set([
  "boundary-changed",
  "discovery",
  "ownership",
  "process",
  "budget",
  "interrupted",
  "peer",
  "source-walk",
  "admin",
  "collection",
  "target-walk",
  "git-proof",
  "deletion",
  "volume",
  "refresh",
  "pressure-inspection",
  "report-write",
  "internal"
]);
var isRecord = (value) => !!value && typeof value === "object" && !Array.isArray(value);
var validCounts = (values, codes) => isRecord(values) && Object.entries(values).every(([key, value]) => codes.has(key) && count(value));
var validScan = (scan) => isRecord(scan) && Object.keys(scan).length === 3 && count(scan.queued) && validCounts(scan.exclusions, exclusions) && validCounts(scan.blockers, blockers);
function validAvailability(report) {
  const volumeFailure = report.incomplete === true && (report.scan?.blockers.volume ?? 0) > 0;
  return [report.availableBefore, report.availableAfter].every((value) => count(value) || value === null && volumeFailure);
}
var [logReasons, removalReasons, retireReasons] = Buffer.from(policy.memory.buffer, policy.codes_ptr(), policy.codes_len()).toString().split("\n").map((line) => line.split(" "));
var taskLimit = policy.task_limit();
var logReason = (reason) => reason && logReasons.includes(reason) ? reason : "-";
var flag = (value) => typeof value === "boolean" ? Number(value) : -1;
function runEvidence(report, home, started, dryRun, relaySucceeded) {
  const domain = report.domains["worktree-caches"], removal = report.domains["worktree-removal"];
  const { discoveryErrors, pressure } = domain;
  const stamp = report.at;
  const time = typeof stamp === "string" && stamp.length === 24 ? Date.parse(stamp) : NaN;
  const at = time >= started && time <= Date.now() && new Date(time).toISOString() === stamp ? stamp : void 0;
  const cacheOnly = typeof domain.cacheOnly === "boolean" ? domain.cacheOnly : void 0;
  const pairs = count(domain.matchedCasePairs) ? domain.matchedCasePairs : void 0;
  const total = report.scan ? report.scan.blockers.discovery ?? 0 : void 0;
  const digests = [];
  if (Array.isArray(discoveryErrors)) {
    for (const entry of discoveryErrors.slice(0, 4)) {
      const path = entry?.name;
      if (typeof path !== "string" || path.length > 4096 || !(0, import_node_path2.isAbsolute)(path) || path.includes("\0")) continue;
      const name = path === home || path.startsWith(home + "/") ? "~" + path.slice(home.length) : path;
      digests.push((0, import_node_crypto.createHash)("sha256").update(name, "utf8").digest("hex").slice(0, 16));
    }
  }
  const exact = (part) => part ? policy.exact_report(
    part.status === "pruned" || part.status === "checked",
    !!part.reason,
    part.deleted.length,
    numeric(part.deletedCount),
    part.planned.length,
    numeric(part.plannedCount),
    Array.isArray(part.failed) ? part.failed.length : NaN,
    numeric(part.failedCount)
  ) : 0;
  const complete = policy.evidence(
    relaySucceeded,
    !!at,
    report.dryRun === dryRun,
    !!report.disabled,
    flag(cacheOnly),
    numeric(pairs),
    exact(domain),
    exact(removal),
    numeric(domain.deferred),
    numeric(pressure?.failed),
    logReasons.indexOf(pressure?.reason ?? ""),
    numeric(pressure?.deferred),
    !!report.scan && Object.keys(report.scan.blockers).every((code) => code === "discovery"),
    numeric(total),
    Array.isArray(discoveryErrors) ? discoveryErrors.length : NaN,
    digests.length,
    flag(report.incomplete)
  );
  return `at=${at ?? "-"} dryRun=${dryRun} cacheOnly=${cacheOnly ?? "-"} matchedCasePairs=${pairs ?? "-"} plannedCaches=${domain.plannedCount ?? "-"} plannedWorktrees=${removal?.plannedCount ?? "-"} discoveryErrors=${total ?? "-"} errorDigests=${digests.join(",") || "-"} evidence=${complete ? "complete" : "incomplete"}`;
}
var SKIP = -1;
var REJECT = -2;
var EOF = 65536;
var WORKTREE_CHILD_TIMEOUT_MS = policy.child_timeout();
var OWNER_REQUEST_MS = policy.request_timeout();
var fresh = (manifest, now) => !!policy.fresh(numeric(manifest.generatedAt), now);
function transientOwnerRead(error) {
  if (!(error instanceof Error)) return false;
  const code = error.code;
  return error.message === "Archive references unavailable" || !!code && ["EAGAIN", "EINTR", "ECONNRESET", "ETIMEDOUT"].includes(code);
}
var samePaths = (a, b) => a === b || !!a && !!b && a.length === b.length && a.every((path, i) => path === b[i]);
function sameRoots(a, b) {
  return a.home === b.home && a.stableCheckout === b.stableCheckout && a.dataDir === b.dataDir && samePaths(a.repositories, b.repositories) && samePaths(a.extraExcludedRoots, b.extraExcludedRoots);
}
function relay(child, initial, started, read, cancel, completion) {
  if (!child?.stdin || !child.stdout) return () => false;
  const { stdin, stdout } = child;
  let state = 0, closed = false, failed = false;
  const { home, stableCheckout, dataDir, repositories, extraExcludedRoots } = initial;
  const roots = { home, stableCheckout, dataDir, repositories, extraExcludedRoots };
  let requested = 0, sent = 0, previous = initial.generatedAt;
  let timer;
  const refuse = () => {
    if (closed || failed) return;
    failed = true;
    cancel();
    clearTimeout(timer);
    if (stdin.writableEnded && !stdin.writableFinished) stdin.destroy();
    else if (!stdin.destroyed && !stdin.writableEnded) stdin.end();
  };
  const request = async (seq) => {
    const at = Date.now();
    const deadline = policy.refresh_deadline(at, started, previous);
    if (closed || failed || at < started || deadline <= at) return refuse();
    requested = seq;
    timer = setTimeout(refuse, deadline - at);
    const next = await read(deadline);
    if (closed || failed) return;
    if (!next || next.generatedAt < at || next.generatedAt <= previous || !sameRoots(roots, next)) return refuse();
    const reply = JSON.stringify(completion ? { seq, manifest: next } : next) + "\n";
    const now = Date.now();
    if (!policy.refresh_allowed(numeric(next.generatedAt), now, deadline, Buffer.byteLength(reply)) || stdin.destroyed || !stdin.writable) return refuse();
    const generatedAt = next.generatedAt;
    const delivered = (error) => {
      if (error || Date.now() >= deadline || Date.now() < now) return refuse();
      sent = seq;
      previous = generatedAt;
      clearTimeout(timer);
    };
    if (completion && seq === 1) stdin.write(reply, delivered);
    else stdin.end(reply, delivered);
  };
  const frame = (chunk) => {
    for (let i = 0; i < chunk.length && !failed && !closed; i++) {
      if (state === SKIP) {
        i = chunk.indexOf("\n", i);
        if (i < 0) return;
        state = 0;
        continue;
      }
      const unit = typeof chunk === "string" ? chunk.charCodeAt(i) : chunk[i];
      state = policy.control_step(state, unit, completion, requested, sent);
      if (state === REJECT) return refuse();
      if (state < REJECT) {
        const seq = -state - 2;
        state = 0;
        void request(seq).catch(refuse);
      }
    }
  };
  stdin.on("error", refuse);
  stdout.on("data", frame);
  return () => {
    closed = true;
    cancel();
    clearTimeout(timer);
    stdout.off("data", frame);
    stdin.off("error", refuse);
    if (!stdin.destroyed && !stdin.writableEnded) stdin.destroy();
    return !failed && requested === sent && (state === SKIP || policy.control_step(state, EOF, completion, requested, sent) === 0);
  };
}
function validPressure(p, domain, freedBytes, dryRun, early, queued = 0) {
  if (!p || typeof p.reason !== "string" || !/^[a-z0-9-]{1,80}$/.test(p.reason)) return false;
  const mode = ["off", "preview", "apply"].indexOf(p.mode);
  if (!policy.pressure(
    mode,
    early,
    dryRun,
    p.reason === "disabled" || p.reason === "caller-excluded",
    queued,
    numeric(p.considered),
    numeric(p.planned),
    numeric(p.deleted),
    numeric(p.failed),
    numeric(p.deferred),
    numeric(p.allocatedBytes),
    freedBytes,
    domain.deletedCount ?? domain.deleted.length,
    domain.plannedCount ?? domain.planned.length
  )) return false;
  const { availableBefore, availableAfter, deltaBytes } = p;
  if (availableBefore === null || availableAfter === null) return deltaBytes === null && (availableBefore === null || count(availableBefore)) && (availableAfter === null || count(availableAfter));
  return !!policy.volume(numeric(availableBefore), numeric(availableAfter), numeric(deltaBytes));
}
function createWorktreeCacheService(host, script, profile = () => ({}), platform = process.platform) {
  let live;
  let closing;
  let cancelRead;
  function stopChildren() {
    cancelRead?.();
    return closing ??= live?.stop() ?? Promise.resolve();
  }
  const errors = /* @__PURE__ */ new Set();
  const markerPath = () => (0, import_node_path2.join)(host.retentionDirectory(), "worktree-caches-last-run.json");
  function logError(message) {
    if (!errors.has(message)) {
      errors.add(message);
      console.warn("[worktree-caches]", message);
    }
  }
  async function snapshot(until) {
    const start = Date.now();
    const deadline = until ?? start + OWNER_REQUEST_MS;
    if (closing || start >= deadline) return null;
    const stopped = Promise.withResolvers();
    let cancelled = false;
    const cancel = cancelRead = () => {
      cancelled = true;
      stopped.resolve(null);
    };
    const timer = until === void 0 ? setTimeout(cancel, OWNER_REQUEST_MS) : void 0;
    const read = () => Promise.race([host.worktreeOwners(), stopped.promise]);
    let owners;
    try {
      try {
        owners = await read();
      } catch (error) {
        const retryAt = Date.now();
        if (cancelled || !transientOwnerRead(error) || closing || retryAt < start || retryAt >= deadline) throw error;
        owners = await read();
        if (!owners || owners.generatedAt < retryAt) return null;
      }
    } finally {
      clearTimeout(timer);
      if (cancelRead === cancel) cancelRead = void 0;
    }
    if (cancelled || closing || !owners || Date.now() >= deadline) return null;
    const manifest = manifestFromOwners(owners, {
      home: host.home(),
      source: host.sourceRepository(),
      dataDir: host.dataPath(),
      excludedRoots: profile().excludedRoots,
      maxIdleWorktrees: profile().maxIdleWorktrees,
      generatedAt: owners.generatedAt
    });
    return fresh(manifest, Date.now()) ? manifest : null;
  }
  async function prune(options, early) {
    const skipped = (reason) => ({
      freedBytes: 0,
      deleted: 0,
      skipped: { "worktree-caches": reason },
      availableBefore: 0,
      availableAfter: 0,
      dryRun: !!options.dryRun,
      reportPath: null,
      planned: 0,
      removedWorktrees: 0,
      plannedWorktrees: 0
    });
    let requestFile;
    try {
      if (!(0, import_node_fs.existsSync)(script)) throw new Error("Worktree cache script unavailable");
      let ownersArgument;
      let manifest = null;
      if (typeof host.worktreeOwners === "function") {
        manifest = await snapshot();
        if (closing) return null;
        if (!manifest) return skipped("refs-unavailable");
        requestFile = (0, import_node_path2.join)(host.retentionDirectory(), `worktree-owners-${(0, import_node_crypto.randomUUID)()}.json`);
        host.writePrivateJson(requestFile, manifest);
        ownersArgument = "--owners-file";
      } else {
        const source2 = normalized2(host.sourceRepository(), host.home());
        if (!source2) throw new Error("Stable checkout unavailable");
        const database = host.db().name;
        if (!database || database === ":memory:") throw new Error("File-backed ownership database required");
        requestFile = (0, import_node_path2.join)(host.retentionDirectory(), `worktree-owners-${(0, import_node_crypto.randomUUID)()}.request.json`);
        host.writePrivateJson(requestFile, {
          database: (0, import_node_path2.resolve)(database),
          home: host.home(),
          source: source2,
          excludedRoots: profile().excludedRoots,
          maxIdleWorktrees: profile().maxIdleWorktrees
        });
        ownersArgument = "--owners-request";
      }
      const started = Date.now();
      const completion = options.source === "completed";
      const pending = live = runChild(process.versions.electron ? "node" : process.execPath, [
        script,
        "--json",
        "--data",
        host.dataPath(),
        ownersArgument,
        requestFile,
        "--parent-pid",
        String(process.pid),
        "--deadline",
        String(started + WORKTREE_CHILD_TIMEOUT_MS - 6e4),
        "--source",
        options.source,
        ...Number.isSafeInteger(options.targetFreeBytes) && options.targetFreeBytes > 0 ? ["--target-free-bytes", String(options.targetFreeBytes)] : [],
        ...options.dryRun ? ["--dry-run"] : [],
        ...early && manifest ? ["--pressure-check"] : [],
        ...completion && manifest ? ["--completion-refresh-v2"] : []
      ], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        timeout: WORKTREE_CHILD_TIMEOUT_MS,
        maxBuffer: 64 * 1024 ** 2,
        platform
      });
      const finish = early && manifest ? relay(pending.child, manifest, started, snapshot, () => cancelRead?.(), completion) : () => true;
      manifest = null;
      let report, relaySucceeded;
      try {
        const stdout = await pending.output;
        const output = stdout.trimEnd();
        report = JSON.parse(output.slice(output.lastIndexOf("\n") + 1));
      } finally {
        live = void 0;
        relaySucceeded = finish();
      }
      const domain = report.domains?.["worktree-caches"], removal = report.domains?.["worktree-removal"];
      if (!Number.isFinite(report.freedBytes) || report.freedBytes < 0 || !validDomain(domain) || report.scan !== void 0 && !validScan(report.scan) || report.stopped !== void 0 && !["signal", "deadline", "orphaned", "refresh"].includes(report.stopped) || report.incomplete !== void 0 && typeof report.incomplete !== "boolean" || domain.pressure !== void 0 && !validPressure(domain.pressure, domain, report.freedBytes, !!options.dryRun, early, report.scan?.queued ?? 8) || removal !== void 0 && !validDomain(removal) || !validAvailability(report)) throw new Error("Invalid worktree cache report");
      if (report.error) throw new Error("Child reported failure");
      const causes = Object.entries(report.scan?.blockers ?? {});
      const authorityIntact = relaySucceeded && !closing && !(early && domain.pressure?.reason === "caller-excluded");
      const incomplete = !authorityIntact || domain.pressure?.reason === "disabled" || !!report.stopped || causes.length > 0 || report.incomplete || !!domain.deferred || !!domain.pressure?.failed || [domain, removal].some((d) => d && (d.failed?.length || d.failedCount || ["cleanup-busy", "owners-invalid", "owners-stale", "inspection-failed", "process-scan-failed"].includes(d.reason ?? "")));
      const removedWorktrees = removal ? removal.deletedCount ?? removal.deleted.length : 0;
      const plannedWorktrees = removal ? removal.plannedCount ?? removal.planned.length : 0;
      const deleted = (domain.deletedCount ?? domain.deleted.length) + removedWorktrees;
      if (report.dryRun !== void 0 && typeof report.dryRun !== "boolean" || !policy.consistent(
        report.dryRun !== void 0,
        !!report.dryRun,
        !!options.dryRun,
        deleted,
        report.freedBytes,
        domain.cacheOnly === true,
        !!removal,
        plannedWorktrees,
        removedWorktrees
      )) {
        throw new Error("Inconsistent worktree cache report");
      }
      const evidence = runEvidence(report, host.home(), started, !!options.dryRun, authorityIntact);
      const blockedIds = /* @__PURE__ */ new Set();
      let blockedWorktrees = 0;
      if (domain.worktrees !== void 0 && !Array.isArray(domain.worktrees)) throw new Error("Invalid worktree list");
      const unported = platform === "win32" && domain.status === "skipped" && domain.reason === "unsupported-platform";
      if (unported) {
        const listed = domain.worktrees?.length ?? 0;
        blockedWorktrees = count(domain.worktreesCount, listed) ? domain.worktreesCount : listed;
      } else for (const row of domain.worktrees ?? []) {
        if (!policy.blocked(row.owner === "finished", removalReasons.includes(row.removal ?? ""), retireReasons.includes(row.retire ?? ""))) continue;
        blockedWorktrees++;
        if (options.source === "completed" && blockedIds.size < taskLimit) {
          for (const id of row.taskIds) {
            blockedIds.add(id);
            if (blockedIds.size === taskLimit) break;
          }
        }
      }
      const summary = {
        ...options.source === "completed" && { blockedWorktrees, blockedTaskIds: [...blockedIds] },
        ...unported && { blockedWorktrees },
        freedBytes: report.freedBytes,
        deleted,
        skipped: domain.status === "skipped" ? { "worktree-caches": domain.reason ?? "unknown" } : {},
        ...(report.stopped || domain.status !== "skipped" && incomplete) && { failures: { "worktree-caches": report.stopped ? "stopped" : "scan-incomplete" } },
        availableBefore: report.availableBefore,
        availableAfter: report.availableAfter,
        dryRun: !!options.dryRun,
        reportPath: options.dryRun || report.disabled || incomplete ? null : (0, import_node_path2.join)(host.retentionDirectory(), "worktree-caches-latest.json"),
        ...domain.pressure && { pressure: domain.pressure },
        planned: (domain.plannedCount ?? domain.planned.length) + plannedWorktrees,
        removedWorktrees,
        plannedWorktrees,
        ...isRecord(removal?.retire) && { retire: removal.retire }
      };
      if (options.source !== "completed" && !options.dryRun && !report.disabled && !incomplete) {
        try {
          host.writePrivateJson(markerPath(), {
            at: Date.now(),
            source: options.source,
            freedBytes: report.freedBytes,
            ...domain.attribution && { attribution: domain.attribution }
          });
        } catch {
          logError("Could not persist the completion marker");
        }
      }
      const scan = causes.map(([code, n]) => `${code}=${n}`).join(",") || (!relaySucceeded ? "refresh=1" : incomplete ? "incomplete" : "complete");
      const p = domain.pressure;
      const source = ["daily", "host", "disk-check", "completed"].includes(options.source) ? options.source : "-";
      console.info(`[worktree-caches] source=${source} freed=${(summary.freedBytes / 1e9).toFixed(2)}GB deleted=${summary.deleted} worktrees=${removedWorktrees} skipped=${logReason(domain.reason)} scan=${scan} stopped=${report.stopped ?? "-"} queued=${report.scan?.queued ?? "-"} pressure=${logReason(p?.reason)} considered=${p?.considered ?? "-"} planned=${p?.planned ?? "-"} available ${summary.availableBefore ?? "unknown"} \u2192 ${summary.availableAfter ?? "unknown"} ${evidence}`);
      return summary;
    } catch {
      logError("Worktree cleanup or ownership validation failed");
      return null;
    } finally {
      if (requestFile) {
        try {
          (0, import_node_fs.rmSync)(requestFile, { force: true });
        } catch {
          logError("Could not remove the private request");
        }
      }
    }
  }
  let inFlight = null;
  async function run(options) {
    const dryRun = !!options.dryRun;
    const { source } = options;
    const early = typeof host.worktreeOwners === "function" && (source === "completed" || (source === "disk-check" || source === "daily") && !dryRun || source === "host" && dryRun);
    while (inFlight) {
      if (inFlight.source === source && inFlight.dryRun === dryRun) return inFlight.promise;
      await inFlight.promise;
    }
    if (closing) return null;
    const current = { source, dryRun, promise: prune({ source, dryRun, targetFreeBytes: options.targetFreeBytes }, early) };
    inFlight = current;
    try {
      return await current.promise;
    } finally {
      if (inFlight === current) inFlight = null;
    }
  }
  return { supportsCompletion: true, marker: markerPath, run, stopChildren };
}
function activate(context) {
  const stops = /* @__PURE__ */ new Set();
  let disposed = false;
  context.onDispose?.(() => {
    disposed = true;
    for (const stop of stops) void stop();
    stops.clear();
  });
  context.features.register("worktree-caches", {
    createService(host) {
      const service = createWorktreeCacheService(host, (0, import_node_path2.join)(__dirname, "bin", "worktree-caches.mjs"), () => context.profile?.() ?? {});
      let callers = 0;
      return { ...service, async run(options) {
        if (disposed) return null;
        if (++callers === 1) stops.add(service.stopChildren);
        try {
          return await service.run(options);
        } finally {
          if (--callers === 0) stops.delete(service.stopChildren);
        }
      } };
    }
  });
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  WORKTREE_CHILD_TIMEOUT_MS,
  activate,
  createWorktreeCacheService
});
