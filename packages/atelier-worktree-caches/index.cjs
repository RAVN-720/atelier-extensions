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

// src/report-wasm.json
var wasm = "AGFzbQEAAAABRAlgAX8AYAl/f398fH9/fHwBf2ACfHwBf2AAAX9gAAF8YA5/f39/fHx8fHx8fHx8fAF/YAN8fHwBf2ACf38AYAN/f38AAw0MAAABAgMCBAUDBgcIBAUBcAEBAQUDAQACBhYDfwFBgIAEC38AQbyABQt/AEHAgAULB4IBDAZtZW1vcnkCAApib3VuZGFyaWVzAAEKY29uc2lzdGVudAACBWNvdW50AAMIZnJhZ21lbnQABAVmcmVzaAAFCW93bmVyX2FnZQAGCHByZXNzdXJlAAcFdW5pdHMACAZ2b2x1bWUACQpfX2RhdGFfZW5kAwELX19oZWFwX2Jhc2UDAgqxCgwDAAAL4AIBBX8CQAJAIABBgcAATw0AQQAhAUEAIQJBACEDIABFDQEgAEEBdEF+aiEAQQAhA0EAIQQDQCAEIQIgAEEBdkEBaiEBAkACQCAAQbyAhIAAai8BACIFQQpHDQAgAyABIAMbIQNBACEEIAJFDQEMBAsCQCACRQ0AIAIhBAwBC0EAIQQgBUF3akH//wNxQQVJDQACQAJAIAVBp8AASg0AIAVBIEYNAiAFQaABRg0CIAVBgC1GDQIMAQsCQCAFQd7AAEoNACAFQdi/f2oiAkEHSw0BQQEgAnRBgwFxDQIMAQsgBUHfwABGDQEgBUGA4ABGDQEgBUH//QNGDQELQQAgASAFQYBAakH//wNxQQtJGyEECyAAQX5qIgBBfkcNAAtBACEBIAQhAgwBC0GAgISAAEEbQayAhIAAEIuAgIAAAAtBACADNgLEgISAAEEAIAI2AsCAhIAAQQAgATYCvICEgAALbgACQCAARQ0AIAEgAnNFDQBBAA8LAkACQAJAIAENACAFDQFBAQ8LIANEAAAAAAAAAABhIAREAAAAAAAAAABhcSEBIAVFDQEgAUUNAQsgBiAHRAAAAAAAAAAAYXEgCEQAAAAAAAAAAGFxIQELIAELLgEBf0EAIQICQCAAmUT///////8/Q2VFDQAgACAA/Aa5Yg0AIAAgAWYhAgsgAgsIAEG8gISAAAtAAQF/QQAhAgJAIACZRP///////z9DZUUNACAAIAFlRQ0AIAAgAPwGuWINACABIAChRAAAAACATyJBYyECCyACCwsARAAAAACATyJBC8MDAQF/QQAhDgJAIABBAksNAAJAAkAgAA0AIAWZRP///////z9DZQ0BDAILIAFFDQEgAEEBRyACc0UNASAFmUT///////8/Q2VFDQELIAaZRP///////z9DZUUNACAFRAAAAAAAAAAAZkUNACAFIAX8BrliDQAgB5lE////////P0NlRQ0AIAZEAAAAAAAAAABmRQ0AIAYgBvwGuWINACAImUT///////8/Q2VFDQAgB0QAAAAAAAAAAGZFDQAgByAH/Aa5Yg0AIAmZRP///////z9DZUUNACAIRAAAAAAAAAAAZkUNACAIIAj8BrliDQAgCplE////////P0NlRQ0AIAlEAAAAAAAAAABmRQ0AIAkgCfwGuWINACAKRAAAAAAAAAAAZkUNACAKIAr8BrliDQAgBSAEZUUNACAGIAVlRQ0AIAcgBmVFDQAgCiALZUUNACAHIAigIAVlRQ0AIAcgDGVFDQACQAJAAkAgAA4DAAECAQsgA0UNAiAFRAAAAAAAAAAAYg0CIAlEAAAAAAAAAABiDQILIAdEAAAAAAAAAABiDQEgCkQAAAAAAAAAAGINAQsgBiANZSACQQFzciEOCyAOCwYAQYDAAAuDAQEBf0EAIQMCQCAAmUT///////8/Q2VFDQAgAZlE////////P0NlRQ0AIABEAAAAAAAAAABmRQ0AIAAgAPwGuWINACABIAH8BrliDQAgAUQAAAAAAAAAAGZFDQAgAplE////////P0NlRQ0AIAIgAvwGuWINACABIAChIAJhIQMLIAMLNgEBfyOAgICAAEEQayICJICAgIAAIAJBATsBDCACIAE2AgggAiAANgIEIAJBBGoQgICAgAAAC00BAX8jgICAgABBIGsiAySAgICAACADQQA2AhAgA0EBNgIEIANCBDcCCCADIAE2AhwgAyAANgIYIAMgA0EYajYCACADIAIQioCAgAAACwtEAQBBgIAECzxhc3NlcnRpb24gZmFpbGVkOiBuIDw9IFNJWkVydXN0L3JlcG9ydC5ycwAAABsAAQAOAAAAoAAAAAkAAAA=";

