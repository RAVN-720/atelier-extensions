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
    for (let key2 of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key2) && key2 !== except)
        __defProp(to, key2, { get: () => from[key2], enumerable: !(desc = __getOwnPropDesc(from, key2)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/index.ts
var index_exports = {};
__export(index_exports, {
  activate: () => activate,
  createReleaseLifecycleService: () => createReleaseLifecycleService
});
module.exports = __toCommonJS(index_exports);

// src/host.ts
var getDb;
var ValidationError;
var ReleaseRemoteError;
var ReleaseTrackerUnavailable;
var ReleaseInvariantError;
var ReleaseWait;
var isReleaseRole;
var RELEASE_ROLE_KEYS;
var registeredReleasePolicy;
var releaseGraphMatches;
var releaseRoleNames;
var releaseTrackerProvider;
var releaseTrackerProviderIds;
var RELEASE_POLICY_MISSING;
var releaseReplacement;
var releaseRoleForVisit;
var setReleaseWorkflowMode;
var unservedReplacement;
var assertStageAttemptCapability;
var hasPendingAgentInteraction;
var incidentCompletionAllowed;
var readDeploymentClaim;
var deploymentTargetDigest;
var releasePrSetDigest;
var deploymentActor;
var beginDeploymentRound;
var deploymentControl;
var reserveDeploymentProbe;
var reserveDeploymentRemote;
var companionPullRequests;
var companionReview;
var verifyPublicationTargets;
var verifyRepositoryDeployment;
var verifyRepositoryTargets;
var deployedDaemonBundle;
var resolveSourceRepo;
var loadProjectEnvironment;
var resolveRunningCommit;
var hostOperatorSecret;
var isDeploymentProviderId;
var agentDir;
var decodeImageBytes;
var decodeImageFormat;
var EVIDENCE_MAX_BYTES;
var evidenceText;
var failEvidence;
var readVerifiedEvidence;
var retainedEvidenceBytes;
var bound;
function bindReleaseHost(host) {
  bound = host;
  ({ getDb, ValidationError, ReleaseRemoteError, ReleaseTrackerUnavailable, ReleaseInvariantError, ReleaseWait, isReleaseRole, RELEASE_ROLE_KEYS, registeredReleasePolicy, releaseGraphMatches, releaseRoleNames, releaseTrackerProvider, releaseTrackerProviderIds, RELEASE_POLICY_MISSING, releaseReplacement, releaseRoleForVisit, setReleaseWorkflowMode, unservedReplacement, assertStageAttemptCapability, hasPendingAgentInteraction, incidentCompletionAllowed, readDeploymentClaim, deploymentTargetDigest, releasePrSetDigest, deploymentActor, beginDeploymentRound, deploymentControl, reserveDeploymentProbe, reserveDeploymentRemote, companionPullRequests, companionReview, verifyPublicationTargets, verifyRepositoryDeployment, verifyRepositoryTargets, deployedDaemonBundle, resolveSourceRepo, loadProjectEnvironment, resolveRunningCommit, hostOperatorSecret, isDeploymentProviderId, agentDir, decodeImageBytes, decodeImageFormat, EVIDENCE_MAX_BYTES, evidenceText, failEvidence, readVerifiedEvidence, retainedEvidenceBytes } = host);
}

// src/release-runtime.ts
var import_node_crypto3 = require("node:crypto");

// src/release-lifecycle-store.ts
var import_node_crypto = require("node:crypto");
var import_node_fs = require("node:fs");
var import_node_path = require("node:path");
var FAILURE_CATEGORIES = ["service", "auth", "scope", "invariant"];
var latchedFailures = /* @__PURE__ */ new WeakSet();
var pendingFailures = /* @__PURE__ */ new WeakMap();
var persistTimers = /* @__PURE__ */ new WeakMap();
var adoptionsQueued = /* @__PURE__ */ new WeakSet();
var PERSIST_RETRY_BASE_MS = 50;
var PERSIST_RETRY_MAX_MS = 3e4;
var HELD_FILE = /^[0-9a-f-]{36}\.json$/;
var HELD_MAX_BYTES = 4096;
var HELD_SCAN_MAX = 200;
var HELD_TMP_STALE_MS = 36e5;
var durableFailure = (db, failureId) => !!db.prepare("SELECT 1 FROM release_audit WHERE kind='request-failure' AND json_extract(payload,'$.failureId')=?").get(failureId);
var heldDirectory = (db) => db.memory || !db.name ? null : `${db.name}.release-held-failures`;
function writeHeldFile(db, failure) {
  const dir = heldDirectory(db);
  if (!dir) return false;
  const tmp = (0, import_node_path.join)(dir, `.tmp-${failure.failureId}`);
  try {
    (0, import_node_fs.mkdirSync)(dir, { recursive: true, mode: 448 });
    const fd = (0, import_node_fs.openSync)(tmp, "wx", 384);
    try {
      const { reason, category, retryAt, failureId } = failure;
      (0, import_node_fs.writeSync)(fd, JSON.stringify({ failureId, category, reason, retryAt }));
      (0, import_node_fs.fsyncSync)(fd);
    } finally {
      (0, import_node_fs.closeSync)(fd);
    }
    (0, import_node_fs.renameSync)(tmp, (0, import_node_path.join)(dir, `${failure.failureId}.json`));
    try {
      const d = (0, import_node_fs.openSync)(dir, "r");
      try {
        (0, import_node_fs.fsyncSync)(d);
      } finally {
        (0, import_node_fs.closeSync)(d);
      }
    } catch {
    }
    return true;
  } catch (error) {
    try {
      (0, import_node_fs.unlinkSync)(tmp);
    } catch {
    }
    console.warn(`[release] shared circuit hold not written (${failure.category}:${failure.reason}):`, error?.code ?? error);
    return false;
  }
}
function removeHeldFile(db, failure) {
  const dir = heldDirectory(db);
  if (!dir) return;
  try {
    (0, import_node_fs.unlinkSync)((0, import_node_path.join)(dir, failure.file ?? `${failure.failureId}.json`));
  } catch (error) {
    if (error?.code !== "ENOENT") console.warn("[release] durable circuit hold not removed:", error?.code ?? error);
  }
}
function sharedHeldFailures(db) {
  const dir = heldDirectory(db);
  if (!dir || !(0, import_node_fs.existsSync)(dir)) return [];
  let names;
  try {
    names = (0, import_node_fs.readdirSync)(dir);
  } catch {
    return [unreadableHold("directory")];
  }
  const held = [];
  for (const name of names.slice(0, HELD_SCAN_MAX)) {
    const path = (0, import_node_path.join)(dir, name);
    if (name.startsWith(".tmp-")) {
      try {
        if ((0, import_node_fs.statSync)(path).mtimeMs < Date.now() - HELD_TMP_STALE_MS) (0, import_node_fs.unlinkSync)(path);
      } catch {
      }
      continue;
    }
    const failure = readHeldFile(db, path, name);
    if (failure) held.push(failure);
  }
  if (names.length > HELD_SCAN_MAX) held.push(unreadableHold("overflow"));
  return held;
}
function readHeldFile(db, path, name) {
  try {
    if (!HELD_FILE.test(name) || (0, import_node_fs.statSync)(path).size > HELD_MAX_BYTES) return unreadableHold(name);
    const v = JSON.parse((0, import_node_fs.readFileSync)(path, "utf8"));
    if (!v || `${v.failureId}.json` !== name || !FAILURE_CATEGORIES.includes(v.category) || typeof v.reason !== "string" || !/^[A-Za-z0-9_.:-]{1,160}$/.test(v.reason) || v.retryAt !== void 0 && !Number.isSafeInteger(v.retryAt))
      return unreadableHold(name);
    return {
      failureId: v.failureId,
      category: v.category,
      reason: v.reason,
      retryAt: v.retryAt,
      attempts: 1,
      shared: true
    };
  } catch (error) {
    return error?.code === "ENOENT" && HELD_FILE.test(name) ? vanishedHold(db, name) : unreadableHold(name);
  }
}
function vanishedHold(db, name) {
  const failureId = name.slice(0, -".json".length);
  if (durableFailure(db, failureId)) return null;
  if (!db.inTransaction) return unreadableHold(name);
  const recheck = () => {
    if (!db.open) return;
    if (db.inTransaction) return void setImmediate(recheck);
    const dir = heldDirectory(db);
    if (durableFailure(db, failureId) || dir && (0, import_node_fs.existsSync)((0, import_node_path.join)(dir, name))) return;
    adoptSharedHolds(new ReleaseLifecycleStore(db), [unreadableHold(name)]);
  };
  setImmediate(recheck);
  return { failureId, category: "invariant", reason: "held_failure_verifying", attempts: 1, shared: true, file: name, transient: true };
}
function unreadableHold(name) {
  const failureId = `held-file:${(0, import_node_crypto.createHash)("sha256").update(name).digest("hex").slice(0, 32)}`;
  return { failureId, category: "invariant", reason: "held_failure_unreadable", attempts: 1, shared: true, file: name };
}
function persistPendingFailures(store) {
  const db = store.db;
  const pending = pendingFailures.get(db);
  if (!pending?.size) return;
  if (db.inTransaction) return void setImmediate(() => persistPendingFailures(store));
  let next = 0;
  for (const [failureId, failure] of [...pending]) {
    if (!failure.shared) failure.shared = writeHeldFile(db, failure);
    try {
      db.transaction(() => {
        if (durableFailure(db, failureId)) return;
        store.recordClassifiedFailure(failure);
        if (failure.attempts > 0)
          store.audit("request-failure-persisted", null, { failureId, category: failure.category, attempts: failure.attempts });
      }).immediate();
      pending.delete(failureId);
      removeHeldFile(db, failure);
    } catch (error) {
      failure.attempts += 1;
      next = Math.max(next, Math.min(PERSIST_RETRY_MAX_MS, PERSIST_RETRY_BASE_MS * 2 ** Math.min(failure.attempts - 1, 10)));
      console.warn(`[release] circuit not yet durable (${failure.category}:${failure.reason}, attempt ${failure.attempts}):`, error?.code ?? error);
    }
  }
  if (!next || persistTimers.has(db)) return;
  const timer = setTimeout(() => {
    persistTimers.delete(db);
    if (db.open) persistPendingFailures(new ReleaseLifecycleStore(db, store.now));
  }, next);
  timer.unref?.();
  persistTimers.set(db, timer);
}
function adoptSharedHolds(store, held) {
  const pending = pendingFailures.get(store.db) ?? /* @__PURE__ */ new Map();
  pendingFailures.set(store.db, pending);
  let added = false;
  for (const failure of held)
    if (!failure.transient && !pending.has(failure.failureId)) {
      pending.set(failure.failureId, failure);
      added = true;
    }
  if (!added || adoptionsQueued.has(store.db)) return;
  adoptionsQueued.add(store.db);
  setImmediate(() => {
    adoptionsQueued.delete(store.db);
    if (store.db.open) persistPendingFailures(store);
  });
}
function pendingCircuit(store) {
  const latching = (failures) => {
    for (const failure of failures) if (failure.category !== "service") return `${failure.category}:${failure.reason}`;
    return null;
  };
  const own = latching(pendingFailures.get(store.db)?.values() ?? []);
  if (own) return own;
  const shared = sharedHeldFailures(store.db);
  if (!shared.length) return null;
  adoptSharedHolds(store, shared);
  return latching(shared);
}
function latchReleaseFailure(store, error) {
  if (!error || typeof error !== "object") return;
  if (latchedFailures.has(error)) return persistPendingFailures(store);
  const { category, reason, retryAt } = error;
  if (!FAILURE_CATEGORIES.includes(category) || typeof reason !== "string") return;
  latchedFailures.add(error);
  const failure = {
    reason,
    category,
    retryAt: typeof retryAt === "number" ? retryAt : void 0,
    failureId: (0, import_node_crypto.randomUUID)(),
    attempts: 0,
    shared: false
  };
  const pending = pendingFailures.get(store.db) ?? /* @__PURE__ */ new Map();
  pendingFailures.set(store.db, pending);
  pending.set(failure.failureId, failure);
  failure.shared = writeHeldFile(store.db, failure);
  if (!store.db.inTransaction) return persistPendingFailures(store);
  try {
    store.recordClassifiedFailure(failure);
  } catch {
  }
  queueMicrotask(() => persistPendingFailures(store));
}
var fail = (message) => {
  throw new ValidationError(message);
};
var text = (v, max = 4e3) => typeof v === "string" && v.trim().length > 0 && v.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v);
var key = (v) => typeof v === "string" && /^[A-Za-z0-9_.:-]{1,160}$/.test(v);
var hash = (v) => (0, import_node_crypto.createHash)("sha256").update(JSON.stringify(v)).digest("hex");
var bounded = (v, max = 262144) => {
  let s;
  try {
    s = JSON.stringify(v);
  } catch {
    return fail("\u8CC7\u6599\u7121\u6CD5\u5E8F\u5217\u5316\u3002");
  }
  if (!s || Buffer.byteLength(s) > max) fail("\u8CC7\u6599\u904E\u5927\u3002");
  return s;
};
var strings = (v, max = 100) => Array.isArray(v) && v.length > 0 && v.length <= max && v.every((x) => text(x)) && new Set(v).size === v.length;
function passingCriteriaCovered(resultJson, criteria) {
  if (!resultJson || !strings(criteria)) return false;
  let result;
  try {
    result = JSON.parse(resultJson);
  } catch {
    return false;
  }
  if (!result || result.result !== "pass" || !strings(result.evidenceIds) || !Array.isArray(result.checks) || result.checks.length < 1 || result.checks.length > 100)
    return false;
  if (result.checks.some(
    (check) => !check || !text(check.name) || check.result !== "pass" || !strings(check.evidenceIds) || check.evidenceIds.some((id) => !result.evidenceIds.includes(id))
  ))
    return false;
  return criteria.every((criterion) => result.checks.some((check) => check.name === criterion));
}
var timestamp = (v) => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(v) || !Number.isFinite(Date.parse(v)))
    return fail("\u89C0\u5BDF\u6642\u9593\u9808\u70BA\u6709\u6548\u7684\u7D55\u5C0D UTC \u6642\u9593\u3002");
  const parsed = Date.parse(v);
  const canonical = v.replace(
    /(?:\.(\d{1,3}))?Z$/,
    (_, fraction) => `.${(fraction ?? "").padEnd(3, "0")}Z`
  );
  if (new Date(parsed).toISOString() !== canonical) return fail("\u89C0\u5BDF\u65E5\u671F\u4E0D\u5B58\u5728\u3002");
  return parsed;
};
var versions = (v) => Array.isArray(v) && v.length > 0 && v.every(
  (p) => p && typeof p.canonicalRepo === "string" && /^github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(p.canonicalRepo) && typeof p.commit === "string" && /^[a-f0-9]{40}$/.test(p.commit)
) && new Set(v.map((p) => p.canonicalRepo)).size === v.length;
var sameVersions = (a, b) => hash([...a].sort((x, y) => x.canonicalRepo.localeCompare(y.canonicalRepo))) === hash([...b].sort((x, y) => x.canonicalRepo.localeCompare(y.canonicalRepo)));
function validateObservationDecision(value) {
  bounded(value);
  const d = value;
  if (!d || typeof d !== "object" || typeof d.required !== "boolean" || !text(d.rationale) || !text(d.originalProblem) || !strings(d.criteria) || !Array.isArray(d.slots) || d.slots.length > 1e3 || d.required !== d.slots.length > 0)
    fail("\u89C0\u5BDF\u8A08\u756B\u7F3A\u5C11\u7406\u7531\u3001\u539F\u554F\u984C\u3001\u689D\u4EF6\u6216\u5FC5\u8981\u6642\u7A0B\u3002");
  const ids = /* @__PURE__ */ new Set();
  for (const s of d.slots) {
    if (!s || !key(s.slotId) || s.slotId === "initial" || ids.has(s.slotId) || !text(s.window) || !text(s.latePolicy) || !text(s.method) || !strings(s.passCriteria))
      fail("\u89C0\u5BDF\u6642\u6BB5\u7F3A\u6F0F\u3001\u91CD\u8907\u6216\u5167\u5BB9\u904E\u9577\u3002");
    timestamp(s.dueAt);
    ids.add(s.slotId);
  }
}
var ReleaseLifecycleStore = class {
  constructor(db, now = Date.now) {
    this.db = db;
    this.now = now;
  }
  control() {
    const r = this.db.prepare(
      "SELECT mode,generation,circuit_reason AS circuitReason,cooldown_until AS cooldownUntil,failures,recovery_required AS recoveryRequired,probe_scope AS probeScope,probe_until AS probeUntil FROM release_control WHERE id=1"
    ).get();
    if (!r || !["shadow", "active", "off"].includes(r.mode) || !Number.isSafeInteger(r.generation))
      return fail("\u767C\u5E03\u63A7\u5236\u8CC7\u6599\u7F3A\u5931\u6216\u640D\u6BC0\u3002");
    return r.circuitReason ? r : { ...r, circuitReason: pendingCircuit(this) };
  }
  /**
   * Whether a committed result stamped with `issuedModeGeneration` still carries authority. The current
   * mode generation does; an earlier one only once this lifecycle generation has been re-attested under
   * the current mode generation. Results, tokens and handoffs are never rewritten to renew authority.
   */
  authorityCurrent(lifecycleId, generation, issuedModeGeneration) {
    const current2 = this.control().generation;
    if (!Number.isSafeInteger(issuedModeGeneration)) return false;
    const issued = issuedModeGeneration;
    if (issued < 1 || issued > current2) return false;
    return issued === current2 || this.reattested(lifecycleId, generation);
  }
  reattested(lifecycleId, generation) {
    return !!this.db.prepare("SELECT 1 FROM release_reattestations WHERE lifecycle_id=? AND generation=? AND mode_generation=?").get(lifecycleId, generation, this.control().generation);
  }
  /**
   * Records that the host re-read this lifecycle under the current active mode generation. Callers do the
   * re-reading first; this only refuses a stale lifecycle or mode and keeps one row per mode generation.
   */
  recordReattestation(taskId, generation, modeGeneration, payload) {
    return this.db.transaction(() => {
      const l = this.scope(taskId, generation);
      if (this.control().generation !== modeGeneration) fail("\u63A7\u5236\u7248\u672C\u5DF2\u8B8A\u66F4\u3002");
      const inserted = this.db.prepare("INSERT OR IGNORE INTO release_reattestations VALUES(?,?,?,?,?,?)").run((0, import_node_crypto.randomUUID)(), l.id, generation, modeGeneration, bounded(payload, 16384), this.now()).changes;
      if (inserted) this.audit("release-reattested", l.id, { generation, modeGeneration, ...payload });
      return inserted === 1;
    }).immediate();
  }
  audit(kind, lifecycleId, payload) {
    this.db.prepare("INSERT INTO release_audit VALUES(?,?,?,?,?)").run((0, import_node_crypto.randomUUID)(), lifecycleId, kind, bounded(payload, 16384), this.now());
  }
  lifecycle(taskId) {
    if (!key(taskId)) fail("\u4EFB\u52D9\u8B58\u5225\u7121\u6548\u3002");
    return this.db.prepare("SELECT * FROM release_lifecycles WHERE task_id=? AND state='active'").get(taskId);
  }
  scope(taskId, generation, active = true) {
    const l = this.lifecycle(taskId);
    if (!l || l.generation !== generation) return fail("\u767C\u5E03\u7248\u672C\u5DF2\u5931\u6548\u6216\u4E0D\u5B58\u5728\u3002");
    const task = this.db.prepare("SELECT status,workflow_id FROM tasks WHERE id=?").get(taskId);
    if (!task || task.status !== "in_progress" || task.workflow_id !== l.workflow_id)
      return fail("\u4EFB\u52D9\u5DF2\u53D6\u6D88\u3001\u5B8C\u6210\u6216\u66F4\u63DB\u6D41\u7A0B\u3002");
    const c = this.control();
    if (active && (c.mode !== "active" || c.circuitReason || c.cooldownUntil > this.now()))
      throw new ReleaseWait("\u767C\u5E03\u9A57\u8B49\u5C1A\u672A\u555F\u7528\u6216\u5DF2\u66AB\u505C\u3002", Math.max(this.now() + 6e4, c.cooldownUntil));
    return l;
  }
  enroll(subject2) {
    bounded(subject2);
    if (!key(subject2.taskId) || !key(subject2.workflowId) || !key(subject2.reviewVisitId) || !key(subject2.humanVisitId) || !/^[a-f0-9]{64}$/.test(subject2.subjectDigest) || !versions(subject2.versionParts))
      fail("\u767C\u5E03\u5C0D\u8C61\u7121\u6548\u3002");
    const issue = subject2.sourceIssue;
    if (!issue || !("none" in issue ? text(issue.none) : key(issue.id) && key(issue.teamId) && key(issue.workspaceId) && (issue.provider === void 0 || isDeploymentProviderId(issue.provider))))
      fail("\u7F3A\u5C11\u539F\u59CB\u8B70\u984C\u6216\u4E0D\u9069\u7528\u539F\u56E0\u3002");
    return this.db.transaction(() => {
      const prior = this.lifecycle(subject2.taskId);
      if (prior) {
        if (prior.subject_digest !== subject2.subjectDigest || prior.subject !== bounded(subject2))
          fail("\u66F4\u63DB\u767C\u5E03\u5C0D\u8C61\u5FC5\u9808\u5148\u660E\u78BA\u64A4\u92B7\u820A\u7248\u672C\u3002");
        return prior;
      }
      const generation = (this.db.prepare("SELECT MAX(generation) AS n FROM release_lifecycles WHERE task_id=?").get(subject2.taskId).n ?? 0) + 1;
      const id = (0, import_node_crypto.randomUUID)();
      this.db.prepare(
        "INSERT INTO release_lifecycles(id,task_id,generation,workflow_id,subject_digest,subject,created_at) VALUES(?,?,?,?,?,?,?)"
      ).run(id, subject2.taskId, generation, subject2.workflowId, subject2.subjectDigest, bounded(subject2), this.now());
      this.db.prepare(
        "INSERT INTO release_rounds(lifecycle_id,plan_revision,slot_id,due_at,definition,created_at) VALUES(?,0,'initial',?,?,?)"
      ).run(id, this.now(), JSON.stringify({ slotId: "initial", window: "initial production check" }), this.now());
      this.audit("enrolled", id, { generation, subjectDigest: subject2.subjectDigest });
      return this.scope(subject2.taskId, generation, false);
    }).immediate();
  }
  setMode(expectedGeneration, mode, activationReceipt) {
    if (!["active", "shadow", "off"].includes(mode) || !text(activationReceipt, 160)) fail("\u7F3A\u5C11\u6A21\u5F0F\u8B8A\u66F4\u8B49\u64DA\u3002");
    return this.db.transaction(() => {
      const c = this.control();
      if (c.generation !== expectedGeneration) fail("\u63A7\u5236\u7248\u672C\u5DF2\u8B8A\u66F4\u3002");
      if (mode === "active" && c.circuitReason) fail("\u7194\u65B7\u4ECD\u5F85\u4FEE\u5FA9\u3002");
      this.db.prepare(
        "UPDATE release_control SET mode=?,generation=generation+1,activation_receipt=? WHERE id=1 AND generation=?"
      ).run(mode, activationReceipt, expectedGeneration);
      this.audit("mode", null, { mode, activationReceipt });
      return this.control();
    }).immediate();
  }
  /** Clears a latched circuit only outside active mode; writes still wait for a read-only recovery probe. */
  repairCircuit(expectedGeneration, repairReceipt) {
    if (!text(repairReceipt, 160)) fail("\u7F3A\u5C11\u7194\u65B7\u4FEE\u5FA9\u8B49\u64DA\u3002");
    return this.db.transaction(() => {
      const c = this.control();
      if (c.generation !== expectedGeneration) fail("\u63A7\u5236\u7248\u672C\u5DF2\u8B8A\u66F4\u3002");
      if (!c.circuitReason) fail("\u76EE\u524D\u6C92\u6709\u5F85\u4FEE\u5FA9\u7684\u7194\u65B7\u3002");
      if (pendingCircuit(this)) fail("\u7194\u65B7\u4ECD\u5728\u5BEB\u5165\uFF0C\u8ACB\u7A0D\u5F8C\u518D\u4FEE\u5FA9\u3002");
      if (c.mode === "active") fail("\u8ACB\u5148\u5207\u63DB\u70BA\u66AB\u505C\u6216\u50C5\u8A18\u9304\u6A21\u5F0F\u518D\u4FEE\u5FA9\u7194\u65B7\u3002");
      this.db.prepare(
        "UPDATE release_control SET circuit_reason=NULL,failures='[]',cooldown_until=0,recovery_required=1,probe_scope=NULL,probe_until=0,generation=generation+1 WHERE id=1 AND generation=?"
      ).run(expectedGeneration);
      this.resumeBlockedEffects(repairReceipt);
      this.audit("circuit-repaired", null, { previous: c.circuitReason, repairReceipt });
      return this.control();
    }).immediate();
  }
  /**
   * Operator-only, scoped to one operation: an effect a service error blocked (no global circuit, for
   * example an unusable issue read or a remote comment a person has since restored) resumes under its
   * original identity and payload once the operator records the repaired cause. A latched circuit is
   * repaired as a whole instead. Nothing is sent here.
   */
  repairBlockedEffect(effectId, repairReceipt) {
    if (!key(effectId) || !text(repairReceipt, 160)) fail("\u7F3A\u5C11\u64CD\u4F5C\u4FEE\u5FA9\u8B49\u64DA\u3002");
    return this.db.transaction(() => {
      if (this.control().circuitReason) fail("\u7194\u65B7\u4ECD\u5F85\u4FEE\u5FA9\uFF0C\u8ACB\u5148\u4FEE\u5FA9\u7194\u65B7\u3002");
      const row = this.db.prepare(
        "SELECT e.id,e.lifecycle_id,e.payload_hash,e.readback,l.subject_digest FROM release_effects e JOIN release_lifecycles l ON l.id=e.lifecycle_id WHERE e.id=? AND e.state='blocked' AND l.state='active'"
      ).get(effectId);
      if (!row) fail("\u627E\u4E0D\u5230\u5F85\u4FEE\u5FA9\u7684\u5916\u90E8\u56DE\u5831\u3002");
      return this.rearmBlockedEffect(row, repairReceipt, "effect");
    }).immediate();
  }
  /** A circuit repair re-arms every effect the circuit blocked; see rearmBlockedEffect. */
  resumeBlockedEffects(repairReceipt) {
    const rows = this.db.prepare(
      "SELECT e.id,e.lifecycle_id,e.payload_hash,e.readback,l.subject_digest FROM release_effects e JOIN release_lifecycles l ON l.id=e.lifecycle_id WHERE e.state='blocked' AND l.state='active'"
    ).all();
    for (const row of rows) this.rearmBlockedEffect(row, repairReceipt, "circuit");
  }
  /**
   * Keeps the effect's id, logical key and frozen payload. An intent that provably never left the process
   * gets a repair-bound safe retry; anything that might have reached Linear is only read back first.
   * Writes still pass the normal admission (active mode, no circuit, read-only probe after a circuit).
   */
  rearmBlockedEffect(row, repairReceipt, scope) {
    let readback = {};
    try {
      const parsed = row.readback ? JSON.parse(row.readback) : {};
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) readback = parsed;
      else throw new Error("not an object");
    } catch {
      readback = { unreadableCheckpoint: true };
    }
    const unsent = readback.blockedDispatch === "none" && !readback.unreadableCheckpoint;
    const { safeRetry: _old, ...rest } = readback;
    const next = unsent ? {
      ...rest,
      safeRetry: {
        kind: "no_mutation_dispatched",
        repairReceipt,
        payloadHash: row.payload_hash,
        subjectDigest: row.subject_digest
      }
    } : { ...rest, repairReceipt };
    const state = unsent ? "pending" : "uncertain";
    this.db.prepare("UPDATE release_effects SET state=?,next_at=0,readback=? WHERE id=? AND state='blocked'").run(state, bounded(next, 65536), row.id);
    const resume = unsent ? "safe_retry" : "readback_first";
    this.audit("effect-repair-resume", row.lifecycle_id, { effectId: row.id, resume, repairReceipt, scope });
    return { effectId: row.id, state, resume };
  }
  cancel(taskId, generation, superseded = false) {
    const l = this.scope(taskId, generation, false);
    this.db.transaction(() => {
      this.db.prepare("UPDATE release_lifecycles SET state=? WHERE id=?").run(superseded ? "superseded" : "canceled", l.id);
      this.db.prepare(
        "UPDATE release_rounds SET status='canceled',fence=fence+1 WHERE lifecycle_id=? AND status NOT IN ('pass','superseded')"
      ).run(l.id);
      this.audit("revoked", l.id, { superseded });
    }).immediate();
  }
  registerEvidence(receipt2) {
    bounded(receipt2);
    const l = this.scope(receipt2.taskId, receipt2.generation, false);
    if (!key(receipt2.id) || !key(receipt2.visitId) || receipt2.subjectDigest !== l.subject_digest || !text(receipt2.path, 8192) || !/^[a-f0-9]{64}$/.test(receipt2.sha256) || !["image/png", "image/jpeg", "image/webp"].includes(receipt2.mime) || !Number.isSafeInteger(receipt2.bytes) || receipt2.bytes < 1 || receipt2.bytes > 12 * 1024 * 1024 || ![receipt2.width, receipt2.height].every((x) => Number.isSafeInteger(x) && x > 0) || receipt2.width * receipt2.height > 4e7 || !text(receipt2.environment, 200) || !text(receipt2.scenario) || !text(receipt2.redaction) || !text(receipt2.relevance) || !versions(receipt2.versionParts))
      fail("\u622A\u5716\u8B49\u64DA\u7121\u6548\u6216\u8D85\u904E\u9650\u5236\u3002");
    timestamp(receipt2.capturedAt);
    const subject2 = JSON.parse(l.subject);
    if (receipt2.versionParts.some(
      (part) => !subject2.versionParts.some(
        (expected) => expected.canonicalRepo === part.canonicalRepo && expected.commit === part.commit
      )
    ))
      fail("\u622A\u5716\u8207\u767C\u5E03\u7248\u672C\u4E0D\u7B26\u3002");
    const old = this.db.prepare("SELECT payload FROM release_evidence WHERE id=?").get(receipt2.id);
    if (old && old.payload !== bounded(receipt2)) fail("\u622A\u5716\u8B58\u5225\u5DF2\u88AB\u4E0D\u540C\u5167\u5BB9\u4F7F\u7528\u3002");
    this.db.prepare("INSERT OR IGNORE INTO release_evidence VALUES(?,?,?,?)").run(receipt2.id, l.id, bounded(receipt2), this.now());
    return receipt2.id;
  }
  /** Provider adapters own these immutable receipts; never expose this method as an agent assertion. */
  setProof(taskId, generation, kind, payload) {
    const l = this.scope(taskId, generation);
    const id = (0, import_node_crypto.randomUUID)();
    if (payload.subjectDigest !== l.subject_digest) fail("\u8B49\u64DA\u5C0D\u8C61\u4E0D\u7B26\u3002");
    if (kind === "version" && !versions(payload.versionParts)) fail("\u7F3A\u5C11\u5BE6\u969B\u53D7\u9A57\u7248\u672C\u3002");
    const stored = kind === "independent_review" ? { ...payload, planRevision: l.plan_revision, roundDigest: this.roundDigest(l) } : payload;
    this.db.prepare("INSERT INTO release_proofs VALUES(?,?,?,?,?)").run(id, l.id, kind, bounded(stored), this.now());
    return id;
  }
  submitPlan(taskId, generation, expectedRevision, decision) {
    validateObservationDecision(decision);
    return this.db.transaction(() => {
      const l = this.scope(taskId, generation);
      this.assertPlanMutable(l);
      if (l.plan_revision !== expectedRevision) fail("\u89C0\u5BDF\u8A08\u756B\u5DF2\u66F4\u65B0\uFF0C\u8ACB\u91CD\u65B0\u8B80\u53D6\u3002");
      if (expectedRevision > 0) {
        if (!text(decision.supersessionReason)) fail("\u66FF\u63DB\u8A08\u756B\u9808\u8AAA\u660E\u539F\u56E0\u3002");
        const old = JSON.parse(
          this.db.prepare("SELECT decision FROM release_plans WHERE lifecycle_id=? AND revision=?").get(l.id, expectedRevision).decision
        );
        if (old.criteria.some((c) => !decision.criteria.includes(c)) || old.slots.some(
          (s) => !decision.slots.some(
            (n) => n.slotId === s.slotId && n.window === s.window && JSON.stringify(n.passCriteria) === JSON.stringify(s.passCriteria)
          )
        ))
          fail("\u65B0\u8A08\u756B\u4E0D\u53EF\u79FB\u9664\u539F\u6709\u5FC5\u8981\u67E5\u9A57\u689D\u4EF6\u6216\u6642\u6BB5\u3002");
      }
      const initial = this.db.prepare(
        "SELECT status,result FROM release_rounds WHERE lifecycle_id=? AND plan_revision=0 AND slot_id='initial'"
      ).get(l.id);
      if (initial?.status === "pass" && !passingCriteriaCovered(initial.result, decision.criteria))
        fail("\u5DF2\u901A\u904E\u7684\u9996\u8F2A\u672A\u6DB5\u84CB\u65B0\u589E\u689D\u4EF6\uFF1B\u8ACB\u5C07\u65B0\u67E5\u9A57\u5217\u70BA\u5FC5\u8981\u89C0\u5BDF\u6642\u6BB5\uFF0C\u4FDD\u7559\u65E2\u6709\u9A57\u8B49\u7D50\u679C\u3002");
      const revision = expectedRevision + 1;
      this.db.prepare("INSERT INTO release_plans VALUES(?,?,?,?)").run(l.id, revision, bounded(decision), this.now());
      for (const slot of decision.slots) {
        const prior = this.db.prepare("SELECT * FROM release_rounds WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?").get(l.id, expectedRevision, slot.slotId);
        const origin = prior?.status === "pass" && JSON.stringify(JSON.parse(prior.definition)) === JSON.stringify(slot) ? this.carryOrigin(l.id, prior) : null;
        this.db.prepare(
          "INSERT INTO release_rounds(lifecycle_id,plan_revision,slot_id,due_at,status,visit_id,result,definition,created_at) VALUES(?,?,?,?,?,?,?,?,?)"
        ).run(
          l.id,
          revision,
          slot.slotId,
          timestamp(slot.dueAt),
          origin ? "pass" : "pending",
          origin ? origin.visitId : null,
          origin ? prior.result : null,
          bounded(slot),
          this.now()
        );
        if (origin)
          this.db.prepare("INSERT INTO release_round_carries VALUES(?,?,?,?,?,?,?,?,?,?)").run(
            l.id,
            revision,
            slot.slotId,
            expectedRevision,
            origin.revision,
            origin.fence,
            origin.attemptId,
            origin.visitId,
            hash(prior.result),
            this.now()
          );
      }
      this.db.prepare(
        "UPDATE release_rounds SET status='superseded',fence=fence+1 WHERE lifecycle_id=? AND plan_revision=? AND slot_id<>'initial'"
      ).run(l.id, expectedRevision);
      this.db.prepare("UPDATE release_lifecycles SET plan_revision=? WHERE id=?").run(revision, l.id);
      this.audit("plan", l.id, { revision, required: decision.required, slots: decision.slots.length });
      return { revision };
    }).immediate();
  }
  /** Where an accepted PASS was actually checked: the original attempt, never the revision that carried it. */
  carryOrigin(lifecycleId, prior) {
    if (!prior.result || !prior.visit_id) return null;
    if (this.carryRecord(lifecycleId, prior.plan_revision, prior.slot_id)) {
      const carried = this.carriedRound(lifecycleId, prior.plan_revision, prior.slot_id);
      return carried ? {
        revision: carried.originRevision,
        fence: carried.originFence,
        attemptId: carried.originAttemptId,
        visitId: carried.visitId
      } : null;
    }
    const attempt = this.db.prepare(
      "SELECT id FROM release_attempts WHERE lifecycle_id=? AND plan_revision=? AND slot_id=? AND fence=? AND visit_id=?"
    ).get(lifecycleId, prior.plan_revision, prior.slot_id, prior.fence, prior.visit_id);
    return attempt ? { revision: prior.plan_revision, fence: prior.fence, attemptId: attempt.id, visitId: prior.visit_id } : null;
  }
  carryRecord(lifecycleId, planRevision, slotId) {
    return this.db.prepare("SELECT * FROM release_round_carries WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?").get(lifecycleId, planRevision, slotId);
  }
  /**
   * Verified provenance of a carried PASS, or null when the row was accepted in its own revision or its chain
   * no longer matches (changed result, visit or missing original attempt). Never a new check or count.
   */
  carriedRound(lifecycleId, planRevision, slotId) {
    const carry = this.carryRecord(lifecycleId, planRevision, slotId);
    if (!carry) return null;
    const row = (revision) => this.db.prepare("SELECT status,visit_id,result FROM release_rounds WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?").get(lifecycleId, revision, slotId);
    const current2 = row(planRevision), source = row(carry.source_revision), origin = row(carry.origin_revision);
    const attempt = this.db.prepare(
      "SELECT id FROM release_attempts WHERE id=? AND lifecycle_id=? AND plan_revision=? AND slot_id=? AND fence=? AND visit_id=?"
    ).get(carry.origin_attempt_id, lifecycleId, carry.origin_revision, slotId, carry.origin_fence, carry.visit_id);
    if (!attempt || carry.source_revision >= planRevision || current2?.status !== "pass" || current2.visit_id !== carry.visit_id || [current2, source, origin].some((r) => !r?.result || hash(r.result) !== carry.result_digest))
      return null;
    return {
      sourceRevision: carry.source_revision,
      originRevision: carry.origin_revision,
      originFence: carry.origin_fence,
      originAttemptId: carry.origin_attempt_id,
      visitId: carry.visit_id
    };
  }
  readyForRound(taskId, role) {
    const l = this.lifecycle(taskId);
    if (!l) return null;
    const round = this.db.prepare(
      `SELECT * FROM release_rounds WHERE lifecycle_id=? AND plan_revision=? AND ${role === "initial" ? "slot_id='initial'" : "slot_id<>'initial'"} AND status NOT IN ('pass','superseded','canceled') ORDER BY due_at,slot_id LIMIT 1`
    ).get(l.id, role === "initial" ? 0 : l.plan_revision);
    return round ? {
      slotId: round.slot_id,
      planRevision: round.plan_revision,
      dueAt: round.due_at,
      status: round.status,
      generation: l.generation,
      definition: JSON.parse(round.definition)
    } : null;
  }
  claimDue(taskId, generation, visitId, runnerAlive, role = "observation") {
    if (!key(visitId)) fail("\u67E5\u9A57\u57F7\u884C\u8B58\u5225\u7121\u6548\u3002");
    return this.db.transaction(() => {
      const l = this.scope(taskId, generation), c = this.control(), now = this.now(), next = this.readyForRound(taskId, role);
      if (!next || next.dueAt > now) return null;
      const r = this.db.prepare("SELECT * FROM release_rounds WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?").get(l.id, next.planRevision, next.slotId);
      if (["fail", "blocked"].includes(r.status)) return null;
      if (["claimed", "running"].includes(r.status)) {
        if (r.visit_id && runnerAlive(r.visit_id)) return null;
        if ((r.lease_until ?? Infinity) > now) return null;
      }
      const active = this.db.prepare(
        "SELECT task_id,visit_id,lease_until FROM release_rounds r JOIN release_lifecycles l ON l.id=r.lifecycle_id WHERE r.status IN ('claimed','running') AND l.state='active' AND NOT (r.lifecycle_id=? AND r.plan_revision=? AND r.slot_id=?)"
      ).all(l.id, r.plan_revision, r.slot_id);
      active.push(
        ...this.db.prepare("SELECT task_id,visit_id,lease_until FROM release_recovery_leases").all()
      );
      const occupied = active.filter((x) => x.visit_id && runnerAlive(x.visit_id) || x.lease_until > now);
      if (occupied.length >= 2 || occupied.some((x) => x.task_id === taskId))
        throw new ReleaseWait("\u7B49\u5F85\u67E5\u9A57\u57F7\u884C\u540D\u984D\u3002", now + 6e4);
      const attempts = this.db.prepare("SELECT COUNT(*) AS n FROM release_attempts WHERE lifecycle_id=? AND slot_id=? AND started_at>?").get(l.id, r.slot_id, now - 864e5);
      if (attempts.n >= 3) throw new ReleaseWait("\u6B64\u8F2A\u4ECA\u65E5\u81EA\u52D5\u91CD\u8A66\u984D\u5EA6\u5DF2\u7528\u5B8C\u3002", now + 36e5);
      this.reserve(l, "model", taskId);
      const fence = r.fence + 1;
      this.db.prepare(
        "UPDATE release_rounds SET status='claimed',fence=?,visit_id=?,lease_until=? WHERE lifecycle_id=? AND plan_revision=? AND slot_id=? AND fence=?"
      ).run(fence, visitId, now + 9e5, l.id, r.plan_revision, r.slot_id, r.fence);
      this.db.prepare(
        "INSERT INTO release_attempts(id,lifecycle_id,plan_revision,slot_id,fence,visit_id,started_at) VALUES(?,?,?,?,?,?,?)"
      ).run((0, import_node_crypto.randomUUID)(), l.id, r.plan_revision, r.slot_id, fence, visitId, now);
      return {
        lifecycleId: l.id,
        taskId,
        generation,
        modeGeneration: c.generation,
        planRevision: r.plan_revision,
        slotId: r.slot_id,
        visitId,
        fence
      };
    }).immediate();
  }
  reserveRecovery(taskId, generation, visitId, runnerAlive) {
    if (!key(visitId)) fail("\u57F7\u884C\u8B58\u5225\u7121\u6548\u3002");
    this.db.transaction(() => {
      const l = this.scope(taskId, generation), now = this.now();
      const recovery = this.db.prepare("SELECT visit_id,task_id,lease_until FROM release_recovery_leases").all();
      const rounds = this.db.prepare(
        "SELECT r.visit_id,l.task_id,r.lease_until FROM release_rounds r JOIN release_lifecycles l ON l.id=r.lifecycle_id WHERE r.status IN ('claimed','running') AND l.state='active'"
      ).all();
      const active = [...recovery, ...rounds].filter((row) => runnerAlive(row.visit_id) || row.lease_until > now);
      if (active.length >= 2 || active.some((row) => row.task_id === taskId))
        throw new ReleaseWait("\u7B49\u5F85\u67E5\u9A57\u56DE\u5831\u57F7\u884C\u540D\u984D\u3002", now + 6e4);
      const attempts = this.db.prepare(
        "SELECT COUNT(*) AS n FROM release_recovery_attempts WHERE lifecycle_id=? AND visit_id=? AND created_at>?"
      ).get(l.id, visitId, now - 864e5);
      if (attempts.n >= 3) throw new ReleaseWait("\u6B64\u968E\u6BB5\u4ECA\u65E5\u81EA\u52D5\u56DE\u5FA9\u984D\u5EA6\u5DF2\u7528\u5B8C\u3002", now + 36e5);
      this.reserve(l, "model", taskId);
      this.db.prepare("INSERT OR REPLACE INTO release_recovery_leases VALUES(?,?,?,?)").run(visitId, taskId, l.id, now + 9e5);
      this.db.prepare("INSERT INTO release_recovery_attempts VALUES(?,?,?,?)").run((0, import_node_crypto.randomUUID)(), l.id, visitId, now);
    }).immediate();
  }
  releaseRecovery(taskId, visitId) {
    this.db.prepare("DELETE FROM release_recovery_leases WHERE task_id=? AND visit_id=?").run(taskId, visitId);
  }
  claimed(claim) {
    const l = this.scope(claim.taskId, claim.generation);
    if (l.id !== claim.lifecycleId || this.control().generation !== claim.modeGeneration || claim.slotId !== "initial" && l.plan_revision !== claim.planRevision)
      fail("\u67E5\u9A57\u57F7\u884C\u6388\u6B0A\u5DF2\u5931\u6548\u3002");
    const r = this.db.prepare("SELECT * FROM release_rounds WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?").get(l.id, claim.planRevision, claim.slotId);
    if (!r || r.fence !== claim.fence || r.visit_id !== claim.visitId || !["claimed", "running"].includes(r.status))
      return fail("\u67E5\u9A57\u8F2A\u6B21\u5DF2\u63D0\u4EA4\u6216\u5DF2\u7531\u5176\u4ED6\u57F7\u884C\u63A5\u624B\u3002");
    return { l, r };
  }
  deferRound(claim, dueAt, reason) {
    const due = timestamp(dueAt);
    if (due <= this.now() || !text(reason)) fail("\u7B49\u5F85\u9808\u6709\u672A\u4F86\u6642\u9593\u53CA\u539F\u56E0\u3002");
    this.db.transaction(() => {
      const { l } = this.claimed(claim);
      this.db.prepare(
        "UPDATE release_rounds SET status='pending',due_at=?,lease_until=NULL,visit_id=NULL,fence=fence+1 WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?"
      ).run(due, l.id, claim.planRevision, claim.slotId);
      this.endAttempt(claim, { result: "blocked", reason, dueAt });
      this.audit("deferred", l.id, { slotId: claim.slotId, dueAt, reason });
    }).immediate();
  }
  endAttempt(claim, result) {
    this.db.prepare(
      "UPDATE release_attempts SET ended_at=?,outcome=? WHERE lifecycle_id=? AND plan_revision=? AND slot_id=? AND fence=?"
    ).run(this.now(), bounded(result), claim.lifecycleId, claim.planRevision, claim.slotId, claim.fence);
  }
  completeRound(claim, result) {
    bounded(result);
    return this.db.transaction(() => {
      const { l, r } = this.claimed(claim);
      if (!["pass", "fail", "blocked"].includes(result.result) || !Array.isArray(result.checks) || result.checks.length < 1 || result.checks.length > 100 || !strings(result.evidenceIds) || !versions(result.actualVersionParts) || !key(result.versionReceiptId) || !text(result.windowEvidence))
        fail("\u67E5\u9A57\u7D50\u679C\u7F3A\u5C11\u6AA2\u67E5\u3001\u7248\u672C\u6216\u8B49\u64DA\u3002");
      for (const check of result.checks)
        if (!text(check.name) || !["pass", "fail", "blocked"].includes(check.result) || !strings(check.evidenceIds) || check.evidenceIds.some((id) => !result.evidenceIds.includes(id)))
          fail("\u67E5\u9A57\u9805\u76EE\u8B49\u64DA\u4E0D\u5B8C\u6574\u3002");
      if (result.result === "pass" && result.checks.some((c) => c.result !== "pass"))
        fail("\u672A\u901A\u904E\u7684\u9805\u76EE\u4E0D\u5F97\u8A08\u70BA\u901A\u904E\u3002");
      if (result.result === "pass") {
        const accepted = this.db.prepare(
          "SELECT result FROM release_rounds WHERE lifecycle_id=? AND slot_id<>? AND status='pass' AND (slot_id='initial' OR plan_revision=?)"
        ).all(l.id, r.slot_id, l.plan_revision);
        const sampleKey = (sample) => hash({
          evidenceIds: [...sample.evidenceIds].sort(),
          windowEvidence: sample.windowEvidence.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase()
        });
        if (accepted.some((row) => sampleKey(JSON.parse(row.result)) === sampleKey(result)))
          fail("\u76F8\u540C\u6A23\u672C\u4E0D\u80FD\u91CD\u8907\u8A08\u70BA\u4E0D\u540C\u89C0\u5BDF\u6642\u6BB5\uFF1B\u8ACB\u63D0\u4F9B\u5404\u6642\u6BB5\u7684\u7368\u7ACB\u67E5\u9A57\u8B49\u64DA\u3002");
      }
      const proof = this.db.prepare("SELECT payload FROM release_proofs WHERE id=? AND lifecycle_id=? AND kind='version'").get(result.versionReceiptId, l.id);
      if (!proof || !sameVersions(JSON.parse(proof.payload).versionParts, result.actualVersionParts))
        fail("\u53D7\u9A57\u7248\u672C\u5C1A\u672A\u7531\u4E3B\u6A5F\u78BA\u8A8D\u3002");
      for (const id of result.evidenceIds)
        if (!this.db.prepare("SELECT id FROM release_evidence WHERE id=? AND lifecycle_id=?").get(id, l.id))
          fail("\u67E5\u9A57\u4F7F\u7528\u4E86\u7F3A\u5931\u6216\u5176\u4ED6\u4EFB\u52D9\u7684\u8B49\u64DA\u3002");
      if (r.slot_id === "initial") {
        const plan = this.db.prepare("SELECT decision FROM release_plans WHERE lifecycle_id=? AND revision=?").get(l.id, l.plan_revision);
        if (!plan || JSON.parse(plan.decision).criteria.some(
          (criterion) => !result.checks.some((check) => check.name === criterion)
        ))
          fail("\u9996\u8F2A\u67E5\u9A57\u672A\u6DB5\u84CB\u8A08\u756B\u7684\u6240\u6709\u901A\u904E\u689D\u4EF6\u3002");
      }
      if (r.slot_id !== "initial") {
        const definition = JSON.parse(r.definition);
        if (definition.passCriteria.some((c) => !result.checks.some((x) => x.name === c)))
          fail("\u67E5\u9A57\u672A\u6DB5\u84CB\u672C\u8F2A\u6240\u6709\u901A\u904E\u689D\u4EF6\u3002");
      }
      this.db.prepare(
        "UPDATE release_rounds SET status=?,result=?,lease_until=NULL WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?"
      ).run(result.result, bounded({ ...result, completedAt: this.now() }), l.id, claim.planRevision, claim.slotId);
      this.endAttempt(claim, result);
      this.audit("round", l.id, { slotId: claim.slotId, result: result.result });
      return { slotId: claim.slotId, result: result.result };
    }).immediate();
  }
  reserve(l, kind, scope) {
    const control = this.control();
    if (kind !== "model" && control.recoveryRequired) {
      if (kind === "write" || control.probeUntil > this.now())
        throw new ReleaseWait("\u7B49\u5F85\u552F\u8B80\u670D\u52D9\u6062\u5FA9\u67E5\u8B49\u3002", Math.max(this.now() + 6e4, control.probeUntil));
      this.db.prepare("UPDATE release_control SET probe_scope=?,probe_until=? WHERE id=1").run(scope, this.now() + 6e4);
    }
    const now = this.now(), rows = this.db.prepare("SELECT kind,scope,created_at FROM release_reservations WHERE created_at>?").all(now - 36e5);
    const remote = rows.filter((x) => x.kind !== "model");
    if (kind === "model" ? rows.filter((x) => x.kind === "model").length >= 6 : remote.length >= 300 || remote.filter((x) => x.created_at > now - 6e4).length >= 60 || remote.filter((x) => x.scope === scope).length >= 120 || kind === "write" && rows.filter((x) => x.kind === "write").length >= 30)
      throw new ReleaseWait("\u767C\u5E03\u9A57\u8B49\u5DF2\u9054\u8ACB\u6C42\u984D\u5EA6\uFF0C\u7A0D\u5F8C\u7E8C\u67E5\u3002", now + 6e4);
    this.db.prepare("INSERT INTO release_reservations VALUES(?,?,?,?,?)").run((0, import_node_crypto.randomUUID)(), l.id, scope, kind, now);
  }
  recordRequestFailure(reason, options = {}) {
    const { category = "service", retryAfterMs, failureId } = options;
    if (!/^[a-z0-9_]{1,80}$/.test(reason) || !FAILURE_CATEGORIES.includes(category) || retryAfterMs !== void 0 && (!Number.isFinite(retryAfterMs) || retryAfterMs < 0 || retryAfterMs > 864e5))
      fail("\u8ACB\u6C42\u5931\u6557\u8CC7\u6599\u7121\u6548\u3002");
    this.db.transaction(() => {
      const c = this.control(), now = this.now();
      let failures;
      try {
        failures = JSON.parse(c.failures);
      } catch {
        return fail("\u8ACB\u6C42\u5931\u6557\u7D00\u9304\u640D\u6BC0\u3002");
      }
      if (!Array.isArray(failures) || !failures.every(Number.isFinite)) fail("\u8ACB\u6C42\u5931\u6557\u7D00\u9304\u640D\u6BC0\u3002");
      failures = [...failures.filter((at) => at > now - 9e5), now];
      const circuit = category === "service" ? c.circuitReason : c.circuitReason ?? `${category}:${reason}`;
      const cooldown = Math.max(
        c.cooldownUntil,
        retryAfterMs === void 0 ? failures.length >= 5 ? now + 9e5 : 0 : now + retryAfterMs
      );
      this.db.prepare(
        "UPDATE release_control SET circuit_reason=?,cooldown_until=?,failures=?,recovery_required=?,probe_scope=NULL,probe_until=0 WHERE id=1"
      ).run(
        circuit,
        cooldown,
        JSON.stringify(failures.slice(-100)),
        c.recoveryRequired || failures.length >= 5 ? 1 : 0
      );
      this.audit("request-failure", null, { reason, category, latched: category !== "service", cooldown, failureId });
    }).immediate();
  }
  /** Shared by every remote caller: a classified transport or invariant error, never provider text. */
  recordClassifiedFailure(failure) {
    const wait = failure.retryAt ? Math.min(864e5, Math.max(0, failure.retryAt - this.now())) : void 0;
    this.recordRequestFailure(failure.reason, { category: failure.category, retryAfterMs: wait, failureId: failure.failureId });
  }
  recordRequestSuccess(scope) {
    const control = this.control();
    if (control.recoveryRequired && control.probeScope === scope && control.probeUntil > this.now()) {
      this.db.prepare(
        "UPDATE release_control SET recovery_required=0,probe_scope=NULL,probe_until=0,failures='[]' WHERE id=1"
      ).run();
      this.audit("service-recovered", null, { scope });
    }
  }
  reserveRequest(taskId, generation, scope, mutation = false) {
    this.db.transaction(() => {
      const l = this.scope(taskId, generation);
      this.reserve(l, mutation ? "write" : "read", scope);
    }).immediate();
  }
  reserveRemote(taskId, generation, scope, mutation = false) {
    this.reserveRequest(taskId, generation, scope, mutation);
  }
  reserveBootstrap(taskId, scope) {
    if (!key(taskId) || !text(scope, 160)) fail("\u8ACB\u6C42\u7BC4\u570D\u7121\u6548\u3002");
    this.db.transaction(() => {
      const c = this.control();
      if (c.mode !== "active" || c.circuitReason || c.cooldownUntil > this.now())
        throw new ReleaseWait("\u767C\u5E03\u9A57\u8B49\u5C1A\u672A\u555F\u7528\u6216\u5DF2\u66AB\u505C\u3002", Math.max(this.now() + 6e4, c.cooldownUntil));
      this.reserve({ id: `bootstrap:${taskId}` }, "read", scope);
    }).immediate();
  }
  effect(taskId, generation, effectId) {
    const l = this.scope(taskId, generation, false);
    const e = this.db.prepare("SELECT * FROM release_effects WHERE id=? AND lifecycle_id=?").get(effectId, l.id);
    if (!e) return fail("\u64CD\u4F5C\u4E0D\u5C6C\u65BC\u6B64\u4EFB\u52D9\u3002");
    return e;
  }
  checkpointEffect(taskId, generation, effectId, fence, modeGeneration, checkpoint2) {
    this.db.transaction(() => {
      const e = this.effect(taskId, generation, effectId);
      if (e.fence !== fence || e.mode_generation !== modeGeneration || !["sending", "uncertain"].includes(e.state))
        fail("\u5916\u90E8\u64CD\u4F5C\u57F7\u884C\u5DF2\u5931\u6548\u3002");
      this.db.prepare("UPDATE release_effects SET readback=? WHERE id=?").run(bounded(checkpoint2, 65536), e.id);
    }).immediate();
  }
  reserveRead(taskId, generation, scope) {
    this.db.transaction(() => {
      const l = this.scope(taskId, generation);
      this.reserve(l, "read", scope);
    }).immediate();
  }
  verificationBlocker(taskId) {
    const l = this.lifecycle(taskId);
    if (!l) return "\u767C\u5E03\u7D00\u9304\u4E0D\u5B58\u5728\u3002";
    try {
      this.scope(taskId, l.generation);
    } catch (e) {
      return e instanceof Error ? e.message : "\u767C\u5E03\u63A7\u5236\u7121\u6548\u3002";
    }
    if (!l.plan_revision) return "\u5C1A\u672A\u6C7A\u5B9A\u662F\u5426\u9700\u8981\u89C0\u5BDF\u3002";
    for (const kind of ["merge", "deployment"])
      if (!this.db.prepare("SELECT id FROM release_proofs WHERE lifecycle_id=? AND kind=?").get(l.id, kind))
        return "\u5C1A\u672A\u78BA\u8A8D\u5BE6\u969B\u5408\u4F75\u8207\u90E8\u7F72\u3002";
    if (!this.db.prepare("SELECT id FROM release_evidence WHERE lifecycle_id=?").get(l.id)) return "\u7F3A\u5C11\u6709\u6548\u622A\u5716\u3002";
    if (!this.confirmed(l.id, "merged_notice")) return "\u4FEE\u6B63\u901A\u77E5\u5C1A\u672A\u56DE\u8B80\u78BA\u8A8D\u3002";
    const rounds = this.db.prepare(
      "SELECT * FROM release_rounds WHERE lifecycle_id=? AND (slot_id='initial' OR plan_revision=?) AND status<>'superseded'"
    ).all(l.id, l.plan_revision);
    const decision = JSON.parse(
      this.db.prepare("SELECT decision FROM release_plans WHERE lifecycle_id=? AND revision=?").get(l.id, l.plan_revision).decision
    );
    if (rounds.length !== decision.slots.length + 1 || rounds.some((r) => r.status !== "pass" || !r.result))
      return "\u5FC5\u8981\u67E5\u9A57\u5C1A\u672A\u5168\u90E8\u901A\u904E\u3002";
    for (const round of rounds) {
      const criteria = round.slot_id === "initial" ? decision.criteria : decision.slots.find((slot) => slot.slotId === round.slot_id)?.passCriteria;
      if (!passingCriteriaCovered(round.result, criteria))
        return "\u5DF2\u4FDD\u5B58\u7684\u67E5\u9A57\u7D50\u679C\u672A\u6DB5\u84CB\u76EE\u524D\u8A08\u756B\u7684\u5FC5\u8981\u689D\u4EF6\uFF0C\u9700\u91CD\u65B0\u78BA\u8A8D\u3002";
    }
    if (this.db.prepare(
      "SELECT id FROM release_effects WHERE lifecycle_id=? AND state<>'confirmed' AND kind NOT IN ('final_report','complete_issue')"
    ).get(l.id))
      return "\u4ECD\u6709\u5916\u90E8\u64CD\u4F5C\u672A\u78BA\u8A8D\u3002";
    for (const r of rounds)
      if (!this.confirmed(l.id, "round_report", this.roundReportKey(taskId, r.slot_id))) return "\u67E5\u9A57\u56DE\u5831\u5C1A\u672A\u78BA\u8A8D\u3002";
    return null;
  }
  completionBlocker(taskId) {
    const blocker = this.verificationBlocker(taskId);
    if (blocker) return blocker;
    const l = this.lifecycle(taskId);
    if (!this.confirmed(l.id, "final_report") || !this.confirmed(l.id, "complete_issue"))
      return "\u6700\u7D42\u56DE\u5831\u8207\u5B8C\u6210\u72C0\u614B\u5C1A\u672A\u56DE\u8B80\u78BA\u8A8D\u3002";
    const final = this.db.prepare(
      "SELECT readback FROM release_effects WHERE lifecycle_id=? AND kind='complete_issue' AND state='confirmed'"
    ).get(l.id);
    if (!this.completionReadbackFresh(final?.readback ?? null)) return "Linear \u5B8C\u6210\u72C0\u614B\u7684\u56DE\u8B80\u5DF2\u904E\u671F\uFF0C\u9700\u91CD\u65B0\u78BA\u8A8D\u3002";
    if (this.db.prepare("SELECT id FROM release_effects WHERE lifecycle_id=? AND state<>'confirmed'").get(l.id))
      return "\u4ECD\u6709\u5916\u90E8\u64CD\u4F5C\u672A\u78BA\u8A8D\u3002";
    return null;
  }
  completionReadbackFresh(readback) {
    let confirmedAt = null;
    try {
      confirmedAt = readback ? JSON.parse(readback).confirmedAt : null;
    } catch {
      return false;
    }
    return Number.isSafeInteger(confirmedAt) && confirmedAt <= this.now() && confirmedAt >= this.now() - 3e5;
  }
  /**
   * The completed-issue effect whose readback alone keeps an otherwise verified, reported release from
   * completing: confirmed but aged out, or an earlier refresh left it unconfirmed and its retry is due.
   * Host recovery may only re-read it; the report and completion writes are never repeated.
   */
  completionReadbackDue(taskId) {
    if (this.verificationBlocker(taskId)) return null;
    const l = this.lifecycle(taskId);
    if (!this.confirmed(l.id, "final_report")) return null;
    const completion = this.db.prepare(
      "SELECT id,logical_key,state,readback,next_at FROM release_effects WHERE lifecycle_id=? AND kind='complete_issue'"
    ).all(l.id);
    if (completion.length !== 1) return null;
    const [effect2] = completion;
    if (this.db.prepare("SELECT id FROM release_effects WHERE lifecycle_id=? AND state<>'confirmed' AND id<>?").get(l.id, effect2.id))
      return null;
    const due = effect2.state === "confirmed" ? !this.completionReadbackFresh(effect2.readback) : effect2.state === "uncertain" && effect2.next_at <= this.now();
    return due ? { effectId: effect2.id, logicalKey: effect2.logical_key } : null;
  }
  roundReportKey(taskId, slotId) {
    const l = this.lifecycle(taskId);
    if (!l) return fail("\u767C\u5E03\u7D00\u9304\u4E0D\u5B58\u5728\u3002");
    const round = this.db.prepare("SELECT result FROM release_rounds WHERE lifecycle_id=? AND slot_id=? AND plan_revision=?").get(l.id, slotId, slotId === "initial" ? 0 : l.plan_revision);
    if (!round?.result) return fail("\u6B64\u8F2A\u5C1A\u7121\u5DF2\u63D0\u4EA4\u67E5\u9A57\u7D50\u679C\u3002");
    return `round:${hash({ slotId, result: JSON.parse(round.result) })}`;
  }
  resumeRound(taskId, generation, slotId, revision, dueAt, reason) {
    const due = timestamp(dueAt);
    if (!key(slotId) || due <= this.now() || !text(reason)) return fail("\u7E8C\u67E5\u9808\u6709\u672A\u4F86\u6642\u9593\u53CA\u4FEE\u6B63\u7406\u7531\u3002");
    this.db.transaction(() => {
      const l = this.scope(taskId, generation);
      this.assertPlanMutable(l);
      if (revision !== (slotId === "initial" ? 0 : l.plan_revision)) return fail("\u89C0\u5BDF\u8A08\u756B\u5DF2\u8B8A\u66F4\u3002");
      const row = this.db.prepare("SELECT status FROM release_rounds WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?").get(l.id, revision, slotId);
      if (!row || !["fail", "blocked"].includes(row.status)) return fail("\u53EA\u6709\u5DF2\u5931\u6557\u6216\u53D7\u963B\u7684\u8F2A\u6B21\u53EF\u660E\u78BA\u5B89\u6392\u7E8C\u67E5\u3002");
      this.db.prepare(
        "UPDATE release_rounds SET status='pending',due_at=?,result=NULL,lease_until=NULL,visit_id=NULL,fence=fence+1 WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?"
      ).run(due, l.id, revision, slotId);
      this.audit("resume-round", l.id, { slotId, revision, dueAt, reason });
    }).immediate();
  }
  passedCount(taskId) {
    const l = this.lifecycle(taskId);
    if (!l) return 0;
    return this.db.prepare(
      "SELECT COUNT(DISTINCT slot_id) AS n FROM release_rounds WHERE lifecycle_id=? AND status='pass' AND (slot_id='initial' OR plan_revision=?)"
    ).get(l.id, l.plan_revision).n;
  }
  confirmed(lifecycleId, kind, logicalKey) {
    return !!this.db.prepare(
      `SELECT id FROM release_effects WHERE lifecycle_id=? AND kind=? AND state='confirmed'${logicalKey ? " AND logical_key=?" : ""}`
    ).get(...logicalKey ? [lifecycleId, kind, logicalKey] : [lifecycleId, kind]);
  }
  ensureEffect(taskId, generation, kind, logicalKey, payload) {
    if (!["image_upload", "merged_notice", "round_report", "final_report", "complete_issue"].includes(kind) || !key(logicalKey))
      fail("\u5916\u90E8\u64CD\u4F5C\u985E\u5225\u7121\u6548\u3002");
    bounded(payload, 65536);
    return this.db.transaction(() => {
      const l = this.scope(taskId, generation);
      const prior = this.db.prepare("SELECT * FROM release_effects WHERE lifecycle_id=? AND kind=? AND logical_key=?").get(l.id, kind, logicalKey);
      if (prior) {
        if (prior.payload_hash !== hash(payload)) fail("\u5DF2\u9001\u51FA\u7684\u64CD\u4F5C\u5167\u5BB9\u4E0D\u53EF\u76F4\u63A5\u66FF\u63DB\u3002");
        return prior;
      }
      const id = (0, import_node_crypto.randomUUID)();
      this.db.prepare(
        "INSERT INTO release_effects(id,lifecycle_id,kind,logical_key,payload,payload_hash,created_at) VALUES(?,?,?,?,?,?,?)"
      ).run(id, l.id, kind, logicalKey, bounded(payload), hash(payload), this.now());
      return this.db.prepare("SELECT * FROM release_effects WHERE id=?").get(id);
    }).immediate();
  }
  roundDigest(l) {
    const rows = this.db.prepare(
      "SELECT slot_id,result,status FROM release_rounds WHERE lifecycle_id=? AND (slot_id='initial' OR plan_revision=?) ORDER BY slot_id"
    ).all(l.id, l.plan_revision);
    return hash(rows);
  }
  assertPlanMutable(l) {
    if (this.db.prepare("SELECT id FROM release_effects WHERE lifecycle_id=? AND state<>'confirmed'").get(l.id))
      fail("\u4ECD\u6709\u5C0D\u5916\u64CD\u4F5C\u5C1A\u672A\u78BA\u8A8D\uFF0C\u5148\u67E5\u8B49\u518D\u4FEE\u8A02\u67E5\u9A57\u8A08\u756B\u3002");
    if (this.db.prepare("SELECT id FROM release_effects WHERE lifecycle_id=? AND kind IN ('final_report','complete_issue')").get(l.id))
      fail("\u5DF2\u9032\u5165\u5C0D\u5916\u7D50\u6848\uFF0C\u9808\u5148\u67E5\u8B49\u65E2\u6709\u64CD\u4F5C\uFF1B\u4E0D\u80FD\u4FEE\u6539\u540C\u4E00\u767C\u5E03\u7684\u67E5\u9A57\u8A08\u756B\u3002");
  }
  effectPrerequisite(l, e) {
    if (e.kind === "final_report") {
      const proofs = this.db.prepare("SELECT payload FROM release_proofs WHERE lifecycle_id=? AND kind='independent_review'").all(l.id);
      if (!proofs.some((row) => {
        const proof = JSON.parse(row.payload);
        return proof.planRevision === l.plan_revision && proof.roundDigest === this.roundDigest(l);
      }))
        return "\u5C1A\u672A\u5B8C\u6210\u672C\u6B21\u8A08\u756B\u8207\u7D50\u679C\u7684\u7368\u7ACB\u6536\u5C3E\u9A57\u8B49\u3002";
    }
    if (e.kind === "final_report" || e.kind === "complete_issue") {
      const blocker = this.verificationBlocker(l.task_id);
      if (blocker) return blocker;
      if (e.kind === "complete_issue" && !this.confirmed(l.id, "final_report")) return "\u6700\u7D42\u56DE\u5831\u5C1A\u672A\u78BA\u8A8D\u3002";
    }
    if (e.kind === "merged_notice" || e.kind === "image_upload") {
      if (!this.db.prepare("SELECT id FROM release_proofs WHERE lifecycle_id=? AND kind='merge'").get(l.id))
        return "\u5C1A\u672A\u78BA\u8A8D\u5BE6\u969B\u5408\u4F75\u3002";
      if (!this.db.prepare("SELECT id FROM release_evidence WHERE lifecycle_id=?").get(l.id)) return "\u7F3A\u5C11\u622A\u5716\u3002";
    }
    if (e.kind === "merged_notice" && !("none" in JSON.parse(l.subject).sourceIssue) && !this.confirmed(l.id, "image_upload"))
      return "\u622A\u5716\u4E0A\u50B3\u5C1A\u672A\u56DE\u8B80\u78BA\u8A8D\u3002";
    if (e.kind === "round_report" && !this.db.prepare("SELECT id FROM release_proofs WHERE lifecycle_id=? AND kind='deployment'").get(l.id))
      return "\u90E8\u7F72\u5C1A\u672A\u78BA\u8A8D\u3002";
    if (e.kind === "round_report") {
      const rounds = this.db.prepare(
        "SELECT slot_id,status,result FROM release_rounds WHERE lifecycle_id=? AND (slot_id='initial' OR plan_revision=?)"
      ).all(l.id, l.plan_revision);
      const r = rounds.find((round) => round.result && this.roundReportKey(l.task_id, round.slot_id) === e.logical_key);
      if (!r || !["pass", "fail", "blocked"].includes(r.status) || !this.confirmed(l.id, "merged_notice"))
        return "\u67E5\u9A57\u7D50\u679C\u6216\u4FEE\u6B63\u901A\u77E5\u5C1A\u672A\u78BA\u8A8D\u3002";
    }
    return null;
  }
  claimEffect(taskId, generation, effectId) {
    return this.db.transaction(() => {
      const l = this.scope(taskId, generation), e = this.db.prepare("SELECT * FROM release_effects WHERE id=? AND lifecycle_id=?").get(effectId, l.id);
      if (!e) return fail("\u64CD\u4F5C\u4E0D\u5C6C\u65BC\u6B64\u4EFB\u52D9\u3002");
      if (e.state === "confirmed") return null;
      if (e.state !== "pending" || e.next_at > this.now())
        throw new ReleaseWait("\u64CD\u4F5C\u7D50\u679C\u5F85\u67E5\u8B49\uFF0C\u4E0D\u80FD\u91CD\u8907\u9001\u51FA\u3002", Math.max(this.now() + 6e4, e.next_at));
      const blocker = this.effectPrerequisite(l, e);
      if (blocker) fail(blocker);
      const issue = JSON.parse(l.subject).sourceIssue;
      if (!("none" in issue)) {
        const busy = this.db.prepare(
          "SELECT e.id FROM release_effects e JOIN release_lifecycles l ON l.id=e.lifecycle_id WHERE e.state='sending' AND json_extract(l.subject,'$.sourceIssue.id')=?"
        ).get(issue.id);
        const global = this.db.prepare("SELECT COUNT(*) AS n FROM release_effects WHERE state='sending'").get().n;
        if (busy || global >= 2) throw new ReleaseWait("\u7B49\u5F85\u5916\u90E8\u64CD\u4F5C\u540D\u984D\u3002", this.now() + 6e4);
      }
      const c = this.control();
      this.db.prepare("UPDATE release_effects SET state='sending',fence=fence+1,mode_generation=? WHERE id=?").run(c.generation, e.id);
      return {
        effect: { ...e, state: "sending", fence: e.fence + 1, mode_generation: c.generation },
        modeGeneration: c.generation
      };
    }).immediate();
  }
  deferUnsentEffect(taskId, generation, effectId, fence, modeGeneration, nextAt, checkpoint2) {
    if (!Number.isSafeInteger(nextAt) || nextAt <= this.now() || nextAt > this.now() + 864e5)
      fail("\u5B89\u5168\u91CD\u8A66\u6642\u9593\u7121\u6548\u3002");
    this.db.transaction(() => {
      const l = this.db.prepare("SELECT id,subject_digest FROM release_lifecycles WHERE task_id=? AND generation=?").get(taskId, generation);
      if (!l) fail("\u767C\u5E03\u7248\u672C\u4E0D\u5B58\u5728\u3002");
      const e = this.db.prepare(
        "SELECT payload_hash FROM release_effects WHERE id=? AND lifecycle_id=? AND fence=? AND mode_generation=? AND state='sending'"
      ).get(effectId, l.id, fence, modeGeneration);
      if (!e) fail("\u5916\u90E8\u64CD\u4F5C\u57F7\u884C\u5DF2\u5931\u6548\u3002");
      const readback = {
        ...checkpoint2,
        safeRetry: {
          kind: "no_mutation_dispatched",
          modeGeneration,
          payloadHash: e.payload_hash,
          subjectDigest: l.subject_digest
        }
      };
      this.db.prepare("UPDATE release_effects SET state='pending',next_at=?,readback=? WHERE id=? AND fence=?").run(nextAt, bounded(readback, 65536), effectId, fence);
      this.audit("effect-unsent-retry", l.id, { effectId, nextAt, modeGeneration });
    }).immediate();
  }
  reopenConfirmation(taskId, generation, effectId) {
    this.db.transaction(() => {
      const l = this.scope(taskId, generation), effect2 = this.effect(taskId, generation, effectId);
      if (effect2.state !== "confirmed") return fail("\u64CD\u4F5C\u5C1A\u672A\u78BA\u8A8D\u3002");
      this.db.prepare(
        "UPDATE release_effects SET state='uncertain',next_at=0 WHERE id=? AND lifecycle_id=? AND state='confirmed'"
      ).run(effectId, l.id);
      this.audit("effect-recheck", l.id, { effectId });
    }).immediate();
  }
  claimReconciliation(taskId, generation, effectId) {
    return this.db.transaction(() => {
      const l = this.scope(taskId, generation), e = this.effect(taskId, generation, effectId);
      if (e.next_at > this.now()) throw new ReleaseWait("\u7B49\u5F85\u4E0B\u4E00\u6B21\u5916\u90E8\u56DE\u8B80\u3002", e.next_at);
      if (!["sending", "uncertain"].includes(e.state)) return fail("\u6B64\u64CD\u4F5C\u6C92\u6709\u5F85\u67E5\u8B49\u7D50\u679C\u3002");
      const blocker = this.effectPrerequisite(l, e);
      if (blocker) fail(blocker);
      const c = this.control();
      this.db.prepare("UPDATE release_effects SET state='uncertain',fence=fence+1,mode_generation=? WHERE id=?").run(c.generation, e.id);
      return {
        effect: { ...e, state: "uncertain", fence: e.fence + 1, mode_generation: c.generation },
        modeGeneration: c.generation
      };
    }).immediate();
  }
  settleEffect(taskId, generation, effectId, fence, modeGeneration, outcome) {
    this.db.transaction(() => {
      const l = this.db.prepare("SELECT * FROM release_lifecycles WHERE task_id=? AND generation=?").get(taskId, generation);
      if (!l) return fail("\u767C\u5E03\u7248\u672C\u4E0D\u5B58\u5728\u3002");
      const e = this.db.prepare("SELECT * FROM release_effects WHERE id=? AND lifecycle_id=?").get(effectId, l.id);
      if (!e || e.fence !== fence || e.mode_generation !== modeGeneration || !["sending", "uncertain"].includes(e.state))
        fail("\u5916\u90E8\u64CD\u4F5C\u57F7\u884C\u5DF2\u5931\u6548\u3002");
      const current2 = this.control();
      const task = this.db.prepare("SELECT status,workflow_id FROM tasks WHERE id=?").get(taskId);
      if (l.state !== "active" || task?.status !== "in_progress" || task.workflow_id !== l.workflow_id || current2.mode !== "active" || current2.generation !== modeGeneration || current2.circuitReason) {
        this.db.prepare("UPDATE release_effects SET state='uncertain',readback=? WHERE id=?").run(
          bounded({
            ...e.readback ? JSON.parse(e.readback) : {},
            ...outcome.readback,
            lateOutcome: { state: outcome.state, remoteId: outcome.remoteId ?? null }
          }),
          e.id
        );
        this.audit("late-effect", l.id, { effectId });
        return;
      }
      if (!["confirmed", "uncertain", "blocked"].includes(outcome.state)) fail("\u64CD\u4F5C\u7D50\u679C\u7121\u6548\u3002");
      if (outcome.state === "confirmed") {
        if (!text(outcome.remoteId, 500) || !outcome.readback || outcome.readback.payloadHash !== e.payload_hash || outcome.readback.subjectDigest !== l.subject_digest)
          fail("\u7F3A\u5C11\u6B63\u78BA\u7684\u5916\u90E8\u56DE\u8B80\u8B49\u64DA\u3002");
        const blocker = this.effectPrerequisite(l, e);
        if (blocker) fail(blocker);
      }
      this.db.prepare("UPDATE release_effects SET state=?,remote_id=?,readback=?,next_at=? WHERE id=?").run(
        outcome.state,
        outcome.remoteId ?? null,
        outcome.readback ? bounded(
          outcome.state === "confirmed" ? { ...outcome.readback, confirmedAt: this.now() } : outcome.readback,
          65536
        ) : null,
        outcome.nextAt ?? 0,
        e.id
      );
    }).immediate();
  }
  recoverSendingEffects() {
    this.db.prepare("UPDATE release_effects SET state='uncertain' WHERE state='sending'").run();
  }
  status(taskId) {
    const l = this.lifecycle(taskId);
    if (!l) return null;
    this.audit("read", l.id, {});
    return {
      lifecycleId: l.id,
      generation: l.generation,
      planRevision: l.plan_revision,
      mode: this.control().mode,
      passedCount: this.passedCount(taskId),
      completionBlocker: this.completionBlocker(taskId),
      initial: this.readyForRound(taskId, "initial"),
      observation: this.readyForRound(taskId, "observation")
    };
  }
};

