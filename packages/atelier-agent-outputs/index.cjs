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
  AGENT_OUTPUTS_ADMISSION_WAIT_MS: () => AGENT_OUTPUTS_ADMISSION_WAIT_MS,
  AGENT_OUTPUTS_CHILD_TIMEOUT_MS: () => AGENT_OUTPUTS_CHILD_TIMEOUT_MS,
  AGENT_OUTPUTS_MAX_STDOUT: () => AGENT_OUTPUTS_MAX_STDOUT,
  AGENT_OUTPUTS_STOP_GRACE_MS: () => AGENT_OUTPUTS_STOP_GRACE_MS,
  activate: () => activate,
  createAgentOutputsService: () => createAgentOutputsService,
  createCodexSessionsService: () => createCodexSessionsService,
  profileArgs: () => profileArgs
});
module.exports = __toCommonJS(index_exports);
var import_node_child_process = require("node:child_process");
var import_node_fs = require("node:fs");
var import_node_path = require("node:path");
var AGENT_OUTPUTS_CHILD_TIMEOUT_MS = 2 * 36e5;
var AGENT_OUTPUTS_ADMISSION_WAIT_MS = 1e4;
var AGENT_OUTPUTS_STOP_GRACE_MS = 1e4;
var AGENT_OUTPUTS_MAX_STDOUT = 64 * 1024 ** 2;
var count = (value, min = 0) => Number.isSafeInteger(value) && value >= min;
function profileArgs(profile) {
  const args = [];
  if (typeof profile.hostLabel === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(profile.hostLabel)) args.push("--host-label", profile.hostLabel);
  for (const name of Array.isArray(profile.protectedNames) ? profile.protectedNames : []) {
    if (typeof name === "string" && name && !name.startsWith("-") && name.length <= 255 && !name.includes("/")) args.push("--protect", name);
  }
  return args;
}
function createArchiveService(host, spec) {
  const { domain, script } = spec;
  const label = domain === "codex-sessions" ? "Codex sessions" : "Agent outputs";
  let stopRequested = false;
  let activeChild = null;
  function runChild(script2, args, replies) {
    return new Promise((resolvePromise, reject) => {
      const forward = host.forwardDiagnostics;
      const child = (0, import_node_child_process.fork)(script2, args, {
        execPath: process.execPath,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        stdio: ["ignore", "pipe", forward ? "pipe" : "inherit", "ipc"],
        timeout: AGENT_OUTPUTS_CHILD_TIMEOUT_MS
      });
      if (forward) forward.call(host, child.stderr);
      const closed = new Promise((resolve) => child.once("close", () => {
        if (activeChild?.child === child) activeChild = null;
        resolve();
      }));
      activeChild = { child, closed };
      let stdout = "", bytes = 0, failure = null;
      child.stdout.setEncoding("utf8").on("data", (chunk) => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > AGENT_OUTPUTS_MAX_STDOUT) {
          failure ??= new Error(`${label} report too large`);
          child.kill();
        } else stdout += chunk;
      });
      child.on("message", (message) => {
        if (typeof message?.id !== "string") return;
        let reply;
        if (message.type === `${domain}-refs-request`) {
          try {
            reply = { type: `${domain}-refs`, id: message.id, refs: replies.readRefs() };
          } catch (error) {
            logError(error);
            reply = { type: `${domain}-refs`, id: message.id, error: "Reference refresh failed" };
          }
        } else if (message.type === `${domain}-homes-request` && replies.readHomes) {
          try {
            reply = { type: `${domain}-homes`, id: message.id, homes: replies.readHomes() };
          } catch (error) {
            logError(error);
            reply = { type: `${domain}-homes`, id: message.id, error: "Homes request failed" };
          }
        } else return;
        try {
          child.send(reply, (error) => {
            if (error) logError(error);
          });
        } catch (error) {
          logError(error);
        }
      });
      child.on("error", (error) => {
        failure ??= error;
      });
      child.on("close", (code, signal) => {
        if (failure) reject(failure);
        else if (code === 0 || code === 1) resolvePromise({ stdout, exitCode: code });
        else reject(new Error(`${label} child exited with ${signal ?? code}`));
      });
    });
  }
  const errors = /* @__PURE__ */ new Set();
  function logError(error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!errors.has(message)) {
      errors.add(message);
      console.warn(`[${domain}]`, message);
    }
  }
  const marker = () => (0, import_node_path.join)(host.retentionDirectory(), `${domain}-last-run.json`);
  async function admitArchive() {
    const deadline = Date.now() + AGENT_OUTPUTS_ADMISSION_WAIT_MS;
    for (; ; ) {
      try {
        return host.reserveScript();
      } catch (error) {
        if (!host.isUpdateAdmissionError(error)) throw error;
        if (host.isUpdatePausedError(error) || Date.now() >= deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  }
  async function archive(options) {
    const handle = options.dryRun ? null : await admitArchive();
    const work = async () => {
      if (stopRequested) throw new Error(`${label} archive stopped for update`);
      if (!(0, import_node_fs.existsSync)(script)) throw new Error(`${label} script unavailable`);
      const source = host.refsSource?.();
      const local = source && (!spec.homes || typeof host.readHomes === "function") ? source : void 0;
      const file = (0, import_node_path.join)(host.retentionDirectory(), `${domain}-refs.json`);
      let refsArgs;
      let replies;
      if (local) {
        (0, import_node_fs.rmSync)(file, { force: true });
        refsArgs = ["--refs-source", local.module, "--database", local.database];
        replies = {
          readRefs: () => {
            throw new Error("References come from the local source");
          },
          readHomes: spec.homes ? () => host.readHomes() : void 0
        };
      } else {
        const readRefs = host.readRefs();
        host.writePrivateJson(file, readRefs());
        refsArgs = ["--refs-file", file];
        replies = { readRefs };
      }
      const { stdout, exitCode } = await runChild(script, [
        "--json",
        "--data",
        host.dataPath(),
        ...refsArgs,
        ...options.dryRun ? ["--dry-run"] : [],
        ...spec.profileArgs()
      ], replies);
      const report = JSON.parse(stdout.trim().split("\n").at(-1) ?? "");
      const result = report.domains?.[domain];
      const archived = result?.archive;
      if (!Number.isFinite(report.freedBytes) || report.freedBytes < 0 || !result || !["archived", "skipped", "failed"].includes(result.status) || ![result.deleted, result.planned, result.failed, result.kept].every(Array.isArray) || result.deletedCount !== void 0 && !count(result.deletedCount, result.deleted.length) || result.keptCount !== void 0 && !count(result.keptCount, result.kept.length) || archived != null && (typeof archived.prefix !== "string" || typeof archived.objectName !== "string" || !count(archived.bytes)) || ![report.availableBefore, report.availableAfter].every((value) => Number.isFinite(value) && value >= 0)) throw new Error(`Invalid ${domain} report`);
      if (domain === "agent-outputs" && (result.pruned !== void 0 && !Array.isArray(result.pruned) || result.prunePlanned !== void 0 && !Array.isArray(result.prunePlanned) || result.prunedCount !== void 0 && !count(result.prunedCount, result.pruned?.length ?? 0) || result.prunedBytes !== void 0 && !count(result.prunedBytes) || result.prunePlannedBytes !== void 0 && !count(result.prunePlannedBytes))) throw new Error("Invalid agent-outputs prune report");
      if (exitCode !== 0 && !report.error) throw new Error(`${label} child exited with ${exitCode}`);
      const failure = result.status === "failed" || result.reason === "upload-failed" || !!report.error;
      const failures = failure ? { [domain]: result.reason ?? "archive-failed" } : void 0;
      const homes = report.homes ?? [], removedDirectories = report.removedDirectories ?? [];
      if (domain === "codex-sessions" && (!Array.isArray(homes) || !homes.every((home) => home && typeof home.lane === "string" && typeof home.home === "string" && count(home.filesBefore) && count(home.bytesBefore) && count(home.bytesAfter) && (home.skipped === void 0 || typeof home.skipped === "string")) || !Array.isArray(removedDirectories) || !removedDirectories.every((path) => typeof path === "string"))) {
        throw new Error("Invalid Codex sessions report");
      }
      const summary = {
        ...domain === "codex-sessions" ? { homes, removedDirectories } : {},
        ...domain === "agent-outputs" && (result.pruned !== void 0 || result.prunePlanned !== void 0) ? { pruned: {
          count: result.prunedCount ?? result.pruned?.length ?? 0,
          bytes: result.prunedBytes ?? 0,
          planned: result.prunePlanned?.length ?? 0,
          plannedBytes: result.prunePlannedBytes ?? 0
        } } : {},
        freedBytes: report.freedBytes,
        deleted: result.deletedCount ?? result.deleted.length,
        skipped: !failure && result.reason ? { [domain]: result.reason } : {},
        ...failures ? { failures } : {},
        availableBefore: report.availableBefore,
        availableAfter: report.availableAfter,
        dryRun: !!options.dryRun,
        reportPath: options.dryRun || report.disabled ? null : (0, import_node_path.join)(host.retentionDirectory(), `${domain}-latest.json`),
        planned: result.planned.length,
        plannedBytes: count(result.plannedBytes) ? result.plannedBytes : 0,
        kept: result.keptCount ?? result.kept.length,
        deferred: count(result.deferred) ? result.deferred : 0,
        failed: result.failed.length,
        archive: archived ? { bucket: archived.bucket, prefix: archived.prefix, objectName: archived.objectName, bytes: archived.bytes } : null
      };
      if (!options.dryRun && !report.disabled) {
        try {
          host.writePrivateJson(marker(), { at: Date.now(), source: options.source, freedBytes: report.freedBytes, prefix: summary.archive?.prefix ?? null, ...failures ? { failures } : {} });
        } catch (error) {
          logError(error);
        }
      }
      if (failures) logError(`Archive failed: ${failures[domain]}`);
      console.info(`[${domain}] source=${options.source} freed=${(summary.freedBytes / 1e9).toFixed(2)}GB deleted=${summary.deleted}${summary.pruned ? ` pruned=${summary.pruned.count}/${(summary.pruned.bytes / 1e9).toFixed(2)}GB` : ""} prefix=${summary.archive?.prefix ?? "-"} failed=${failures?.[domain] ?? "-"} skipped=${summary.skipped[domain] ?? "-"} available ${summary.availableBefore} \u2192 ${summary.availableAfter}`);
      return summary;
    };
    try {
      return await (handle ? host.withAdmission(handle, work) : work());
    } catch (error) {
      logError(error);
      return null;
    }
  }
  function updateSkip(options) {
    let available = 0;
    try {
      const stats = (0, import_node_fs.statfsSync)(host.dataPath());
      available = stats.bavail * stats.bsize;
    } catch {
    }
    return {
      ...domain === "codex-sessions" ? { homes: [], removedDirectories: [] } : {},
      freedBytes: 0,
      deleted: 0,
      skipped: { [domain]: "updater-busy" },
      availableBefore: available,
      availableAfter: available,
      dryRun: !!options.dryRun,
      reportPath: null,
      planned: 0,
      plannedBytes: 0,
      kept: 0,
      deferred: 0,
      failed: 0,
      archive: null
    };
  }
  let inFlight = null;
  async function run(options) {
    const dryRun = !!options.dryRun;
    try {
      while (inFlight) {
        if (inFlight.dryRun === dryRun) return await inFlight.promise;
        try {
          await inFlight.promise;
        } catch (error) {
          if (!host.isUpdateAdmissionError(error)) throw error;
        }
      }
      const current = { dryRun, promise: archive(options) };
      inFlight = current;
      try {
        return await current.promise;
      } finally {
        if (inFlight === current) inFlight = null;
      }
    } catch (error) {
      if (!host.isUpdateAdmissionError(error) || options.source === "host") throw error;
      logError("skipped: update in progress");
      return updateSkip(options);
    }
  }
  async function stopForUpdate() {
    const running = inFlight;
    if (!running) return;
    stopRequested = true;
    const active = activeChild;
    active?.child.kill("SIGTERM");
    const killed = active ? setTimeout(() => active.child.kill("SIGKILL"), AGENT_OUTPUTS_STOP_GRACE_MS) : void 0;
    try {
      if (active) await active.closed;
      await running.promise.catch(() => {
      });
    } finally {
      clearTimeout(killed);
      stopRequested = false;
    }
  }
  return { marker, run, stopForUpdate };
}
function createAgentOutputsService(host, script, profile = () => ({})) {
  return createArchiveService(host, { domain: "agent-outputs", script, profileArgs: () => profileArgs(profile()) });
}
function createCodexSessionsService(host, script, profile = () => ({})) {
  const service = createArchiveService(host, {
    domain: "codex-sessions",
    script,
    homes: true,
    profileArgs: () => profileArgs({ hostLabel: profile().hostLabel })
  });
  return { ...service, run: service.run };
}
function activate(context) {
  const running = /* @__PURE__ */ new Set();
  context.features.register("agent-outputs", {
    createService(host) {
      const service = createAgentOutputsService(host, (0, import_node_path.join)(__dirname, "bin", "agent-outputs.mjs"), () => context.profile?.() ?? {});
      running.add(service.stopForUpdate);
      return service;
    }
  });
  context.features.register("codex-sessions", {
    createService(host) {
      const service = createCodexSessionsService(host, (0, import_node_path.join)(__dirname, "bin", "codex-sessions.mjs"), () => context.profile?.() ?? {});
      running.add(service.stopForUpdate);
      return service;
    }
  });
  context.onDispose(() => {
    for (const stop of running) void stop().catch(() => console.warn("[agent-outputs] Could not stop the archive on disposal"));
    running.clear();
  });
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  AGENT_OUTPUTS_ADMISSION_WAIT_MS,
  AGENT_OUTPUTS_CHILD_TIMEOUT_MS,
  AGENT_OUTPUTS_MAX_STDOUT,
  AGENT_OUTPUTS_STOP_GRACE_MS,
  activate,
  createAgentOutputsService,
  createCodexSessionsService,
  profileArgs
});
