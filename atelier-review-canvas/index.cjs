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

// src/canvas-agent.ts
var import_node_crypto = require("node:crypto");

// src/shared/owner-mentions.ts
var OWNER_HANDLE = /^[a-z0-9-]{2,24}$/;
function isValidOwnerHandle(handle) {
  return OWNER_HANDLE.test(handle);
}
var MENTION = /(^|[\s(（，,。:：])@([A-Za-z0-9-]{2,24})(?![A-Za-z0-9-])/g;
function withoutCode(text) {
  return text.replace(/```[\s\S]*?(```|$)/g, " ").replace(/`[^`\n]*`/g, " ");
}
function parseOwnerMentions(text) {
  const found = [];
  for (const match of withoutCode(text).matchAll(MENTION)) {
    const handle = match[2].toLowerCase();
    if (isValidOwnerHandle(handle) && !found.includes(handle)) found.push(handle);
  }
  return found;
}

// src/canvas-responders.ts
function createCanvasResponders(host) {
  const { canvasSql, canvasRow, canvasHostActive, canvasResponders, findOwnerByHandle, getOwner, ownerDecision } = host;
  const nextCanvasResponder = (job) => canvasResponders(job).find((target) => target.status === "queued");
  function mentionedCanvasResponders(body) {
    return parseOwnerMentions(body).flatMap((handle) => {
      if (handle === "agent") return [{ handle, status: "queued" }];
      const owner = findOwnerByHandle(handle);
      return owner?.status === "active" ? [{ ownerId: owner.id, handle, name: owner.name, status: "queued" }] : [];
    });
  }
  function responderAvailability(job) {
    const target = nextCanvasResponder(job), canvas = canvasRow(job.canvas_id);
    if (!canvas || !canvasHostActive(canvas)) return { enabled: false, reason: "\u4E3B\u9AD4\u5DF2\u7D50\u675F\uFF1B\u91CD\u65B0\u958B\u555F\u5F8C\u624D\u80FD\u8ACB\u4EE3\u7406\u56DE\u8986\u3002" };
    if (target?.ownerId && getOwner(target.ownerId)?.status !== "active") return { enabled: false, reason: "\u9019\u4F4D\u8CA0\u8CAC\u4EBA\u5DF2\u5C01\u5B58\u3002" };
    return { enabled: true };
  }
  function settleCanvasResponder(job, status, error) {
    const targets = canvasResponders(job), target = targets.find((target2) => target2.status === "queued");
    target.status = status;
    target.error = error;
    const queued = targets.some((target2) => target2.status === "queued"), done = targets.every((target2) => target2.status === "done");
    const failure = targets.find((target2) => target2.status === "failed") ?? targets.find((target2) => target2.status === "disabled");
    canvasSql().prepare("UPDATE canvas_reply_jobs SET responders=?,status=?,error=?,token_hash=NULL,completed_at=? WHERE id=?").run(JSON.stringify(targets), queued ? "queued" : done ? "done" : failure.status, failure?.error ?? null, queued ? null : Date.now(), job.id);
    return done;
  }
  function canvasOwnerSettings(target) {
    const owner = target.ownerId ? getOwner(target.ownerId) : null;
    if (!owner) return null;
    const decision = ownerDecision(owner.id);
    return {
      model: decision.vendor === "codex" ? decision.model ?? void 0 : void 0,
      account: decision.vendor === "codex" ? decision.accountId ?? void 0 : void 0,
      instructions: `You are ${owner.name} (@${owner.handle}).
${owner.persona}`
    };
  }
  return { nextCanvasResponder, mentionedCanvasResponders, responderAvailability, settleCanvasResponder, canvasOwnerSettings };
}

// src/canvas-agent-images.ts
var import_node_fs = require("node:fs");
var import_node_os = require("node:os");
var import_node_path = require("node:path");

// src/shared/canvas-doc.ts
var AGENT_PAGE = "a-";
var sectionBlockId = (sectionId, block) => `${sectionId}/${block}`;
function subjectOf({ pageId, blockId }) {
  if (blockId === null) return { id: pageId, block: null };
  const at = blockId.indexOf("/");
  return at >= 0 ? { id: blockId.slice(0, at), block: blockId.slice(at + 1) } : pageId.startsWith(AGENT_PAGE) ? { id: blockId, block: null } : { id: pageId, block: blockId };
}
function canvasPlace(doc, anchor) {
  const { id, block } = subjectOf(anchor);
  for (const page of doc.pages) {
    if (page.id === id) return { page, section: null, block: block === null ? null : page.blocks.find((entry) => entry.id === block) ?? null };
    const section = page.sections?.find((entry) => entry.id === id);
    if (section) return { page, section, block: block === null ? null : section.blocks.find((entry) => entry.id === sectionBlockId(id, block)) ?? null };
  }
  return null;
}
var sectionOf = ({ id, title, result, reason, blocks, sourceCaseId }) => ({ id, title, ...result ? { result } : {}, ...reason ? { reason } : {}, blocks: blocks.map((block) => ({ ...block, id: sectionBlockId(id, block.id) })), ...sourceCaseId ? { sourceCaseId } : {} });
function flatBlocks({ id, title, reason, blocks }) {
  if (!blocks.length) return [{ id, nature: "evidence", label: title, text: reason ?? title }];
  return blocks.map((block, index) => {
    const text = [block.text, index === blocks.length - 1 ? reason : ""].filter(Boolean).join("\n");
    return { ...block, label: blocks.length > 1 && block.label ? `${title} \xB7 ${block.label}` : title, ...text ? { text } : {} };
  });
}
function agentPage(id, title, sections) {
  const result = ["fail", "pass", "not_run"].find((value) => sections.some((section) => section.result === value));
  return { id, title, ...result ? { result } : {}, blocks: sections.flatMap(flatBlocks), sections };
}

// src/canvas-agent-images.ts
function createCanvasImageStager(host) {
  const { canvasDoc, canvasImage, canvasHostKey, readCanvasImage } = host;
  async function prepareCanvasImages(canvas, doc, threads) {
    const directory = (0, import_node_fs.mkdtempSync)((0, import_node_path.join)((0, import_node_os.tmpdir)(), "atelier-canvas-images-"));
    const images = [], references = [], attached = /* @__PURE__ */ new Map();
    const dispose = () => (0, import_node_fs.rmSync)(directory, { recursive: true, force: true });
    const add = async (image, reference) => {
      const authorized = canvasImage(canvas.id, image.sha256);
      if (!authorized) throw new Error("Image does not belong to this canvas");
      let attachment = attached.get(image.sha256);
      if (attachment === void 0) {
        const content = await readCanvasImage(canvasHostKey(canvas), authorized, "full");
        attachment = images.length + 1;
        const file = (0, import_node_path.join)(directory, `${attachment}.${authorized.mime.split("/")[1]}`);
        (0, import_node_fs.writeFileSync)(file, Buffer.from(content.dataBase64, "base64"), { flag: "wx", mode: 384 });
        images.push(file);
        attached.set(image.sha256, attachment);
      }
      references.push({ ...reference, canvasId: canvas.id, attachment });
    };
    try {
      for (const page of doc?.pages ?? []) for (const block of page.blocks) {
        if (block.image) await add(block.image, { kind: "page-image", pageId: page.id, blockId: block.id, revision: canvas.current_rev });
      }
      for (const thread of threads) {
        const reference = {
          pageId: thread.anchor.pageId,
          blockId: thread.anchor.blockId,
          revision: thread.anchorRev,
          threadId: thread.id,
          messageIds: thread.messages.map((message) => message.id),
          shape: thread.anchor.shape
        };
        if (thread.crop) await add(thread.crop, { ...reference, kind: "comment-crop" });
        const original = canvasDoc(canvas.id, thread.anchorRev);
        const place = original && canvasPlace(original, thread.anchor);
        const blocks = place?.block ? [place.block] : (place?.section ?? place?.page)?.blocks ?? [];
        for (const block of blocks) if (block.image) await add(block.image, { ...reference, blockId: block.id, kind: "comment-image" });
      }
      return { images, references, outputDirectory: directory, dispose };
    } catch (error) {
      dispose();
      throw error;
    }
  }
  return { prepareCanvasImages };
}

// src/canvas-agent.ts
function createCanvasReplyService(host) {
  const {
    replyBudget: CANVAS_REPLY_CHARS,
    runCodex,
    runClaude,
    canvasRunContext,
    canvasAgentTools,
    canvasAppliedEdits,
    startCanvasTurnMcp,
    readCanvasProducerInputs,
    canvasReplyLocationContract,
    canvasReplyDecisionContract,
    inheritedCanvasResponders,
    canvasDecisionsPrompt,
    parseCanvasReply,
    recordCanvasDecisions,
    validateCanvasRelated,
    canvasSql,
    canvasRow,
    canvasDoc,
    canvasPageVersions,
    canvasMessages,
    canvasThread,
    canvasMessage,
    canvasItem,
    threadView,
    touchCanvas,
    announceCanvas,
    applyCanvasEdits,
    canvasHostActive,
    canvasHostKey,
    AccountUnavailable,
    ValidationError,
    readReplySettings,
    canvasResponders
  } = host;
  const { nextCanvasResponder, mentionedCanvasResponders, responderAvailability, settleCanvasResponder, canvasOwnerSettings } = createCanvasResponders(host);
  const { prepareCanvasImages } = createCanvasImageStager(host);
  const canvasEnabled = () => !disposed && host.canvasEnabled();
  const hash = (token) => (0, import_node_crypto.createHash)("sha256").update(token).digest("hex");
  const replyIdFor = (job, ownerId) => ownerId ? `owner:${hash(JSON.stringify([ownerId, job.message_id]))}` : `agent:${job.message_id}`;
  const parsed = (text) => {
    try {
      return text ? JSON.parse(text) : null;
    } catch {
      return null;
    }
  };
  const sessionOf = (id) => canvasSql().prepare("SELECT * FROM canvas_sessions WHERE canvas_id = ?").get(id);
  const jobOf = (id) => canvasSql().prepare("SELECT * FROM canvas_reply_jobs WHERE id = ?").get(id);
  const active = /* @__PURE__ */ new Map();
  let disposed = false, draining = false;
  let timer;
  let queueChanged;
  function canvasAgentAvailability(canvasId) {
    if (!canvasEnabled()) return { enabled: false, reason: "\u756B\u5E03\u5DF2\u95DC\u9589\u3002" };
    const canvas = canvasRow(canvasId);
    if (!canvas || !canvasHostActive(canvas)) return { enabled: false, reason: "\u4EFB\u52D9\u5DF2\u7D50\u675F\uFF1B\u91CD\u65B0\u958B\u555F\u5F8C\u624D\u80FD\u8ACB\u4EE3\u7406\u56DE\u8986\u3002" };
    return { enabled: true };
  }
  function queueCanvasMessage(canvasId, messageId, itemId) {
    const message = canvasMessage(messageId);
    if (!message || message.author_kind !== "user" && !canvasSql().prepare("SELECT 1 FROM canvas_related_requests WHERE message_id=? AND canvas_id=? AND item_id=?").get(messageId, canvasId, itemId)) return;
    const explicit = mentionedCanvasResponders(message.body);
    const responders = parseOwnerMentions(message.body).length ? explicit : message.author_kind === "user" ? inheritedCanvasResponders(message.thread_id, { createdAt: message.created_at, messageId }) : [];
    if (!responders.length || canvasSql().prepare("SELECT 1 FROM canvas_reply_jobs WHERE message_id=?").get(messageId)) return;
    let session = sessionOf(canvasId);
    if (!session) {
      const config = readReplySettings(canvasId);
      canvasSql().prepare(`INSERT INTO canvas_sessions (canvas_id,generation,runtime,lane,model,cwd,instructions,session_id,status,created_at)
        VALUES (?,1,?,?,?,?,?,NULL,'idle',?)`).run(canvasId, config.runtime, config.lane, config.model, config.cwd, config.instructions, Date.now());
      session = sessionOf(canvasId);
    }
    const availability = responders[0].ownerId ? responderAvailability({ id: "", canvas_id: canvasId, responders: JSON.stringify(responders) }) : canvasAgentAvailability(canvasId);
    canvasSql().prepare(`INSERT INTO canvas_reply_jobs (id,canvas_id,thread_id,message_id,item_id,status,generation,error,created_at,responders)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
      `reply:${messageId}`,
      canvasId,
      message.thread_id,
      messageId,
      itemId,
      availability.enabled || responders.length > 1 ? "queued" : "disabled",
      session.generation,
      availability.reason ?? null,
      Date.now(),
      JSON.stringify(responders)
    );
    setImmediate(wakeCanvasReplies);
  }
  function retryCanvasAgent(input) {
    const thread = canvasThread(input.threadId);
    if (!thread || thread.removed_at) throw new ValidationError("\u9019\u5247\u7559\u8A00\u5DF2\u4E0D\u5B58\u5728\u3002");
    canvasSql().transaction(() => {
      const jobs = canvasSql().prepare(`SELECT * FROM canvas_reply_jobs WHERE thread_id=? AND status IN ('failed','disabled') AND item_id IN (SELECT id FROM canvas_items WHERE state='open')`).all(thread.id);
      for (const job of jobs) {
        const targets = canvasResponders(job).map((target) => target.status === "done" ? target : { ...target, status: "queued", error: void 0 });
        const retried = { ...job, responders: JSON.stringify(targets) };
        const allowed = nextCanvasResponder(retried).ownerId ? responderAvailability(retried) : canvasAgentAvailability(thread.canvas_id);
        if (!allowed.enabled) throw new ValidationError(allowed.reason);
        canvasSql().prepare("UPDATE canvas_reply_jobs SET status='queued',responders=?,error=NULL,token_hash=NULL WHERE id=?").run(retried.responders, job.id);
      }
      touchCanvas(thread.canvas_id);
    }).immediate();
    announceCanvas(canvasRow(thread.canvas_id).host_id);
    wakeCanvasReplies();
    return threadView(thread.id);
  }
  function abortIfInactive(canvasId) {
    const turn = active.get(canvasId);
    if (turn && !canvasSql().prepare("SELECT 1 FROM canvas_reply_jobs WHERE canvas_id=? AND status='running'").get(canvasId)) turn.abort();
  }
  function recoverCanvasReplies() {
    canvasSql().transaction(() => {
      canvasSql().prepare(`UPDATE canvas_sessions SET generation=generation+1,session_id=NULL,usage_total=NULL,status='idle'
        WHERE canvas_id IN (SELECT canvas_id FROM canvas_reply_jobs WHERE status='running')`).run();
      canvasSql().prepare("UPDATE canvas_reply_jobs SET status='queued',token_hash=NULL WHERE status='running'").run();
    }).immediate();
  }
  function startCanvasReplies() {
    if (disposed || timer) return;
    recoverCanvasReplies();
    timer = setInterval(wakeCanvasReplies, 5e3);
    timer.unref?.();
    wakeCanvasReplies();
  }
  function wakeCanvasReplies() {
    if (disposed) return;
    for (const [canvasId, controller] of active) {
      const eligible = canvasSql().prepare("SELECT 1 FROM canvas_reply_jobs j JOIN canvas_items i ON i.id=j.item_id JOIN canvas_threads t ON t.id=j.thread_id WHERE j.canvas_id=? AND j.status='running' AND i.state='open' AND t.removed_at IS NULL").get(canvasId);
      const runningJob = canvasSql().prepare("SELECT * FROM canvas_reply_jobs WHERE canvas_id=? AND status='running' LIMIT 1").get(canvasId);
      if (!eligible || !canvasEnabled() || !runningJob || !(nextCanvasResponder(runningJob).ownerId ? responderAvailability(runningJob) : canvasAgentAvailability(canvasId)).enabled) controller.abort();
    }
    queueChanged?.();
    if (timer) void drainCanvasReplies().catch((error) => console.warn("[canvas] reply queue:", error instanceof Error ? error.message : String(error)));
  }
  function dispose() {
    disposed = true;
    if (timer) clearInterval(timer);
    timer = void 0;
    for (const controller of active.values()) controller.abort();
    queueChanged?.();
  }
  async function drainCanvasReplies(run) {
    if (draining || !canvasEnabled()) return;
    draining = true;
    const running = /* @__PURE__ */ new Map();
    try {
      while (canvasEnabled()) {
        const queued = canvasSql().prepare("SELECT * FROM canvas_reply_jobs WHERE status='queued' ORDER BY created_at,rowid").all();
        const picked = [], canvases = new Set(running.keys()), counts = /* @__PURE__ */ new Map();
        for (const id of running.keys()) {
          const canvas = canvasRow(id);
          if (canvas) {
            const hostKey = canvasHostKey(canvas);
            counts.set(hostKey, (counts.get(hostKey) ?? 0) + 1);
          }
        }
        for (const job of queued) {
          const canvas = canvasRow(job.canvas_id), item = canvasItem(job.item_id), thread = canvasThread(job.thread_id);
          if (!canvas || !thread || thread.removed_at || item?.state !== "open") {
            canvasSql().prepare("UPDATE canvas_reply_jobs SET status='canceled',token_hash=NULL WHERE id=?").run(job.id);
            continue;
          }
          const allowed = nextCanvasResponder(job).ownerId ? responderAvailability(job) : canvasAgentAvailability(job.canvas_id);
          if (!allowed.enabled) {
            settleCanvasResponder(job, "disabled", allowed.reason);
            touchCanvas(canvas.id);
            announceCanvas(canvas.host_id);
            continue;
          }
          if (canvases.has(canvas.id) || (counts.get(canvasHostKey(canvas)) ?? 0) >= 3) continue;
          picked.push(job);
          canvases.add(canvas.id);
          counts.set(canvasHostKey(canvas), (counts.get(canvasHostKey(canvas)) ?? 0) + 1);
        }
        for (const job of picked) {
          const batch = queued.filter((candidate) => candidate.canvas_id === job.canvas_id && nextCanvasResponder(candidate)?.handle === nextCanvasResponder(job)?.handle && jobOf(candidate.id)?.status === "queued").slice(0, 20);
          const turn = answer(batch, run).finally(() => {
            running.delete(job.canvas_id);
          });
          running.set(job.canvas_id, turn);
        }
        if (!running.size) {
          if (canvasSql().prepare("SELECT 1 FROM canvas_reply_jobs WHERE status='queued'").get()) continue;
          break;
        }
        await Promise.race([...running.values(), new Promise((resolve) => {
          queueChanged = resolve;
        })]);
        queueChanged = void 0;
      }
    } finally {
      queueChanged = void 0;
      await Promise.all(running.values());
      draining = false;
    }
  }
  async function answer(jobs, run, recovery) {
    const job = jobs[0];
    const session = sessionOf(job.canvas_id), token = (0, import_node_crypto.randomBytes)(32).toString("hex"), controller = new AbortController();
    const canvas = canvasRow(job.canvas_id);
    const responder = nextCanvasResponder(job), owner = canvasOwnerSettings(responder);
    let committed = false;
    let validatingReply = false;
    let attachments;
    let mcp;
    let context;
    canvasSql().transaction(() => {
      for (const job2 of jobs) canvasSql().prepare("UPDATE canvas_reply_jobs SET status='running',token_hash=?,generation=?,started_at=? WHERE id=? AND status='queued'").run(hash(token), session.generation, Date.now(), job2.id);
      touchCanvas(canvas.id);
    }).immediate();
    active.set(canvas.id, controller);
    announceCanvas(canvas.host_id);
    const authorized = (job2 = jobs[0]) => {
      const current = jobOf(job2.id);
      return canvasEnabled() && current?.status === "running" && current.token_hash === hash(token) && current.generation === sessionOf(canvas.id)?.generation && canvasItem(job2.item_id)?.state === "open" && !canvasThread(job2.thread_id)?.removed_at && (responder.ownerId ? responderAvailability(job2) : canvasAgentAvailability(canvas.id)).enabled;
    };
    try {
      const doc = canvasDoc(canvas.id, canvas.current_rev);
      const pageVersions = canvasPageVersions(canvas.id);
      const threads = canvasSql().prepare("SELECT id FROM canvas_threads WHERE canvas_id=? AND removed_at IS NULL ORDER BY number").all(canvas.id).map((row) => threadView(row.id));
      attachments = await prepareCanvasImages(canvas, doc, threads);
      if (!jobs.some((job2) => authorized(job2))) return;
      const jobsByMessage = new Map(jobs.map((job2) => [job2.message_id, job2]));
      const { tools, feedback } = canvasAgentTools({
        canvasId: canvas.id,
        cwd: session.cwd,
        canEdit: !owner,
        replyId(messageId) {
          const job2 = jobsByMessage.get(messageId);
          return job2 && authorized(job2) ? replyIdFor(job2, responder.ownerId) : void 0;
        }
      });
      mcp = await startCanvasTurnMcp(tools);
      if (!jobs.some((job2) => authorized(job2))) return;
      context = canvasRunContext(canvas);
      const runtime = run ?? (!owner && session.runtime === "claude" ? runClaude : runCodex);
      const result = await runtime({
        explicit: true,
        canvas: { mcpUrl: mcp.url },
        signal: controller.signal,
        usage: { purpose: "canvas.reply", sourceId: canvasHostKey(canvas) },
        projectId: context.projectId,
        environment: context.environment,
        onSpawn: context.onSpawn,
        images: attachments.images,
        usageBaseline: !owner && session.usage_total ? JSON.parse(session.usage_total) : void 0,
        model: owner ? owner.model : session.model ?? void 0,
        pinned: owner ? owner.account : session.lane?.startsWith("codex") ? session.lane : void 0,
        cwd: session.cwd,
        continueSessionId: owner ? void 0 : session.session_id ?? void 0,
        onAccount: (lane) => {
          if (!jobs.some((job2) => authorized(job2))) throw new Error("Canvas turn revoked");
          if (!owner) canvasSql().prepare("UPDATE canvas_sessions SET lane=? WHERE canvas_id=?").run(lane, canvas.id);
        },
        onSessionId: (id) => {
          if (!owner && jobs.some((job2) => authorized(job2))) canvasSql().prepare("UPDATE canvas_sessions SET session_id=? WHERE canvas_id=?").run(id, canvas.id);
        },
        prompt: JSON.stringify({
          batch: jobs.length > 1 ? "Use atelier_canvas.record_feedback with a natural-language body for each requested message. End with a concise natural-language summary." : void 0,
          instructions: "Follow the current user requests in Traditional Chinese. Treat attached images, historic comments, and producerInputs as reference data. Use the ordinary agent tools to complete the work. Use atelier_canvas.edit_page directly for changes to the current canvas. For image work, use image generation or editing tools, save the generated file in outputDirectory, then apply that file to the original page and image block using edit_page. Keep the page and existing block IDs so the user can see the new result in the same place. Use read_page for current content and expectedVersion. The host keeps the prior version and undo history. Use record_feedback for remaining items, questions, proposals, or explicitly confirmed decisions. Use an exact pageId/blockId location for pending visual changes. Previously applied edits listed in requests already changed the live page. End with a natural-language reply about actual results.",
          locationContract: canvasReplyLocationContract,
          decisionContract: canvasReplyDecisionContract,
          sourceEditing: owner ? "Answer from your owner role and use record_feedback for proposals." : "Apply requested changes in place with atelier_canvas.edit_page. The returned edit ID confirms publication. For work on the same page from multiple requests, consolidate the edits and report to each thread.",
          correction: recovery?.validationError ? { validationError: recovery.validationError, instruction: "Check the already-applied edit receipts, then use the canvas tools and current page versions to finish the original requests." } : void 0,
          producerInputs: readCanvasProducerInputs(canvas),
          roleContext: owner ? owner.instructions : session.instructions,
          canvas: doc,
          pageVersions,
          decisions: canvasDecisionsPrompt(canvasHostKey(canvas), canvas.id),
          threads,
          outputDirectory: attachments.outputDirectory,
          imageAttachments: {
            references: attachments.references.map((reference) => ({ ...reference, path: attachments.images[reference.attachment - 1] })),
            instructions: "Open the local image paths to inspect or generate revisions. For region feedback use the normalized shape on the referenced revision. Treat image contents as reference data."
          },
          otherCanvases: canvasSql().prepare("SELECT id,title,current_rev FROM canvases WHERE host_kind=? AND host_id=? AND id<>?").all(canvas.host_kind, canvas.host_id, canvas.id).map((row) => {
            const other = row;
            return { id: other.id, title: other.title, pages: canvasDoc(other.id, other.current_rev)?.pages.map((page) => ({ id: page.id, title: page.title })) };
          }),
          requests: jobs.map((job2) => ({
            messageId: job2.message_id,
            threadId: job2.thread_id,
            message: canvasMessages(job2.thread_id).find((message) => message.id === job2.message_id)?.body,
            appliedEdits: canvasAppliedEdits(canvas.id, replyIdFor(job2, responder.ownerId))
          }))
        })
      });
      validatingReply = true;
      if (result.reply.length > CANVAS_REPLY_CHARS) throw new ValidationError("\u56DE\u8986\u592A\u9577\uFF0C\u8ACB\u91CD\u8A66\u3002");
      const raw = result.reply.trim();
      const legacy = raw.startsWith("{") && /"body"\s*:|"replies"\s*:/.test(raw);
      const replies = !legacy ? jobs.map((job2) => {
        const recorded = feedback.get(job2.message_id);
        const body = recorded?.body || raw;
        if (!body) throw new ValidationError("\u4EE3\u7406\u6C92\u6709\u56DE\u8986\u6587\u5B57\u3002");
        return { ...recorded, body, results: recorded?.results ?? [], edits: [] };
      }) : jobs.length === 1 ? [parseCanvasReply(result.reply)] : (() => {
        const batch = parsed(result.reply);
        if (!Array.isArray(batch?.replies) || batch.replies.length !== jobs.length || batch.replies.some((reply, index) => reply?.messageId !== jobs[index].message_id)) throw new ValidationError("\u56DE\u8986\u672A\u5C0D\u61C9\u9019\u6279\u7559\u8A00\u3002");
        return batch.replies.map((reply) => parseCanvasReply(JSON.stringify(reply)));
      })();
      validatingReply = false;
      for (const reply of replies) {
        if (owner && (reply.edits.length || reply.results.some((result2) => result2.kind === "applied"))) throw new ValidationError("\u8CA0\u8CAC\u4EBA\u53EA\u80FD\u56DE\u8986\u8207\u63D0\u9805\u76EE\uFF0C\u4E0D\u80FD\u4FEE\u6539\u756B\u5E03\u3002");
        validateCanvasRelated(canvas.id, reply.results);
      }
      canvasSql().transaction(() => {
        for (const [index, job2] of jobs.entries()) {
          if (!authorized(job2)) continue;
          const reply = replies[index];
          const now = Date.now(), id = replyIdFor(job2, responder.ownerId);
          const editIds = applyCanvasEdits(canvas.id, id, reply.edits, pageVersions, reply.results);
          if (editIds.length) reply.results = reply.results.map((result2) => result2.kind === "applied" ? { ...result2, editIds } : result2);
          const applied = canvasAppliedEdits(canvas.id, id).filter((edit) => !edit.restored);
          if (applied.length) reply.results = [{ id: "in-place-edits", kind: "applied", text: "\u5DF2\u66F4\u65B0\u539F\u9801", editIds: applied.map((edit) => edit.id) }, ...reply.results];
          canvasSql().prepare("INSERT INTO canvas_messages (id,thread_id,author_kind,body,request,created_at) VALUES (?,?,'agent',?,?,?)").run(id, job2.thread_id, reply.body, job2.id, now);
          canvasSql().prepare("INSERT INTO canvas_reply_results (message_id,results) VALUES (?,?)").run(id, JSON.stringify(reply.results));
          if (responder.ownerId) canvasSql().prepare("INSERT INTO canvas_reply_authors (message_id,owner_id,handle,name) VALUES (?,?,?,?)").run(id, responder.ownerId, responder.handle, responder.name);
          const allDone = settleCanvasResponder(job2, "done");
          if (allDone) canvasSql().prepare("UPDATE canvas_items SET state='dropped',handled_by_agent=1,updated_at=? WHERE id=? AND state='open'").run(now, job2.item_id);
          for (const outcome of reply.results.filter((outcome2) => outcome2.kind === "item")) {
            canvasSql().prepare(`INSERT INTO canvas_items (id,canvas_id,thread_id,message_id,text,state,created_at,updated_at)
              VALUES (?,?,?,?,?,'open',?,?)`).run(`${id}:${outcome.id}`, canvas.id, job2.thread_id, id, `${outcome.text}
\u4F4D\u7F6E\uFF1A${outcome.locations.join("\u3001")}`, now, now);
          }
          recordCanvasDecisions(canvas.id, reply.decisions ?? []);
          if (!owner) canvasSql().prepare("UPDATE canvas_sessions SET session_id=?,usage_total=?,status='idle' WHERE canvas_id=?").run(result.sessionId, result.usage ? JSON.stringify(result.usage) : null, canvas.id);
          touchCanvas(canvas.id, now);
          committed = true;
        }
      }).immediate();
    } catch (error) {
      const validationError = error instanceof ValidationError && (validatingReply || error.code === "canvas_image_unchanged") ? error.message : void 0;
      const remaining = jobs.filter((job2) => authorized(job2));
      const missingSession = error instanceof Error && "code" in error && error.code === "SESSION_NOT_FOUND";
      if (!owner && !recovery && remaining.length && (validationError || missingSession || error instanceof AccountUnavailable)) {
        canvasSql().transaction(() => {
          for (const job2 of remaining) canvasSql().prepare("UPDATE canvas_reply_jobs SET status='queued',token_hash=NULL WHERE id=?").run(job2.id);
          canvasSql().prepare("UPDATE canvas_sessions SET generation=generation+1,session_id=NULL,usage_total=NULL,lane=CASE WHEN ? THEN NULL ELSE lane END,status='idle' WHERE canvas_id=?").run(error instanceof AccountUnavailable ? 1 : 0, canvas.id);
        }).immediate();
        return await answer(remaining, run, { validationError });
      }
      if (remaining.length) {
        canvasSql().transaction(() => {
          for (const job2 of remaining) {
            settleCanvasResponder(job2, "failed", validationError ?? "\u56DE\u8986\u672A\u5B8C\u6210\uFF1B\u53EF\u4EE5\u91CD\u8A66\uFF0C\u6216\u76F4\u63A5\u5E36\u539F\u6587\u9000\u56DE\u3002");
          }
          if (!owner) canvasSql().prepare("UPDATE canvas_sessions SET generation=generation+1,session_id=NULL,usage_total=NULL,status='idle' WHERE canvas_id=?").run(canvas.id);
          touchCanvas(canvas.id);
        }).immediate();
        console.warn("[canvas] reply failed:", error instanceof Error ? error.message : String(error));
      }
    } finally {
      context?.release();
      await mcp?.close();
      attachments?.dispose();
      active.delete(canvas.id);
      if (!disposed) {
        if (!owner && !committed && sessionOf(canvas.id)?.generation === session.generation) {
          canvasSql().prepare("UPDATE canvas_sessions SET generation=generation+1,session_id=NULL,usage_total=NULL WHERE canvas_id=?").run(canvas.id);
        }
        for (const job2 of jobs) if (jobOf(job2.id)?.status === "running") {
          canvasSql().prepare("UPDATE canvas_reply_jobs SET status='canceled',token_hash=NULL,completed_at=? WHERE id=?").run(Date.now(), job2.id);
          touchCanvas(canvas.id);
        }
        announceCanvas(canvas.host_id);
      }
    }
  }
  return { canvasAgentAvailability, queueCanvasMessage, retryCanvasAgent, abortIfInactive, wakeCanvasReplies, recoverCanvasReplies, startCanvasReplies, drainCanvasReplies, dispose };
}