// src/release-evidence.ts
var import_node_crypto2 = require("node:crypto");
var import_node_fs2 = require("node:fs");
var import_node_path2 = require("node:path");

// src/release-lifecycle.ts
function getReleaseLifecycleStore() {
  return new ReleaseLifecycleStore(getDb().$client);
}

// src/release-evidence.ts
var activeDecodes = 0;
var digest = (value) => (0, import_node_crypto2.createHash)("sha256").update(value).digest("hex");
function subject(taskId, visitId, requestedUrl) {
  const db = getDb().$client;
  const rows = db.prepare(`WITH RECURSIVE ancestry(id) AS (
    SELECT id FROM task_node_visits WHERE id=? AND task_id=?
    UNION SELECT t.source_visit_id FROM workflow_tokens t JOIN ancestry a ON t.consumed_by_visit_id=a.id
      JOIN task_node_visits v ON v.id=t.source_visit_id AND v.task_id=t.task_id
      WHERE t.task_id=? AND t.status='consumed'
        AND NOT EXISTS (SELECT 1 FROM task_node_visits av JOIN workflow_nodes an ON an.id=av.node_id WHERE av.id=a.id AND an.name='Review')
  ) SELECT r.id,r.visit_id,r.output,r.created_at FROM task_stage_records r JOIN ancestry a ON a.id=r.visit_id
    JOIN workflow_nodes n ON n.id=r.node_id WHERE r.task_id=? AND r.status='done' AND n.name='Review'
    ORDER BY r.created_at DESC,r.id DESC`).all(visitId, taskId, taskId, taskId);
  const row = rows[0];
  if (!row || new Set(rows.map((value) => value.visit_id)).size !== 1) return failEvidence();
  const output = JSON.parse(row.output);
  const parts = [output, ...Array.isArray(output.companionPullRequests) ? output.companionPullRequests : []];
  const matching = parts.filter((part2) => part2 && (part2.pullRequestUrl ?? part2.url) === requestedUrl);
  if (matching.length !== 1) return failEvidence();
  const part = matching[0];
  const url = evidenceText(part.pullRequestUrl ?? part.url, 512), head = evidenceText(part.pushedCommitSha ?? part.reviewedCommitSha ?? part.commitSha, 40);
  if (!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+$/.test(url) || !/^[a-f\d]{40}$/i.test(head)) return failEvidence();
  return { id: row.id, url, head: head.toLowerCase(), createdAt: row.created_at };
}
async function registerReleaseEvidence(input) {
  evidenceText(input.taskId, 128);
  evidenceText(input.visitId, 128);
  const pin = deploymentActor(input.taskId, input.visitId), db = getDb().$client;
  const node = db.prepare(`SELECT n.name,n.role FROM task_node_visits v JOIN workflow_nodes n ON n.id=v.node_id WHERE v.id=?`).get(input.visitId);
  if (!["Frontend Preview UAT", "Merge Evidence", "\u5408\u4F75\u8B49\u64DA\u8207\u4FEE\u6B63\u56DE\u5831", "Agent UAT", "Observation Run", "\u5B9A\u6642\u67E5\u9A57", "Release Verify"].includes(node.name)) return failEvidence();
  const manifestBytes = retainedEvidenceBytes(input.manifestPath, 32 * 1024);
  let manifest;
  try {
    manifest = JSON.parse(manifestBytes.toString("utf8"));
  } catch {
    return failEvidence();
  }
  if (!manifest || Array.isArray(manifest)) return failEvidence();
  const review = subject(input.taskId, input.visitId, evidenceText(manifest.pullRequestUrl, 512));
  if (manifest.taskId !== input.taskId || manifest.pullRequestUrl !== review.url || manifest.headSha !== review.head) return failEvidence();
  const environment = manifest.environment, result = manifest.result;
  if (!["preview", "production", "local"].includes(String(environment)) || !["pass", "fail", "blocked"].includes(String(result))) return failEvidence();
  const testedSha = environment === "production" ? evidenceText(manifest.testedSha, 40) : review.head;
  if (!/^[a-f\d]{40}$/.test(testedSha) || environment !== "production" && manifest.testedSha !== void 0 && manifest.testedSha !== review.head) return failEvidence();
  const capturedAt = Date.parse(evidenceText(manifest.capturedAt, 40));
  if (!Number.isFinite(capturedAt) || capturedAt < review.createdAt || capturedAt > Date.now() + 6e4) return failEvidence();
  const source = new URL(evidenceText(manifest.sourceUrl, 2048));
  if (!["https:", "http:"].includes(source.protocol) || source.username || source.password || source.hash || source.search) return failEvidence();
  if (source.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(source.hostname)) return failEvidence();
  const scenario = evidenceText(manifest.scenario), redaction = evidenceText(manifest.redaction), relevance = evidenceText(manifest.relevance);
  const bytes = retainedEvidenceBytes(manifest.path, EVIDENCE_MAX_BYTES);
  const image = decodeImageBytes(bytes);
  if (!image || !["image/png", "image/jpeg", "image/webp"].includes(image.mime) || !image.width || !image.height || image.width * image.height > 4e7) return failEvidence();
  const format = image.mime.split("/")[1];
  if (activeDecodes >= 2) throw new ValidationError("\u622A\u5716\u9A57\u8B49\u984D\u5EA6\u5DF2\u6EFF\uFF0C\u8ACB\u7A0D\u5F8C\u91CD\u8A66\u3002");
  activeDecodes++;
  try {
    if (await decodeImageFormat(bytes, { extension: `.${format}`, timeoutMs: 5e3 }) !== format) return failEvidence();
  } finally {
    activeDecodes--;
  }
  const stored = db.transaction(() => {
    deploymentActor(input.taskId, input.visitId, pin);
    if (subject(input.taskId, input.visitId, review.url).id !== review.id) return failEvidence();
    const owner = db.prepare("SELECT record_id FROM work_sessions WHERE visit_id=?").get(input.visitId);
    const record = owner ? db.prepare("SELECT id FROM task_stage_records WHERE id=? AND visit_id=? AND status='running'").get(owner.record_id, input.visitId) : db.prepare("SELECT id FROM task_stage_records WHERE visit_id=? AND status='running' ORDER BY created_at DESC,id DESC LIMIT 1").get(input.visitId);
    if (!record) return failEvidence();
    const hash2 = digest(bytes), manifestHash = digest(manifestBytes);
    if (db.prepare("SELECT 1 FROM release_evidence_assets WHERE task_id<>? AND json_extract(payload,'$.sha256')=? LIMIT 1").get(input.taskId, hash2)) return failEvidence();
    const existing = db.prepare("SELECT payload FROM release_evidence_assets WHERE task_id=? AND record_id=? AND manifest_hash=?").get(input.taskId, record.id, manifestHash);
    if (existing) return { existing: JSON.parse(existing.payload) };
    const count = db.prepare("SELECT count(*) AS n FROM release_evidence_assets WHERE task_id=?").get(input.taskId);
    if (count.n >= 128) throw new ValidationError("\u9019\u5F35\u4EFB\u52D9\u5DF2\u6709 128 \u5F35\u622A\u5716\uFF1B\u8ACB\u5148\u6AA2\u67E5\u91CD\u8907\u8B49\u64DA\u3002");
    const id = (0, import_node_crypto2.randomUUID)(), directory = (0, import_node_path2.join)(agentDir(), "outputs", "release-evidence", digest(input.taskId));
    (0, import_node_fs2.mkdirSync)(directory, { recursive: true, mode: 448 });
    const retainedRoot = (0, import_node_fs2.realpathSync)((0, import_node_path2.join)(agentDir(), "outputs"));
    if ((0, import_node_fs2.realpathSync)(directory) !== (0, import_node_path2.join)(retainedRoot, "release-evidence", digest(input.taskId))) return failEvidence();
    const path = (0, import_node_path2.join)(directory, `${id}.${format}`);
    (0, import_node_fs2.writeFileSync)(path, bytes, { flag: "wx", mode: 384 });
    const receipt2 = {
      id,
      taskId: input.taskId,
      visitId: input.visitId,
      recordId: record.id,
      reviewRecordId: review.id,
      canonicalRepo: new URL(review.url).pathname.split("/").slice(1, 3).join("/").toLowerCase().replace(/^/, "github.com/"),
      pullRequestUrl: review.url,
      headSha: review.head,
      testedSha,
      environment,
      scenario,
      result,
      capturedAt,
      path,
      sha256: hash2,
      mimeType: image.mime,
      width: image.width,
      height: image.height,
      bytes: bytes.length,
      sourceUrl: source.toString(),
      redaction,
      relevance
    };
    db.prepare("INSERT INTO release_evidence_assets VALUES(?,?,?,?,?,?,?,?)").run(id, input.taskId, input.visitId, record.id, review.id, JSON.stringify(receipt2), manifestHash, Date.now());
    return receipt2;
  }).immediate();
  if (!("existing" in stored)) return stored;
  recheckReleaseEvidence(stored.existing.id, input.taskId);
  return stored.existing;
}
function recheckReleaseEvidence(id, taskId, options = {}) {
  try {
    return readVerifiedEvidence(id, taskId).receipt;
  } catch (error) {
    if (options.latch !== false && error instanceof ReleaseInvariantError) latchReleaseFailure(getReleaseLifecycleStore(), error);
    throw error;
  }
}

