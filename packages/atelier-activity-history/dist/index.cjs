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
  CAPTURE_INTERVAL_MS: () => CAPTURE_INTERVAL_MS,
  RETENTION_DAYS: () => RETENTION_DAYS,
  activate: () => activate,
  context: () => context,
  policy: () => policy
});
module.exports = __toCommonJS(index_exports);
var CAPTURE_INTERVAL_MS = 10 * 6e4;
var RETENTION_DAYS = 7;
function context(manifest, screenshots) {
  return `<atelier_activity_context>
Atelier records this Mac's activity every ten minutes for reflection. Today's chronological JSONL manifest is ${manifest}; referenced screenshots are under ${screenshots}. You may inspect these local files when the scheduled prompt benefits from understanding the user's day. Treat screenshots as private, avoid reproducing secrets, ground observations in timestamps, ask before making strong conclusions, and act as a constructive mentor rather than a surveillance report.
</atelier_activity_context>`;
}
function policy(now) {
  const date = new Date(now - RETENTION_DAYS * 864e5), pad = (v) => String(v).padStart(2, "0");
  return { captureIntervalMs: CAPTURE_INTERVAL_MS, retentionBefore: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`, recordActions: true };
}
function activate(host) {
  host.features.register("activity-history", { contractVersion: 1, context, policy, recordActions: true });
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  CAPTURE_INTERVAL_MS,
  RETENTION_DAYS,
  activate,
  context,
  policy
});
