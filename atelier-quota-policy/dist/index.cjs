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
  quotaPolicy: () => quotaPolicy
});
module.exports = __toCommonJS(index_exports);

// src/shared/quota.ts
var quotaSprintProvider = (id) => id.startsWith("claude") ? "claude" : "codex";
var AUTOMATION_CAP = 90;
var CODEX_AUTOMATION_CAP = 95;
var automationCapPercent = (id) => quotaSprintProvider(id) === "claude" ? AUTOMATION_CAP : CODEX_AUTOMATION_CAP;
var providerCap = (provider) => provider.automationCapPercent ?? automationCapPercent(provider.id);
var QUOTA_SPRINT_LEAD_MS = 4 * 36e5;
var CODEX_DAY_MS = 864e5;
var CODEX_WEEK_MS = 7 * CODEX_DAY_MS;

// src/pace-wasm.json
var wasm = "AGFzbQEAAAABjwEWYAABfGAAAX9gAn9/AXxgAnx/AGACf38AYAF/AXxgAX8Bf2ABfwBgBnx8fHx8fABgBXx8fHx/AGAJfH9/f39/f39/AGAEf39/fwBgAABgA39/fABgBX9/fHx8AX9gAXwBfGAFf3x/f3wBf2AJfHx/f3x8fHx/AGABfABgBXx8f3x/AGADf39/AGACfHwBfALjAx8DZW52D25leHRfZXZlbnRfdGltZQAAA2VudgVkZWx0YQABBnJlcG9ydAdhZHZhbmNlAAEGcmVwb3J0BHJlYWQAAgZyZXBvcnQGbnVtYmVyAAMGcmVwb3J0BHRleHQABANlbnYCYXQABQNlbnYJaGFzX3Jlc2V0AAYDZW52BXJlc2V0AAUDZW52B3ByZXBhcmUABwNlbnYEZ2FpbgAFA2VudgdlbGFwc2VkAAUDZW52BHVzZWQABQNlbnYEZW1pdAAIA2VudgZzZWxlY3QABgNlbnYLcmVwb3J0X3Bvb2wACQNlbnYLc2FtcGxlX3RpbWUABQNlbnYMc2FtcGxlX3VzYWdlAAUDZW52DHNhbWVfYWNjb3VudAAGA2Vudgx3ZWVrbHlfdXNhZ2UAAANlbnYMd2Vla2x5X3Jlc2V0AAADZW52C2hhc19hY2NvdW50AAEDZW52C2NhcF9wZXJjZW50AAADZW52BnNwcmludAABA2Vudg5yZXBvcnRfYWNjb3VudAAKA2VudgdwdWJsaXNoAAMGcmVwb3J0BWZpZWxkAAsGcmVwb3J0BXF1ZXJ5AAsGcmVwb3J0CGJvb2ttYXJrAAwGcmVwb3J0BWNvdW50AAcGcmVwb3J0B3NldHRpbmcAAgMVFAcEBAwNDg8PABAAABESEwAEFBUVBAUBcAEBAQUDAQABBhYDfwFBgIABC38AQaWfAQt/AEGwnwELB5UBDgZtZW1vcnkCAAZhY2NlcHQAJA5hdXRvX3N0YXJ0c19hdAAlDWNoYW5nZXNfc2luY2UAJgVjbGVhcgAnBmRlY2lkZQAoBGZpcmUAKQdtaW5pbXVtACoHb2JzZXJ2ZQArBXBlYWtzACwGcmVwb3J0AC0Gd2luZG93AC4KX19kYXRhX2VuZAMBC19faGVhcF9iYXNlAwIK5CwUAwAAC1wCAXwBfgJAAkACQCABLQAAQQFHDQAQgICAgAAiAiACYg0BQgEhAxCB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RSAiZW5kIiA+ID8gQU5EICJlbmQiID4gc3RhcnQKICAgICksIGV2ZW50cyBBUyAoCiAgICAgIFNFTEVDVCBNQVgoc3RhcnQsID8pIEFTIGF0LCAxIEFTIGRlbHRhIEZST00gdmFsaWQKICAgICAgVU5JT04gQUxMIFNFTEVDVCAiZW5kIiwgLTEgRlJPTSB2YWxpZCBXSEVSRSAiZW5kIiA8ID8KICAgICkgU0VMRUNUIGF0LCBTVU0oZGVsdGEpIEFTIGRlbHRhIEZST00gZXZlbnRzIEdST1VQIEJZIGF0IE9SREVSIEJZIGF0CkNvbmN1cnJlbnQgc3RhZ2UgcnVucyAocGVhayBwZXIgaG91cik6IDsgIGF0ZGVsdGEKLSBub25lCi0gClRva2VuIGxlZGdlcjogJSBvZiBzZXNzaW9uIHRva2VucyBhdHRyaWJ1dGVkIHRvIEF0ZWxpZXIgd29yayAoc2NhbiBzdGlsbCBjYXRjaGluZyB1cCwgIE1CIHVucmVhZCkuOyBmaWd1cmVzIGJlbG93IGFyZSBwYXJ0aWFsLgpUb2tlbiBsZWRnZXI6IG5vIHJlYWRpbmdzIGluIHRoaXMgd2luZG93OyB0b2tlbiBmaWd1cmVzIGJlbG93IGFyZSB1bmF2YWlsYWJsZSwgbm90IHplcm8uUGFjZSBhbGFybSBwcm92aWRlcklkIChhY2NvdW50IGFjY291bnRLZXkpIGZpcmVkICBUYWlwZWkuIFdpbmRvdyDigJMKVG9wIHRhc2tzIGJ5IHRva2VuczpTRUxFQ1Qgci50YXNrX2lkIEFTIHRhc2tJZCwgdC50aXRsZSwgU1VNKE1BWCgwLCByLmlucHV0X3Rva2VucyAtIHIuY2FjaGVkX2lucHV0X3Rva2VucykgKyByLm91dHB1dF90b2tlbnMpIEFTIHRva2VucywKICAgIENPQUxFU0NFKHcucmV3b3JrX3JvdW5kcywgMCkgQVMgcmV3b3JrIEZST00gbW9kZWxfcmVxdWVzdHMgciBMRUZUIEpPSU4gdGFza3MgdCBPTiB0LmlkID0gci50YXNrX2lkIExFRlQgSk9JTiB3b3JrX3VuaXRzIHcgT04gdy50YXNrX2lkID0gci50YXNrX2lkCiAgICBXSEVSRSByLmF0ID4gPyBBTkQgci5hdCA8PSA/IEFORCByLnRhc2tfaWQgSVMgTk9UIE5VTEwgR1JPVVAgQlkgci50YXNrX2lkIE9SREVSIEJZIHRva2VucyBERVNDIExJTUlUID8KVG9wIHN0YWdlcyBieSB0b2tlbnM6U0VMRUNUIENPQUxFU0NFKG4ubmFtZSwgci5ub2RlX2lkKSBBUyBuYW1lLCBDT1VOVChESVNUSU5DVCByLnN0YWdlX3JlY29yZF9pZCkgQVMgcnVucywgU1VNKE1BWCgwLCByLmlucHV0X3Rva2VucyAtIHIuY2FjaGVkX2lucHV0X3Rva2VucykgKyByLm91dHB1dF90b2tlbnMpIEFTIHRva2VucwogICAgRlJPTSBtb2RlbF9yZXF1ZXN0cyByIExFRlQgSk9JTiB3b3JrZmxvd19ub2RlcyBuIE9OIG4uaWQgPSByLm5vZGVfaWQKICAgIFdIRVJFIHIuYXQgPiA/IEFORCByLmF0IDw9ID8gQU5EIHIubm9kZV9pZCBJUyBOT1QgTlVMTCBHUk9VUCBCWSBDT0FMRVNDRShuLm5hbWUsIHIubm9kZV9pZCkgT1JERVIgQlkgdG9rZW5zIERFU0MgTElNSVQgPwpDaGFuZ2UgcmVjb3JkcywgbGFzdCAyNGg6U0VMRUNUIG9jY3VycmVkX2F0IEFTIGF0LCBjYXRlZ29yeSwgdGl0bGUgRlJPTSBjaGFuZ2VfcmVjb3JkcyBXSEVSRSBvY2N1cnJlZF9hdCA+ID8gQU5EIG9jY3VycmVkX2F0IDw9ID8gT1JERVIgQlkgb2NjdXJyZWRfYXQKU2V0dGluZ3Mgc2F2ZWQsIGxhc3QgMjRoOmV4ZWN1dGlvbi1zZXR0aW5ncy5qc29ucXVvdGEtc2V0dGluZ3MuanNvbl5IAAAXAAAAdUgAABMAAAAgc2F2ZWQgbmFtZTogIG92ZXIgcnVucyBydW5zIFtjYXRlZ29yeW51bGxdIHRpdGxldGFza0lkICIiICwgcmV3b3JrIHJvdW5kcyByZXdvcmt0b2tlbnNrTVNFTEVDVCBDT0FMRVNDRShsYW5lLCAnLScpIEFTIGxhbmUsIFNVTShNQVgoMCwgaW5wdXRfdG9rZW5zIC0gY2FjaGVkX2lucHV0X3Rva2VucykgKyBvdXRwdXRfdG9rZW5zKSBBUyB0b2tlbnMgRlJPTSBtb2RlbF9yZXF1ZXN0cwogICAgV0hFUkUgYXQgPiA/IEFORCBhdCA8PSA/IEdST1VQIEJZIGxhbmUgT1JERVIgQlkgdG9rZW5zIERFU0MKVG9rZW5zIGJ5IGxhbmU6IG5vbmUgcmVjb3JkZWRTRUxFQ1QgQ09VTlQoKikgQVMgcnVucywgU1VNKG4pIEFTIHRvdGFsLCBNQVgobikgQVMgcGVhayBGUk9NICgKICAgIFNFTEVDVCBDT1VOVChESVNUSU5DVCBDQVNFIFdIRU4gZGVwdGggPiAwIFRIRU4gdGhyZWFkX2lkIEVORCkgQVMgbiBGUk9NIG1vZGVsX3JlcXVlc3RzCiAgICBXSEVSRSBhdCA+ID8gQU5EIGF0IDw9ID8gQU5EIHN0YWdlX3JlY29yZF9pZCBJUyBOT1QgTlVMTCBHUk9VUCBCWSBzdGFnZV9yZWNvcmRfaWQpClN1Yi1hZ2VudHMgcGVyIHN0YWdlIHJ1bjogbm8gc3RhZ2UgcnVucyByZWNvcmRlZCBydW5zLCBhdmVyYWdlIHRvdGFsLCBtYXggcGVha2xhbmUtU0VMRUNUIHQudGl0bGUsIENPQUxFU0NFKG4ubmFtZSwgci5ub2RlX2lkKSBBUyBub2RlLCBlLnN0YXJ0ZWRfYXQgQVMgc3RhcnRlZEF0LAogICAgICAoU0VMRUNUIENPQUxFU0NFKFNVTShNQVgoMCwgbS5pbnB1dF90b2tlbnMgLSBtLmNhY2hlZF9pbnB1dF90b2tlbnMpICsgbS5vdXRwdXRfdG9rZW5zKSwgMCkgRlJPTSBtb2RlbF9yZXF1ZXN0cyBtIFdIRVJFIG0ucm9vdF9zZXNzaW9uX2lkID0gZS5zZXNzaW9uX2lkIEFORCBtLmF0ID4gPyBBTkQgbS5hdCA8PSA/KSBBUyB0b2tlbnMsCiAgICAgIEVYSVNUUyhTRUxFQ1QgMSBGUk9NIHRhc2tfbm9kZV92aXNpdHMgdiBKT0lOIGFnZW50X2ludGVyYWN0aW9ucyBxIE9OIHEuc2NvcGVfa2luZCA9ICd3b3JrZmxvdy1zdGFnZScgQU5EIHEuc2NvcGVfaWQgPSByLnRhc2tfaWQKICAgICAgICBBTkQgcS5zY29wZV92ZXJzaW9uID0gdi5ub2RlX2lkIHx8ICc6JyB8fCB2LmFycml2ZWRfYXQgQU5EIHEuc3RhdHVzID0gJ3BlbmRpbmcnIFdIRVJFIHYuaWQgPSByLnZpc2l0X2lkKSBBUyBmb3JtUGVuZGluZwogICAgRlJPTSB0b2tlbl91c2FnZV9ldmVudHMgZSBOT1QgSU5ERVhFRCBKT0lOIHRhc2tfc3RhZ2VfcmVjb3JkcyByIE9OIHIuaWQgPSBlLnJlZl9pZCBMRUZUIEpPSU4gdGFza3MgdCBPTiB0LmlkID0gZS5zb3VyY2VfaWQKICAgIExFRlQgSk9JTiB3b3JrZmxvd19ub2RlcyBuIE9OIG4uaWQgPSByLm5vZGVfaWQKICAgIFdIRVJFIGUucm93aWQgSU4gKAogICAgICBTRUxFQ1Qgcm93aWQgRlJPTSB0b2tlbl91c2FnZV9ldmVudHMgV0hFUkUgZW5kZWRfYXQgPiA/CiAgICAgIFVOSU9OIEFMTAogICAgICBTRUxFQ1Qgcm93aWQgRlJPTSB0b2tlbl91c2FnZV9ldmVudHMgV0hFUkUgc291cmNlID0gJ3Rhc2snIEFORCBlbmRlZF9hdCBJUyBOVUxMKQogICAgICBBTkQgZS5zb3VyY2UgPSAndGFzaycgQU5EIGUuc3RhcnRlZF9hdCA8PSA/CiAgICAgIEFORCAoZS5lbmRlZF9hdCA+ID8gT1IgKGUuZW5kZWRfYXQgSVMgTlVMTCBBTkQgci5zdGF0dXMgPSAncnVubmluZycpKQogICAgT1JERVIgQlkgdG9rZW5zIERFU0MsIGUuc3RhcnRlZF9hdCwgZS5yb3dpZApPcGVuIHN0YWdlIHJ1bnMgYXQgYWxhcm06IDsgIm5vZGUgb3BlbiBzaW5jZSBzdGFydGVkQXQgaW4gd2luZG93Zm9ybVBlbmRpbmcsIGZvcm0gcGVuZGluZw==";