// src/release-tracker-source.ts
var legacyReleaseTrackerId = "linear";
function releaseTrackerId(issue) {
  return issue.provider ?? legacyReleaseTrackerId;
}
function releaseIssueLinks(db, taskId, sources = [legacyReleaseTrackerId]) {
  return db.prepare(`SELECT source, external_id AS externalId FROM external_links WHERE task_id=? AND outcome='task'
    AND source IN (SELECT value FROM json_each(?))`).all(taskId, JSON.stringify(sources));
}
function releaseTrackerKey(id, projectEnv, hostEnv = process.env) {
  const name = `${id.replaceAll("-", "_").toUpperCase()}_API_KEY`;
  return projectEnv[name] ?? hostEnv[name] ?? "";
}

// src/release-runtime.ts
var releaseStore = () => new ReleaseLifecycleStore(getDb().$client);
function releasePolicy(taskId) {
  const db = getDb().$client;
  const task = db.prepare("SELECT workflow_id,status FROM tasks WHERE id=?").get(taskId);
  const mapping = task?.workflow_id ? releaseReplacement(task.workflow_id) : null;
  const roles = releaseRoleNames(...RELEASE_ROLE_KEYS);
  const enrolled = !!mapping || !!(task?.workflow_id && roles.length && db.prepare("SELECT id FROM workflow_nodes WHERE workflow_id=? AND role IN (?,?,?,?) LIMIT 1").get(task.workflow_id, ...roles));
  const hasLifecycle = !!db.prepare("SELECT id FROM release_lifecycles WHERE task_id=? AND state='active' LIMIT 1").get(taskId);
  return { task, mapping, enrolled, hasLifecycle };
}
function assertReleasePolicy(taskId) {
  const { task, mapping } = releasePolicy(taskId);
  if (!task || task.status !== "in_progress" || !mapping || mapping.mode !== "active" || !releaseGraphMatches(getDb().$client, mapping.new_workflow_id, mapping.after_digest, mapping.after_json))
    throw new ValidationError("\u6B64\u4EFB\u52D9\u7684\u767C\u5E03\u6D41\u7A0B\u672A\u555F\u7528\u6216\u5DF2\u8B8A\u66F4\u3002");
  const control = releaseStore().control();
  if (control.mode !== "active" || control.circuitReason)
    throw new ReleaseWait("\u767C\u5E03\u9A57\u8B49\u5C1A\u672A\u555F\u7528\u6216\u5DF2\u66AB\u505C\u3002", Date.now() + 6e4);
}
function releaseCompletionBlocker(taskId, finishingVisitId) {
  const { task, enrolled, hasLifecycle } = releasePolicy(taskId);
  if (!enrolled && !hasLifecycle) return task?.workflow_id && unservedReplacement(task.workflow_id) ? RELEASE_POLICY_MISSING : null;
  const store = releaseStore();
  const lifecycle = store.lifecycle(taskId);
  try {
    assertReleasePolicy(taskId);
  } catch (error) {
    return error instanceof Error ? error.message : "\u767C\u5E03\u6D41\u7A0B\u7121\u6CD5\u78BA\u8A8D\u3002";
  }
  const blocker = store.completionBlocker(taskId);
  if (blocker || !lifecycle) return blocker ?? "\u767C\u5E03\u7D00\u9304\u4E0D\u5B58\u5728\u3002";
  const sql = getDb().$client;
  if (!incidentCompletionAllowed(sql, taskId)) return "\u74B0\u5883\u4E8B\u4EF6\u5C1A\u672A\u6392\u9664\u4E26\u9A57\u8B49\u3002";
  if (sql.prepare("SELECT id FROM workflow_tokens WHERE task_id=? AND status='pending'").get(taskId) || sql.prepare("SELECT id FROM agent_interactions WHERE (task_id=? OR scope_id=?) AND status='pending'").get(taskId, taskId) || sql.prepare(
    "SELECT v.id FROM task_node_visits v JOIN workflow_nodes n ON n.id=v.node_id WHERE v.task_id=? AND v.status='active' AND (n.assignee_type='human' OR (n.kind<>'end' AND v.id<>?))"
  ).get(taskId, finishingVisitId ?? "") || sql.prepare(
    "SELECT id FROM task_stage_records WHERE task_id=? AND status='running' AND (visit_id IS NULL OR visit_id<>?)"
  ).get(taskId, finishingVisitId ?? ""))
    return "\u4ECD\u6709\u4EBA\u5DE5\u78BA\u8A8D\u6216\u5176\u4ED6\u5206\u652F\u5C1A\u672A\u5B8C\u6210\u3002";
  if (!releaseSourceLinkIntact(taskId)) return "\u539F\u59CB\u8B70\u984C\u95DC\u806F\u5DF2\u8B8A\u66F4\uFF0C\u4E0D\u80FD\u6CBF\u7528\u5B8C\u6210\u8B49\u64DA\u3002";
  try {
    for (const row of getDb().$client.prepare("SELECT id FROM release_evidence WHERE lifecycle_id=?").all(lifecycle.id))
      recheckReleaseEvidence(row.id, taskId);
  } catch {
    return "\u7D50\u6848\u622A\u5716\u5DF2\u907A\u5931\u6216\u8B8A\u66F4\u3002";
  }
  return null;
}
function releaseSourceLinkIntact(taskId) {
  const store = releaseStore();
  const lifecycle = store.lifecycle(taskId);
  if (!lifecycle) return false;
  const subject2 = JSON.parse(lifecycle.subject);
  const source = subject2.sourceIssue;
  const links = releaseIssueLinks(store.db, taskId, "none" in source ? void 0 : [releaseTrackerId(source)]);
  if ("none" in source ? links.length === 0 : links.length === 1 && links[0].externalId === source.id)
    return true;
  latchReleaseFailure(store, new ReleaseInvariantError("original_issue_link_changed"));
  return false;
}
function releaseOwned(taskId) {
  const { enrolled, hasLifecycle } = releasePolicy(taskId);
  return enrolled || hasLifecycle;
}
function releaseCompletedSinceEnd(taskId, endVisitIds) {
  if (!endVisitIds.length || !releaseOwned(taskId)) return false;
  const lifecycle = releaseStore().lifecycle(taskId);
  if (!lifecycle) return false;
  const db = getDb().$client;
  const arrived = endVisitIds.map(
    (id) => db.prepare("SELECT arrived_at AS arrivedAt FROM task_node_visits WHERE id=? AND task_id=?").get(id, taskId)?.arrivedAt ?? 0
  );
  return !!db.prepare("SELECT 1 FROM release_audit WHERE lifecycle_id=? AND kind='task-completed' AND created_at>=?").get(lifecycle.id, Math.min(...arrived));
}
function releaseEndAwaitingTask(taskId) {
  if (!releaseOwned(taskId)) return null;
  const lifecycle = releaseStore().lifecycle(taskId);
  if (!lifecycle) return null;
  const db = getDb().$client;
  const task = db.prepare("SELECT status,escalation,pending_extension AS pendingExtension,closure FROM tasks WHERE id=?").get(taskId);
  if (!task || task.status !== "in_progress" || task.escalation || task.pendingExtension || task.closure) return null;
  if (db.prepare("SELECT 1 FROM task_node_visits WHERE task_id=? AND status<>'done'").get(taskId)) return null;
  if (db.prepare("SELECT 1 FROM workflow_tokens WHERE task_id=? AND status='pending'").get(taskId)) return null;
  const visits = db.prepare(
    "SELECT v.id,n.kind,v.completed_at AS completedAt,v.routed_at AS routedAt FROM task_node_visits v JOIN workflow_nodes n ON n.id=v.node_id WHERE v.task_id=?"
  ).all(taskId);
  const latestOther = Math.max(0, ...visits.filter((v) => v.kind !== "end").map((v) => v.completedAt ?? 0));
  const ends = visits.filter((v) => v.kind === "end" && v.routedAt != null && (v.completedAt ?? 0) >= latestOther);
  if (!ends.length) return null;
  const ids = ends.map((end) => end.id);
  return releaseCompletedSinceEnd(taskId, ids) ? null : ids;
}
function recordReleaseTaskCompleted(taskId, via, endVisitIds = []) {
  if (!releaseOwned(taskId)) return;
  const store = releaseStore();
  const lifecycle = store.lifecycle(taskId);
  if (!lifecycle) return;
  store.audit("task-completed", lifecycle.id, { via, endVisitIds, generation: lifecycle.generation });
}
function releaseSubject(taskId) {
  const lifecycle = releaseStore().lifecycle(taskId);
  if (!lifecycle) throw new ValidationError("\u767C\u5E03\u7D00\u9304\u5C1A\u672A\u5EFA\u7ACB\u3002");
  return JSON.parse(lifecycle.subject);
}
function releaseReceipt(taskId, visitId, recordId, generation, kind, payload) {
  const id = (0, import_node_crypto3.randomUUID)();
  const planRevision = releaseStore().lifecycle(taskId)?.plan_revision ?? 0;
  getDb().$client.prepare("INSERT INTO release_stage_receipts VALUES(?,?,?,?,?,?,?,?)").run(
    id,
    taskId,
    visitId,
    recordId,
    generation,
    kind,
    JSON.stringify({ ...payload, planRevision, modeGeneration: releaseStore().control().generation }),
    Date.now()
  );
  return id;
}
function releaseStageBlocker(taskId, visitId, recordId, output) {
  const role = releaseRoleForVisit(visitId);
  if (!role) {
    if (Object.hasOwn(output, "releaseWait")) return "\u6B64\u968E\u6BB5\u4E0D\u80FD\u63D0\u4EA4\u767C\u5E03\u7B49\u5F85\u3002";
    const stage = getDb().$client.prepare("SELECT n.workflow_id AS workflowId FROM task_node_visits v JOIN workflow_nodes n ON n.id=v.node_id WHERE v.id=?").get(visitId);
    return stage && unservedReplacement(stage.workflowId) ? RELEASE_POLICY_MISSING : null;
  }
  if (Object.hasOwn(output, "workflowStop") || output.taskClosure?.status === "canceled")
    return null;
  if (output.taskClosure?.status === "done")
    return releaseCompletionBlocker(taskId, visitId);
  try {
    assertReleasePolicy(taskId);
  } catch (error) {
    return String(error instanceof Error ? error.message : error);
  }
  const store = releaseStore(), lifecycle = store.lifecycle(taskId);
  const wait = output.releaseWait;
  const receiptId = wait?.receiptId ?? output.receiptId;
  if (typeof receiptId !== "string" || receiptId.length > 160) return "\u7F3A\u5C11\u4E3B\u6A5F\u9A57\u8B49\u6536\u64DA\u3002";
  if (wait) {
    const receipt3 = getDb().$client.prepare(
      "SELECT generation,payload FROM release_stage_receipts WHERE id=? AND task_id=? AND visit_id=? AND record_id=? AND kind='wait'"
    ).get(receiptId, taskId, visitId, recordId);
    return receipt3 && receipt3.generation === (lifecycle?.generation ?? 0) && JSON.parse(receipt3.payload).modeGeneration === store.control().generation && Object.keys(output).length === 1 && Object.keys(wait).length === 1 ? null : "\u7B49\u5F85\u6536\u64DA\u7121\u6548\u3002";
  }
  if (!lifecycle) return "\u767C\u5E03\u7D00\u9304\u5C1A\u672A\u5EFA\u7ACB\u3002";
  if (isReleaseRole(role, "merge") && !wait) {
    const handoff = getDb().$client.prepare(
      "SELECT mode_generation FROM release_merge_handoffs WHERE id=? AND task_id=? AND evidence_visit_id=? AND lifecycle_id=? AND generation=?"
    ).get(receiptId, taskId, visitId, lifecycle.id, lifecycle.generation);
    if (!handoff) return "\u7F3A\u5C11\u5408\u4F75\u622A\u5716\u53CA\u4FEE\u6B63\u901A\u77E5\u7684\u6709\u6548\u4EA4\u63A5\u3002";
    return store.authorityCurrent(lifecycle.id, lifecycle.generation, handoff.mode_generation) ? null : "\u767C\u5E03\u63A7\u5236\u5DF2\u63DB\u4EE3\uFF0C\u5408\u4F75\u4EA4\u63A5\u5F85\u91CD\u65B0\u78BA\u8A8D\u3002";
  }
  const receipt2 = getDb().$client.prepare(
    "SELECT kind,generation,payload FROM release_stage_receipts WHERE id=? AND task_id=? AND visit_id=? AND record_id=?"
  ).get(receiptId, taskId, visitId, recordId);
  if (!receipt2 || receipt2.generation !== lifecycle.generation) return "\u9A57\u8B49\u6536\u64DA\u4E0D\u5C6C\u65BC\u672C\u6B21\u57F7\u884C\u3002";
  const payload = JSON.parse(receipt2.payload);
  if (receipt2.kind !== role || payload.decision !== output.decision || payload.planRevision !== lifecycle.plan_revision)
    return "\u9A57\u8B49\u7D50\u679C\u6216\u8A08\u756B\u5DF2\u8B8A\u66F4\uFF0C\u8ACB\u91CD\u65B0\u78BA\u8A8D\u4EA4\u63A5\u3002";
  if (!store.authorityCurrent(lifecycle.id, lifecycle.generation, payload.modeGeneration))
    return "\u767C\u5E03\u63A7\u5236\u5DF2\u63DB\u4EE3\uFF0C\u9A57\u8B49\u7D50\u679C\u5F85\u91CD\u65B0\u78BA\u8A8D\u3002";
  if (isReleaseRole(role, "finalize")) return releaseCompletionBlocker(taskId, visitId);
  if (store.readyForRound(taskId, "initial")) return "\u9996\u8F2A\u4E0A\u7DDA\u67E5\u9A57\u5C1A\u672A\u901A\u904E\u3002";
  if (isReleaseRole(role, "initial") && output.decision !== (store.readyForRound(taskId, "observation") ? "observe" : "ready"))
    return "\u89C0\u5BDF\u8A08\u756B\u8207\u51FA\u53E3\u4E0D\u7B26\u3002";
  if (isReleaseRole(role, "observation") && store.readyForRound(taskId, "observation"))
    return "\u5C1A\u6709\u5FC5\u8981\u89C0\u5BDF\u672A\u5B8C\u6210\u3002";
  return null;
}
function releaseVisitReady(taskId, visitId) {
  if (!releaseOwned(taskId)) return true;
  try {
    assertReleasePolicy(taskId);
  } catch {
    return false;
  }
  const wait = getDb().$client.prepare("SELECT due_at FROM release_visit_waits WHERE visit_id=? AND task_id=?").get(visitId, taskId);
  if (wait && wait.due_at > Date.now()) return false;
  const lifecycle = releaseStore().lifecycle(taskId);
  if (lifecycle && getDb().$client.prepare(
    "SELECT id FROM release_effects WHERE lifecycle_id=? AND (state IN ('sending','uncertain','blocked') OR (state='pending' AND json_valid(readback) AND (json_extract(readback,'$.safeRetry.modeGeneration')=? OR json_type(readback,'$.safeRetry.repairReceipt')='text'))) LIMIT 1"
  ).get(lifecycle.id, releaseStore().control().generation))
    return false;
  const role = releaseRoleForVisit(visitId);
  if (!isReleaseRole(role, "initial", "observation")) return true;
  if (pendingReleaseReport(taskId, visitId)) return true;
  const ready = releaseStore().readyForRound(taskId, isReleaseRole(role, "initial") ? "initial" : "observation");
  return ready === null || ready.dueAt <= Date.now() && !["fail", "blocked"].includes(ready.status);
}
function claimReleaseRun(taskId, visitId, recordId, runnerAlive) {
  const role = releaseRoleForVisit(visitId);
  if (!releaseOwned(taskId)) return;
  assertReleasePolicy(taskId);
  if (!releaseVisitReady(taskId, visitId)) throw new ReleaseWait("\u7B49\u5F85\u6392\u5B9A\u7684\u67E5\u9A57\u6642\u9593\u3002", Date.now() + 6e4);
  if (!isReleaseRole(role, "initial", "observation")) return;
  const store = releaseStore(), lifecycle = store.lifecycle(taskId);
  if (!lifecycle) throw new ValidationError("\u767C\u5E03\u7D00\u9304\u5C1A\u672A\u5EFA\u7ACB\u3002");
  const kind = isReleaseRole(role, "initial") ? "initial" : "observation";
  if (pendingReleaseReport(taskId, visitId)) {
    store.reserveRecovery(taskId, lifecycle.generation, visitId, runnerAlive);
    return;
  }
  if (!store.readyForRound(taskId, kind)) {
    store.reserveRecovery(taskId, lifecycle.generation, visitId, runnerAlive);
    return;
  }
  const claim = store.claimDue(taskId, lifecycle.generation, visitId, runnerAlive, kind);
  if (!claim) throw new ReleaseWait("\u6B64\u8F2A\u4ECD\u7531\u539F\u57F7\u884C\u8655\u7406\uFF0C\u4FDD\u7559\u7B49\u5F85\u3002", Date.now() + 6e4);
  getDb().$client.prepare("INSERT INTO release_round_owners VALUES(?,?)").run(recordId, JSON.stringify(claim));
}
function acceptedReleaseRound(taskId, visitId) {
  const store = releaseStore(), lifecycle = store.lifecycle(taskId);
  if (!lifecycle) return null;
  const row = getDb().$client.prepare(
    `SELECT r.plan_revision,r.slot_id,r.fence,r.result,r.status,c.slot_id IS NOT NULL AS carried FROM release_rounds r
    LEFT JOIN release_round_carries c ON c.lifecycle_id=r.lifecycle_id AND c.plan_revision=r.plan_revision AND c.slot_id=r.slot_id
    WHERE r.lifecycle_id=? AND r.visit_id=? AND r.result IS NOT NULL AND r.status IN ('pass','fail','blocked')
    AND (r.slot_id='initial' OR r.plan_revision=?) ORDER BY json_extract(r.result,'$.completedAt') DESC,
      (SELECT MAX(a.rowid) FROM release_attempts a WHERE a.lifecycle_id=r.lifecycle_id AND a.plan_revision=COALESCE(c.origin_revision,r.plan_revision) AND a.slot_id=r.slot_id AND a.fence=COALESCE(c.origin_fence,r.fence)) DESC, r.slot_id DESC LIMIT 1`
  ).get(lifecycle.id, visitId, lifecycle.plan_revision);
  if (!row || row.carried && !store.carriedRound(lifecycle.id, row.plan_revision, row.slot_id)) return null;
  const { carried: _carried, ...round } = row;
  return round;
}
function pendingReleaseReport(taskId, visitId) {
  const store = releaseStore(), lifecycle = store.lifecycle(taskId), round = acceptedReleaseRound(taskId, visitId);
  if (!lifecycle || !round) return false;
  return !getDb().$client.prepare(
    "SELECT id FROM release_effects WHERE lifecycle_id=? AND kind='round_report' AND logical_key=? AND state='confirmed'"
  ).get(lifecycle.id, store.roundReportKey(taskId, round.slot_id));
}
function releaseClaim(recordId) {
  const row = getDb().$client.prepare("SELECT claim FROM release_round_owners WHERE record_id=?").get(recordId);
  if (!row) throw new ValidationError("\u76EE\u524D\u57F7\u884C\u6C92\u6709\u53D6\u5F97\u67E5\u9A57\u8F2A\u6B21\u3002");
  return JSON.parse(row.claim);
}
function releasePrompt(taskId, recordId) {
  if (!releaseOwned(taskId)) return null;
  const row = getDb().$client.prepare("SELECT claim FROM release_round_owners WHERE record_id=?").get(recordId);
  return `Release lifecycle: use the capability-bound release handlers documented in docs/release-verification.md in the Atelier source checkout. Never post lifecycle comments directly. Current status: ${JSON.stringify(releaseStore().status(taskId))}. ${row ? `Assigned round: ${row.claim}` : ""}`;
}
function releaseDigest(value) {
  return (0, import_node_crypto3.createHash)("sha256").update(JSON.stringify(value)).digest("hex");
}

