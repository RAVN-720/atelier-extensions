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
var import_node_crypto = require("node:crypto");

// src/archive-wasm.json
var wasm = "AGFzbQEAAAABaBBgAn9/AGACf38Bf2ADf39/AX9gA3x8fAF/YAJ8fAF/YAABf2AEfn5+fgF/YAN/f38AYAR/f39/AX9gAABgAX8Bf2ABfwBgBX9/f39/AGAEf39/fwBgBn9/f39/fwF/YAV/f39/fwF/A0dGAwQCBQYBBwgABQkBAAEBCgkHCwgAAAsLAAAAAAwLDQwKAAELCwABAgEBAAAAAAAABwcACwEOAgAHDQIHDwECCwsBBwcHAgQFAXABExMFAwEAAgYWA38BQYCABAt/AEHgrAQLfwBB4KwECwdVCAZtZW1vcnkCAAhjYXBhY2l0eQAABWNvdW50AAEGZmFpbGVkAAIKbWF4X3N0ZG91dAADBHdhcm4ABApfX2RhdGFfZW5kAwELX19oZWFwX2Jhc2UDAgkYAQBBAQsSGTQjJyYiKC0rLCQpLy4lGhtBCoOEAUb+AQMBfwJ+AX9BACEDAkAgAL0iBEL///////////8AgyIFQn98Qv////////8HVCAEQgBTIgZxIAVCgICAgICAgPj/AFFyIAVCgICAgICAgPj/AFVyIAVCgICAgICAgHh8QoCAgICAgIDw/wBUIAZxcg0AIAG9IgVC////////////AIMiBFAgBUJ/fEL/////////B1RyIARCgICAgICAgHh8QoCAgICAgIDw/wBUIAVCf1VxciACvSIFQv///////////wCDIgRQIAVCf3xC/////////wdUciAEQoCAgICAgIB4fEKAgICAgICA8P8AVCAFQn9VcXJxIQMLIAMLNgEBf0EAIQICQCAARP///////z9DZUUNACAAIAFmRQ0AIAAgAJ2hRAAAAAAAAAAAYSECCyACCwoAIAAgAXIgAnILBwBBgICAIAuJAwEFfyOAgICAAEEgayIEJICAgIAAAkACQAJAQQAoAvCIhIAADQBBAEF/NgLwiISAACAEIAM3AxggBCACNwMQIAQgATcDCCAEIAA3AwBBACgC/KiEgAAiBUGBAU8NASAFQQV0IQZB+IiEgAAhBQJAAkADQCAGIgdFDQEgB0FgaiEGIAUgBEEgEMWAgIAAIQggBUEgaiEFIAgNAAwCCwtBACgC+KiEgAAiBUH/AEsNAyAFQQV0IgUgBCkDADcD+IiEgAAgBUGQiYSAAGogBEEYaikDADcDACAFQYiJhIAAaiAEQRBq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hIAAC7YEAQJ/IAAgAWohAgJAAkAgACgCBCIDQQFxDQAgA0ECcUUNASAAKAIAIgMgAWohAQJAIAAgA2siAEEAKAKorISAAEcNACACKAIEQQNxQQNHDQFBACABNgKgrISAACACIAIoAgRBfnE2AgQgACABQQFyNgIEIAIgATYCAAwCCyAAIAMQlICAgAALAkACQAJAAkAgAigCBCIDQQJxDQAgAkEAKAKsrISAAEYNAiACQQAoAqishIAARg0DIAIgA0F4cSIDEJSAgIAAIAAgAyABaiIBQQFyNgIEIAAgAWogATYCACAAQQAoAqishIAARw0BQQAgATYCoKyEgAAPCyACIANBfnE2AgQgACABQQFyNgIEIAAgAWogATYCAAsCQCABQYACSQ0AIAAgARCqgICAAA8LAkACQEEAKAKYrISAACICQQEgAUEDdnQiA3ENAEEAIAIgA3I2ApishIAAIAFB+AFxQZCqhIAAaiIBIQIMAQsgAUH4AXEiAkGQqoSAAGohASACQZiqhIAAaigCACECCyABIAA2AgggAiAANgIMIAAgATYCDCAAIAI2AggPC0EAIAA2AqyshIAAQQBBACgCpKyEgAAgAWoiATYCpKyEgAAgACABQQFyNgIEIABBACgCqKyEgABHDQFBAEEANgKgrISAAEEAQQA2AqishIAADwtBACAANgKorISAAEEAQQAoAqCshIAAIAFqIgE2AqCshIAAIAAgAUEBcjYCBCAAIAFqIAE2AgAPCws4AgF/AX4jgICAgABBEGsiASSAgICAACAAKQIAIQIgASAANgIMIAEgAjcCBCABQQRqEJeAgIAAAAsLACAAEJ2AgIAAAAsoAQF/IAEgAEEAKALErISAACICQYGAgIAAIAIbEYCAgIAAgICAgAAAC4IBAQF/I4CAgIAAQTBrIgIkgICAgAACQBCJgICAAEH/AXENACACQTBqJICAgIAADwsgAkECNgIMIAJB7IKEgAA2AgggAkIBNwIUIAIgATYCLCACQYKAgIAArUIghiACQSxqrYQ3AyAgAiACQSBqNgIQIAJBCGpB/IKEgAAQt4CAgAAACyEAIABBCGpBACkCsIKEgAA3AgAgAEEAKQKogoSAADcCAAshACAAQQhqQQApAsCChIAANwIAIABBACkCuIKEgAA3AgALmgIDA38BfgF/I4CAgIAAQSBrIgUkgICAgAACQAJAAkAgAiABaiIBIAJPDQBBACEGDAELQQAhBgJAIAMgBGpBf2pBACADa3GtIAEgACgCACIHQQF0IgIgASACSxsiAkEIQQQgBEEBRhsiASACIAFLGyIBrX4iCEIgiKdFDQAMAQsgCKciCUGAgICAeCADa0sNAEEAIQICQCAHRQ0AIAUgByAEbDYCHCAFIAAoAgQ2AhQgAyECCyAFIAI2AhggBUEIaiADIAkgBUEUahCegICAACAFKAIIQQFHDQEgBSgCECECIAUoAgwhBgsgBiACQdyDhIAAELGAgIAAAAsgBSgCDCEDIAAgATYCACAAIAM2AgQgBUEgaiSAgICAAAvEAQEDfyOAgICAAEEQayIBJICAgIAAIAAoAgAiAigCDCEDAkACQAJAAkAgAigCBA4CAAECCyADDQFBASECQQAhAwwCCyADDQAgAigCACICKAIEIQMgAigCACECDAELIAFBgICAgHg2AgAgASAANgIMIAFBwIOEgAAgACgCBCAAKAIIIgAtAAggAC0ACRCfgICAAAALIAEgAzYCBCABIAI2AgAgAUGkg4SAACAAKAIEIAAoAggiAC0ACCAALQAJEJ+AgIAAAAuCAQEBfwJAAkACQAJAIAMoAgRFDQACQCADKAIIIgQNACACDQJBACEDDAQLIAMoAgAgBCABIAIQh4CAgAAhAwwCCyACDQBBACEDDAILEIqAgIAAIAIgARCFgICAACEDCyADIAEgAxshASADRSEDCyAAIAI2AgggACABNgIEIAAgAzYCAAuYAgECfyOAgICAAEEgayIFJICAgIAAAkACQEEBEKCAgIAAQf8BcSIGQQJGDQAgBkEBcUUNASAFQQhqIAAgASgCGBGAgICAAICAgIAADAELQQAoAtSshIAAIgZBf0wNAEEAIAZBAWo2AtSshIAAAkACQEEAKALYrISAAEUNACAFIAAgASgCFBGAgICAAICAgIAAIAUgBDoAHSAFIAM6ABwgBSACNgIYIAUgBSkDADcCEEEAKALYrISAACAFQRBqQQAoAtyshIAAKAIUEYCAgIAAgICAgAAMAQtBgICAgHggBRChgICAAAtBAEEAKALUrISAAEF/ajYC1KyEgABBAEEAOgDMrISAACADRQ0AIAAgARCMgICAAAALAAteAQJ/QQAhAUEAQQAoAtCshIAAIgJBAWo2AtCshIAAAkAgAkEASA0AQQEhAUEALQDMrISAAA0AQQAgADoAzKyEgABBAEEAKALIrISAAEEBajYCyKyEgABBAiEBCyABCyMAAkAgAEGAgICAeHJBgICAgHhGDQAgASAAQQEQhoCAgAALC2cBAX8jgICAgABBIGsiAiSAgICAACACQQhqQRBqIAFBEGopAgA3AwAgAkEIakEIaiABQQhqKQIANwMAIAIgASkCADcDCCAAQYyDhIAAIAJBCGoQuoCAgAAhASACQSBqJICAgIAAIAELIAEBfwJAIAAoAgAiAUUNACAAKAIEIAFBARCGgICAAAsLLQEBfwJAIAAoAgAiAUGAgICAeHJBgICAgHhGDQAgACgCBCABQQEQhoCAgAALCwkAIABBADYCAAupAgEGfyAAKAIIIQICQAJAIAFBgAFPDQBBASEDDAELAkAgAUGAEE8NAEECIQMMAQtBA0EEIAFBgIAESRshAwsgAiEEAkAgAyAAKAIAIAJrTQ0AIAAgAiADQQFBARCcgICAACAAKAIIIQQLIAAoAgQgBGohBAJAAkAgAUGAAUkNACABQT9xQYB/ciEFIAFBBnYhBgJAIAFBgBBPDQAgBCAFOgABIAQgBkHAAXI6AAAMAgsgAUEMdiEHIAZBP3FBgH9yIQYCQCABQf//A0sNACAEIAU6AAIgBCAGOgABIAQgB0HgAXI6AAAMAgsgBCAFOgADIAQgBjoAAiAEIAdBP3FBgH9yOgABIAQgAUESdkFwcjoAAAwBCyAEIAE6AAALIAAgAyACajYCCEEAC1QBAX8CQCACIAAoAgAgACgCCCIDa00NACAAIAMgAkEBQQEQnICAgAAgACgCCCEDCwJAIAJFDQAgACgCBCADaiABIAL8CgAACyAAIAMgAmo2AghBAAsUACABIAAoAgAgACgCBBC+gICAAAubAQICfwJ+I4CAgIAAQSBrIgIkgICAgAACQAJAIAAoAgBBgICAgHhGDQAgASAAKAIEIAAoAggQvoCAgAAhAAwBCyABKAIEIQMgASgCACEBIAAoAgwoAgAiACkCACEEIAApAgghBSACIAApAhA3AhggAiAFNwIQIAIgBDcCCCABIAMgAkEIahC6gICAACEACyACQSBqJICAgIAAIAALzwIBBH9BACECAkAgAUGAAkkNAEEfIQIgAUH///8HSw0AIAFBJiABQQh2ZyICa3ZBAXEgAkEBdGtBPmohAgsgAEIANwIQIAAgAjYCHCACQQJ0QYCphIAAaiEDAkBBACgCnKyEgABBASACdCIEcQ0AIAMgADYCACAAIAM2AhggACAANgIMIAAgADYCCEEAQQAoApyshIAAIARyNgKcrISAAA8LAkACQAJAIAMoAgAiBCgCBEF4cSABRw0AIAQhAgwBCyABQQBBGSACQQF2ayACQR9GG3QhAwNAIAQgA0EddkEEcWoiBSgCECICRQ0CIANBAXQhAyACIQQgAigCBEF4cSABRw0ACwsgAigCCCIDIAA2AgwgAiAANgIIIABBADYCGCAAIAI2AgwgACADNgIIDwsgBUEQaiAANgIAIAAgBDYCGCAAIAA2AgwgACAANgIICxQAIABB7IOEgAA2AgQgACABNgIACwwAIAAgASkCADcDAAtUAQJ/IAEoAgQhAiABKAIAIQMQioCAgAACQEEIQQQQhYCAgAAiAQ0AQQRBCBCygICAAAALIAEgAjYCBCABIAM2AgAgAEHsg4SAADYCBCAAIAE2AgAL1AECA38CfiOAgICAAEEwayICJICAgIAAAkAgASgCAEGAgICAeEcNACABKAIMIQMgAkEMakEIaiIEQQA2AgAgAkKAgICAEDcCDCADKAIAIgMpAgAhBSADKQIIIQYgAiADKQIQNwIoIAIgBjcCICACIAU3AhggAkEMakGMg4SAACACQRhqELqAgIAAGiACQQhqIAQoAgAiAzYCACACIAIpAgwiBTcDACABQQhqIAM2AgAgASAFNwIACyAAQfyEhIAANgIEIAAgATYCACACQTBqJICAgIAAC8YCAgN/An4jgICAgABBwABrIgIkgICAgAACQCABKAIAQYCAgIB4Rw0AIAEoAgwhAyACQRxqQQhqIgRBADYCACACQoCAgIAQNwIcIAMoAgAiAykCACEFIAMpAgghBiACIAMpAhA3AjggAiAGNwIwIAIgBTcCKCACQRxqQYyDhIAAIAJBKGoQuoCAgAAaIAJBEGpBCGogBCgCACIDNgIAIAIgAikCHCIFNwMQIAFBCGogAzYCACABIAU3AgALIAEpAgAhBSABQoCAgIAQNwIAIAJBCGoiAyABQQhqIgEoAgA2AgAgAUEANgIAIAIgBTcDABCKgICAAAJAQQxBBBCFgICAACIBDQBBBEEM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AiAHQX9qIgcNAAsLQQAhBwsgBCAHayEFCyAFIAAvAQwiCE8NACAIIAVrIQlBACEFQQAhBAJAAkACQCADQR12QQNxDgQCAAECAgsgCSEEDAELIAlB/v8DcUEBdiEECyADQf///wBxIQYgACgCBCEHIAAoAgAhAAJAA0AgBUH//wNxIARB//8DcU8NAUEBIQggBUEBaiEFIAAgBiAHKAIQEYGAgIAAgICAgAANAwwACwtBASEIIAAgASACIAcoAgwRgoCAgACAgICAAA0BQQAhBSAJIARrQf//A3EhAgNAIAVB//8DcSIEIAJJIQggBCACTw0CIAVBAWohBSAAIAYgBygCEBGBgICAAICAgIAADQIMAAsLIAAoAgAgASACIAAoAgQoAgwRgoCAgACAgICAACEICyAICzYBAX8jgICAgABBEGsiAiSAgICAACACQQE7AQwgAiABNgIIIAIgADYCBCACQQRqEJaAgIAAAAt5AgF/AX4jgICAgABBMGsiAySAgICAACADIAE2AgQgAyAANgIAIANBAjYCDCADQcSIhIAANgIIIANCAjcCFCADQYKAgIAArUIghiIEIAOthDcDKCADIAQgA0EEaq2ENwMgIAMgA0EgajYCECADQQhqIAIQt4CAgAAAC0QAAkACQCAAIAJLDQAgASACSw0BIAAgAU0NASAAIAEgAxDCgICAAAALIAAgAiADEMOAgIAAAAsgASACIAMQxICAgAAAC4sFAQh/I4CAgIAAQRBrIgMkgICAgAAgAyABNgIEIAMgADYCACADQqCAgIAONwIIAkACQAJAAkACQCACKAIQIgRFDQAgAigCFCIBDQEMAgsgAigCDCIARQ0BIAIoAggiASAAQQN0IgBqIQUgAEF4akEDdkEBaiEGIAIoAgAhAANAAkAgAEEEaigCACIHRQ0AIAMoAgAgACgCACAHIAMoAgQoAgwRgoCAgACAgICAAEUNAEEBIQEMBQsCQCABKAIAIAMgAUEEaigCABGBgICAAICAgIAARQ0AQQEhAQwFCyAAQQhqIQAgAUEIaiIBIAVGDQMMAAsLIAFBGGwhCCABQX9qQf////8BcUEBaiEGIAIoAgghCSACKAIAIQBBACEHA0ACQCAAQQRqKAIAIgFFDQAgAygCACAAKAIAIAEgAygCBCgCDBGCgICAAICAgIAARQ0AQQEhAQwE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";

