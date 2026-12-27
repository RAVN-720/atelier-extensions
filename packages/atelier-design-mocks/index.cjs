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
  DESIGN_APPROVE: () => DESIGN_APPROVE,
  DESIGN_FEEDBACK_FIELD: () => DESIGN_FEEDBACK_FIELD,
  DESIGN_REVISE: () => DESIGN_REVISE,
  activate: () => activate,
  createDesignMockService: () => createDesignMockService
});
module.exports = __toCommonJS(index_exports);

// src/budget-wasm.json
var wasm = "AGFzbQEAAAABRQtgAn9/AX9gA39/fwF/YAF/AGABfwF/YAJ/fAF/YAJ8fAF/YAZ/f39/f38Bf2AAAX9gAn9/AGADf39/AGAFf39/f38BfwMZGAIDAAAABAUDBgcDBwcAAwcAAAAGCAkKAAQFAXABAgIFAwEAAgYWA38BQYCABAt/AEGghQULfwBBoIUFCwf9ARQGbWVtb3J5AgAJY2FjaGVhYmxlAAEIY2FwYWNpdHkAAgxjb3VudF9kaWdpdHMAAwxkZWNvZGVfY2h1bmsABAZkZXRhY2gABQpkaW1lbnNpb25zAAYHZW5jb2RlZAAHBWZpZWxkAAgLaW1hZ2VfbGltaXQACQppbWFnZV9zaXplAAoLaW5wdXRfbGltaXQACwlpbnB1dF9wdHIADApuZXh0X2NvdW50AA0QcHJldmlld19jYXBhY2l0eQAODXByZXZpZXdfbGltaXQADwtyZXNpemVfc3RlcAAQBXNoYXJlABEKX19kYXRhX2VuZAMBC19faGVhcF9iYXNlAwIJBwEAQQELARIKjB0YAwAACwkAIABBgYAKSQsVAEF/IAAgAWoiASABIABJG0HBAEkLiQEBAn9BfyECAkACQCAAQdaq1QZLDQAgAUGAgAFLDQACQCABDQAgAA8LQQAhAyAAIQIDQAJAIANBoIWEgABqLQAAIgBBPUcNACACQX9zDwsCQCAALQCAgISAAEH/AUYNACACQdWq1QZKDQMgAkEBaiECCyABIANBAWoiA0cNAAsLIAIPC0Go1ap5C6wFAQd/QQAhAgJAAkACQAJAAkACQCABQYCAAUsNACAAQQh2QQdxIQNBACECAkACQCABQQRPDQBBACEEDAELQQAhBCADDQBBACECQQIhBQJAAkADQCACIAFPDQkgAkEBaiABTw0IIAJBAmogAU8NByACQaGFhIAAai0AAC0AgICEgAAiBiACQaCFhIAAai0AAC0AgICEgAAiB3IgAkGihYSAAGotAAAtAICAhIAAIgRyIAJBo4WEgABqLQAALQCAgISAACIIckH/AXFB/wFGDQIgBUF+aiABTw0GIAVBnoWEgABqIAZB8AFxQQR2IAdBAnRyOgAAIAVBf2ogAU8NBSAFQZ+FhIAAaiAEQfwBcUECdiAGQQR0cjoAACAFIAFPDQEgBUGghYSAAGogCCAEQQZ0cjoAACAFQQNqIQUgAkEIaiEGIAJBBGoiByECIAYgAU0NAAsgBUF+aiEEIAchAgwCCyAFIAFB9IKEgAAQlYCAgAAACyAFQX5qIQQLIABB/wFxIQUCQCACIAFPDQADQAJAIAJBoIWEgABqLQAAIgZBPUcNACAEQRB0QYCAAnIPCwJAIAYtAICAhIAAIgZB/wFGDQAgBUEGdCAGciEFAkAgA0EBSw0AIANBBmohAwwBCwJAIAQgAU8NACAEIAUgA0F+aiIDdjoAoIWEgAAgBEEBaiEEIAVBfyADdEF/c3EhBQwBCyAEIAFBhIOEgAAQlYCAgAAACyABIAJBAWoiAkcNAAsLIAUgBEEQdHIgA0EIdHIhAgsgAg8LIAVBf2ogAUHkgoSAABCVgICAAAALIAVBfmogAUHUgoSAABCVgICAAAALIAJBAmogAUHEgoSAABCVgICAAAALIAJBAWogAUG0goSAABCVgICAAAALIAIgAUGkgoSAABCVgICAAAALFgAgAEGBgApJIAFEAAAAAAAABEFkcQuMAQIBfwF+QQAhAgJAIAC9Qv///////////wCDQv/////////3/wBVDQAgAEQAAAAAAAAAAGRFDQAgAb0iA0J/fEL/////////B1QgA0L///////////8Ag0KAgICAgICAeHxCgICAgICAgPD/AFQgA0J/VXFyRQ0AIAAgAaJEAAAAANASg0FlIQILIAILKAEBf0F/IABBA24iASAAIAFBA2xrQQBHaiIAQQJ0IABB/////wNLGwtSAAJAAkACQAJAAkAgAA0AQQIhACABRQ0EIAJFDQEgAw0CQQAPCyACQQFzDwsgA0F/aiAETw0CIAVFDQEMAgsgAyAESw0BIAUNAQtBAyEACyAACwcAQYCAgAULMAEBfkEAQf////8DIABBH3UgAHOtQgN+IgGnQQJ2IAFCIIinGyIAIABBgICABUsbCwYAQYCAAQsIAEGghYSAAAsiAQF/QX8gACABaiICIAIgAEkbIgBBACAAQQlJG0EAIAEbCwcAIABBMUkLBgBBgIAKC3sBBH8jgICAgABBEGshAgJAAkAgAA0AQegHIQBB+AohA0GIDiEEQeASIQUMAQtBACEAQeADIQNB0AUhBEHAByEFCyACIAA2AgwgAiADNgIIIAIgBDYCBCACIAU2AgBBACEAAkAgAUEDSw0AIAIgAUECdGoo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IQIMAQsgBCABaiEAQQAhAiAEIQEDQCABQQxqKAIAIghBf3NBB3YgCEEGdnJBgYKECHEgAUEIaigCACIIQX9zQQd2IAhBBnZyQYGChAhxIAFBBGooAgAiCEF/c0EHdiAIQQZ2ckGBgoQIcSABKAIAIghBf3NBB3YgCEEGdnJBgYKECHEgAmpqamohAiABQRBqIgEgAEcNAAsLIAMgBmshAyAEIAlqIQggAkEIdkH/gfwHcSACQf+B/AdxakGBgARsQRB2IAdqIQcgBUUNAAsgBCAGQfwBcUECdGoiAigCACIBQX9zQQd2IAFBBnZyQYGChAhxIQECQCAFQQFGDQAgAigCBCIIQX9zQQd2IAhBBnZyQYGChAhxIAFqIQEgBUECRg0AIAIoAggiAkF/c0EHdiACQQZ2ckGBgoQIcSABaiEBCyABQQh2Qf+BHHEgAUH/gfwHcWpBgYAEbEEQdiAHaiEHDAELAkAgAQ0AQQAPCyABQQNxIQgCQAJAIAFBBE8NAEEAIQdBACECDAELIAFBfHEhA0EAIQdBACECA0AgByAAIAJqIgEsAABBv39KaiABQQFqLAAAQb9/SmogAUECaiwAAEG/f0pqIAFBA2osAABBv39KaiEHIAMgAkEEaiICRw0ACwsgCEUNACAAIAJqIQEDQCAHIAEsAABBv39KaiEHIAFBAWohASAIQX9qIggNAAsLIAcLC6kFAQBBgIAEC6AF/////////////////////////////////////////////////////////z7/Pv8/NDU2Nzg5Ojs8Pf////////8AAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGf////8//xobHB0eHyAhIiMkJSYnKCkqKywtLi8wMTIz/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////3J1c3QvLi4vLi4vLi4vdG9vbHMvaW1hZ2UtYmFzZTY0LnJzAAABAQAjAAAAIQAAABsAAAAAAQEAIwAAACIAAAAbAAAAAAEBACMAAAAjAAAAGwAAAAABAQAjAAAAKAAAAA0AAAAAAQEAIwAAACkAAAANAAAAAAEBACMAAAAqAAAADQAAAAABAQAjAAAAOAAAABEAAAAwMDAxMDIwMzA0MDUwNjA3MDgwOTEwMTExMjEzMTQxNTE2MTcxODE5MjAyMTIyMjMyNDI1MjYyNzI4MjkzMDMxMzIzMzM0MzUzNjM3MzgzOTQwNDE0MjQzNDQ0NTQ2NDc0ODQ5NTA1MTUyNTM1NDU1NTY1NzU4NTk2MDYxNjI2MzY0NjU2NjY3Njg2OTcwNzE3MjczNzQ3NTc2Nzc3ODc5ODA4MTgyODM4NDg1ODY4Nzg4ODk5MDkxOTI5Mzk0OTU5Njk3OTg5OWluZGV4IG91dCBvZiBib3VuZHM6IHRoZSBsZW4gaXMgIGJ1dCB0aGUgaW5kZXggaXMgAABcAgEAIAAAAHwCAQASAAAA";