// src/release-provider-proof.ts
function projectId(taskId) {
  return getDb().$client.prepare("SELECT project_id FROM tasks WHERE id=?").get(taskId).project_id;
}
function projectRepo(taskId) {
  const row = getDb().$client.prepare("SELECT p.directory FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.id=?").get(taskId);
  return row?.directory ?? void 0;
}
async function verifyReleaseTargets(proofs, review, options, native = deployedDaemonBundle) {
  if (proofs.length > 1) {
    const result = await verifyPublicationTargets(proofs, review, options);
    return { state: result.state, evidence: result.evidence, manual: result.manual, parts: result.parts };
  }
  if (proofs.length !== 1) throw new ValidationError("\u7F3A\u5C11\u767C\u5E03\u7248\u672C\u8B49\u64DA\u3002");
  const [proof] = proofs;
  const part = {
    canonicalRepo: proof.canonicalRepo,
    commit: proof.commit,
    reviewedCommit: proof.reviewedCommit,
    pullRequestUrl: proof.pullRequestUrl ?? "",
    targets: proof.targets.map((target) => `${target.provider}:${target.label}`)
  };
  const evidence = [];
  if (proof.kind === "daemon") {
    const live = await native(proof.repo, proof, review);
    if (!live) return { state: "pending", evidence, manual: [], parts: [part] };
    for (const deployment of live.deployments)
      evidence.push({
        provider: deployment.provider,
        label: deployment.label,
        status: "success",
        identity: { context: "atelier-daemon", environment: "production", creator: "atelier", project: proof.canonicalRepo },
        deploymentId: deployment.commit,
        deploymentStatusId: deployment.commit,
        statusId: deployment.commit,
        commit: proof.commit,
        repository: proof.canonicalRepo,
        reviewedCommit: proof.reviewedCommit,
        liveCommit: deployment.commit,
        ...proof.pullRequestUrl ? { pullRequestUrl: proof.pullRequestUrl } : {}
      });
  }
  const external = await verifyRepositoryTargets(proof, review, options);
  evidence.push(...external.evidence);
  return { state: external.state, evidence, manual: external.manual, parts: [part] };
}
async function proveRelease(taskId, mergeVisitId, current2, targets, probe = {}) {
  assertReleasePolicy(taskId);
  current2();
  const claim = readDeploymentClaim(mergeVisitId);
  if (!claim?.humanMergeApproved) throw new ValidationError("\u7F3A\u5C11\u552F\u4E00\u7684\u4EBA\u5DE5\u5408\u4F75\u56E0\u679C\u8B49\u64DA\u3002");
  const sourceRepo = resolveSourceRepo();
  if (!sourceRepo) throw new ValidationError("\u7121\u6CD5\u8B80\u53D6\u767C\u5E03\u4F86\u6E90\u3002");
  const control = deploymentControl(), frozen = releaseDigest(claim);
  const guard = () => {
    current2();
    assertReleasePolicy(taskId);
    if (deploymentControl().generation !== control.generation || deploymentControl().mode === "off" || releaseDigest(readDeploymentClaim(mergeVisitId)) !== frozen)
      throw new ValidationError("\u767C\u5E03\u8B49\u64DA\u6216\u63A7\u5236\u7248\u672C\u5DF2\u8B8A\u66F4\u3002");
  };
  const reviews = [
    claim.review,
    ...companionPullRequests(claim.review).map((part) => companionReview(claim.review, part))
  ];
  const options = {
    sourceRepo,
    projectRepo: projectRepo(taskId),
    env: loadProjectEnvironment(projectId(taskId), { source: "release_provider_proof", taskId }),
    ...probe.run ? { run: probe.run } : {},
    allowHumanMergeLookup: true,
    openPullRequestPending: true,
    signal: AbortSignal.timeout(Math.min(2147483647, 6e4 * reviews.length)),
    reserveRemote: (kind, scope) => {
      guard();
      reserveDeploymentRemote(kind, mergeVisitId, scope, control.generation, false, reviews.length);
    }
  };
  const proofs = [];
  let deployed = null;
  guard();
  const release = reserveDeploymentProbe(mergeVisitId, "release-proof", control.generation);
  try {
    if (reviews.length > 1) {
      const store = releaseStore();
      options.round = beginDeploymentRound?.(
        mergeVisitId,
        targets ? "uat" : "merge",
        reviews.length,
        [
          taskId,
          frozen,
          control.generation,
          store.control().generation,
          store.lifecycle(taskId)?.generation,
          sourceRepo,
          options.projectRepo,
          options.env,
          probe.context
        ]
      );
    }
    for (const [index, review] of reviews.entries()) {
      guard();
      proofs.push(await verifyRepositoryDeployment(review, index === 0 ? options : { ...options, projectRepo: void 0 }));
    }
    guard();
    if (targets) deployed = await verifyReleaseTargets(proofs, claim.review, options, probe.native);
    guard();
    options.round?.assertValid();
  } catch (error) {
    const next = options.round?.suspend(error);
    if (next) throw new ReleaseWait("\u7B49\u5F85\u90E8\u7F72\u67E5\u8A62\u984D\u5EA6\u6062\u5FA9\u5F8C\u7E7C\u7E8C\u9A57\u8B49\u3002", next);
    throw error;
  } finally {
    release();
  }
  if (deployed && (deployed.state !== "success" || deployed.manual.length > 0)) {
    const pending = deployed.evidence.find((item) => item.status !== "success");
    throw new ValidationError(`${pending?.pullRequestUrl ?? pending?.repository ?? ""} \u5FC5\u8981\u90E8\u7F72\u5C1A\u672A\u5168\u90E8\u9A57\u8B49\u6210\u529F\u3002`.trim());
  }
  const versionParts = proofs.map((proof) => {
    const live = [
      ...new Set(
        deployed?.evidence.filter((evidence) => evidence.repository === proof.canonicalRepo && evidence.liveCommit).map((evidence) => evidence.liveCommit) ?? []
      )
    ];
    if (live.length > 1) throw new ValidationError(`${proof.pullRequestUrl ?? proof.canonicalRepo} \u7684\u4E0A\u7DDA\u7248\u672C\u5C1A\u672A\u4E00\u81F4\u3002`);
    return { canonicalRepo: proof.canonicalRepo, commit: live[0] ?? proof.commit };
  });
  return { claim, proofs, deployed, versionParts };
}
async function enrollRelease(taskId, visitId, current2) {
  const store = releaseStore(), proof = await proveRelease(taskId, visitId, current2, false), db = getDb().$client;
  const review = db.prepare("SELECT visit_id FROM task_stage_records WHERE id=? AND task_id=?").get(proof.claim.recordIds[0], taskId);
  const human = db.prepare(
    "SELECT source_visit_id FROM workflow_tokens WHERE consumed_by_visit_id=? AND status='consumed' AND task_id=?"
  ).all(visitId, taskId);
  const task = db.prepare("SELECT workflow_id FROM tasks WHERE id=?").get(taskId);
  if (!review || human.length !== 1) throw new ValidationError("\u5408\u4F75\u4F86\u6E90\u4E0D\u552F\u4E00\u3002");
  const prior = store.lifecycle(taskId);
  let sourceIssue = { none: "\u6B64\u4EFB\u52D9\u6C92\u6709\u539F\u59CB\u8B70\u984C\u3002" };
  if (prior) sourceIssue = JSON.parse(prior.subject).sourceIssue;
  const sources = prior ? "none" in sourceIssue ? void 0 : [releaseTrackerId(sourceIssue)] : [.../* @__PURE__ */ new Set([legacyReleaseTrackerId, ...releaseTrackerProviderIds()])];
  const links = releaseIssueLinks(db, taskId, sources);
  if (links.length > 1) throw new ValidationError("\u539F\u59CB\u8B70\u984C\u4E0D\u552F\u4E00\uFF0C\u4E0D\u80FD\u9078\u64C7\u5BEB\u5165\u5C0D\u8C61\u3002");
  if (!prior && links.length) {
    const link = links[0];
    const provider = releaseTrackerProvider(link.source);
    if (!provider) throw new ReleaseTrackerUnavailable(link.source);
    if (provider.acceptsIssueId?.(link.externalId) === false)
      throw new ValidationError("\u539F\u59CB\u8B70\u984C\u8B58\u5225\u683C\u5F0F\u7121\u6548\uFF0C\u4E0D\u80FD\u9078\u64C7\u5BEB\u5165\u5C0D\u8C61\u3002");
    const client = provider.createClient({
      key: releaseTrackerKey(link.source, loadProjectEnvironment(projectId(taskId), { source: "release_provider_proof", taskId })),
      current: current2,
      reserve: () => store.reserveBootstrap(taskId, link.externalId),
      succeeded: () => store.recordRequestSuccess(link.externalId)
    });
    let scope;
    try {
      scope = await client.issue(link.externalId);
      if (!scope || scope.issueId !== link.externalId) throw new ReleaseRemoteError("blocked", void 0, "scope", "original_issue_scope_mismatch");
    } catch (error) {
      latchReleaseFailure(store, error);
      throw error;
    }
    sourceIssue = {
      id: scope.issueId,
      teamId: scope.teamId,
      workspaceId: scope.workspaceId,
      ...link.source === legacyReleaseTrackerId ? {} : { provider: link.source }
    };
  }
  current2();
  const subject2 = {
    taskId,
    workflowId: task.workflow_id,
    reviewVisitId: review.visit_id,
    humanVisitId: human[0].source_visit_id,
    subjectDigest: releaseDigest({
      review: proof.claim.review,
      recordIds: proof.claim.recordIds,
      tokenIds: proof.claim.tokenIds
    }),
    sourceIssue,
    versionParts: proof.proofs.map((part) => ({ canonicalRepo: part.canonicalRepo, commit: part.commit }))
  };
  const lifecycle = store.enroll(subject2);
  store.setProof(taskId, lifecycle.generation, "merge", {
    subjectDigest: subject2.subjectDigest,
    mergeVisitId: visitId,
    proofs: proof.proofs
  });
  return lifecycle;
}
function assertReleaseVersions(proofs, verified, expected, message) {
  if (!Array.isArray(expected)) throw new ValidationError(message);
  const index = verified.findIndex((part, i) => JSON.stringify(part) !== JSON.stringify(expected[i]));
  if (index >= 0) {
    const proof = proofs[index];
    throw new ValidationError(`${proof.pullRequestUrl || proof.canonicalRepo} \u7684${message}`);
  }
  if (verified.length !== expected.length) throw new ValidationError(message);
}
async function freshReleaseVersion(taskId, current2, round, context) {
  const store = releaseStore(), lifecycle = store.lifecycle(taskId);
  if (!lifecycle) throw new ValidationError("\u767C\u5E03\u7D00\u9304\u5C1A\u672A\u5EFA\u7ACB\u3002");
  const row = getDb().$client.prepare(
    "SELECT payload FROM release_proofs WHERE lifecycle_id=? AND kind='merge' ORDER BY created_at DESC LIMIT 1"
  ).get(lifecycle.id);
  if (!row) throw new ValidationError("\u7F3A\u5C11\u5408\u4F75\u8B49\u64DA\u3002");
  const merge = JSON.parse(row.payload), proof = await proveRelease(taskId, merge.mergeVisitId, current2, true, { context: [context, round] });
  const subject2 = releaseSubject(taskId);
  const merged = proof.proofs.map(({ canonicalRepo, commit }) => ({ canonicalRepo, commit }));
  assertReleaseVersions(proof.proofs, merged, subject2.versionParts, "\u767C\u5E03\u7248\u672C\u5DF2\u88AB\u66FF\u63DB\u3002");
  if (round)
    assertReleaseVersions(proof.proofs, proof.versionParts, round.actualVersionParts, "\u4E0A\u7DDA\u7248\u672C\u8207\u53D7\u9A57\u7248\u672C\u4E0D\u7B26\uFF0C\u9700\u91CD\u65B0\u67E5\u9A57\u3002");
  current2();
  const payload = {
    subjectDigest: subject2.subjectDigest,
    versionParts: proof.versionParts,
    proof: proof.deployed,
    verifiedAt: Date.now()
  };
  store.setProof(taskId, lifecycle.generation, "deployment", payload);
  return {
    versionReceiptId: store.setProof(taskId, lifecycle.generation, "version", payload),
    actualVersionParts: proof.versionParts
  };
}
function adoptReleaseEvidence(taskId, ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 8 || new Set(ids).size !== ids.length || ids.some((id) => typeof id !== "string" || id.length > 160))
    throw new ValidationError("\u6BCF\u6B21\u9700\u63D0\u4F9B\u4E00\u81F3\u516B\u5F35\u6709\u6548\u622A\u5716\uFF0C\u4E0D\u53EF\u7701\u7565\u5FC5\u8981\u8B49\u64DA\u3002");
  const store = releaseStore(), lifecycle = store.lifecycle(taskId), subject2 = releaseSubject(taskId);
  if (!lifecycle) throw new ValidationError("\u7F3A\u5C11\u767C\u5E03\u7D00\u9304\u3002");
  const row = getDb().$client.prepare(
    "SELECT payload FROM release_proofs WHERE lifecycle_id=? AND kind='merge' ORDER BY created_at DESC LIMIT 1"
  ).get(lifecycle.id);
  const merge = JSON.parse(row.payload), proofParts = merge.proofs;
  for (const id of ids) {
    const evidence = recheckReleaseEvidence(id, taskId);
    if (!proofParts.some(
      (part) => part.canonicalRepo === evidence.canonicalRepo && part.pullRequestUrl === evidence.pullRequestUrl && part.reviewedCommit === evidence.headSha
    ))
      throw new ValidationError("\u622A\u5716\u4E0D\u5C6C\u65BC\u6B64\u767C\u5E03\u7684\u53D7\u5BE9\u7248\u672C\u3002");
    store.registerEvidence({
      id: evidence.id,
      taskId,
      generation: lifecycle.generation,
      visitId: evidence.visitId,
      subjectDigest: subject2.subjectDigest,
      path: evidence.path,
      sha256: evidence.sha256,
      mime: evidence.mimeType,
      bytes: evidence.bytes,
      width: evidence.width,
      height: evidence.height,
      capturedAt: new Date(evidence.capturedAt).toISOString(),
      environment: evidence.environment,
      scenario: evidence.scenario,
      sourceUrl: evidence.sourceUrl,
      redaction: evidence.redaction,
      relevance: evidence.relevance,
      versionParts: subject2.versionParts.filter((part) => part.canonicalRepo === evidence.canonicalRepo)
    });
  }
}
function verifyRoundImages(taskId, ids, actual, requiredPass = true) {
  const lifecycle = releaseStore().lifecycle(taskId);
  if (!lifecycle) throw new ValidationError("\u7F3A\u5C11\u767C\u5E03\u7D00\u9304\u3002");
  const row = getDb().$client.prepare(
    "SELECT payload FROM release_proofs WHERE lifecycle_id=? AND kind='deployment' ORDER BY created_at DESC LIMIT 1"
  ).get(lifecycle.id);
  const parts = row ? JSON.parse(row.payload)?.proof?.parts : void 0;
  if (!Array.isArray(parts) || parts.length !== actual.length)
    throw new ValidationError("\u7F3A\u5C11\u6BCF\u500B\u5132\u5B58\u5EAB\u7684\u5BE6\u969B\u90E8\u7F72\u5C0D\u61C9\u3002");
  for (const id of ids) {
    const evidence = recheckReleaseEvidence(id, taskId);
    const version = actual.find((part2) => part2.canonicalRepo === evidence.canonicalRepo);
    const part = parts.find((part2) => part2.canonicalRepo === evidence.canonicalRepo);
    if (!part || !Array.isArray(part.targets)) throw new ValidationError("\u622A\u5716\u5132\u5B58\u5EAB\u6C92\u6709\u90E8\u7F72\u5C0D\u61C9\u3002");
    const hasDeployment = part.targets.length > 0;
    if (!version || hasDeployment && (evidence.environment !== "production" || evidence.testedSha !== version.commit) || requiredPass && evidence.result !== "pass" || !hasDeployment && evidence.environment === "production" && evidence.testedSha !== version.commit)
      throw new ValidationError(`${part.pullRequestUrl || part.canonicalRepo} \u7684\u622A\u5716\u672A\u5C0D\u61C9\u5BE6\u969B\u4E0A\u7DDA\u7248\u672C\u8207\u74B0\u5883\u3002`);
  }
}