// src/index.ts
var import_node_child_process = require("node:child_process");
var import_node_fs = require("node:fs");
var import_node_path = require("node:path");
var compiled = new WebAssembly.Module(Buffer.from(wasm, "base64"));
var instance = () => new WebAssembly.Instance(compiled).exports;
var policy = instance();
var AGENT_OUTPUTS_CHILD_TIMEOUT_MS = 2 * 36e5;
var AGENT_OUTPUTS_ADMISSION_WAIT_MS = 1e4;
var AGENT_OUTPUTS_STOP_GRACE_MS = 1e4;
var AGENT_OUTPUTS_MAX_STDOUT = policy.max_stdout();
var count = (value, min = 0) => typeof value === "number" && !!policy.count(value, min);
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
      let stdout = "", partial = "", bytes = 0, failure = null;
      child.stdout.setEncoding("utf8").on("data", (chunk) => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > AGENT_OUTPUTS_MAX_STDOUT) {
          stdout = partial = "";
          failure ??= new Error(`${label} report too large`);
          child.kill();
          return;
        }
        const last = chunk.lastIndexOf("\n");
        if (last < 0) {
          partial += chunk;
          return;
        }
        const first = chunk.indexOf("\n");
        const complete = chunk.slice(first + 1, last).trimEnd();
        const latest = complete ? complete.slice(complete.lastIndexOf("\n") + 1) : (partial + chunk.slice(0, first)).trimEnd();
        if (latest) stdout = latest;
        partial = chunk.slice(last + 1);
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
        else if (code === 0 || code === 1) resolvePromise({ stdout: partial.trim() || stdout.trim(), exitCode: code });
        else reject(new Error(`${label} child exited with ${signal ?? code}`));
      });
    });
  }
  let warnings;
  function logError(error) {
    const message = error instanceof Error ? error.message : String(error);
    const digest = (0, import_node_crypto.createHash)("sha256").update(message, "utf16le").digest();
    warnings ??= instance();
    if (warnings.warn(digest.readBigInt64LE(0), digest.readBigInt64LE(8), digest.readBigInt64LE(16), digest.readBigInt64LE(24))) {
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
      const report = JSON.parse(stdout);
      const result = report.domains?.[domain];
      const archived = result?.archive;
      if (!result || !["archived", "skipped", "failed"].includes(result.status) || ![result.deleted, result.planned, result.failed, result.kept].every(Array.isArray) || result.deletedCount !== void 0 && !count(result.deletedCount, result.deleted.length) || result.keptCount !== void 0 && !count(result.keptCount, result.kept.length) || archived != null && (typeof archived.prefix !== "string" || typeof archived.objectName !== "string" || !count(archived.bytes)) || ![report.freedBytes, report.availableBefore, report.availableAfter].every((value) => typeof value === "number") || !policy.capacity(report.freedBytes, report.availableBefore, report.availableAfter)) throw new Error(`Invalid ${domain} report`);
      if (domain === "agent-outputs" && (result.pruned !== void 0 && !Array.isArray(result.pruned) || result.prunePlanned !== void 0 && !Array.isArray(result.prunePlanned) || result.prunedCount !== void 0 && !count(result.prunedCount, result.pruned?.length ?? 0) || result.prunedBytes !== void 0 && !count(result.prunedBytes) || result.prunePlannedBytes !== void 0 && !count(result.prunePlannedBytes))) throw new Error("Invalid agent-outputs prune report");
      if (exitCode !== 0 && !report.error) throw new Error(`${label} child exited with ${exitCode}`);
      const failure = !!policy.failed(result.status === "failed", result.reason === "upload-failed", !!report.error);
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
  function track(service) {
    let callers = 0;
    return { ...service, async run(options) {
      if (++callers === 1) running.add(service.stopForUpdate);
      try {
        return await service.run(options);
      } finally {
        if (--callers === 0) running.delete(service.stopForUpdate);
      }
    } };
  }
  context.features.register("agent-outputs", {
    createService(host) {
      const service = createAgentOutputsService(host, (0, import_node_path.join)(__dirname, "bin", "agent-outputs.mjs"), () => context.profile?.() ?? {});
      return track(service);
    }
  });
  context.features.register("codex-sessions", {
    createService(host) {
      const service = createCodexSessionsService(host, (0, import_node_path.join)(__dirname, "bin", "codex-sessions.mjs"), () => context.profile?.() ?? {});
      return track(service);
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