// src/design-mocks.ts
var import_node_crypto = require("node:crypto");
var budget = new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(wasm, "base64"))).exports;
var MAX_IMAGE_BYTES = budget.image_limit();
var PREVIEW_BYTES = budget.preview_limit();
var sizes = (preview) => Array.from({ length: 4 }, (_, i) => budget.resize_step(preview, i)).filter(Boolean);
var MIMES = ["image/png", "image/jpeg", "image/webp"];
var DESIGN_REVISE = "revise";
var DESIGN_APPROVE = "approve";
var DESIGN_FEEDBACK_FIELD = "design_feedback";
var digest = (value) => (0, import_node_crypto.createHash)("sha256").update(value).digest("hex");
var escapeHtml = (value) => value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
var pageField = (page) => `page:${page.replace(/\s+/g, "_")}`;
var chunk = Buffer.from(budget.memory.buffer, budget.input_ptr(), budget.input_limit());
function decodeBase64(data) {
  if (data.length <= budget.encoded(MAX_IMAGE_BYTES)) return Buffer.from(data, "base64");
  let digits = 0;
  try {
    for (let i = 0; i < data.length && digits >= 0; i += chunk.length) {
      const n = chunk.write(data.slice(i, i + chunk.length), "latin1");
      digits = budget.count_digits(digits, n);
    }
    const size = budget.image_size(digits);
    if (!size) return Buffer.alloc(0);
    const bytes = Buffer.allocUnsafe(size);
    let at = 0, carry = 0;
    for (let i = 0; i < data.length && at < size; i += chunk.length) {
      const n = chunk.write(data.slice(i, i + chunk.length), "latin1");
      const result = budget.decode_chunk(carry, n);
      carry = result & 65535;
      at += chunk.copy(bytes, at, 0, result >>> 16);
    }
    return at === size ? bytes : Buffer.alloc(0);
  } finally {
    chunk.fill(0);
  }
}
function createDesignMockService(host) {
  const { ValidationError } = host;
  function text(value, what, max, optional = false) {
    const trimmed = typeof value === "string" ? value.trim() : "";
    switch (budget.field(value == null, typeof value === "string", optional, trimmed.length, max, trimmed.length <= max && /[\u0000-\u001f\u007f]/.test(trimmed))) {
      case 0:
        return null;
      case 1:
        throw new ValidationError(`\u8A2D\u8A08\u7A3F\u7F3A\u5C11${what}\u3002`);
      case 3:
        return trimmed;
      default:
        throw new ValidationError(`\u8A2D\u8A08\u7A3F\u7684${what}\u7121\u6548\uFF08\u6700\u591A ${max} \u5B57\uFF0C\u4E0D\u53EF\u542B\u63A7\u5236\u5B57\u5143\uFF09\u3002`);
    }
  }
  function prepareImage(raw, what) {
    if (!raw || typeof raw !== "object") throw new ValidationError(`${what}\u683C\u5F0F\u7121\u6548\u3002`);
    const input = raw;
    if (typeof input.dataBase64 !== "string" || !input.dataBase64) throw new ValidationError(`${what}\u6C92\u6709\u5716\u7247\u5167\u5BB9\uFF1B\u8ACB\u7528 helper \u7684 path \u6B04\u4F4D\u6307\u5B9A\u6A94\u6848\u3002`);
    const bytes = decodeBase64(input.dataBase64);
    if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new ValidationError(`${what}\u8D85\u904E 10 MB \u6216\u662F\u7A7A\u7684\u3002`);
    const image = host.decodeImage(bytes);
    if (!image || !MIMES.includes(image.mime) || !budget.dimensions(image.width, image.height)) {
      throw new ValidationError(`${what}\u53EA\u63A5\u53D7 PNG\u3001JPEG \u6216 WebP \u5716\u7247\u3002`);
    }
    return {
      label: text(input.label, "\u7248\u672C\u6A19\u7C64", 12, true),
      caption: text(input.caption, "\u8AAA\u660E", 300, true),
      sourcePath: typeof input.path === "string" && input.path.length <= 4096 ? input.path : null,
      bytes,
      sha256: digest(bytes),
      mime: image.mime,
      width: image.width,
      height: image.height
    };
  }
  function preparePages(input) {
    const raw = Array.isArray(input.pages) ? input.pages : [{ page: input.page, images: input.images }];
    if (!budget.next_count(0, raw.length)) throw new ValidationError("\u4E00\u6B21\u63D0\u6848\u9700\u8981 1 \u5230 8 \u500B\u9801\u9762\u3002");
    let total = 0;
    for (const entry of raw) {
      const images = entry?.images;
      if (!Array.isArray(images) || !images.length) continue;
      total = budget.next_count(total, images.length);
      if (!total) throw new ValidationError("\u4E00\u6B21\u63D0\u6848\u6700\u591A 8 \u5F35\u5716\u3002");
    }
    const pages = raw.map((entry) => {
      const value = entry ?? {};
      const page = text(value.page, "\u9801\u9762\u540D\u7A31", 40);
      if (!Array.isArray(value.images) || !value.images.length) throw new ValidationError(`\u300C${page}\u300D\u6C92\u6709\u5716\u7247\u3002`);
      const images = value.images.map((image, index) => prepareImage(image, `\u300C${page}\u300D\u7B2C ${index + 1} \u5F35\u5716`));
      if (images.length > 1) {
        const labels = images.map((image) => image.label);
        if (labels.some((label) => !label) || new Set(labels).size !== labels.length) throw new ValidationError(`\u300C${page}\u300D\u6709\u591A\u5F35\u5716\u6642\uFF0C\u6BCF\u5F35\u90FD\u8981\u6709\u4E0D\u91CD\u8907\u7684 label\uFF08A\u3001B\u3001C\u2026\uFF09\u3002`);
        if (labels.some((label) => label === DESIGN_REVISE || label === DESIGN_APPROVE)) throw new ValidationError("label \u4E0D\u80FD\u7528 revise \u6216 approve\u3002");
      }
      return { page, field: pageField(page), images };
    });
    if (new Set(pages.map((page) => page.field)).size !== pages.length) throw new ValidationError("\u540C\u4E00\u6B21\u63D0\u6848\u7684\u9801\u9762\u540D\u7A31\u4E0D\u80FD\u91CD\u8907\u3002");
    return pages;
  }
  async function formImages(pages) {
    const images = pages.flatMap((page) => page.images);
    const result = new Map(images.map((image) => [image, { mime: image.mime, bytes: image.bytes }]));
    const requiredShare = () => {
      let total = 0;
      for (const value of result.values()) total += budget.encoded(value.bytes.length);
      return budget.share(total, images.length);
    };
    const share = requiredShare();
    if (!share) return result;
    for (const image of images) {
      if (image.bytes.length <= share) continue;
      const smaller = await host.shrinkImage(image.bytes, { maxBytes: share, sizes: sizes(false), mimes: MIMES });
      if (smaller) result.set(image, smaller);
    }
    if (requiredShare()) throw new ValidationError("\u8A2D\u8A08\u7A3F\u5716\u7247\u592A\u5927\uFF0C\u8868\u55AE\u653E\u4E0D\u4E0B\uFF1B\u8ACB\u7E2E\u5C0F\u5716\u7247\u6216\u5206\u6210\u5E7E\u6B21\u63D0\u51FA\u3002");
    return result;
  }
  function buildForm(pages, embedded, question) {
    const single = pages.length === 1 && pages[0].images.length === 1;
    const names = pages.map((page) => page.page).join("\u3001");
    const title = question ?? (single ? `\u6838\u51C6\u300C${names}\u300D\u7684\u8A2D\u8A08\u7A3F\uFF1F` : `\u9078\u64C7\u300C${names}\u300D\u7684\u8A2D\u8A08\u7A3F`);
    const fieldsets = pages.map((page) => {
      const options = page.images.map((image) => {
        const value = page.images.length === 1 ? DESIGN_APPROVE : image.label;
        const shown = page.images.length === 1 ? "\u6838\u51C6" : image.label;
        const source = embedded.get(image);
        const alt = `${page.page}${image.label ? ` ${image.label}` : ""}`;
        return `<div class="design-option"><img src="data:${source.mime};base64,${source.bytes.toString("base64")}" alt="${escapeHtml(alt)}"><label><input type="radio" name="${escapeHtml(page.field)}" value="${escapeHtml(value)}" required> ${escapeHtml(shown)}${image.caption ? `\uFF5C${escapeHtml(image.caption)}` : ""}</label></div>`;
      }).join("");
      const revise = page.images.length === 1 ? "\u9700\u8981\u4FEE\u6539" : "\u90FD\u4E0D\u8981\uFF0C\u9700\u8981\u4FEE\u6539";
      return `<fieldset id="${escapeHtml(page.field)}"><legend>${escapeHtml(page.page)}</legend>${options}<label><input type="radio" name="${escapeHtml(page.field)}" value="${DESIGN_REVISE}"> ${revise}</label></fieldset>`;
    }).join("");
    return {
      title: title.slice(0, 160),
      ariaLabel: `${names} \u8A2D\u8A08\u7A3F`.slice(0, 200),
      html: `<form>${fieldsets}<label for="${DESIGN_FEEDBACK_FIELD}">\u4FEE\u6539\u610F\u898B</label><textarea id="${DESIGN_FEEDBACK_FIELD}"></textarea></form>`,
      css: "form{display:grid;gap:16px}fieldset{border:0;padding:0;display:grid;gap:12px}.design-option{display:grid;gap:6px}.design-option img{max-width:100%;height:auto}"
    };
  }
  const ids = (rows) => rows.map((row) => row.id);
  function assertCapacity(taskId, adding) {
    const count = host.countMocks(taskId);
    if (!budget.capacity(count, adding)) throw new ValidationError(`\u9019\u5F35\u4EFB\u52D9\u5DF2\u6709 ${count} \u5F35\u8A2D\u8A08\u7A3F\uFF1B\u8ACB\u5148\u79FB\u9664\u4E0D\u518D\u9700\u8981\u7684\u9801\u9762\u3002`);
  }
  function dropOpenProposals(taskId, pages, except) {
    if (!pages.length) return;
    const open = host.mocks({ taskId, status: "candidate", page: pages });
    for (const proposalId of new Set(open.map((row) => row.proposal_id).filter((id) => !!id && id !== except))) {
      host.deleteMocks(taskId, ids(host.mocks({ taskId, proposalId, status: "candidate" })));
      host.cancelInteraction(proposalId);
    }
    host.deleteMocks(taskId, ids(open.filter((row) => !row.proposal_id)));
  }
  function proposalPages(proposalId) {
    const pages = host.proposal(proposalId);
    return Array.isArray(pages) ? pages.filter((entry) => !!entry && typeof entry.page === "string" && typeof entry.field === "string") : [];
  }
  function applyAnswer(taskId, proposalId, response) {
    const candidates = host.mocks({ taskId, proposalId, status: "candidate" });
    if (!candidates.length) return false;
    const now = Date.now();
    for (const page of new Set(candidates.map((row) => row.page))) {
      const options = candidates.filter((row) => row.page === page);
      const field = proposalPages(proposalId).find((entry) => entry.page === page)?.field ?? pageField(page);
      const value = response[field];
      const chosen = options.length === 1 && value === DESIGN_APPROVE ? options[0] : options.find((row) => row.label != null && row.label === value);
      if (chosen) {
        host.deleteMocks(taskId, ids([...host.mocks({ taskId, page, status: "current" }), ...options.filter((row) => row !== chosen)]));
        host.promoteMock(taskId, chosen.id, now);
      } else {
        host.deleteMocks(taskId, ids(options));
      }
    }
    return true;
  }
  function reconcile(taskId) {
    if (!host.ready()) return false;
    return host.transaction(() => {
      let changed = false;
      const proposals = new Set(host.mocks({ taskId, status: "candidate" }).map((row) => row.proposal_id));
      for (const proposalId of proposals) {
        const form = proposalId ? host.interaction(proposalId) : void 0;
        if (form?.status === "pending") continue;
        if (form?.status === "answered" && form.response) changed = applyAnswer(taskId, form.id, form.response) || changed;
        else {
          host.deleteMocks(taskId, ids(host.mocks({ taskId, status: "candidate", proposalId })));
          changed = true;
        }
      }
      return changed;
    });
  }
  function designProposalOutcome(proposalId, response) {
    const raw = response[DESIGN_FEEDBACK_FIELD];
    const feedback = typeof raw === "string" && raw.trim() ? raw.trim() : null;
    return proposalPages(proposalId).map(({ page, field }) => {
      const value = response[field];
      if (typeof value !== "string" || value === DESIGN_REVISE) return { page, decision: "revise", label: null, path: null, feedback };
      const chosen = host.mocks({ proposalId, page, status: "current" })[0];
      return { page, decision: "chosen", label: value === DESIGN_APPROVE ? chosen?.label ?? null : value, path: chosen?.path ?? null, feedback };
    });
  }
  async function proposeDesign(input) {
    if (!input || typeof input !== "object") throw new ValidationError("\u8A2D\u8A08\u7A3F\u63D0\u6848\u683C\u5F0F\u7121\u6548\u3002");
    const pages = preparePages(input);
    const question = text(input.question, "\u554F\u984C", 160, true);
    const form = buildForm(pages, await formImages(pages), question);
    const capability = { taskId: input.taskId, visitId: input.visitId, recordId: input.recordId, token: input.token };
    const result = host.transaction(() => {
      const row = host.openProposalForm({ taskId: input.taskId, nodeId: input.nodeId, arrivedAt: input.arrivedAt, capability, key: input.key, ...form });
      if (row.status === "answered") {
        applyAnswer(input.taskId, row.id, row.response ?? {});
        return { id: row.id, status: "answered", response: row.response, outcome: designProposalOutcome(row.id, row.response ?? {}) };
      }
      if (row.status !== "pending") return { id: row.id, status: row.status, response: null };
      const now = Date.now();
      const existing = host.mocks({ proposalId: row.id, status: "candidate" });
      const signature = (items) => JSON.stringify(items.map((item) => [item.page, item.label, item.caption, item.sha256]).sort());
      const wanted = pages.flatMap((page) => page.images.map((image) => ({ ...image, page: page.page })));
      if (signature(existing) !== signature(wanted)) {
        host.deleteMocks(input.taskId, ids(existing));
        dropOpenProposals(input.taskId, pages.map((page) => page.page), row.id);
        assertCapacity(input.taskId, wanted.length);
        for (const page of pages) for (const image of page.images) {
          host.insertMock({
            taskId: input.taskId,
            page: page.page,
            label: image.label,
            caption: image.caption,
            sourcePath: image.sourcePath,
            bytes: image.bytes,
            mime: image.mime,
            width: image.width,
            height: image.height,
            status: "candidate",
            proposalId: row.id,
            requestKey: row.requestKey,
            nodeId: input.nodeId,
            visitId: input.visitId,
            now
          });
        }
      }
      const map = pages.map((page) => ({ page: page.page, field: page.field, single: page.images.length === 1 }));
      host.saveProposal({ id: row.id, taskId: input.taskId, pages: map, now });
      return { id: row.id, status: "pending", response: null };
    });
    host.changed(input.taskId);
    return result;
  }
  function setDesignMock(input) {
    if (!input || typeof input !== "object") throw new ValidationError("\u8A2D\u8A08\u7A3F\u683C\u5F0F\u7121\u6548\u3002");
    const page = text(input.page, "\u9801\u9762\u540D\u7A31", 40);
    const image = prepareImage(input.image, `\u300C${page}\u300D\u7684\u5716`);
    const result = host.transaction(() => {
      const visit = host.stageOwner(capabilityOf(input));
      dropOpenProposals(input.taskId, [page], null);
      host.deleteMocks(input.taskId, ids(host.mocks({ taskId: input.taskId, page, status: "current" })));
      assertCapacity(input.taskId, 1);
      const stored = host.insertMock({
        taskId: input.taskId,
        page,
        label: null,
        caption: image.caption,
        sourcePath: image.sourcePath,
        bytes: image.bytes,
        mime: image.mime,
        width: image.width,
        height: image.height,
        status: "current",
        proposalId: null,
        requestKey: null,
        nodeId: visit.nodeId,
        visitId: visit.visitId,
        now: Date.now()
      });
      return { id: stored.id, page, path: stored.path };
    });
    host.changed(input.taskId);
    return result;
  }
  function removeDesignPage(input) {
    if (!input || typeof input !== "object") throw new ValidationError("\u8A2D\u8A08\u7A3F\u683C\u5F0F\u7121\u6548\u3002");
    const page = text(input.page, "\u9801\u9762\u540D\u7A31", 40);
    const removed = host.transaction(() => {
      host.stageOwner(capabilityOf(input));
      const before = host.mocks({ taskId: input.taskId, page }).length;
      dropOpenProposals(input.taskId, [page], null);
      host.deleteMocks(input.taskId, ids(host.mocks({ taskId: input.taskId, page })));
      return before;
    });
    host.changed(input.taskId);
    return { removed };
  }
  function view(row) {
    return {
      id: row.id,
      page: row.page,
      label: row.label,
      caption: row.caption,
      status: row.status,
      proposalId: row.proposal_id,
      mimeType: row.mime,
      width: row.width,
      height: row.height,
      bytes: row.bytes,
      sha256: row.sha256,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }
  function taskRows(taskId) {
    if (!host.ready()) return [];
    if (reconcile(taskId)) host.changed(taskId);
    return host.mocks({ taskId });
  }
  function listDesignMocks(input) {
    const taskId = text(input?.taskId, "\u4EFB\u52D9", 160);
    const all = taskRows(taskId);
    const pages = [];
    for (const row of all) {
      let page = pages.find((entry) => entry.page === row.page);
      if (!page) pages.push(page = { page: row.page, current: null, candidates: [] });
      if (row.status === "current") page.current = view(row);
      else page.candidates.push(view(row));
    }
    for (const page of pages) page.candidates.sort((a, b) => (a.label ?? "").localeCompare(b.label ?? "") || a.createdAt - b.createdAt);
    const revision = digest(JSON.stringify(all.map((row) => [row.id, row.status, row.sha256, row.label, row.caption, row.updated_at])));
    return { taskId, pages, revision };
  }
  const previews = /* @__PURE__ */ new Map();
  async function readDesignMockImage(input) {
    const taskId = text(input?.taskId, "\u4EFB\u52D9", 160), mockId = text(input?.mockId, "\u8A2D\u8A08\u7A3F", 160);
    const size = input.size === "preview" ? "preview" : "full";
    const row = host.ready() ? host.mocks({ id: mockId, taskId })[0] : void 0;
    if (!row) throw new ValidationError("\u9019\u5F35\u8A2D\u8A08\u7A3F\u5DF2\u88AB\u53D6\u4EE3\u6216\u79FB\u9664\u3002");
    let bytes = host.readMockFile(taskId, row.id);
    if (!bytes) throw new ValidationError("\u8A2D\u8A08\u7A3F\u6A94\u6848\u5DF2\u907A\u5931\u3002");
    if (digest(bytes) !== row.sha256) throw new ValidationError("\u8A2D\u8A08\u7A3F\u6A94\u6848\u5167\u5BB9\u5DF2\u8B8A\u66F4\u3002");
    if (size === "preview" && bytes.length > PREVIEW_BYTES) {
      let pending = previews.get(row.sha256);
      if (!pending) {
        const result = host.shrinkImage(bytes, { maxBytes: PREVIEW_BYTES, sizes: sizes(true), mimes: MIMES }).then((preview2) => {
          if (!preview2 || !budget.detach(preview2.bytes.length, preview2.bytes.buffer.byteLength)) return preview2;
          return { mime: preview2.mime, bytes: Buffer.from(preview2.bytes) };
        }).catch(() => null);
        pending = { result };
        previews.set(row.sha256, pending);
        if (!budget.preview_capacity(previews.size)) previews.delete(previews.keys().next().value);
      } else {
        if (pending.fallback?.equals(bytes)) bytes = pending.fallback;
        else pending.fallback = bytes;
      }
      const preview = await pending.result;
      delete pending.fallback;
      if ((!preview || !budget.cacheable(preview.bytes.length)) && previews.get(row.sha256) === pending) previews.delete(row.sha256);
      if (preview) return { id: row.id, sha256: row.sha256, size, mimeType: preview.mime, dataBase64: preview.bytes.toString("base64") };
    }
    return { id: row.id, sha256: row.sha256, size, mimeType: row.mime, dataBase64: bytes.toString("base64") };
  }
  function designMocksPrompt(taskId) {
    const all = taskRows(taskId);
    if (!all.length) return null;
    const current = all.filter((row) => row.status === "current");
    const open = all.filter((row) => row.status === "candidate");
    return [
      current.length ? "Design mocks the user approved for this task (one current version per page; build to them; to change a page, propose its new version with design-propose):" : null,
      ...current.map((row) => `- ${row.page}: ${row.path}${row.caption ? ` \u2014 ${row.caption}` : ""}`),
      open.length ? `Design proposals still waiting for the user's pick: ${[...new Set(open.map((row) => row.page))].map((page) => `${page} (${open.filter((row) => row.page === page).map((row) => row.label ?? "1 image").join(", ")})`).join("; ")}.` : null
    ].filter(Boolean).join("\n");
  }
  return { proposeDesign, setDesignMock, removeDesignPage, listDesignMocks, readDesignMockImage, designMocksPrompt, designProposalOutcome, reconcile };
}
var capabilityOf = (input) => ({ taskId: input.taskId, visitId: input.visitId, recordId: input.recordId, token: input.token });

// src/index.ts
var feature = Object.freeze({ createDesignMockService });
function activate(context) {
  context.features.register("design-mocks", feature);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  DESIGN_APPROVE,
  DESIGN_FEEDBACK_FIELD,
  DESIGN_REVISE,
  activate,
  createDesignMockService
});