// src/release-merge-handoff.ts
var import_node_crypto4 = require("node:crypto");
function recordReleaseMergeHandoff(visitId, lifecycleId, generation) {
  const sql = getDb().$client, claim = readDeploymentClaim(visitId);
  const visit = sql.prepare("SELECT task_id AS taskId,node_id AS nodeId,status,routed_at AS routedAt FROM task_node_visits WHERE id=?").get(visitId);
  const node = visit && sql.prepare("SELECT workflow_id AS workflowId,role FROM workflow_nodes WHERE id=?").get(visit.nodeId);
  const mapping = node && releaseReplacement(node.workflowId);
  const open = visit && (visit.status === "active" || visit.status === "done" && visit.routedAt == null);
  if (!claim?.humanMergeApproved || !visit || !open || !isReleaseRole(node?.role, "merge") || !mapping || !Number.isSafeInteger(generation) || generation < 1 || !lifecycleId || lifecycleId.length > 200) throw new Error("\u5408\u4F75\u8B49\u64DA\u7F3A\u5C11\u76EE\u524D\u4EFB\u52D9\u7684\u56E0\u679C\u4F86\u6E90\u3002");
  const graphDigest = mapping.after_digest;
  if (!releaseGraphMatches(sql, node.workflowId, graphDigest, mapping.after_json)) throw new Error("\u5408\u4F75\u8B49\u64DA\u7684\u6D41\u7A0B\u5DF2\u8B8A\u66F4\u3002");
  const human = sql.prepare("SELECT source_visit_id FROM workflow_tokens WHERE consumed_by_visit_id=? AND status='consumed'").all(visitId);
  const review = sql.prepare("SELECT visit_id FROM task_stage_records WHERE id=? AND task_id=?").get(claim.recordIds[0], visit.taskId);
  if (human.length !== 1 || !review) throw new Error("\u5408\u4F75\u8B49\u64DA\u4F86\u6E90\u4E0D\u552F\u4E00\u3002");
  const releaseMode = sql.prepare("SELECT generation FROM release_control WHERE id=1").get();
  if (!releaseMode) throw new Error("\u767C\u5E03\u63A7\u5236\u7D00\u9304\u4E0D\u5B58\u5728\u3002");
  const existing = sql.prepare("SELECT * FROM release_merge_handoffs WHERE evidence_visit_id=? AND mode_generation=?").get(visitId, releaseMode.generation);
  const values = {
    task_id: visit.taskId,
    evidence_visit_id: visitId,
    human_visit_id: human[0].source_visit_id,
    review_visit_id: review.visit_id,
    generation,
    mode_generation: releaseMode.generation,
    record_ids: JSON.stringify(claim.recordIds),
    token_ids: JSON.stringify(claim.tokenIds),
    target_digest: deploymentTargetDigest(claim.review),
    pr_set_digest: releasePrSetDigest(claim.review),
    graph_digest: graphDigest,
    lifecycle_id: lifecycleId
  };
  if (existing) {
    if (Object.entries(values).some(([key2, value]) => existing[key2] !== value)) throw new Error("\u5408\u4F75\u4EA4\u63A5\u6536\u64DA\u5DF2\u5B58\u5728\u4E14\u5167\u5BB9\u4E0D\u7B26\u3002");
    return existing.id;
  }
  const id = (0, import_node_crypto4.randomUUID)(), keys = Object.keys(values);
  sql.prepare(`INSERT INTO release_merge_handoffs(id,${keys.join(",")},created_at) VALUES(?,${keys.map(() => "?").join(",")},?)`).run(id, ...Object.values(values), Date.now());
  return id;
}

