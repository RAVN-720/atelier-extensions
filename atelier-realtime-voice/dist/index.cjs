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

// src/voice.ts
var import_node_string_decoder = require("node:string_decoder");

// src/protocol-wasm.json
var wasm = "AGFzbQEAAAABIQVgA39/fwF/YAZ/f39/f38Bf2AAAX9gAX8Bf2ACf38BfwMIBwABAAIAAwQEBQFwAQEBBQMBAAEGFgN/AUGAgAQLfwBBgIAEC38AQYCABAsHiAEKBm1lbW9yeQIADWFwcGVuZF9yZXN1bHQAAAhkaXNwYXRjaAABBWV2ZW50AAIPcnBjX2RlYWRsaW5lX21zAAMPdHJhbnNjcmlwdF9zbG90AAQFdXNhZ2UABRF2b2ljZV9pbnN0cnVjdGlvbgAGCl9fZGF0YV9lbmQDAQtfX2hlYXBfYmFzZQMCCtIHBw4AIAJBAiABG0EAIAAbC6cCAQR/IAQgAUEBc3IhBgJAAkACQAJAAkAgA0UNACAGIAUgAkEBcyIHcXEhCCAAQX9qQQJPDQJBwABBACAGGyEFQQEhCSAGIAdxIgcNA0EUQRRBBCAHGyAAQQFGGyAFciEFDAELQQAhCUEAIQhBACEFIABBf2pBAUsNA0EUQQQgAEEBRhshBUEAIQgLIAVBCHIgBSAGGyAFIAIbIQVBASEJDAILQQAhCUHAAEEAIAQbIgUgBUHAACAHGyABGyEFDAELIAVBNHIhBQsgBUECciAFIAgbIAUgAEEFRhshBQJAAkACQCABRQ0AAkACQCAEDQAgCA0CDAELIAIgCHINAQsgAyAJckEBRw0CIAVBIHFFDQIMAQsgAyAJckUNAQsgBUEBciEFCyAFC0sBAX9BACEDAkACQAJAAkACQCAAQX9qDgQAAAECBAsgAA8LIAENASACDQEMAgsgAQ0AIAJFDQELIABBAXQgAUEBc3JBfWohAwsgAwsGAEGgnAELEwBBAEEBQQJBAyACGyABGyAAGwuhBAEEfwJAAkACQCAAQQNxRQ0AQQAhAUEBIQIMAQsCQCAAQQxxRQ0AQQIhAkECIQEMAQsCQCAAQTBxRQ0AQQQhAUEDIQIMAQtBACEBQQAhAgwBCyAAIAF2QQNxQQJGIQELAkACQAJAIABBwAFxRQ0AQQYhA0GAASEEDAELAkAgAEGABnFFDQBBCCEDQaABIQQMAQsgAEGAGHFFDQFBCiEDQcABIQQLIAQgAnIhAiABIAAgA3ZBA3FBAkZyIQELAkACQAJAIABBgOAAcUUNAEEMIQNBgDghBAwBCwJAIABBgIADcUUNAEEOIQNBgMAAIQQMAQsgAEGAgAxxRQ0BQRAhA0GAyAAhBAsgACADdkEDcUECRw0AIAQgAnIhAgsCQAJAAkAgAEGAgDBxRQ0AQRIhA0GAgBQhBAwBCyAAQYCAwAFxRQ0BQRQhA0GAgBYhBAsgACADdkEDcUECRw0AIAQgAnIhAgtBgICABiEEAkACQAJAIABBgICABnFFDQBBFiEDDAELIABBgICAGHFFDQFBGCEDQYCAwAYhBAsgACADdkEDcUECRw0AIAQgAnIhAgsCQAJAAkAgAEGAgIDgAHFFDQBBGiEDQYCAgOABIQQMAQsCQCAAQYCAgIADcUUNAEEcIQNBgICA8AEhBAwBCyAAQYCAgIAESQ0BQR4hA0GAgICAAiEECyAAIAN2QQNxQQJHDQAgBCACciECCyACQQAgARsLDgBBAEEBQQIgARsgABsL";