// src/index.ts
var import_node_fs = require("node:fs");
var import_node_crypto = require("node:crypto");
var import_node_path2 = require("node:path");

// src/child.ts
var import_node_child_process = require("node:child_process");
var import_node_string_decoder = require("node:string_decoder");
var compiled = new WebAssembly.Module(Buffer.from(wasm, "base64"));
function reportStream(maxBuffer) {
  const kernel = new WebAssembly.Instance(compiled).exports;
  const ptr = kernel.fragment(), units = kernel.units();
  const scratch = Buffer.from(kernel.memory.buffer, ptr, units * 2);
  const decoder = new import_node_string_decoder.StringDecoder("utf8");
  let partial = "", last = "", remaining = maxBuffer;
  function feed(value) {
    for (let at = 0; at < value.length; at += units) {
      const piece = value.slice(at, at + units);
      scratch.write(piece, "utf16le");
      kernel.boundaries(piece.length);
      const from = scratch.readUInt32LE(), end = scratch.readUInt32LE(4), next = scratch.readUInt32LE(8);
      if (end) last = (from ? "" : partial) + piece.slice(from, end);
      partial = next ? piece.slice(next) : partial + piece;
    }
  }
  function discard() {
    partial = last = "";
    remaining = -1;
  }
  return {
    discard,
    write(chunk) {
      if (remaining < chunk.length) {
        discard();
        return false;
      }
      remaining -= chunk.length;
      feed(decoder.write(chunk));
      return true;
    },
    finish() {
      if (remaining < 0) return null;
      feed(decoder.end());
      const report = last;
      discard();
      return report;
    }
  };
}
function runChild(command, args, options) {
  const child = (0, import_node_child_process.spawn)(command, args, { env: options.env, detached: true, stdio: ["pipe", "pipe", "ignore"] });
  const stream = reportStream(options.maxBuffer);
  let terminated = false;
  let grace;
  function signal(name) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    try {
      process.kill(-child.pid, name);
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
    child.stdout.on("data", (chunk) => {
      if (!stream.write(chunk) && !terminated) terminate(3e3);
    });
    child.once("error", reject);
    child.once("close", (code) => {
      const report = code === 0 ? stream.finish() : null;
      if (report !== null) resolve3(report);
      else reject(new Error("Worktree cache child failed"));
    });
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
  const stableCheckout = normalized(source, home);
  if (!stableCheckout) throw new Error("Stable checkout unavailable");
  if (!(0, import_node_path.isAbsolute)(home)) throw new Error("Absolute ownership paths required");
  const repositories = [...new Set([...owners.repositories.map((path) => normalized(path, home)), stableCheckout].filter((path) => path !== null))].sort();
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
var WORKTREE_CHILD_TIMEOUT_MS = 30 * 6e4;
var policy = new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(wasm, "base64"))).exports;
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
var logReasons = /* @__PURE__ */ new Set([
  "cleanup-busy",
  "owners-invalid",
  "owners-stale",
  "inspection-failed",
  "process-scan-failed",
  "caller-excluded",
  "no-candidates",
  "disabled",
  "ordinary-incomplete",
  "invalid-volume",
  "below-threshold",
  "relief",
  "budget",
  "process-expired",
  "refresh-error",
  "partial-failure",
  "walk-limit",
  "target-cap",
  "completed",
  "proof-rejected"
]);
var logReason = (reason) => reason && logReasons.has(reason) ? reason : "-";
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
  const exact = (part) => (part?.status === "pruned" || part?.status === "checked") && !part.reason && part.deletedCount === part.deleted.length && part.plannedCount === part.planned.length && part.failedCount === 0 && Array.isArray(part.failed) && part.failed.length === 0;
  const complete = relaySucceeded && at && report.dryRun === dryRun && !report.disabled && cacheOnly !== void 0 && pairs !== void 0 && (cacheOnly || pairs === 0) && exact(domain) && exact(removal) && domain.deferred === 0 && pressure?.failed === 0 && logReasons.has(pressure.reason) && pressure.reason !== "disabled" && (pressure.deferred === 0 || ["below-threshold", "relief", "ordinary-incomplete"].includes(pressure.reason)) && report.scan && Object.keys(report.scan.blockers).every((code) => code === "discovery") && Array.isArray(discoveryErrors) && total === discoveryErrors.length && total === digests.length && report.incomplete === total > 0;
  return `at=${at ?? "-"} dryRun=${dryRun} cacheOnly=${cacheOnly ?? "-"} matchedCasePairs=${pairs ?? "-"} plannedCaches=${domain.plannedCount ?? "-"} plannedWorktrees=${removal?.plannedCount ?? "-"} discoveryErrors=${total ?? "-"} errorDigests=${digests.join(",") || "-"} evidence=${complete ? "complete" : "incomplete"}`;
}
var CONTROL = "ATELIER_REFRESH_OWNERS_V1";
var COMPLETION = "ATELIER_REFRESH_OWNERS_V2";
var MAX_CONTROL = COMPLETION.length + 2;
var MAX_OWNER_AGE = policy.owner_age();
var OWNER_REQUEST_MS = 9e4;
var MAX_REFRESH_BYTES = 16 * 1024 ** 2;
var fresh = (manifest, now) => !!policy.fresh(numeric(manifest.generatedAt), now);
function transientOwnerRead(error) {
  if (!(error instanceof Error)) return false;
  const code = error.code;
  return error.message === "Archive references unavailable" || !!code && ["EAGAIN", "EINTR", "ECONNRESET", "ETIMEDOUT"].includes(code);
}
function sameRoots(a, b) {
  return a.home === b.home && a.stableCheckout === b.stableCheckout && a.dataDir === b.dataDir && JSON.stringify(a.repositories) === JSON.stringify(b.repositories) && JSON.stringify(a.extraExcludedRoots) === JSON.stringify(b.extraExcludedRoots);
}
function relay(child, initial, started, read, completion) {
  if (!child?.stdin || !child.stdout) return () => false;
  const { stdin, stdout } = child;
  let pending = "", skip = false, closed = false, failed = false;
  let requested = 0, sent = 0, previous = initial;
  let timer;
  const refuse = () => {
    if (closed || failed) return;
    failed = true;
    clearTimeout(timer);
    if (stdin.writableEnded && !stdin.writableFinished) stdin.destroy();
    else if (!stdin.destroyed && !stdin.writableEnded) stdin.end();
  };
  const request = async (line) => {
    const at = Date.now();
    const deadline = Math.min(
      at + OWNER_REQUEST_MS,
      started + 15 * 6e4,
      started + WORKTREE_CHILD_TIMEOUT_MS,
      previous.generatedAt + MAX_OWNER_AGE
    );
    const seq = requested + 1;
    if (closed || failed || at < started || deadline <= at || requested !== sent || (completion ? seq > 2 || line !== `${COMPLETION} ${seq}` : seq !== 1 || line !== CONTROL)) return refuse();
    requested = seq;
    timer = setTimeout(refuse, deadline - at);
    const next = await read(() => !closed && !failed && Date.now() < deadline);
    if (closed || failed) return;
    if (!next || next.generatedAt < at || next.generatedAt <= previous.generatedAt || !sameRoots(initial, next)) return refuse();
    const reply = JSON.stringify(completion ? { seq, manifest: next } : next) + "\n";
    const now = Date.now();
    if (Buffer.byteLength(reply) > MAX_REFRESH_BYTES || now >= deadline || !fresh(next, now) || stdin.destroyed || !stdin.writable) return refuse();
    const delivered = (error) => {
      if (error || Date.now() >= deadline || Date.now() < now) return refuse();
      sent = seq;
      previous = next;
      clearTimeout(timer);
    };
    if (completion && seq === 1) stdin.write(reply, delivered);
    else stdin.end(reply, delivered);
  };
  const frame = (chunk) => {
    const data = typeof chunk === "string" ? chunk : chunk.toString("latin1");
    let start = 0;
    while (start < data.length) {
      const nl = data.indexOf("\n", start);
      const end = nl < 0 ? data.length : nl;
      if (!skip) {
        const room = MAX_CONTROL - pending.length;
        pending += data.slice(start, Math.min(end, start + room));
        skip = end - start > room;
      }
      if (nl < 0) return;
      if (pending.startsWith("ATELIER_REFRESH_OWNERS_")) {
        if (skip) return refuse();
        void request(pending).catch(refuse);
      }
      pending = "";
      skip = false;
      start = nl + 1;
    }
  };
  stdin.on("error", refuse);
  stdout.on("data", frame);
  return () => {
    closed = true;
    clearTimeout(timer);
    stdout.off("data", frame);
    stdin.off("error", refuse);
    if (!stdin.destroyed && !stdin.writableEnded) stdin.destroy();
    return !failed && requested === sent && !pending.startsWith("ATELIER_REFRESH_OWNERS_");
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
function createWorktreeCacheService(host, script, profile = () => ({})) {
  let live;
  let closing;
  function stopChildren() {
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
  async function snapshot(active) {
    if (closing) return null;
    const start = Date.now();
    let owners;
    try {
      owners = await host.worktreeOwners();
    } catch (error) {
      const retryAt = Date.now();
      const remaining = start + OWNER_REQUEST_MS - retryAt;
      if (!transientOwnerRead(error) || closing || retryAt < start || remaining <= 0 || active && !active()) throw error;
      let timer;
      try {
        const retry = host.worktreeOwners();
        owners = active ? await retry : await Promise.race([retry, new Promise((resolve3) => {
          timer = setTimeout(() => resolve3(null), remaining);
        })]);
      } finally {
        clearTimeout(timer);
      }
      if (!owners || owners.generatedAt < retryAt || Date.now() >= start + OWNER_REQUEST_MS) return null;
    }
    if (closing || !owners) return null;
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
    let requestFile;
    try {
      if (!(0, import_node_fs.existsSync)(script)) throw new Error("Worktree cache script unavailable");
      let ownersArgument;
      let manifest = null;
      if (typeof host.worktreeOwners === "function") {
        manifest = await snapshot();
        if (closing) return null;
        if (!manifest) return {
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
        maxBuffer: 64 * 1024 ** 2
      });
      const finish = early && manifest ? relay(pending.child, manifest, started, snapshot, completion) : () => true;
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
      for (const row of domain.worktrees ?? []) {
        if (row.owner !== "finished" || !(["uncommitted-changes", "untracked-files", "unpushed-commits", "not-merged", "hidden-index-flags", "stash"].includes(row.removal ?? "") || ["outputs-evidence", "protected-content", "nested-repository", "git-in-progress", "worktree-refs"].includes(row.retire ?? ""))) continue;
        blockedWorktrees++;
        if (options.source === "completed" && blockedIds.size < 20) {
          for (const id of row.taskIds) {
            blockedIds.add(id);
            if (blockedIds.size === 20) break;
          }
        }
      }
      const summary = {
        ...options.source === "completed" && { blockedWorktrees, blockedTaskIds: [...blockedIds] },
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