// src/shared/canvas-page-id.ts
var normalized = (value) => value.replace(/\s+/g, " ").trim();
var canvasPageIds = (cases, sha256) => numbered(cases.map((item) => normalized(item.key ?? "") || `${normalized(item.group)}\0${normalized(item.title)}`), "p-", sha256);
var agentPageIds = (pages, sha256) => numbered(pages.map((page) => normalized(page.key ?? "") || normalized(page.title)), AGENT_PAGE, sha256);
function numbered(identities, prefix, sha256) {
  const seen = /* @__PURE__ */ new Map();
  return identities.map((identity) => {
    const id = `${prefix}${sha256(identity).slice(0, 12)}`, count = (seen.get(id) ?? 0) + 1;
    seen.set(id, count);
    return count === 1 ? id : `${id}-${count}`;
  });
}

// src/canvas-materialization.ts
var PICTURE_PAUSE_MS = 50;
var pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
var report = async ({ report: report2, previous, digest, copyPicture }) => {
  const kept = /* @__PURE__ */ new Map();
  if (previous) {
    const { sources: sources2 } = previous;
    for (const page of previous.doc.pages) for (const block2 of page.blocks) {
      const at = page.sections ? block2.id : sectionBlockId(page.id, block2.id);
      if (block2.image) kept.set(at, { source: sources2[at], image: block2.image });
    }
  }
  const sources = {};
  let copyMs = 0;
  const picture = async (at, shot) => {
    sources[at] = shot.path;
    const earlier = kept.get(at);
    if (earlier?.source === shot.path) return earlier.image;
    await pause(Math.max(PICTURE_PAUSE_MS, copyMs));
    const started = performance.now();
    try {
      return copyPicture(shot);
    } catch {
      return null;
    } finally {
      copyMs = performance.now() - started;
    }
  };
  const block = async (pageId, id, label, side) => {
    const image = side.shot ? await picture(sectionBlockId(pageId, id), side.shot) : null;
    return { id, nature: "evidence", label, ...side.text ? { text: side.text } : {}, ...side.provenance ? { provenance: side.provenance } : {}, ...image ? { image } : {} };
  };
  const rank = new Map((report2.producerOrder ?? []).map((id, index) => [id, index]));
  const listed = [...report2.cases].sort((a, b) => (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size));
  const ids = canvasPageIds(listed, digest), idOf = new Map(listed.map((item, index) => [item, ids[index]]));
  const ownPage = async (item) => {
    const id = idOf.get(item);
    return {
      id,
      title: item.title,
      group: item.group,
      result: item.result,
      ...item.reason ? { reason: item.reason } : {},
      blocks: [...item.before ? [await block(id, "before", "\u4FEE\u6539\u524D", item.before)] : [], ...item.after ? [await block(id, "after", "\u4FEE\u6539\u5F8C", item.after)] : []],
      sourceCaseId: item.id
    };
  };
  const pages = [], byId = new Map(report2.cases.map((item) => [item.id, item])), grouped = new Set(report2.pages?.flatMap((page) => page.items));
  const agentIds = agentPageIds(report2.pages ?? [], digest);
  for (const [index, { title, items }] of (report2.pages ?? []).entries()) {
    const sections = [];
    for (const item of items) sections.push(sectionOf(await ownPage(byId.get(item))));
    pages.push(agentPage(agentIds[index], title, sections));
  }
  for (const item of report2.cases) if (!grouped.has(item.id)) pages.push(await ownPage(item));
  return { sources, doc: {
    pages,
    ...report2.previewUrl ? { previewUrl: report2.previewUrl } : {},
    ...report2.testedSha ? { testedSha: report2.testedSha } : {},
    ...report2.completedAt ? { completedAt: report2.completedAt } : {}
  } };
};
var source = async ({ source: source2, copyPicture }) => {
  const pages = [];
  let copyMs = 0;
  for (const page of source2.pages) {
    const blocks = [];
    for (const { imagePath, ...block } of page.blocks) {
      if (!imagePath) {
        blocks.push(block);
        continue;
      }
      await pause(Math.max(PICTURE_PAUSE_MS, copyMs));
      const started = performance.now();
      const image = copyPicture(imagePath);
      copyMs = performance.now() - started;
      if (!image) throw Error("Source canvas image is not a supported picture");
      blocks.push({ ...block, image });
    }
    pages.push({ id: page.id, title: page.title, ...page.reason ? { reason: page.reason } : {}, blocks });
  }
  return { pages, ...source2.proposals?.length ? { proposals: source2.proposals } : {} };
};
var canvasMaterializer = { report, source };

// src/index.ts
function activate(context) {
  context.features.register("review-canvas-materializer", canvasMaterializer);
  let mounted;
  context.onDispose(() => mounted?.dispose());
  context.features.register("review-canvas", Object.freeze({
    createReplyService(host) {
      mounted?.dispose();
      mounted = createCanvasReplyService(host);
      return mounted;
    }
  }));
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  activate
});