// src/release-effects.ts
var import_node_crypto5 = require("node:crypto");
var import_node_fs3 = require("node:fs");

// src/release-report-body.ts
var EVIDENCE_PREFIX = "\n\n![\u9A57\u8B49\u622A\u5716](";
function releaseEvidenceEmbed(assetUrl) {
  return `${EVIDENCE_PREFIX}${assetUrl})`;
}
function releaseReportProse(body) {
  const index = body.indexOf(EVIDENCE_PREFIX);
  return index < 0 ? body : body.slice(0, index);
}

// src/release-effects.ts
function reject() {
  throw new ValidationError("\u56DE\u5831\u5167\u5BB9\u3001\u5716\u7247\u6216\u8B70\u984C\u7BC4\u570D\u7121\u6548\u3002");
}
function invariant(reason) {
  throw new ReleaseInvariantError(reason);
}
function evidenceFor(store, id, taskId, lifecycleId) {
  const evidence = recheckReleaseEvidence(id, taskId);
  if (!store.db.prepare("SELECT id FROM release_evidence WHERE id=? AND lifecycle_id=?").get(evidence.id, lifecycleId))
    invariant("evidence_outside_lifecycle");
  return evidence;
}
function safeBody(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 4e4 || /(?:!\[|<img\b|file:\/\/|\/Users\/|\/home\/|[A-Z]:\\|Bearer\s|(?:api[_-]?key|access[_-]?token|secret|password)\s*[:=]|gh[pousr]_[A-Za-z0-9]{15}|sk-[A-Za-z0-9]{15})/i.test(
    value
  ))
    return reject();
  return value;
}
function checkpoint(value) {
  if (!value) return {};
  try {
    const result = JSON.parse(value);
    if (result && typeof result === "object" && !Array.isArray(result)) return result;
  } catch {
  }
  return reject();
}
function sourceTracker(source) {
  if ("none" in source) return null;
  const id = releaseTrackerId(source);
  const provider = releaseTrackerProvider(id);
  if (!provider) throw new ReleaseTrackerUnavailable(id);
  const scope = { issueId: source.id, teamId: source.teamId, workspaceId: source.workspaceId };
  return { id, provider, scope };
}
async function readTrackerIssue(client, scope) {
  const issue = await client.issue(scope.issueId, scope);
  if (!issue || issue.issueId !== scope.issueId || issue.teamId !== scope.teamId || issue.workspaceId !== scope.workspaceId)
    throw new ReleaseRemoteError("blocked", void 0, "scope", "original_issue_scope_mismatch");
  return issue;
}
function acquireLease(store, scope, effectId) {
  const owner = (0, import_node_crypto5.randomUUID)(), now = Date.now();
  store.db.transaction(() => {
    store.db.prepare("DELETE FROM release_effect_locks WHERE expires_at<=?").run(now);
    if (store.db.prepare("SELECT owner FROM release_effect_locks WHERE scope=?").get(scope) || store.db.prepare("SELECT COUNT(*) AS n FROM release_effect_locks").get().n >= 2)
      throw new ReleaseWait("\u7B49\u5F85\u5916\u90E8\u56DE\u5831\u67E5\u8B49\u540D\u984D\u3002", now + 6e4);
    store.db.prepare("INSERT INTO release_effect_locks VALUES(?,?,?,?)").run(scope, owner, effectId, now + 12e4);
  }).immediate();
  return {
    current() {
      const result = store.db.prepare("UPDATE release_effect_locks SET expires_at=? WHERE scope=? AND owner=? AND expires_at>?").run(Date.now() + 12e4, scope, owner, Date.now());
      if (result.changes !== 1) throw new ReleaseWait("\u5916\u90E8\u56DE\u5831\u5DF2\u7531\u5176\u4ED6\u57F7\u884C\u63A5\u624B\u3002", Date.now() + 6e4);
    },
    close() {
      store.db.prepare("DELETE FROM release_effect_locks WHERE scope=? AND owner=?").run(scope, owner);
    }
  };
}
async function executeReleaseEffect(input) {
  const store = new ReleaseLifecycleStore(getDb().$client);
  try {
    return await writeReleaseEffect(store, input);
  } catch (error) {
    latchReleaseFailure(store, error);
    throw error;
  }
}
async function writeReleaseEffect(store, input) {
  input.current();
  const lifecycle = store.scope(input.taskId, input.generation);
  const subject2 = JSON.parse(lifecycle.subject);
  const source = subject2.sourceIssue;
  const tracker = sourceTracker(source);
  const key2 = tracker?.scope.issueId ?? `local:${input.taskId}`;
  let payload;
  if (input.kind === "image_upload") {
    if (typeof input.payload.evidenceId !== "string" || input.payload.evidenceId.length > 160 || Object.keys(input.payload).some((k) => k !== "evidenceId"))
      reject();
    const evidence = evidenceFor(store, input.payload.evidenceId, input.taskId, lifecycle.id);
    payload = { evidenceId: evidence.id, sha256: evidence.sha256 };
  } else if (input.kind === "complete_issue") {
    if (Object.keys(input.payload).length) reject();
    payload = {};
  } else {
    if (Object.keys(input.payload).some((k) => !["body", "evidenceIds"].includes(k))) reject();
    let body = safeBody(input.payload.body);
    const ids = input.payload.evidenceIds ?? [];
    if (!Array.isArray(ids) || ids.length > 8 || new Set(ids).size !== ids.length || ids.some((id) => typeof id !== "string" || id.length > 160))
      reject();
    if (input.kind === "merged_notice" && !ids.length) reject();
    for (const id of ids) {
      const evidence = evidenceFor(store, id, input.taskId, lifecycle.id);
      if (!tracker) continue;
      const uploads = store.db.prepare(
        "SELECT readback,payload FROM release_effects WHERE lifecycle_id=? AND kind='image_upload' AND state='confirmed'"
      ).all(lifecycle.id);
      const matches = uploads.filter((e) => JSON.parse(e.payload).evidenceId === id);
      if (!matches.length) reject();
      if (matches.length > 1) invariant("duplicate_confirmed_upload");
      const remote2 = checkpoint(matches[0].readback);
      if (typeof remote2.assetUrl !== "string" || remote2.sha256 !== evidence.sha256) invariant("uploaded_asset_mismatch");
      body += releaseEvidenceEmbed(tracker.provider.assetUrl(remote2.assetUrl).href);
    }
    if (body.length > 4e4) reject();
    payload = { body, evidenceIds: ids };
  }
  const effect2 = store.ensureEffect(input.taskId, input.generation, input.kind, input.logicalKey, payload);
  if (effect2.state === "blocked") throw new ReleaseWait("\u5916\u90E8\u56DE\u5831\u9808\u5148\u6392\u9664\u963B\u7919\u3002", Date.now() + 6e4);
  const lease = acquireLease(store, key2, effect2.id);
  let claim = null;
  let remote = checkpoint(effect2.readback);
  let mutationDispatched = false;
  let reconciling = false;
  const current2 = () => {
    input.current();
    lease.current();
    const links = releaseIssueLinks(store.db, input.taskId, tracker ? [tracker.id] : void 0);
    if (tracker ? links.length !== 1 || links[0].externalId !== tracker.scope.issueId || links[0].source !== tracker.id : links.length !== 0)
      invariant("original_issue_link_changed");
    store.scope(input.taskId, input.generation);
    if (claim && store.control().generation !== claim.modeGeneration)
      throw new ReleaseWait("\u767C\u5E03\u63A7\u5236\u5DF2\u8B8A\u66F4\u3002", Date.now() + 6e4);
  };
  try {
    current2();
    if (effect2.state === "confirmed") store.reopenConfirmation(input.taskId, input.generation, effect2.id);
    const reconcile = ["confirmed", "uncertain", "sending"].includes(effect2.state);
    reconciling = reconcile;
    claim = reconcile ? store.claimReconciliation(input.taskId, input.generation, effect2.id) : store.claimEffect(input.taskId, input.generation, effect2.id);
    if (!claim) return store.effect(input.taskId, input.generation, effect2.id);
    const save = (value) => {
      current2();
      remote = { ...remote, ...value };
      store.checkpointEffect(
        input.taskId,
        input.generation,
        effect2.id,
        claim.effect.fence,
        claim.modeGeneration,
        remote
      );
    };
    if (!reconcile) save({ safeRetry: null });
    let remoteId = "not_applicable";
    if (tracker) {
      const { id, provider, scope } = tracker;
      const task = store.db.prepare("SELECT project_id FROM tasks WHERE id=?").get(input.taskId);
      const env = loadProjectEnvironment(task.project_id, { source: "release_effect", taskId: input.taskId });
      const client = provider.createClient({
        key: releaseTrackerKey(id, env),
        current: current2,
        reserve: (mutation) => {
          store.reserveRemote(input.taskId, input.generation, key2, mutation);
          if (mutation) mutationDispatched = true;
        },
        succeeded: () => store.recordRequestSuccess(key2)
      });
      await readTrackerIssue(client, scope);
      if (input.kind === "image_upload") {
        const evidence = evidenceFor(store, payload.evidenceId, input.taskId, lifecycle.id);
        if (typeof remote.assetUrl === "string") {
          reconciling = true;
          if (!await client.readAsset(remote.assetUrl, evidence.sha256)) throw new ReleaseRemoteError("uncertain");
        } else {
          if (reconcile) throw new ReleaseRemoteError("uncertain");
          const bytes = (0, import_node_fs3.readFileSync)(evidence.path);
          if ((0, import_node_crypto5.createHash)("sha256").update(bytes).digest("hex") !== evidence.sha256)
            invariant("evidence_bytes_changed");
          const uploaded = await client.upload(bytes, evidence.mimeType, (assetUrl) => save({ assetUrl, sha256: evidence.sha256 }));
          if (typeof remote.assetUrl !== "string" || uploaded !== remote.assetUrl) {
            reconciling = true;
            throw new ReleaseRemoteError("blocked", void 0, "invariant", "upload_checkpoint_mismatch");
          }
        }
        remoteId = remote.assetUrl;
      } else if (input.kind === "complete_issue") {
        if (reconcile) {
          if ((await readTrackerIssue(client, scope)).stateType !== "completed")
            throw new ReleaseRemoteError("uncertain");
        } else await client.complete(scope);
        remoteId = scope.issueId;
      } else {
        if (typeof remote.commentId !== "string") {
          if (reconcile) throw new ReleaseRemoteError("uncertain");
          save({ commentId: (0, import_node_crypto5.randomUUID)() });
        }
        remoteId = remote.commentId;
        if (reconcile) {
          if (!await client.comment(remoteId, scope, payload.body))
            throw new ReleaseRemoteError("uncertain");
        } else await client.createComment(remoteId, scope, payload.body);
      }
    } else remote = { ...remote, notApplicable: "none" in source ? source.none : reject() };
    current2();
    store.settleEffect(input.taskId, input.generation, effect2.id, claim.effect.fence, claim.modeGeneration, {
      state: "confirmed",
      remoteId,
      readback: { ...remote, payloadHash: effect2.payload_hash, subjectDigest: lifecycle.subject_digest }
    });
    return store.effect(input.taskId, input.generation, effect2.id);
  } catch (error) {
    try {
      settleFailure(error);
    } catch (settleError) {
      latchReleaseFailure(store, error);
      throw settleError;
    }
    throw error;
  } finally {
    lease.close();
  }
  function settleFailure(error) {
    if (claim) {
      const retryAt = error instanceof ReleaseRemoteError ? error.retryAt : void 0;
      if (!reconciling && !mutationDispatched && !(error instanceof ReleaseRemoteError && error.disposition === "blocked")) {
        store.deferUnsentEffect(
          input.taskId,
          input.generation,
          effect2.id,
          claim.effect.fence,
          claim.modeGeneration,
          retryAt ?? Date.now() + 6e4,
          remote
        );
      } else {
        const blocked = error instanceof ReleaseRemoteError && error.disposition === "blocked";
        store.settleEffect(input.taskId, input.generation, effect2.id, claim.effect.fence, claim.modeGeneration, {
          state: blocked ? "blocked" : "uncertain",
          readback: blocked ? { ...remote, blockedDispatch: reconciling || mutationDispatched ? "possible" : "none" } : remote,
          nextAt: retryAt ?? Date.now() + 6e4
        });
      }
    }
  }
}

