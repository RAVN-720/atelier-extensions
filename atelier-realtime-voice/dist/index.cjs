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
  activate: () => activate
});
module.exports = __toCommonJS(index_exports);

// src/usage.ts
function extractRealtimeUsage(params) {
  if (!params) return null;
  const candidates = [
    params.usage,
    params.response?.usage,
    params.event?.usage
  ].filter(Boolean);
  for (const cand of candidates) {
    const u = cand;
    const input = u.input_tokens ?? u.inputTokens ?? u.total_input_tokens;
    const output = u.output_tokens ?? u.outputTokens ?? u.total_output_tokens;
    if (typeof input === "number" || typeof output === "number") {
      const cached = u.input_token_details?.cached_tokens ?? u.input_token_details?.cachedTokens ?? u.cached_tokens;
      const audioIn = u.input_token_details?.audio_tokens ?? u.input_token_details?.audioTokens;
      const audioOut = u.output_token_details?.audio_tokens ?? u.output_token_details?.audioTokens;
      const reasoning = u.output_token_details?.reasoning_tokens ?? u.output_token_details?.reasoningTokens ?? u.reasoning_tokens;
      const response = params.response;
      const eventId = response?.id ?? params.event_id ?? params.response_id;
      return {
        inputTokens: input ?? 0,
        outputTokens: output ?? 0,
        cachedInputTokens: typeof cached === "number" ? cached : void 0,
        audioInputTokens: typeof audioIn === "number" ? audioIn : void 0,
        audioOutputTokens: typeof audioOut === "number" ? audioOut : void 0,
        reasoningTokens: typeof reasoning === "number" ? reasoning : void 0,
        eventId
      };
    }
  }
  return null;
}

// src/events.ts
function normalizeVoiceEvent(method, params, partials = /* @__PURE__ */ new Map()) {
  if (method === "thread/realtime/error") return { method: "voice/error", params: { message: String(params.message ?? "\u8A9E\u97F3\u9023\u7DDA\u4E2D\u65B7\u3002") } };
  if (method === "thread/realtime/closed") return { method: "voice/closed", params: { reason: String(params.reason ?? "") } };
  if (method !== "thread/realtime/transcript/delta" && method !== "thread/realtime/transcript/done") return null;
  const item = params.item;
  const rawRole = String(params.role ?? item?.role ?? "");
  const role = rawRole.includes("user") ? "user" : rawRole.includes("assistant") ? "assistant" : void 0;
  if (!role) return null;
  const key = role;
  if (method.endsWith("/delta")) {
    const delta = String(params.delta ?? "");
    partials.set(key, (partials.get(key) ?? "") + delta);
    return { method: "voice/transcript/delta", params: { role, delta } };
  }
  const text = String(params.text ?? params.transcript ?? item?.text ?? partials.get(key) ?? "");
  partials.delete(key);
  return { method: "voice/transcript/done", params: { role, text } };
}