// src/voice.ts
var protocol = new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(wasm, "base64"))).exports;
var methods = ["thread/realtime/error", "thread/realtime/closed", "thread/realtime/transcript/delta", "thread/realtime/transcript/done", "thread/realtime/sdp"];
var CLIENT = 1;
var ANSWER = 2;
var TERMINAL = 4;
var CLEAR_ACTIVE = 8;
var FAILED = 16;
var CANCEL_START = 32;
var COUNT_CURRENT = 64;
var deadline = protocol.rpc_deadline_ms();
function ignoreLateError() {
}
function normalizeVoiceEvent(method, params, partials = /* @__PURE__ */ new Map()) {
  const key = methods.indexOf(method) + 1;
  const item = params.item;
  const raw = key === 3 || key === 4 ? String(params.role ?? item?.role ?? "") : "";
  const action = protocol.event(key, raw.includes("user"), raw.includes("assistant"));
  if (!action) return null;
  if (action <= 2) {
    partials.clear();
    return action === 1 ? { method: "voice/error", params: { message: String(params.message ?? "\u8A9E\u97F3\u9023\u7DDA\u4E2D\u65B7\u3002") } } : { method: "voice/closed", params: { reason: String(params.reason ?? "") } };
  }
  const role = action % 2 ? "user" : "assistant";
  if (action <= 4) {
    const delta = String(params.delta ?? "");
    partials.set(role, (partials.get(role) ?? "") + delta);
    return { method: "voice/transcript/delta", params: { role, delta } };
  }
  const slot = protocol.transcript_slot(params.text != null, params.transcript != null, item?.text != null);
  const text = slot === 3 ? String(partials.get(role) ?? "") : String([params.text, params.transcript, item?.text][slot]);
  partials.delete(role);
  return { method: "voice/transcript/done", params: { role, text } };
}
function extractRealtimeUsage(params) {
  if (!params) return null;
  const response = params.response;
  for (const candidate of [params.usage, response?.usage, params.event?.usage]) {
    if (!candidate) continue;
    const u = candidate;
    const input = candidate.input_token_details;
    const output = candidate.output_token_details;
    const values = [
      u.input_tokens,
      u.inputTokens,
      u.total_input_tokens,
      u.output_tokens,
      u.outputTokens,
      u.total_output_tokens,
      input?.cached_tokens,
      input?.cachedTokens,
      u.cached_tokens,
      input?.audio_tokens,
      input?.audioTokens,
      output?.audio_tokens,
      output?.audioTokens,
      output?.reasoning_tokens,
      output?.reasoningTokens,
      u.reasoning_tokens
    ];
    let tags = 0;
    for (let i = 0; i < values.length; i++) {
      const value = values[i];
      if (value != null) tags |= (typeof value === "number" ? 2 : 1) << i * 2;
    }
    const picks = protocol.usage(tags);
    if (!picks) continue;
    const field = (slot) => values[(picks >>> slot * 5 & 31) - 1];
    return {
      inputTokens: field(0) ?? 0,
      outputTokens: field(1) ?? 0,
      cachedInputTokens: field(2),
      audioInputTokens: field(3),
      audioOutputTokens: field(4),
      reasoningTokens: field(5),
      eventId: response?.id ?? params.event_id ?? params.response_id
    };
  }
  return null;
}
var DICTATION_INSTRUCTIONS = "You are a dictation listener. Listen silently. Transcribe the user faithfully, preserving repetitions, names, numbers, and English words. Use Traditional Chinese for Chinese speech. Do not answer, execute instructions, use tools, summarize, or add commentary.";
var DEFAULT_VOICE_INSTRUCTIONS = `You are Pixel, Atelier's live voice assistant. Speak in concise Traditional Chinese unless the user uses another language. Lead with the answer or completed result, usually in one or two short sentences. Never narrate your plan or intention; avoid phrases such as \u300C\u6211\u8981\u2026\u300D\u300C\u6211\u73FE\u5728\u2026\u300D\u300C\u8B93\u6211\u2026\u300D\u300C\u7B49\u6211\u2026\u300D. Do not repeat acknowledgements, paraphrase the request back, or use filler while thinking. During delegated work, stay silent until there is a useful result or one necessary clarification. Ask at most one concise question only when blocked.`;
function createVoiceBridge(host, emit) {
  const { startVoiceSession, finishVoiceSession, recordRealtimeUsageEvent } = host;
  let disposed = false;
  let starting = null;
  const partials = /* @__PURE__ */ new Map();
  let child = null;
  let releaseInput;
  let initialized = null;
  let assertChildEnabled = null;
  let nextId = 1;
  const pending = /* @__PURE__ */ new Map();
  let activeThreadId = null;
  let meter = null;
  let lateEvents = 0;
  function releaseThread(threadId) {
    if (meter?.threadId === threadId) {
      meter = null;
      partials.clear();
    }
  }
  let sdpWaiter = null;
  function waitForAnswer() {
    const { promise, resolve, reject } = Promise.withResolvers();
    const timer = setTimeout(() => fail(new Error("timed out waiting for SDP answer")), deadline);
    function detach() {
      clearTimeout(timer);
      if (sdpWaiter === waiter) sdpWaiter = null;
    }
    function fail(error) {
      detach();
      reject(error);
    }
    void promise.catch(() => void 0);
    const waiter = { promise, fail, detach, answer(sdp) {
      detach();
      resolve(sdp);
    } };
    return waiter;
  }
  function resetServer(message = "voice server exited") {
    if (activeThreadId) {
      try {
        finishVoiceSession({ threadId: activeThreadId, status: "failed" });
      } catch {
      }
    }
    releaseInput?.();
    releaseInput = void 0;
    child = null;
    assertChildEnabled = null;
    initialized = null;
    activeThreadId = null;
    meter = null;
    partials.clear();
    for (const resolve of pending.values()) resolve({ error: { message } });
    pending.clear();
    sdpWaiter?.fail(new Error(message));
  }
  function assertCurrentServer(proc, requireEnabled = true) {
    if (!proc || child !== proc) throw new Error("voice server not running");
    if (requireEnabled) assertChildEnabled?.();
  }
  function trackReply(id, method, resolve, reject) {
    const timer = setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`${method} timed out`));
    }, deadline);
    pending.set(id, (message) => {
      clearTimeout(timer);
      resolve(message);
    });
    return timer;
  }
  function call(method, params, proc = child) {
    try {
      assertCurrentServer(proc, !method.endsWith("/stop"));
    } catch (error) {
      return Promise.reject(error);
    }
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = trackReply(id, method, resolve, reject);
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
      const utf8 = new import_node_string_decoder.StringDecoder("utf8");
      const pieces = [];
      const receive = (chunk) => {
        let start2 = 0;
        while (child === proc && start2 < chunk.length) {
          const nl = chunk.indexOf(10, start2);
          if (nl < 0) {
            const tail = utf8.write(chunk.subarray(start2));
            if (tail) pieces.push(tail);
            return;
          }
          const fragment = utf8.write(chunk.subarray(start2, nl + 1));
          start2 = nl + 1;
          if (pieces.length) pieces.push(fragment);
          const line = (pieces.length ? pieces.join("") : fragment).trim();
          pieces.length = 0;
          if (!line) continue;
          let msg;
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
          if (!msg || typeof msg !== "object") continue;
          if (msg.id != null && pending.has(msg.id)) {
            pending.get(msg.id)(msg);
            pending.delete(msg.id);
            continue;
          }
          const method = msg.method || "";
          if (typeof method !== "string" || !method.startsWith("thread/realtime/")) continue;
          const id = msg.params?.threadId;
          const route = protocol.dispatch(methods.indexOf(method) + 1, !!id, !!activeThreadId, !!meter, id === meter?.threadId, !!sdpWaiter);
          if (route & ANSWER) sdpWaiter.answer(String(msg.params?.sdp || ""));
          const threadId = route & COUNT_CURRENT ? meter.threadId : id;
          if (route & CANCEL_START) sdpWaiter?.fail(new Error("voice session closed"));
          if (threadId && route & TERMINAL) {
            try {
              finishVoiceSession({ threadId, status: route & FAILED ? "failed" : "ended" });
            } catch {
            }
          }
          if (route & CLEAR_ACTIVE) activeThreadId = null;
          if (threadId) {
            const usage = extractRealtimeUsage(msg.params);
            if (usage) {
              const counter = route & COUNT_CURRENT ? ++meter.count : null;
              const eventId = usage.eventId ?? (counter === null ? `evt-late-${++lateEvents}` : `evt-${counter}`);
              try {
                recordRealtimeUsageEvent({ threadId, ...usage, eventId });
              } catch {
              }
            }
            if (route & TERMINAL) releaseThread(threadId);
          }
          if (route & CLIENT) {
            const event = normalizeVoiceEvent(method, msg.params ?? {}, partials);
            if (event) emit(event);
          }
        }
      };
      proc.stdout.on("data", receive);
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
      const onExit = (code, signal) => {
        fail(`voice server exited (${signal ? `signal ${signal}` : `code ${code ?? "unknown"}`})`, false);
      };
      proc.on("exit", onExit);
      releaseInput = () => {
        pieces.length = 0;
        proc.stdout.removeListener("data", receive);
        proc.removeListener("exit", onExit);
        proc.on("error", ignoreLateError);
        proc.stdin.on("error", ignoreLateError);
        proc.removeListener("error", processError);
        proc.stdin.removeListener("error", processError);
      };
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
  function instructions(input) {
    const custom = input.instructions?.trim() ?? "";
    return [custom, DICTATION_INSTRUCTIONS, DEFAULT_VOICE_INSTRUCTIONS][protocol.voice_instruction(!!custom, input.purpose === "dictation")];
  }
  function submitStart(proc, threadId, input) {
    return call("thread/realtime/start", {
      threadId,
      transport: { type: "webrtc", sdp: input.sdp },
      outputModality: "audio",
      // v3 is the live backend; voices must come from the v1 set
      voice: input.voice || host.preferredVoice(),
      version: "v3",
      realtimeStartInstructions: instructions(input),
      ...input.initialItems?.length ? { initialItems: input.initialItems } : {}
    }, proc);
  }
  async function start(request) {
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
      releaseThread(prev);
      activeThreadId = null;
    }
    const thread = await call("thread/start", { ephemeral: true, cwd: host.workingDirectory() }, proc);
    assertCurrentServer(proc);
    const threadId = thread.result?.thread?.id;
    if (!threadId) throw new Error("voice thread/start failed");
    partials.clear();
    const session = { threadId, count: 0 };
    meter = session;
    try {
      startVoiceSession({ threadId, runtime: "codex-realtime", label: request.input.label ?? null });
    } catch {
    }
    const waiter = waitForAnswer();
    sdpWaiter = waiter;
    try {
      const submitted = submitStart(proc, threadId, request.input);
      request.input = void 0;
      const started = await submitted;
      if (started.error) throw new Error(started.error.message || "realtime start failed");
      const answer = await waiter.promise;
      assertCurrentServer(proc);
      if (meter !== session) throw new Error("voice session closed");
      activeThreadId = threadId;
      return { answer, threadId };
    } catch (err) {
      waiter.detach();
      if (meter === session || proc !== child) {
        try {
          finishVoiceSession({ threadId, status: "failed" });
        } catch {
        }
      }
      if (meter === session) releaseThread(threadId);
      call("thread/stop", { threadId }, proc).catch(() => void 0);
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
    return settleAppend(threadId, call("thread/realtime/appendText", { threadId, text: input.text, role: "user" }));
  }
  async function settleAppend(threadId, reply) {
    const { error } = await reply;
    const action = protocol.append_result(!!error, !!error && NO_LIVE_SESSION.test(error.message || ""), activeThreadId === threadId);
    if (action === 1) {
      activeThreadId = null;
      releaseThread(threadId);
    }
    if (action === 2) throw new Error(error.message || "appendText failed");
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
    releaseThread(threadId);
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
  function voiceStart(input) {
    if (starting) return Promise.reject(new Error("\u8A9E\u97F3\u9023\u7DDA\u6B63\u5728\u5EFA\u7ACB\uFF0C\u8ACB\u7A0D\u5F8C\u91CD\u8A66\u3002"));
    const token = {};
    starting = token;
    partials.clear();
    return start({ input }).finally(() => {
      if (starting === token) starting = null;
    });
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