// src/release-handlers.ts
function actor(input, roles) {
  if (!input || JSON.stringify(input).length > 262144) throw new ValidationError("\u767C\u5E03\u8ACB\u6C42\u8CC7\u6599\u904E\u5927\u6216\u7121\u6548\u3002");
  const owned = assertStageAttemptCapability(input);
  deploymentActor(input.taskId, input.visitId);
  if (hasPendingAgentInteraction("workflow-stage", input.taskId))
    throw new ValidationError("\u4ECD\u6709\u5F85\u56DE\u7B54\u7684\u554F\u984C\uFF0C\u767C\u5E03\u64CD\u4F5C\u4FDD\u7559\u7B49\u5F85\u3002");
  assertReleasePolicy(input.taskId);
  const role = releaseRoleForVisit(input.visitId);
  if (roles && (!role || !roles.includes(role))) throw new ValidationError("\u76EE\u524D\u968E\u6BB5\u4E0D\u80FD\u57F7\u884C\u6B64\u767C\u5E03\u64CD\u4F5C\u3002");
  if (isReleaseRole(role, "finalize")) {
    const db = getDb().$client;
    if (db.prepare("SELECT id FROM task_node_visits WHERE task_id=? AND status='active' AND id<>?").get(input.taskId, input.visitId) || db.prepare("SELECT id FROM workflow_tokens WHERE task_id=? AND status='pending'").get(input.taskId) || db.prepare("SELECT id FROM task_stage_records WHERE task_id=? AND visit_id<>? AND status='running'").get(input.taskId, input.visitId))
      throw new ValidationError("\u5176\u4ED6\u5206\u652F\u5C1A\u672A\u5B8C\u6210\uFF0C\u4E0D\u80FD\u5C0D\u5916\u7D50\u6848\u3002");
  }
  return { ...owned, role };
}
function scoped(input, roles) {
  const owned = actor(input, roles), store = releaseStore();
  store.scope(input.taskId, input.expectedGeneration);
  return { ...owned, store };
}
function current(input, roles) {
  return () => {
    actor(input, roles);
  };
}
function reportText(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 16e3 || /(?:\/Users\/|\/home\/|file:\/\/|Bearer\s+|api[_-]?key\s*[:=]|gh[opsu]_[A-Za-z0-9]|Atelier|ATELIER_|localhost)/i.test(
    value
  ))
    throw new ValidationError("\u56DE\u5831\u5167\u5BB9\u7F3A\u6F0F\u3001\u904E\u9577\u6216\u542B\u5167\u90E8\u8CC7\u8A0A\uFF0C\u8ACB\u4FEE\u6B63\u5F8C\u518D\u9001\u51FA\u3002");
  return value.trim();
}
async function effect(input, kind, logicalKey, payload) {
  return executeReleaseEffect({
    taskId: input.taskId,
    generation: input.expectedGeneration,
    kind,
    logicalKey,
    payload,
    current: current(input)
  });
}
function confirmed(effect2) {
  if (effect2.state !== "confirmed") throw new ValidationError("Linear \u64CD\u4F5C\u5C1A\u672A\u56DE\u8B80\u78BA\u8A8D\uFF0C\u4FDD\u7559\u76EE\u524D\u968E\u6BB5\u3002");
}
var releaseHandlers = {
  "releaseEvidence.register": async (input) => {
    const owned = actor(input);
    if (!owned.role && owned.node.name !== "Frontend Preview UAT")
      throw new ValidationError("\u6B64\u968E\u6BB5\u4E0D\u80FD\u767B\u9304\u767C\u5E03\u622A\u5716\u3002");
    const evidence = await registerReleaseEvidence(input);
    actor(input);
    return evidence;
  },
  "releaseLifecycle.status": (input) => {
    if (!input || typeof input.taskId !== "string" || !/^[A-Za-z0-9_.:-]{1,160}$/.test(input.taskId))
      throw new ValidationError("\u4EFB\u52D9\u8B58\u5225\u7121\u6548\u3002");
    return { owned: releaseOwned(input.taskId), ...releaseStore().status(input.taskId) };
  },
  "releaseLifecycle.begin": (input) => {
    actor(input, releaseRoleNames("merge"));
    return enrollRelease(input.taskId, input.visitId, current(input, releaseRoleNames("merge")));
  },
  "releaseLifecycle.verifyVersion": (input) => {
    scoped(input, releaseRoleNames("initial", "observation", "finalize", "merge"));
    return freshReleaseVersion(input.taskId, current(input), void 0, "verify:" + input.visitId);
  },
  "releaseLifecycle.mergedNotice": async (input) => {
    const { store } = scoped(input, releaseRoleNames("merge"));
    adoptReleaseEvidence(input.taskId, input.evidenceIds);
    for (const evidenceId of input.evidenceIds) {
      const upload = await effect(input, "image_upload", evidenceId, { evidenceId });
      confirmed(upload);
    }
    const result = await effect(input, "merged_notice", "merged", {
      body: "\u5DF2\u4FEE\u6B63\u4E26\u5408\u4F75\u3002\u4EE5\u4E0B\u70BA\u5DF2\u67E5\u9A57\u7248\u672C\u7684\u622A\u5716\uFF1B\u6B63\u5F0F\u90E8\u7F72\u8207\u4E0A\u7DDA\u9A57\u8B49\u4ECD\u5F85\u78BA\u8A8D\u3002",
      evidenceIds: input.evidenceIds
    });
    confirmed(result);
    actor(input);
    const lifecycle = store.scope(input.taskId, input.expectedGeneration);
    return {
      receiptId: recordReleaseMergeHandoff(input.visitId, lifecycle.id, lifecycle.generation),
      decision: "verified"
    };
  },
  "releaseObservation.submitPlan": (input) => {
    const { store } = scoped(input, releaseRoleNames("initial", "observation"));
    return store.submitPlan(input.taskId, input.expectedGeneration, input.expectedPlanRevision, input.decision);
  },
  "releaseObservation.submitRound": async (input) => {
    const { store, role } = scoped(input, releaseRoleNames("initial", "observation"));
    const claim = releaseClaim(input.recordId);
    if (claim.taskId !== input.taskId || claim.visitId !== input.visitId || claim.generation !== input.expectedGeneration)
      throw new ValidationError("\u67E5\u9A57\u6388\u6B0A\u4E0D\u5C6C\u65BC\u76EE\u524D\u57F7\u884C\u3002");
    const report = reportText(input.report);
    adoptReleaseEvidence(input.taskId, input.submission?.evidenceIds);
    for (const id of input.submission.evidenceIds) recheckReleaseEvidence(id, input.taskId);
    const version = await freshReleaseVersion(input.taskId, current(input), input.submission, "submit:" + input.visitId);
    verifyRoundImages(
      input.taskId,
      input.submission.evidenceIds,
      version.actualVersionParts,
      input.submission.result === "pass"
    );
    const accepted = getDb().$client.prepare(
      "SELECT status,result,fence FROM release_rounds WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?"
    ).get(claim.lifecycleId, claim.planRevision, claim.slotId);
    if (["pass", "fail", "blocked"].includes(accepted.status)) {
      const prior = accepted.result ? JSON.parse(accepted.result) : null;
      if (accepted.fence !== claim.fence || !prior || ["result", "checks", "evidenceIds", "actualVersionParts", "windowEvidence"].some(
        (key2) => JSON.stringify(prior[key2]) !== JSON.stringify(input.submission[key2])
      ))
        throw new ValidationError("\u672C\u8F2A\u5DF2\u6709\u4E0D\u540C\u7D50\u679C\uFF0C\u8ACB\u660E\u78BA\u5B89\u6392\u91CD\u65B0\u67E5\u9A57\u3002");
    } else store.completeRound(claim, { ...input.submission, versionReceiptId: version.versionReceiptId });
    for (const evidenceId of input.submission.evidenceIds)
      confirmed(await effect(input, "image_upload", evidenceId, { evidenceId }));
    const result = await effect(input, "round_report", store.roundReportKey(input.taskId, claim.slotId), {
      body: report,
      evidenceIds: input.submission.evidenceIds
    });
    confirmed(result);
    actor(input);
    if (input.submission.result !== "pass") throw new ValidationError("\u67E5\u9A57\u672A\u901A\u904E\uFF0C\u4FDD\u7559\u672C\u8F2A\u53CA\u5931\u6557\u8B49\u64DA\u3002");
    const pending = store.readyForRound(input.taskId, "observation");
    const decision = isReleaseRole(role, "initial") ? pending ? "observe" : "ready" : "all_pass";
    if (isReleaseRole(role, "observation") && pending) return { pending: true, nextDueAt: pending.dueAt };
    return {
      decision,
      receiptId: releaseReceipt(input.taskId, input.visitId, input.recordId, input.expectedGeneration, role, {
        decision
      })
    };
  },
  "releaseObservation.recover": async (input) => {
    const { store, role } = scoped(input, releaseRoleNames("initial", "observation"));
    const round = acceptedReleaseRound(input.taskId, input.visitId);
    if (!round) throw new ValidationError("\u6C92\u6709\u672C\u968E\u6BB5\u5DF2\u4FDD\u5B58\u7684\u67E5\u9A57\u7D50\u679C\u3002");
    const result = JSON.parse(round.result);
    const lifecycle = store.scope(input.taskId, input.expectedGeneration);
    const logicalKey = store.roundReportKey(input.taskId, round.slot_id);
    const prior = getDb().$client.prepare(
      "SELECT payload FROM release_effects WHERE lifecycle_id=? AND kind='round_report' AND logical_key=?"
    ).get(lifecycle.id, logicalKey);
    const saved = prior ? JSON.parse(prior.payload) : null;
    const body = saved ? releaseReportProse(String(saved.body)) : reportText(input.report);
    for (const evidenceId of result.evidenceIds)
      confirmed(await effect(input, "image_upload", evidenceId, { evidenceId }));
    confirmed(await effect(input, "round_report", logicalKey, { body, evidenceIds: result.evidenceIds }));
    if (round.status !== "pass")
      return { pending: true, result: round.status, slotId: round.slot_id, planRevision: round.plan_revision };
    const pending = store.readyForRound(input.taskId, "observation");
    if (isReleaseRole(role, "observation") && pending) return { pending: true, nextDueAt: pending.dueAt };
    const decision = isReleaseRole(role, "initial") ? pending ? "observe" : "ready" : "all_pass";
    return {
      decision,
      receiptId: releaseReceipt(input.taskId, input.visitId, input.recordId, input.expectedGeneration, role, {
        decision
      })
    };
  },
  "releaseLifecycle.wait": (input) => {
    const { role } = actor(input, releaseRoleNames(...RELEASE_ROLE_KEYS));
    const due = Date.parse(input.dueAt);
    if (typeof input.dueAt !== "string" || input.dueAt.length > 30 || !input.dueAt.endsWith("Z") || !Number.isFinite(due) || due <= Date.now() || typeof input.reason !== "string" || !input.reason.trim() || input.reason.length > 4e3)
      throw new ValidationError("\u7B49\u5F85\u5FC5\u9808\u6709\u6709\u6548\u7684\u672A\u4F86\u6642\u9593\u8207\u539F\u56E0\u3002");
    const store = releaseStore(), lifecycle = store.lifecycle(input.taskId);
    getDb().$client.transaction(() => {
      if (isReleaseRole(role, "initial", "observation")) {
        let claim;
        try {
          claim = releaseClaim(input.recordId);
        } catch {
          const saved = acceptedReleaseRound(input.taskId, input.visitId);
          if (!saved || !lifecycle) throw new ValidationError("\u6C92\u6709\u53EF\u7E8C\u9A57\u7684\u67E5\u9A57\u8F2A\u6B21\u3002");
          if (["fail", "blocked"].includes(saved.status))
            store.resumeRound(
              input.taskId,
              lifecycle.generation,
              saved.slot_id,
              saved.plan_revision,
              input.dueAt,
              input.reason
            );
        }
        if (claim) {
          const row = getDb().$client.prepare("SELECT status FROM release_rounds WHERE lifecycle_id=? AND plan_revision=? AND slot_id=?").get(claim.lifecycleId, claim.planRevision, claim.slotId);
          if (row && ["claimed", "running"].includes(row.status)) store.deferRound(claim, input.dueAt, input.reason);
          else if (row && ["fail", "blocked"].includes(row.status))
            store.resumeRound(
              input.taskId,
              claim.generation,
              claim.slotId,
              claim.planRevision,
              input.dueAt,
              input.reason
            );
        }
      }
      getDb().$client.prepare(
        "INSERT INTO release_visit_waits VALUES(?,?,?,?) ON CONFLICT(visit_id) DO UPDATE SET due_at=excluded.due_at,reason=excluded.reason"
      ).run(input.visitId, input.taskId, due, input.reason);
    })();
    return {
      releaseWait: {
        receiptId: releaseReceipt(input.taskId, input.visitId, input.recordId, lifecycle?.generation ?? 0, "wait", {
          dueAt: input.dueAt,
          reason: input.reason
        })
      }
    };
  },
  "releaseLifecycle.finalize": async (input) => {
    const { store } = scoped(input, releaseRoleNames("finalize"));
    const report = reportText(input.report), subject2 = releaseSubject(input.taskId);
    await freshReleaseVersion(input.taskId, current(input), void 0, "finalize:" + input.visitId);
    const lifecycle = store.scope(input.taskId, input.expectedGeneration);
    const evidence = getDb().$client.prepare("SELECT id FROM release_evidence WHERE lifecycle_id=?").all(lifecycle.id);
    for (const item of evidence) recheckReleaseEvidence(item.id, input.taskId);
    const blocker = store.verificationBlocker(input.taskId);
    if (blocker) throw new ValidationError(blocker);
    store.setProof(input.taskId, input.expectedGeneration, "independent_review", {
      subjectDigest: subject2.subjectDigest,
      recordId: input.recordId,
      report
    });
    const savedFinal = getDb().$client.prepare(
      "SELECT payload FROM release_effects WHERE lifecycle_id=? AND kind='final_report' AND logical_key='final'"
    ).get(lifecycle.id);
    const saved = savedFinal ? JSON.parse(savedFinal.payload) : null;
    if (!saved && report.length > 1200)
      throw new ValidationError("\u6210\u679C\u7559\u8A00\u8ACB\u7CBE\u7C21\u81F3 1,200 \u5B57\u5167\uFF0C\u5148\u5BEB\u5B8C\u6210\u7D50\u679C\uFF0C\u518D\u9644\u6BD4\u8F03\u6216\u6E2C\u8A66\u8B49\u64DA\u3002");
    const rounds = getDb().$client.prepare(
      "SELECT result FROM release_rounds WHERE lifecycle_id=? AND (slot_id='initial' OR plan_revision=?) AND status='pass' ORDER BY due_at DESC,slot_id"
    ).all(lifecycle.id, lifecycle.plan_revision);
    const evidenceIds = saved?.evidenceIds ?? [...new Set(rounds.flatMap(
      (round) => JSON.parse(round.result).evidenceIds
    ))].slice(0, 2);
    const finalBody = saved ? releaseReportProse(String(saved.body)) : `\u5DF2\u5B8C\u6210\uFF0C\u672C\u6B21\u6210\u679C\uFF1A

${report}

\u9A57\u8B49\uFF1A${store.passedCount(input.taskId)} \u6B21\u67E5\u9A57\u5168\u90E8\u901A\u904E\u3002`;
    confirmed(await effect(input, "final_report", "final", { body: finalBody, evidenceIds }));
    confirmed(await effect(input, "complete_issue", "done", {}));
    actor(input);
    const finalBlocker = store.completionBlocker(input.taskId);
    if (finalBlocker) throw new ValidationError(finalBlocker);
    return {
      decision: "verified",
      receiptId: releaseReceipt(
        input.taskId,
        input.visitId,
        input.recordId,
        input.expectedGeneration,
        releaseRoleNames("finalize")[0],
        { decision: "verified" }
      )
    };
  }
};

// src/release-rollout.ts
var import_node_crypto6 = require("node:crypto");
var import_node_fs4 = require("node:fs");
var import_node_path3 = require("node:path");
var digest2 = (value) => (0, import_node_crypto6.createHash)("sha256").update(value).digest("hex");
function invalid(message) {
  throw new ValidationError(message);
}
function actor2(input, pin) {
  if (!input || !Number.isSafeInteger(input.expectedGeneration) || input.expectedGeneration < 1 || input.expectedGeneration !== getReleaseLifecycleStore().control().generation) invalid("\u767C\u5E03\u63A7\u5236\u7248\u672C\u5DF2\u8B8A\u66F4\u3002");
  if (input.actor === "local-operator") {
    const expected = hostOperatorSecret("ATELIER_RELEASE_OPERATOR_TOKEN");
    if (!expected || !/^[a-f0-9]{64}$/.test(expected) || typeof input.operatorToken !== "string" || !/^[a-f0-9]{64}$/.test(input.operatorToken) || !(0, import_node_crypto6.timingSafeEqual)(Buffer.from(expected), Buffer.from(input.operatorToken))) invalid("\u672C\u6A5F\u63A7\u5236\u7F3A\u5C11\u6709\u6548\u7684\u64CD\u4F5C\u6191\u8B49\u3002");
    return null;
  }
  if (input.actor !== void 0 || typeof input.taskId !== "string" || input.taskId.length > 200 || typeof input.visitId !== "string" || input.visitId.length > 200) invalid("\u8ACB\u63D0\u4F9B\u76EE\u524D\u5BE9\u67E5\u968E\u6BB5\u3002");
  assertStageAttemptCapability({ taskId: input.taskId, visitId: input.visitId, recordId: input.recordId, token: input.token });
  const current2 = deploymentActor(input.taskId, input.visitId, pin);
  const node = getDb().$client.prepare("SELECT n.name,n.role,n.assignee_type FROM task_node_visits v JOIN workflow_nodes n ON n.id=v.node_id WHERE v.id=?").get(input.visitId);
  if (!["codex", "claude"].includes(node.assignee_type) || !["Review", "Release Verify"].includes(node.name)) invalid("\u53EA\u6709\u76EE\u524D\u5BE9\u67E5\u6216\u767C\u5E03\u9A57\u8B49\u968E\u6BB5\u53EF\u4EE5\u64CD\u4F5C\u555F\u7528\u63A7\u5236\u3002");
  return current2;
}
function readReleaseRolloutArtifact(path) {
  if (typeof path !== "string" || path.length > 4096 || !(0, import_node_path3.isAbsolute)(path)) invalid("\u555F\u7528\u8B49\u64DA\u8DEF\u5F91\u7121\u6548\u3002");
  let fd;
  try {
    const root = (0, import_node_fs4.realpathSync)((0, import_node_path3.join)(agentDir(), "outputs")), full = (0, import_node_fs4.realpathSync)(path), rel = (0, import_node_path3.relative)(root, full);
    if (!rel || rel.startsWith("..") || (0, import_node_path3.isAbsolute)(rel)) invalid("\u555F\u7528\u8B49\u64DA\u5FC5\u9808\u4FDD\u5B58\u5728\u8F38\u51FA\u76EE\u9304\u3002");
    fd = (0, import_node_fs4.openSync)(full, import_node_fs4.constants.O_RDONLY | import_node_fs4.constants.O_NOFOLLOW);
    const stat = (0, import_node_fs4.fstatSync)(fd);
    if (!stat.isFile() || stat.size < 2 || stat.size > 1024 * 1024) invalid("\u555F\u7528\u8B49\u64DA\u5FC5\u9808\u662F\u53EF\u8B80\u53D6\u4E14\u5927\u5C0F\u6709\u9650\u7684 JSON \u6A94\u6848\u3002");
    const content = (0, import_node_fs4.readFileSync)(fd, "utf8"), value = JSON.parse(content);
    if (Buffer.byteLength(content) !== stat.size || !value || typeof value !== "object" || Array.isArray(value)) invalid("\u555F\u7528\u8B49\u64DA\u683C\u5F0F\u7121\u6548\u3002");
    return { path: full, sha256: digest2(content), value };
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    return invalid("\u555F\u7528\u8B49\u64DA\u907A\u5931\u3001\u7121\u6CD5\u8B80\u53D6\u6216 JSON \u640D\u6BC0\u3002");
  } finally {
    if (fd !== void 0) (0, import_node_fs4.closeSync)(fd);
  }
}
function receipt(kind, payload) {
  const id = (0, import_node_crypto6.randomUUID)();
  getDb().$client.prepare("INSERT INTO release_rollout_receipts VALUES(?,?,?,?)").run(id, kind, JSON.stringify(payload), Date.now());
  return id;
}
function captureReleaseShadowSample(input) {
  const pin = actor2(input), db = getDb().$client, policy = registeredReleasePolicy();
  if (!policy) invalid(RELEASE_POLICY_MISSING);
  if (getReleaseLifecycleStore().control().mode !== "shadow" || typeof input.sourceVisitId !== "string" || input.sourceVisitId.length > 200) invalid("\u50C5\u8A18\u9304\u6A21\u5F0F\u624D\u80FD\u63A1\u96C6\u767C\u5E03\u89C0\u6E2C\u3002");
  const source = db.prepare(`SELECT v.task_id,n.workflow_id,n.name,t.status FROM task_node_visits v JOIN tasks t ON t.id=v.task_id JOIN workflow_nodes n ON n.id=v.node_id WHERE v.id=?`).get(input.sourceVisitId);
  const mapping = source && db.prepare("SELECT before_digest,before_json,after_digest,new_workflow_id FROM workflow_replacements WHERE old_workflow_id=? AND policy=?").get(source.workflow_id, policy.policy);
  const claim = source && readDeploymentClaim(input.sourceVisitId);
  if (!source || source.status !== "in_progress" || source.name !== "Deploy Watch" || !mapping || !claim || !claim.humanMergeApproved || !releaseGraphMatches(db, source.workflow_id, mapping.before_digest, mapping.before_json)) invalid("\u7F3A\u5C11\u76EE\u524D\u767C\u5E03\u7684\u552F\u4E00\u56E0\u679C\u89C0\u6E2C\uFF0C\u7DAD\u6301\u50C5\u8A18\u9304\u6A21\u5F0F\u3002");
  const records = db.prepare("SELECT output FROM task_stage_records WHERE visit_id=? ORDER BY created_at DESC,id DESC LIMIT 1").get(input.sourceVisitId);
  let proof;
  try {
    proof = records ? JSON.parse(records.output)?.deploymentVerification : null;
  } catch {
  }
  const stored = proof?.receiptId ? db.prepare("SELECT payload FROM deployment_watch_receipts WHERE id=? AND task_id=? AND visit_id=? AND kind='completion-proof'").get(proof.receiptId, source.task_id, input.sourceVisitId) : void 0;
  let provider;
  try {
    provider = stored ? JSON.parse(stored.payload) : null;
  } catch {
  }
  if (!provider || provider.verified !== true || proof.verified !== true || provider.commit !== proof.commit || provider.targetDigest !== deploymentTargetDigest(claim.review) || JSON.stringify(provider.recordIds) !== JSON.stringify(claim.recordIds) || JSON.stringify(provider.tokenIds) !== JSON.stringify(claim.tokenIds)) invalid("\u767C\u5E03\u89C0\u6E2C\u5C1A\u7121\u4E3B\u6A5F\u78BA\u8A8D\u7684\u5BE6\u969B\u7248\u672C\u8B49\u64DA\u3002");
  actor2(input, pin ?? void 0);
  return { receiptId: receipt("shadow_sample", {
    sourceTaskId: source.task_id,
    sourceVisitId: input.sourceVisitId,
    sourceWorkflowId: source.workflow_id,
    sourceGraphDigest: mapping.before_digest,
    newWorkflowId: mapping.new_workflow_id,
    targetDigest: deploymentTargetDigest(claim.review),
    prSetDigest: releasePrSetDigest(claim.review),
    recordIds: claim.recordIds,
    tokenIds: claim.tokenIds,
    providerReceiptId: proof.receiptId,
    providerPayloadHash: digest2(stored.payload),
    modeGeneration: input.expectedGeneration
  }) };
}
function validateProofArtifact(artifact, kind, commit, mappings) {
  const value = artifact.value;
  if (value.kind !== kind || value.commitSha !== commit || value.result !== "pass" || !Array.isArray(value.workflows) || value.workflows.length !== mappings.length || mappings.some((row) => value.workflows.filter((item) => item?.id === row.new_workflow_id && item?.digest === row.after_digest).length !== 1) || !Array.isArray(value.checks) || value.checks.length < 1 || value.checks.length > 1e4 || value.checks.some((check) => !check || typeof check.name !== "string" || check.name.length < 1 || check.name.length > 300 || check.result !== "pass" || typeof check.evidence !== "string" || check.evidence.length < 1 || check.evidence.length > 8e3)) invalid("\u555F\u7528\u8B49\u64DA\u5C1A\u672A\u6DB5\u84CB\u5169\u5957\u6D41\u7A0B\u3001\u76EE\u524D\u7248\u672C\u53CA\u5168\u90E8\u901A\u904E\u7D50\u679C\u3002");
  if (kind === "safety_unknowns" && (!Array.isArray(value.unresolved) || value.unresolved.length)) invalid("\u5F71\u97FF\u5B89\u5168\u7684\u672A\u77E5\u9805\u76EE\u5C1A\u672A\u91D0\u6E05\u3002");
}
function setReleaseRolloutMode(input) {
  const pin = actor2(input), artifact = readReleaseRolloutArtifact(input.evidencePath), db = getDb().$client, policy = registeredReleasePolicy();
  if (!policy) invalid(RELEASE_POLICY_MISSING);
  if (!["shadow", "active", "off"].includes(input.mode)) invalid("\u767C\u5E03\u63A7\u5236\u6A21\u5F0F\u7121\u6548\u3002");
  const mappings = db.prepare("SELECT * FROM workflow_replacements WHERE policy=? ORDER BY old_workflow_id").all(policy.policy);
  if (input.mode === "active" && mappings.length !== policy.expectedMappings) invalid("\u767C\u5E03\u6D41\u7A0B\u5C1A\u672A\u5B8C\u6574\u5B89\u88DD\u3002");
  const evidence = artifact.value, attachments = [];
  let sample;
  if (input.mode === "active") {
    const commit = resolveRunningCommit({ entryPath: process.argv[1], runtimeCurrent: process.env.ATELIER_RUNTIME_CURRENT, sourceRepo: process.env.ATELIER_SOURCE_REPO });
    if (!commit || evidence.commitSha !== commit || !Array.isArray(evidence.artifacts) || evidence.artifacts.length !== 4 || typeof evidence.shadowSampleId !== "string") invalid("\u555F\u7528\u8B49\u64DA\u5FC5\u9808\u5C0D\u61C9\u76EE\u524D\u57F7\u884C\u7248\u672C\u8207\u5B8C\u6574\u6E2C\u8A66\u8CC7\u6599\u3002");
    for (const kind of ["isolated_matrix", "history_replay", "security_inventory", "safety_unknowns"]) {
      const entries = evidence.artifacts.filter((entry) => entry?.kind === kind);
      if (entries.length !== 1) invalid("\u555F\u7528\u8B49\u64DA\u7A2E\u985E\u7F3A\u6F0F\u6216\u91CD\u8907\u3002");
      const item = readReleaseRolloutArtifact(entries[0].path);
      if (item.sha256 !== entries[0].sha256) invalid("\u555F\u7528\u8B49\u64DA\u5167\u5BB9\u5DF2\u8B8A\u66F4\u3002");
      validateProofArtifact(item, kind, commit, mappings);
      attachments.push(item);
    }
    sample = db.prepare("SELECT id,payload FROM release_rollout_receipts WHERE id=? AND kind='shadow_sample'").get(evidence.shadowSampleId);
    let payload;
    try {
      payload = sample ? JSON.parse(sample.payload) : null;
    } catch {
    }
    const mapping = payload && mappings.find((row) => row.old_workflow_id === payload.sourceWorkflowId);
    const provider = payload && db.prepare("SELECT payload FROM deployment_watch_receipts WHERE id=?").get(payload.providerReceiptId);
    if (!payload || payload.modeGeneration !== input.expectedGeneration || !mapping || payload.sourceGraphDigest !== mapping.before_digest || !provider || digest2(provider.payload) !== payload.providerPayloadHash) invalid("\u7F3A\u5C11\u672C\u6B21\u6A21\u5F0F\u7248\u672C\u7684\u771F\u5BE6\u767C\u5E03\u89C0\u6E2C\uFF0C\u7DAD\u6301\u50C5\u8A18\u9304\u6A21\u5F0F\u3002");
  } else if (typeof evidence.reason !== "string" || !evidence.reason.trim() || evidence.reason.length > 8e3) invalid("\u66AB\u505C\u6216\u50C5\u8A18\u9304\u6A21\u5F0F\u9700\u8981\u53EF\u67E5\u6838\u7684\u539F\u56E0\u3002");
  return db.transaction(() => {
    actor2(input, pin ?? void 0);
    if (readReleaseRolloutArtifact(input.evidencePath).sha256 !== artifact.sha256 || attachments.some((item) => readReleaseRolloutArtifact(item.path).sha256 !== item.sha256)) invalid("\u555F\u7528\u8B49\u64DA\u5728\u78BA\u8A8D\u671F\u9593\u5DF2\u8B8A\u66F4\u3002");
    const controlReceipt = receipt("control", {
      mode: input.mode,
      expectedGeneration: input.expectedGeneration,
      evidencePath: artifact.path,
      evidenceSha256: artifact.sha256,
      artifacts: attachments.map(({ path, sha256 }) => ({ path, sha256 })),
      shadowSampleId: sample?.id ?? null,
      actor: pin ? { taskId: input.taskId, visitId: input.visitId } : { kind: "local-operator" }
    });
    for (const mapping of mappings) {
      const activation = input.mode === "active" ? receipt("workflow_activation", {
        policy: policy.policy,
        workflowId: mapping.new_workflow_id,
        graphDigest: mapping.after_digest,
        generation: mapping.generation,
        isolatedMatrixPassed: true,
        historyReplayPassed: true,
        shadowSamplePassed: true,
        securityInventoryPassed: true,
        safetyUnknownsResolved: true,
        controlReceipt
      }) : void 0;
      setReleaseWorkflowMode(db, mapping.old_workflow_id, mapping.generation, input.mode, activation);
    }
    const control = getReleaseLifecycleStore().setMode(input.expectedGeneration, input.mode, controlReceipt);
    return { mode: control.mode, generation: control.generation, receiptId: controlReceipt };
  }).immediate();
}
function repairReleaseCircuit(input) {
  if (input?.actor !== "local-operator") invalid("\u53EA\u6709\u672C\u6A5F\u64CD\u4F5C\u8005\u53EF\u4EE5\u4FEE\u5FA9\u7194\u65B7\u3002");
  actor2(input);
  const artifact = readReleaseRolloutArtifact(input.evidencePath), value = artifact.value;
  for (const key2 of ["cause", "repair", "verification"])
    if (typeof value[key2] !== "string" || !value[key2].trim() || value[key2].length > 8e3) invalid("\u7194\u65B7\u4FEE\u5FA9\u8B49\u64DA\u9700\u5BEB\u660E\u539F\u56E0\u3001\u4FEE\u5FA9\u65B9\u5F0F\u8207\u67E5\u6838\u7D50\u679C\u3002");
  return getDb().$client.transaction(() => {
    actor2(input);
    if (readReleaseRolloutArtifact(input.evidencePath).sha256 !== artifact.sha256) invalid("\u4FEE\u5FA9\u8B49\u64DA\u5728\u78BA\u8A8D\u671F\u9593\u5DF2\u8B8A\u66F4\u3002");
    const receiptId = receipt("circuit_repair", { expectedGeneration: input.expectedGeneration, evidencePath: artifact.path, evidenceSha256: artifact.sha256 });
    const control = getReleaseLifecycleStore().repairCircuit(input.expectedGeneration, receiptId);
    return { generation: control.generation, receiptId };
  }).immediate();
}
function repairReleaseEffect(input) {
  if (input?.actor !== "local-operator") invalid("\u53EA\u6709\u672C\u6A5F\u64CD\u4F5C\u8005\u53EF\u4EE5\u4FEE\u5FA9\u5916\u90E8\u56DE\u5831\u3002");
  actor2(input);
  if (typeof input.effectId !== "string" || !/^[A-Za-z0-9_.:-]{1,160}$/.test(input.effectId)) invalid("\u5916\u90E8\u56DE\u5831\u8B58\u5225\u7121\u6548\u3002");
  const artifact = readReleaseRolloutArtifact(input.evidencePath), value = artifact.value;
  for (const key2 of ["cause", "repair", "verification"])
    if (typeof value[key2] !== "string" || !value[key2].trim() || value[key2].length > 8e3) invalid("\u5916\u90E8\u56DE\u5831\u4FEE\u5FA9\u8B49\u64DA\u9700\u5BEB\u660E\u539F\u56E0\u3001\u4FEE\u5FA9\u65B9\u5F0F\u8207\u67E5\u6838\u7D50\u679C\u3002");
  if (value.effectId !== input.effectId) invalid("\u4FEE\u5FA9\u8B49\u64DA\u5FC5\u9808\u6307\u660E\u540C\u4E00\u7B46\u5916\u90E8\u56DE\u5831\u3002");
  return getDb().$client.transaction(() => {
    actor2(input);
    if (readReleaseRolloutArtifact(input.evidencePath).sha256 !== artifact.sha256) invalid("\u4FEE\u5FA9\u8B49\u64DA\u5728\u78BA\u8A8D\u671F\u9593\u5DF2\u8B8A\u66F4\u3002");
    const receiptId = receipt("effect_repair", { effectId: input.effectId, expectedGeneration: input.expectedGeneration, evidencePath: artifact.path, evidenceSha256: artifact.sha256 });
    return { ...getReleaseLifecycleStore().repairBlockedEffect(input.effectId, receiptId), receiptId };
  }).immediate();
}
var releaseRolloutHandlers = {
  "releaseLifecycle.captureShadowSample": captureReleaseShadowSample,
  "releaseLifecycle.setMode": setReleaseRolloutMode,
  "releaseLifecycle.repairCircuit": repairReleaseCircuit,
  "releaseLifecycle.repairEffect": repairReleaseEffect
};