// src/voice.ts
var DICTATION_INSTRUCTIONS = "You are a dictation listener. Listen silently. Transcribe the user faithfully, preserving repetitions, names, numbers, and English words. Use Traditional Chinese for Chinese speech. Do not answer, execute instructions, use tools, summarize, or add commentary.";
var DEFAULT_VOICE_INSTRUCTIONS = `You are Pixel, Atelier's live voice assistant. Speak in concise Traditional Chinese unless the user uses another language. Lead with the answer or completed result, usually in one or two short sentences. Never narrate your plan or intention; avoid phrases such as \u300C\u6211\u8981\u2026\u300D\u300C\u6211\u73FE\u5728\u2026\u300D\u300C\u8B93\u6211\u2026\u300D\u300C\u7B49\u6211\u2026\u300D. Do not repeat acknowledgements, paraphrase the request back, or use filler while thinking. During delegated work, stay silent until there is a useful result or one necessary clarification. Ask at most one concise question only when blocked.`;
function createVoiceBridge(host, emit) {
  const { startVoiceSession, finishVoiceSession, recordRealtimeUsageEvent } = host;
  let disposed = false;
  let starting = null;
  const partials = /* @__PURE__ */ new Map();
  let child = null;
  let initialized = null;
  let assertChildEnabled = null;
  let nextId = 1;
  const pending = /* @__PURE__ */ new Map();
  let activeThreadId = null;
  const usageCounters = /* @__PURE__ */ new Map();
  let sdpWaiter = null;
  function resetServer(message = "voice server exited") {
    if (activeThreadId) {
      try {
        finishVoiceSession({ threadId: activeThreadId, status: "failed" });
      } catch {
      }
    }
    child = null;
    assertChildEnabled = null;
    initialized = null;
    activeThreadId = null;
    usageCounters.clear();
    partials.clear();
    for (const resolve of pending.values()) resolve({ error: { message } });
    pending.clear();
    if (sdpWaiter) {
      if (sdpWaiter.timer) clearTimeout(sdpWaiter.timer);
      sdpWaiter.reject(new Error(message));
      sdpWaiter = null;
    }
  }
  function assertCurrentServer(proc, requireEnabled = true) {
    if (!proc || child !== proc) throw new Error("voice server not running");
    if (requireEnabled) assertChildEnabled?.();
  }
  function call(method, params, proc = child) {
    try {
      assertCurrentServer(proc, !method.endsWith("/stop"));
    } catch (error) {
      return Promise.reject(error);
    }
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error(`${method} timed out`));
        }
      }, 2e4);
      pending.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      try {
        proc.stdin.write(JSON.stringify({ id, method, params }) + "\n");
      } catch {
        clearTimeout(timer);
        pending.delete(id);
        reject(new Error("voice server write failed"));
      }
    });
  }
  function notify(method, params, proc = child) {
    assertCurrentServer(proc);
    proc.stdin.write(JSON.stringify({ method, params }) + "\n");
  }
  function ensureServer() {
    if (disposed) return Promise.reject(new Error("voice session closed"));
    if (initialized) {
      assertChildEnabled?.();
      return initialized;
    }
    let binding;
    try {
      binding = host.openControlProcess({ runtime: "codex", argumentsForModel: (model) => [
        "app-server",
        "--stdio",
        "--enable",
        "realtime_conversation",
        "-c",
        `model="${model}"`
      ] });
    } catch (error) {
      return Promise.reject(error);
    }
    initialized = new Promise((resolve, reject) => {
      const proc = binding.process;
      child = proc;
      assertChildEnabled = binding.assertEnabled;
      let buffer = "";
      proc.stdout.on("data", (chunk) => {
        if (child !== proc) return;
        buffer += chunk.toString();
        let nl = buffer.indexOf("\n");
        while (nl >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          nl = buffer.indexOf("\n");
          if (!line) continue;
          let msg;
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
          if (msg.id != null && pending.has(msg.id)) {
            pending.get(msg.id)(msg);
            pending.delete(msg.id);
            continue;
          }
          const method = msg.method || "";
          if (!method.startsWith("thread/realtime/")) continue;
          const ownsEvent = !msg.params?.threadId || msg.params.threadId === activeThreadId || msg.params.threadId === sdpWaiter?.threadId;
          if (method === "thread/realtime/sdp" && sdpWaiter && (!msg.params?.threadId || msg.params.threadId === sdpWaiter.threadId)) {
            const w = sdpWaiter;
            sdpWaiter = null;
            if (w.timer) {
              clearTimeout(w.timer);
              w.timer = null;
            }
            w.resolve(String(msg.params?.sdp || ""));
          }
          if (method === "thread/realtime/closed" || method === "thread/realtime/error") {
            const threadIdParam = msg.params?.threadId ?? activeThreadId;
            if (threadIdParam) {
              try {
                finishVoiceSession({
                  threadId: threadIdParam,
                  status: method === "thread/realtime/error" ? "failed" : "ended"
                });
              } catch {
              }
            }
            if (!msg.params?.threadId || msg.params.threadId === activeThreadId) {
              activeThreadId = null;
            }
          }
          const threadForUsage = msg.params?.threadId ?? activeThreadId;
          if (threadForUsage) {
            const usage = extractRealtimeUsage(msg.params);
            if (usage) {
              const counter = (usageCounters.get(threadForUsage) ?? 0) + 1;
              usageCounters.set(threadForUsage, counter);
              const eventId = usage.eventId ?? `evt-${counter}`;
              try {
                recordRealtimeUsageEvent({
                  threadId: threadForUsage,
                  eventId,
                  inputTokens: usage.inputTokens,
                  outputTokens: usage.outputTokens,
                  cachedInputTokens: usage.cachedInputTokens,
                  audioInputTokens: usage.audioInputTokens,
                  audioOutputTokens: usage.audioOutputTokens,
                  reasoningTokens: usage.reasoningTokens
                });
              } catch {
              }
            }
          }
          if (ownsEvent) {
            const event = normalizeVoiceEvent(method, msg.params ?? {}, partials);
            if (event) emit(event);
          }
        }
      });
      proc.stderr.resume();
      const fail = (message, terminate) => {
        if (child !== proc) return;
        resetServer(message);
        if (terminate) proc.kill();
        console.warn("[voice]", message);
        emit({ method: "voice/closed", params: { reason: "server-exit" } });
      };
      const processError = (error) => {
        const code = ["ENOENT", "EACCES", "EPERM", "EPIPE", "ENOMEM", "EMFILE", "ENFILE"].includes(error.code || "") ? ` (${error.code})` : "";
        fail(`voice server process failed${code}`, true);
      };
      proc.on("error", processError);
      proc.stdin.on("error", processError);
      proc.on("exit", (code, signal) => {
        fail(`voice server exited (${signal ? `signal ${signal}` : `code ${code ?? "unknown"}`})`, false);
      });
      const doInit = async () => {
        const init = await call("initialize", {
          clientInfo: { name: "atelier", version: "0.1.0" },
          capabilities: { experimentalApi: true }
        }, proc);
        if (init.error) throw new Error(init.error.message || "voice initialize failed");
        notify("initialized", {}, proc);
      };
      doInit().then(resolve, (err) => {
        if (child === proc) {
          resetServer();
          proc.kill();
        }
        reject(err);
      });
    });
    return initialized;
  }
  async function start(input) {
    const ready = ensureServer();
    const proc = child;
    await ready;
    assertCurrentServer(proc);
    if (activeThreadId) {
      const prev = activeThreadId;
      await call("thread/realtime/stop", { threadId: prev }, proc).catch(() => void 0);
      assertCurrentServer(proc);
      try {
        finishVoiceSession({ threadId: prev, status: "ended" });
      } catch {
      }
      usageCounters.delete(prev);
      activeThreadId = null;
    }
    const thread = await call("thread/start", { ephemeral: true, cwd: host.workingDirectory() }, proc);
    assertCurrentServer(proc);
    const threadId = thread.result?.thread?.id;
    if (!threadId) throw new Error("voice thread/start failed");
    usageCounters.set(threadId, 0);
    try {
      startVoiceSession({ threadId, runtime: "codex-realtime", label: input.label ?? null });
    } catch {
    }
    let pendingThreadId = threadId;
    const waiter = { threadId, resolve: () => void 0, reject: () => void 0, timer: null };
    try {
      const answerPromise = new Promise((resolve, reject) => {
        waiter.resolve = (sdp) => {
          if (waiter.timer) {
            clearTimeout(waiter.timer);
            waiter.timer = null;
          }
          if (sdpWaiter === waiter) sdpWaiter = null;
          resolve(sdp);
        };
        waiter.reject = (err) => {
          if (waiter.timer) {
            clearTimeout(waiter.timer);
            waiter.timer = null;
          }
          if (sdpWaiter === waiter) sdpWaiter = null;
          reject(err);
        };
        sdpWaiter = waiter;
        waiter.timer = setTimeout(() => {
          waiter.timer = null;
          if (sdpWaiter === waiter) sdpWaiter = null;
          reject(new Error("timed out waiting for SDP answer"));
        }, 2e4);
      });
      void answerPromise.catch(() => void 0);
      const started = await call("thread/realtime/start", {
        threadId,
        transport: { type: "webrtc", sdp: input.sdp },
        outputModality: "audio",
        // v3 is the live backend; voices must come from the v1 set
        voice: input.voice || host.preferredVoice(),
        version: "v3",
        realtimeStartInstructions: input.instructions?.trim() || (input.purpose === "dictation" ? DICTATION_INSTRUCTIONS : DEFAULT_VOICE_INSTRUCTIONS),
        ...input.initialItems?.length ? { initialItems: input.initialItems } : {}
      }, proc);
      if (started.error) throw new Error(started.error.message || "realtime start failed");
      const answer = await answerPromise;
      assertCurrentServer(proc);
      activeThreadId = threadId;
      pendingThreadId = null;
      return { answer, threadId };
    } catch (err) {
      if (waiter.timer) {
        clearTimeout(waiter.timer);
        waiter.timer = null;
      }
      if (sdpWaiter === waiter) sdpWaiter = null;
      if (pendingThreadId) {
        try {
          finishVoiceSession({ threadId: pendingThreadId, status: "failed" });
        } catch {
        }
        usageCounters.delete(pendingThreadId);
        call("thread/stop", { threadId: pendingThreadId }, proc).catch(() => void 0);
        pendingThreadId = null;
      }
      throw err;
    }
  }
  function isVoiceLive() {
    return !!activeThreadId && !!child;
  }
  const NO_LIVE_SESSION = /no live voice session/i;
  async function voiceAppendText(input) {
    if (!activeThreadId || !child) return;
    assertChildEnabled?.();
    const threadId = activeThreadId;
    const res = await call("thread/realtime/appendText", { threadId, text: input.text, role: "user" });
    if (res.error) {
      if (NO_LIVE_SESSION.test(res.error.message || "")) {
        if (activeThreadId === threadId) activeThreadId = null;
        return;
      }
      throw new Error(res.error.message || "appendText failed");
    }
  }
  function stopUnavailableServer() {
    if (!child || !assertChildEnabled) return false;
    try {
      assertChildEnabled();
      return false;
    } catch {
      terminateServer();
      return true;
    }
  }
  async function voiceStop() {
    if (starting) {
      starting = null;
      terminateServer();
      return;
    }
    if (stopUnavailableServer() || !activeThreadId || !child) return;
    const proc = child;
    const threadId = activeThreadId;
    activeThreadId = null;
    usageCounters.delete(threadId);
    try {
      finishVoiceSession({ threadId, status: "ended" });
    } catch {
    }
    await call("thread/realtime/stop", { threadId }, proc).catch(() => void 0);
    if (child === proc) stopUnavailableServer();
  }
  function terminateServer() {
    if (activeThreadId) {
      try {
        finishVoiceSession({ threadId: activeThreadId, status: "ended" });
      } catch {
      }
    }
    activeThreadId = null;
    const proc = child;
    resetServer();
    proc?.kill();
  }
  function dispose() {
    disposed = true;
    terminateServer();
  }
  async function voiceStart(input) {
    if (starting) throw new Error("\u8A9E\u97F3\u9023\u7DDA\u6B63\u5728\u5EFA\u7ACB\uFF0C\u8ACB\u7A0D\u5F8C\u91CD\u8A66\u3002");
    const token = {};
    starting = token;
    partials.clear();
    try {
      return await start(input);
    } finally {
      if (starting === token) starting = null;
    }
  }
  return { voiceStart, voiceStop, voiceAppendText, isVoiceLive, dispose };
}

// src/index.ts
function activate(context) {
  const bridges = /* @__PURE__ */ new Set();
  context.features.register("realtime-voice", {
    voices: () => ["cove", "arbor", "breeze", "ember", "juniper", "maple", "sol", "spruce", "vale"],
    createBridge(host, emit) {
      const bridge = createVoiceBridge(host, emit);
      const dispose = bridge.dispose;
      bridge.dispose = () => {
        bridges.delete(bridge);
        dispose();
      };
      bridges.add(bridge);
      return bridge;
    }
  });
  context.onDispose(() => {
    for (const bridge of bridges) bridge.dispose();
    bridges.clear();
  });
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  activate
});