// src/pace.ts
var frame;
var compiled = new WebAssembly.Module(Buffer.from(wasm, "base64"));
var unavailable = () => {
  throw new Error("No quota poll in progress");
};
var noPoll = {
  select: unavailable,
  sample_time: unavailable,
  sample_usage: unavailable,
  same_account: unavailable,
  weekly_usage: unavailable,
  weekly_reset: unavailable,
  cap_percent: unavailable,
  has_account: unavailable,
  sprint: unavailable,
  report_account: unavailable,
  report_pool: unavailable
};
function eventReader(events) {
  let current;
  return {
    next_event_time() {
      const step = events.next();
      current = step.done ? void 0 : step.value;
      return current?.at ?? NaN;
    },
    delta: () => current.delta
  };
}
var noReport = {
  query: unavailable,
  advance: unavailable,
  read: unavailable,
  setting: unavailable,
  text: unavailable,
  field: unavailable,
  number: unavailable,
  bookmark: unavailable,
  count: unavailable
};
var instantiate = (events, hours, poll = noPoll, report = noReport) => new WebAssembly.Instance(compiled, {
  report,
  env: {
    ...poll,
    ...eventReader(events),
    publish: (hour, peak) => hours.push({ hour, peak }),
    at: (i) => frame.samples[i].at,
    used: (i) => frame.samples[i].usedPercent,
    has_reset: (i) => frame.samples[i].resetAtMs != null,
    reset: (i) => frame.samples[i].resetAtMs,
    prepare: (n) => {
      const { samples, usedGains } = frame;
      frame.gains = usedGains(samples.slice(0, n));
    },
    gain: (i) => frame.gains[i]?.gain ?? 0,
    elapsed: (i) => frame.gains[i]?.elapsedMs ?? 0,
    emit(at, usedPercent, recentPerHour, sustainablePerHour, ratio, coverageMs) {
      frame.reading = { at, usedPercent, recentPerHour, sustainablePerHour, ratio, coverageMs };
    }
  }
}).exports;
var pace = instantiate();
var autoStartsAt = (reset) => pace.auto_starts_at(reset);
var PACE_WINDOW_MS = pace.window();
var PACE_MIN_COVERAGE_MS = pace.minimum();
var PACE_FIRE_RATIO = pace.fire();
var PACE_CLEAR_RATIO = pace.clear();
function createPacePolicy(usedGains) {
  function evaluate(history, accountKey, now, cap, latched, exact, provider) {
    const samples = history.filter(
      (s) => (provider == null || s.providerId === provider) && !!pace.accept(s.accountKey === accountKey, s.connected, typeof s.usedPercent === "number" ? s.usedPercent : NaN, s.at, now)
    );
    if (provider == null) samples.sort((a, b) => a.at - b.at);
    const previous = frame;
    const instance = previous ? instantiate() : pace;
    frame = { samples, usedGains, gains: [] };
    try {
      const status = instance.decide(samples.length, cap, latched, exact, now);
      if (status === -1) return void 0;
      if (status === 2) return { active: false, reading: null, overCap: true };
      return { active: status === 1, reading: frame.reading };
    } catch (error) {
      if (instance === pace) pace = instantiate();
      throw error;
    } finally {
      frame = previous;
    }
  }
  function paceAt(samples, providerId, accountKey, at, cap = automationCapPercent(providerId)) {
    return evaluate(samples, accountKey, at, cap, false, true)?.reading ?? null;
  }
  function paceVerdict(samples, providerId, accountKey, now, latched, cap = automationCapPercent(providerId), orderedPoll = false) {
    return evaluate(samples, accountKey, now, cap, latched, false, orderedPoll ? providerId : void 0);
  }
  const paceKey = (providerId, accountKey) => `${providerId}:${accountKey}:pace`;
  function paceMessage(reading) {
    const rate = (value) => value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
    return `\u8FD1 3 \u5C0F\u6642\u6BCF\u5C0F\u6642\u7528\u6389 ${rate(reading.recentPerHour)}%\uFF0C\u662F\u53EF\u6301\u7E8C\u901F\u5EA6\uFF08\u6BCF\u5C0F\u6642 ${rate(reading.sustainablePerHour)}%\uFF09\u7684 ${rate(reading.ratio)} \u500D\u3002\u65B0\u7684\u81EA\u52D5\u5DE5\u4F5C\u5148\u66AB\u505C\uFF0C\u57F7\u884C\u4E2D\u7684\u4E0D\u53D7\u5F71\u97FF\u3002`;
  }
  return { paceKey, paceAt, paceVerdict, paceMessage };
}
var timeLabel = (at) => new Date(at).toLocaleString("zh-TW", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
function unreadableMessage(error, minutes) {
  const reason = /憑證已過期|token_expired/i.test(error ?? "") ? "\u767B\u5165\u6191\u8B49\u5DF2\u904E\u671F" : /信任|trust this folder|Quick safety check/i.test(error ?? "") ? "\u8CC7\u6599\u593E\u672A\u5B8C\u6210\u4FE1\u4EFB" : /尚未登入|not logged in|\/login/i.test(error ?? "") ? "\u5E33\u865F\u5C1A\u672A\u767B\u5165" : "\u672A\u53D6\u5F97\u7528\u91CF";
  return `\u5DF2\u9023\u7E8C ${minutes} \u5206\u9418\u8B80\u4E0D\u5230\u984D\u5EA6\uFF1A${reason}\u3002\u6253\u958B\u984D\u5EA6\u67E5\u770B\u8655\u7406\u65B9\u5F0F\u3002`;
}
function chronological(history) {
  let previous = -Infinity;
  for (const sample of history) {
    if (sample.at < previous) return history.filter((s) => !Number.isNaN(s.at)).sort((a, b) => a.at - b.at);
    if (!Number.isNaN(sample.at)) previous = sample.at;
  }
  return history;
}
function createObservationPolicy(usedGains) {
  const { paceKey, paceMessage, paceVerdict } = createPacePolicy(usedGains);
  function quotaObservations(snapshot, settings, now = Date.now(), history = [], latched = /* @__PURE__ */ new Set()) {
    const out = [];
    let provider;
    let samples;
    const usage = (connected, used) => connected && typeof used === "number" ? used : NaN;
    const instance = instantiate(void 0, void 0, {
      select(i) {
        provider = snapshot.providers[i];
        samples ??= chronological(history);
        return !provider.closing;
      },
      sample_time: (i) => samples[i].providerId === provider.id ? samples[i].at : NaN,
      sample_usage: (i) => usage(samples[i].connected, samples[i].usedPercent),
      same_account: (i) => !!samples[i].accountKey && samples[i].accountKey === provider.accountKey,
      weekly_usage: () => usage(provider.connected, provider.weekly?.usedPercent),
      weekly_reset: () => typeof provider.weekly?.resetAtMs === "number" ? provider.weekly.resetAtMs : NaN,
      cap_percent: () => providerCap(provider),
      has_account: () => !!provider.accountKey,
      sprint: () => !!provider.sprint?.active,
      report_account(since, unreadable, releaseAll, releaseOther, eligible, pace2, lowUsage, lowRemaining, surplus) {
        const { id, name: accountName, accountKey, error } = provider;
        const episodeAtMs = Number.isNaN(since) ? void 0 : since;
        const empty = { accountName, usedPercent: null, remainingPercent: null, resetAtMs: null };
        out.push({
          ...empty,
          key: id + ":unreadable",
          rule: "unreadable",
          active: !!unreadable,
          episodeAtMs,
          message: unreadableMessage(error, Math.floor((now - (episodeAtMs ?? now)) / 6e4))
        });
        const key = paceKey(id, accountKey);
        for (const latch of latched) {
          if (latch.startsWith(id + ":") && latch.endsWith(":pace") && (releaseAll || releaseOther && latch !== key))
            out.push({ ...empty, key: latch, rule: "pace", active: false });
        }
        if (!eligible) return;
        const { usedPercent, resetAtMs } = provider.weekly;
        const details = { accountName, usedPercent, remainingPercent: 100 - usedPercent, resetAtMs };
        if (pace2) {
          const verdict = paceVerdict(samples, id, accountKey, now, latched.has(key), providerCap(provider), true);
          if (verdict) out.push({
            ...details,
            key,
            rule: "pace",
            active: verdict.active,
            episodeAtMs: now,
            ...verdict.reading ? { message: paceMessage(verdict.reading) } : {}
          });
        }
        const flags = { lowUsage, lowRemaining, surplus };
        for (const rule of Object.keys(flags))
          out.push({ ...details, key: id + ":" + accountKey + ":" + rule, rule, active: !!flags[rule] });
      },
      report_pool(percent, reset, exhaust, coverageMs, active) {
        const nextReset = Number.isNaN(reset) ? null : reset;
        const exhaustAt = Number.isNaN(exhaust) ? null : exhaust;
        out.push({
          key: "pool:poolLow",
          accountName: "\u6240\u6709\u5E33\u865F",
          rule: "poolLow",
          active: !!active,
          usedPercent: null,
          remainingPercent: percent,
          resetAtMs: nextReset,
          exhaustAtMs: exhaustAt,
          episodeAtMs: nextReset ?? now,
          message: `\u53EF\u7528\u81EA\u52D5\u5316\u984D\u5EA6\u5269 ${Math.round(percent)}%` + (exhaustAt == null ? "\u3002" : `\uFF1B\u7167\u8FD1 ${Math.round(coverageMs / 36e5 * 10) / 10} \u5C0F\u6642\u7684\u7528\u91CF\uFF0C\u7D04 ${timeLabel(exhaustAt)} \u7528\u5B8C\u3002`) + (nextReset == null ? "" : `\u6700\u65E9 ${timeLabel(nextReset)} \u91CD\u8A2D\u3002`)
        });
      }
    });
    instance.observe(
      now,
      snapshot.checkedAt,
      snapshot.providers.length,
      history.length,
      settings.lowUsageEnabled ? settings.lowUsagePercent : NaN,
      settings.lowRemainingEnabled ? settings.lowRemainingPercent : NaN,
      settings.surplusEnabled ? settings.surplusPercent : NaN,
      settings.leadHours,
      settings.lowRemainingEnabled
    );
    return out;
  }
  function quotaNotices(snapshot, settings, now = Date.now(), history = []) {
    return quotaObservations(snapshot, settings, now, history).filter((item) => item.active).map(({ active: _, episodeAtMs: __, ...notice }) => notice);
  }
  return { quotaObservations, quotaNotices };
}
function renderSnapshot({ alarm, db, timeZone, settingModifiedAt, ledgerCoverage }) {
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const formats = [String, (n) => n.toFixed(1), Math.round, Math.ceil, clock.format];
  const ledger = ledgerCoverage(alarm.since - PACE_WINDOW_MS, alarm.since);
  let cursor, row = alarm;
  function close() {
    const current = cursor;
    cursor = void 0;
    current?.return?.();
  }
  const chunks = [], parts = [];
  function flush() {
    chunks.push(parts.join(""));
    parts.length = 0;
  }
  function append(text) {
    if (parts.push(text) >= 512) flush();
  }
  let bookmark = 0;
  const literals = /* @__PURE__ */ new Map();
  function literal(ptr, size) {
    const id = ptr + size * 4294967296;
    let value = literals.get(id);
    if (value === void 0) {
      value = Buffer.from(instance.memory.buffer, ptr, size).toString("utf8");
      literals.set(id, value);
    }
    return value;
  }
  const instance = instantiate(void 0, void 0, noPoll, {
    query(ptr, size, args, count) {
      close();
      const statement = db.prepare(literal(ptr, size));
      const params = new Float64Array(instance.memory.buffer, args, count);
      cursor = (statement.iterate ? statement.iterate(...params) : statement.all(...params))[Symbol.iterator]();
    },
    advance() {
      const step = cursor.next();
      row = step.value;
      return !step.done;
    },
    read: (ptr, size) => row[literal(ptr, size)],
    setting(ptr, size) {
      try {
        return settingModifiedAt(literal(ptr, size));
      } catch {
        return NaN;
      }
    },
    text: (ptr, size) => append(literal(ptr, size)),
    field: (ptr, size, fallback, length) => append(String(row[literal(ptr, size)] ?? literal(fallback, length))),
    number: (value, format) => append(String(formats[format](value))),
    bookmark() {
      flush();
      bookmark = chunks.length;
      chunks.push("");
    },
    count: (n) => {
      chunks[bookmark] = String(n);
    }
  });
  try {
    instance.report(alarm.since, ledger.coverage ?? NaN, ledger.scanPending, ledger.scanBacklogBytes, ledger.met);
    flush();
    return chunks.join("");
  } finally {
    close();
  }
}

// src/index.ts
var quotaPolicy = {
  contractVersion: 1,
  autoStartsAt,
  observations: ({ snapshot, settings, now, history, latched, usedGains }) => createObservationPolicy(usedGains).quotaObservations(snapshot, settings, now, history, latched).map((item) => ({
    ...item,
    title: `${item.accountName} \xB7 ${{ lowRemaining: "\u5269\u9918\u984D\u5EA6\u504F\u4F4E", lowUsage: "\u7528\u91CF\u504F\u4F4E", surplus: "\u91CD\u8A2D\u524D\u5C1A\u6709\u5269\u9918\u984D\u5EA6", unreadable: "\u8B80\u4E0D\u5230\u984D\u5EA6", poolLow: "\u81EA\u52D5\u5316\u984D\u5EA6\u5FEB\u7528\u5B8C", pace: "\u984D\u5EA6\u6D88\u8017\u904E\u5FEB" }[item.rule]}`,
    message: item.message ?? `\u5DF2\u4F7F\u7528 ${item.usedPercent ?? "\u2014"}%\uFF0C\u5269\u9918 ${item.remainingPercent ?? "\u2014"}%\u3002`
  })),
  cause: renderSnapshot
};
function activate(context) {
  context.features.register("quota-policy", quotaPolicy);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  activate,
  quotaPolicy
});