// src/release-route-recovery.ts
var import_node_crypto7 = require("node:crypto");
function currentDecision(taskId, visitId, role, store, lifecycle) {
  if (isReleaseRole(role, "finalize")) return releaseCompletionBlocker(taskId, visitId) ? null : "verified";
  const accepted = acceptedReleaseRound(taskId, visitId);
  if (!accepted || accepted.status !== "pass" || pendingReleaseReport(taskId, visitId) || store.readyForRound(taskId, "initial") || !lifecycle.plan_revision)
    return null;
  const pending = store.readyForRound(taskId, "observation");
  if (isReleaseRole(role, "observation") && pending) return null;
  return isReleaseRole(role, "initial") ? pending ? "observe" : "ready" : "all_pass";
}
function reattestRelease(taskId) {
  try {
    assertReleasePolicy(taskId);
  } catch {
    return false;
  }
  const db = getDb().$client, store = releaseStore(), lifecycle = store.lifecycle(taskId);
  if (!lifecycle || store.reattested(lifecycle.id, lifecycle.generation)) return false;
  const modeGeneration = store.control().generation;
  const staleHandoffs = db.prepare("SELECT COUNT(*) AS n FROM release_merge_handoffs WHERE lifecycle_id=? AND generation=? AND mode_generation<?").get(lifecycle.id, lifecycle.generation, modeGeneration);
  const staleReceipts = db.prepare(
    "SELECT COUNT(*) AS n FROM release_stage_receipts WHERE task_id=? AND generation=? AND kind<>'wait' AND json_valid(payload) AND json_extract(payload,'$.modeGeneration')<?"
  ).get(taskId, lifecycle.generation, modeGeneration);
  if (!staleHandoffs.n && !staleReceipts.n) return false;
  try {
    store.scope(taskId, lifecycle.generation);
  } catch {
    return false;
  }
  if (db.prepare("SELECT id FROM release_effects WHERE lifecycle_id=? AND state IN ('sending','uncertain','blocked') LIMIT 1").get(lifecycle.id))
    return false;
  if (staleHandoffs.n && (!db.prepare("SELECT id FROM release_proofs WHERE lifecycle_id=? AND kind='merge'").get(lifecycle.id) || !db.prepare("SELECT id FROM release_effects WHERE lifecycle_id=? AND kind='merged_notice' AND state='confirmed'").get(lifecycle.id)))
    return false;
  if (!releaseSourceLinkIntact(taskId)) return false;
  const evidence = db.prepare("SELECT id FROM release_evidence WHERE lifecycle_id=?").all(lifecycle.id);
  try {
    for (const row of evidence) recheckReleaseEvidence(row.id, taskId);
  } catch {
    return false;
  }
  try {
    return store.recordReattestation(taskId, lifecycle.generation, modeGeneration, {
      staleHandoffs: staleHandoffs.n,
      staleReceipts: staleReceipts.n,
      evidence: evidence.length
    });
  } catch {
    return false;
  }
}
function recoverReleaseRoute(taskId, visitId) {
  const role = releaseRoleForVisit(visitId);
  if (!isReleaseRole(role, "initial", "observation", "finalize"))
    return false;
  try {
    assertReleasePolicy(taskId);
  } catch {
    return false;
  }
  const db = getDb().$client, store = releaseStore(), lifecycle = store.lifecycle(taskId);
  if (!lifecycle) return false;
  if (db.prepare("SELECT id FROM task_stage_records WHERE visit_id=? AND status='running'").get(visitId) || db.prepare("SELECT visit_id FROM work_sessions WHERE visit_id=? AND (paused<>0 OR dialogue_id IS NOT NULL)").get(visitId))
    return false;
  const visit = db.prepare("SELECT node_id FROM task_node_visits WHERE id=? AND task_id=? AND status='active'").get(visitId, taskId);
  const previous = db.prepare(
    "SELECT id,status,output,created_at,user_paused_at FROM task_stage_records WHERE visit_id=? ORDER BY created_at DESC,id DESC LIMIT 1"
  ).get(visitId);
  if (!visit || !previous || previous.user_paused_at != null || previous.status === "done" || previous.status === "running")
    return false;
  const decision = currentDecision(taskId, visitId, role, store, lifecycle);
  if (!decision) return false;
  db.transaction(() => {
    const recordId = (0, import_node_crypto7.randomUUID)(), now = Math.max(Date.now(), previous.created_at + 1);
    const receiptId = releaseReceipt(taskId, visitId, recordId, lifecycle.generation, role, {
      decision,
      recovered: true
    });
    db.prepare(
      `INSERT INTO task_stage_records(id,task_id,node_id,visit_id,status,output,created_at,completed_at)
      VALUES(?,?,?,?,'done',?,?,?)`
    ).run(
      recordId,
      taskId,
      visit.node_id,
      visitId,
      JSON.stringify({ decision, receiptId, summary: "\u5DF2\u56DE\u8B80\u4FDD\u5B58\u7684\u67E5\u9A57\u8207\u56DE\u5831\u7D50\u679C\uFF0C\u63A5\u7E8C\u539F\u6D41\u7A0B\u3002" }),
      now,
      now
    );
    store.audit("route-recovered", lifecycle.id, { visitId, recordId, decision });
  })();
  return true;
}

// src/release-completion-recovery.ts
var refreshing = /* @__PURE__ */ new Set();
function finalPosition(taskId, lifecycle) {
  const db = getDb().$client;
  const open = (where) => db.prepare(
    `SELECT v.id,n.kind,v.status,v.output FROM task_node_visits v JOIN workflow_nodes n ON n.id=v.node_id WHERE v.task_id=? AND ${where}`
  ).all(taskId);
  const emitted = "EXISTS (SELECT 1 FROM workflow_tokens t WHERE t.source_visit_id=v.id)";
  const active = open("v.status='active'"), unrouted = open(`v.status='done' AND v.routed_at IS NULL AND n.kind<>'end' AND NOT ${emitted}`), unmarked = open(`v.status='done' AND v.routed_at IS NULL AND n.kind<>'end' AND ${emitted}`);
  if (db.prepare("SELECT id FROM workflow_tokens WHERE task_id=? AND status='pending'").get(taskId)) return null;
  if (releaseCompletedSinceEnd(taskId, active.filter((visit2) => visit2.kind === "end").map((visit2) => visit2.id))) return null;
  if (!active.length && !unrouted.length && !unmarked.length) {
    const settled = releaseEndAwaitingTask(taskId);
    return settled ? { visitId: settled[0], kind: "end", settled: true } : null;
  }
  if (unmarked.length) {
    if (unmarked.length !== 1 || unrouted.length || active.length !== 1 || active[0].kind !== "end") return null;
    const signals = db.prepare("SELECT status,consumed_by_visit_id AS consumer FROM workflow_tokens WHERE source_visit_id=?").all(unmarked[0].id);
    if (!signals.length || signals.some((signal) => signal.status !== "consumed" || signal.consumer !== active[0].id))
      return null;
    return finalizeResult(taskId, unmarked[0], lifecycle);
  }
  const parked = active.length === 1 && !unrouted.length ? active : !active.length && unrouted.length === 1 ? unrouted : null;
  if (!parked) return null;
  const [visit] = parked;
  if (visit.kind === "end") return { visitId: visit.id, kind: "end" };
  return finalizeResult(taskId, visit, lifecycle);
}
function finalizeResult(taskId, visit, lifecycle) {
  const db = getDb().$client;
  if (visit.kind !== "stage" || !isReleaseRole(releaseRoleForVisit(visit.id), "finalize")) return null;
  if (db.prepare("SELECT visit_id FROM work_sessions WHERE visit_id=? AND (paused<>0 OR dialogue_id IS NOT NULL)").get(visit.id))
    return null;
  const record = db.prepare(
    "SELECT id,status,output,user_paused_at FROM task_stage_records WHERE visit_id=? ORDER BY created_at DESC,id DESC LIMIT 1"
  ).get(visit.id);
  if (!record || record.status !== "done" || record.user_paused_at != null || !record.output) return null;
  let output;
  try {
    output = JSON.parse(record.output);
  } catch {
    return null;
  }
  if (output?.decision !== "verified" || typeof output.receiptId !== "string") return null;
  if (visit.status === "done") {
    try {
      if (JSON.stringify(JSON.parse(visit.output ?? "")) !== JSON.stringify(output)) return null;
    } catch {
      return null;
    }
  }
  const receipt2 = db.prepare(
    "SELECT kind,generation,payload FROM release_stage_receipts WHERE id=? AND task_id=? AND visit_id=? AND record_id=?"
  ).get(output.receiptId, taskId, visit.id, record.id);
  if (!receipt2 || !isReleaseRole(receipt2.kind, "finalize") || receipt2.generation !== lifecycle.generation)
    return null;
  let payload;
  try {
    payload = JSON.parse(receipt2.payload);
  } catch {
    return null;
  }
  if (payload.decision !== "verified" || payload.planRevision !== lifecycle.plan_revision || typeof payload.modeGeneration !== "number" || payload.modeGeneration > releaseStore().control().generation)
    return null;
  return { visitId: visit.id, kind: "finalize" };
}
async function recoverReleaseCompletionReadback(taskId, current2, onSettled) {
  if (refreshing.has(taskId) || !releaseOwned(taskId)) return "skipped";
  const store = releaseStore();
  let lifecycle, due, position;
  try {
    assertReleasePolicy(taskId);
    if (store.control().cooldownUntil > Date.now()) return "skipped";
    const found = store.lifecycle(taskId);
    const readback = found && store.completionReadbackDue(taskId);
    const parked = found && readback && finalPosition(taskId, found);
    if (!found || !readback || !parked) return "skipped";
    current2(taskId);
    lifecycle = found;
    due = readback;
    position = parked;
  } catch {
    return "skipped";
  }
  refreshing.add(taskId);
  let settled = false;
  try {
    const effect2 = await executeReleaseEffect({
      taskId,
      generation: lifecycle.generation,
      kind: "complete_issue",
      logicalKey: due.logicalKey,
      payload: {},
      current: () => current2(taskId)
    });
    settled = effect2.state === "confirmed" && !releaseCompletionBlocker(taskId, position.kind === "finalize" ? position.visitId : void 0);
  } catch {
    const after = getDb().$client.prepare("SELECT state FROM release_effects WHERE id=?").get(due.effectId);
    if (after?.state === "confirmed" && store.completionReadbackDue(taskId)?.effectId === due.effectId)
      return "skipped";
  } finally {
    refreshing.delete(taskId);
  }
  const db = getDb().$client;
  if (settled) {
    db.prepare(
      "UPDATE task_node_visits SET merge_handoff_reason=NULL WHERE id=? AND (status='active' OR routed_at IS NULL OR ?)"
    ).run(position.visitId, position.settled ? 1 : 0);
    store.audit("completion-readback-refreshed", lifecycle.id, { visitId: position.visitId, effectId: due.effectId });
    onSettled(taskId);
    return "refreshed";
  }
  const reason = releaseCompletionBlocker(taskId, position.kind === "finalize" ? position.visitId : void 0) ?? "\u6700\u7D42\u5B8C\u6210\u72C0\u614B\u5C1A\u672A\u56DE\u8B80\u78BA\u8A8D\u3002";
  db.prepare(
    "UPDATE task_node_visits SET merge_handoff_reason=? WHERE id=? AND (status='active' OR routed_at IS NULL OR ?)"
  ).run(reason, position.visitId, position.settled ? 1 : 0);
  store.audit("completion-readback-held", lifecycle.id, { visitId: position.visitId, effectId: due.effectId, reason });
  return "held";
}

// src/release-effect-recovery.ts
var recovering = /* @__PURE__ */ new Set();
var scanAfterByDb = /* @__PURE__ */ new WeakMap();
function storedInput(effect2) {
  const payload = JSON.parse(effect2.payload);
  if (effect2.kind === "image_upload") return { evidenceId: payload.evidenceId };
  if (effect2.kind === "complete_issue") return {};
  if (typeof payload.body !== "string") throw new ValidationError("\u5DF2\u4FDD\u5B58\u7684\u56DE\u5831\u5167\u5BB9\u640D\u6BC0\uFF0C\u4E0D\u80FD\u81EA\u52D5\u67E5\u8B49\u3002");
  const body = releaseReportProse(payload.body);
  return { body, evidenceIds: payload.evidenceIds };
}
async function reconcileStoredReleaseEffects(currentForTask, onSettled) {
  const store = new ReleaseLifecycleStore(getDb().$client);
  const control = store.control();
  if (control.mode !== "active" || control.circuitReason || control.cooldownUntil > Date.now() || recovering.size >= 2) {
    return { checked: 0, confirmed: 0 };
  }
  let scanAfter = scanAfterByDb.get(store.db) ?? "";
  const query = store.db.prepare(
    `SELECT e.id,l.task_id,l.generation,e.kind,e.logical_key,e.state,
      COALESCE(json_extract(l.subject,'$.sourceIssue.id'),'local:'||l.task_id) AS scope
    FROM release_effects e JOIN release_lifecycles l ON l.id=e.lifecycle_id JOIN tasks t ON t.id=l.task_id
    WHERE (e.state IN ('uncertain','sending') OR (e.state='pending' AND json_valid(e.readback)
      AND json_extract(e.readback,'$.safeRetry.kind')='no_mutation_dispatched'
      AND (json_extract(e.readback,'$.safeRetry.modeGeneration')=? OR json_type(e.readback,'$.safeRetry.repairReceipt')='text')
      AND json_extract(e.readback,'$.safeRetry.payloadHash')=e.payload_hash
      AND json_extract(e.readback,'$.safeRetry.subjectDigest')=l.subject_digest)) AND e.next_at<=? AND e.id>? AND l.state='active'
      AND t.status='in_progress' AND t.workflow_id=l.workflow_id
      AND (json_type(l.subject,'$.sourceIssue.id') IS NOT 'text'
        OR COALESCE(json_extract(l.subject,'$.sourceIssue.provider'),?) IN (SELECT value FROM json_each(?)))
    ORDER BY e.id LIMIT 100`
  );
  const trackers = JSON.stringify(releaseTrackerProviderIds());
  const dueAfter = (id) => query.all(control.generation, Date.now(), id, legacyReleaseTrackerId, trackers);
  let candidates = dueAfter(scanAfter);
  if (!candidates.length && scanAfter) {
    scanAfter = "";
    candidates = dueAfter(scanAfter);
  }
  const selected = [], scopes = /* @__PURE__ */ new Set();
  for (const candidate of candidates) {
    if (selected.length + recovering.size >= 2) break;
    scanAfter = candidate.id;
    if (recovering.has(candidate.id) || scopes.has(candidate.scope)) continue;
    try {
      currentForTask(candidate.task_id);
    } catch {
      continue;
    }
    const row = store.db.prepare("SELECT payload FROM release_effects WHERE id=?").get(candidate.id);
    if (!row || Buffer.byteLength(row.payload) > 65536) {
      store.audit("effect-recovery-invalid", null, {
        taskId: candidate.task_id,
        effectId: candidate.id,
        outcome: "missing-or-oversized-payload"
      });
      store.db.prepare(
        "UPDATE release_effects SET next_at=MAX(next_at,?) WHERE id=? AND state IN ('uncertain','sending','pending')"
      ).run(Date.now() + 6e4, candidate.id);
      continue;
    }
    selected.push({ ...candidate, payload: row.payload });
    scopes.add(candidate.scope);
  }
  scanAfterByDb.set(store.db, scanAfter);
  for (const effect2 of selected) recovering.add(effect2.id);
  let confirmed2 = 0;
  await Promise.all(
    selected.map(async (effect2) => {
      try {
        const current2 = () => {
          currentForTask(effect2.task_id);
          const row = store.db.prepare("SELECT state,readback,payload_hash FROM release_effects WHERE id=?").get(effect2.id);
          const marker = row?.readback ? JSON.parse(row.readback)?.safeRetry : null;
          const safePending = effect2.state === "pending" && row?.state === "pending" && marker?.kind === "no_mutation_dispatched" && (marker.modeGeneration === control.generation || typeof marker.repairReceipt === "string") && marker.payloadHash === row.payload_hash;
          if (store.control().generation !== control.generation || !row || !["sending", "uncertain", "confirmed"].includes(row.state) && !safePending)
            throw new ValidationError("\u6B64\u64CD\u4F5C\u5DF2\u4E0D\u662F\u5F85\u67E5\u8B49\u7684\u65E2\u6709\u56DE\u5831\u3002");
          store.scope(effect2.task_id, effect2.generation);
        };
        current2();
        const result = await executeReleaseEffect({
          taskId: effect2.task_id,
          generation: effect2.generation,
          kind: effect2.kind,
          logicalKey: effect2.logical_key,
          payload: storedInput(effect2),
          current: current2
        });
        if (result.state === "confirmed") {
          confirmed2++;
          try {
            onSettled(effect2.task_id);
          } catch {
            store.audit("effect-route-pending", null, { taskId: effect2.task_id, effectId: effect2.id });
          }
        }
      } catch (error) {
        if (error instanceof ReleaseTrackerUnavailable) return;
        store.db.prepare(
          "UPDATE release_effects SET next_at=MAX(next_at,?) WHERE id=? AND state IN ('uncertain','sending','pending')"
        ).run(Date.now() + 6e4, effect2.id);
        store.audit("effect-recovery-held", null, {
          taskId: effect2.task_id,
          effectId: effect2.id,
          outcome: "unconfirmed"
        });
      } finally {
        recovering.delete(effect2.id);
      }
    })
  );
  return { checked: selected.length, confirmed: confirmed2 };
}

// src/index.ts
function createReleaseLifecycleService(host) {
  bindReleaseHost(host);
  return {
    stageBlocker: releaseStageBlocker,
    completionBlocker: releaseCompletionBlocker,
    owned: releaseOwned,
    visitReady: releaseVisitReady,
    claimRun: claimReleaseRun,
    prompt: releasePrompt,
    endAwaitingTask: releaseEndAwaitingTask,
    completedSinceEnd: releaseCompletedSinceEnd,
    recordCompleted: recordReleaseTaskCompleted,
    cancel(taskId) {
      if (!releasePolicy(taskId).hasLifecycle) return;
      const store = releaseStore(), lifecycle = store.lifecycle(taskId);
      if (lifecycle) store.cancel(taskId, lifecycle.generation);
    },
    reattest: reattestRelease,
    recoverRoute: recoverReleaseRoute,
    recoverCompletion: recoverReleaseCompletionReadback,
    reconcileEffects: reconcileStoredReleaseEffects,
    releaseRecovery: (taskId, visitId) => releaseStore().releaseRecovery(taskId, visitId),
    authorityCurrent: (lifecycleId, generation, modeGeneration) => releaseStore().authorityCurrent(lifecycleId, generation, modeGeneration),
    handlers: Object.freeze({ ...releaseHandlers, ...releaseRolloutHandlers })
  };
}
function activate(context) {
  context.features.register("release-lifecycle", Object.freeze({ contractVersion: 1, createService: createReleaseLifecycleService }));
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  activate,
  createReleaseLifecycleService
});
