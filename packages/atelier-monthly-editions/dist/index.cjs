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

// rust/host.mjs
var host_exports = {};
__export(host_exports, {
  activate: () => activate,
  resolve: () => resolve
});
module.exports = __toCommonJS(host_exports);

// ../../tools/feature-host.mjs
var policy = ({ wasm }) => new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(wasm, "base64"))).exports;

// rust/policy.json
var policy_default = { wasm: "AGFzbQEAAAABCwJgAn9/AX9gAAF/AwMCAAEEBQFwAQEBBQMBAAEHHwMGbWVtb3J5AgAFZGlnaXQAAApyZWZyZXNoX21zAAEKRQI8AQF/QX8hAgJAIABBf0YNACABQVBqIgFBCUsNACABIABBACAAQQBKG0EKbGoiAEF/IABBDEgbIQILIAILBgBB4NQDCw==" };

// src/editions.json
var editions_default = { editions: [{ name: "\u96EA\u5149", hue: 240, glyph: "\u2727", style: "frost", chime: [880, 1174.66, 1318.51] }, { name: "\u82B1\u4FE1", hue: 350, glyph: "\u2740", style: "riso", chime: [659.25, 880, 987.77] }, { name: "\u65B0\u82BD", hue: 145, glyph: "\u2667", style: "sprout", chime: [523.25, 659.25, 783.99] }, { name: "\u6625\u96E8", hue: 210, glyph: "\u2602", style: "ink", chime: [587.33, 783.99, 880] }, { name: "\u82D4\u5EAD", hue: 165, glyph: "\u2733", style: "zen", chime: [493.88, 659.25, 739.99] }, { name: "\u6F6E\u6C50", hue: 225, glyph: "\u2248", style: "nautical", chime: [440, 587.33, 659.25] }, { name: "\u65E5\u5149", hue: 65, glyph: "\u2600", style: "retro", chime: [783.99, 987.77, 1174.66] }, { name: "\u66AE\u8272", hue: 305, glyph: "\u2726", style: "glass", chime: [554.37, 739.99, 830.61] }, { name: "\u7D19\u6708", hue: 285, glyph: "\u263E", style: "papercut", chime: [698.46, 880, 1046.5] }, { name: "\u9676\u706B", hue: 40, glyph: "\u25C8", style: "clay", chime: [523.25, 698.46, 880] }, { name: "\u58A8\u6797", hue: 185, glyph: "\u2664", style: "wuwa", chime: [392, 523.25, 587.33] }, { name: "\u661F\u591C", hue: 260, glyph: "\u22C6", style: "glisse", chime: [659.25, 987.77, 1318.51] }], labels: { frost: "\u96EA\u7D19", riso: "\u5B54\u7248", sprout: "\u65B0\u82BD", ink: "\u6C34\u58A8", zen: "\u82D4\u5EAD", nautical: "\u6D77\u5716", retro: "\u76DB\u590F", glass: "\u73BB\u7483", papercut: "\u526A\u7D19", clay: "\u9676\u571F", wuwa: "\u9CF4\u6F6E", glisse: "\u6DB2\u614B\u73BB\u7483" } };

// rust/host.mjs
var { digit, refresh_ms } = policy(policy_default);
function resolve(input) {
  const text = input.pinned == null ? "" : String(input.pinned);
  let value = -2;
  for (let i = 0; i < text.length && value !== -1; i++) value = digit(value, text.charCodeAt(i));
  const pinned = value < 0 ? null : value;
  return { installed: true, month: pinned ?? input.calendarMonth, pinned, editions: editions_default.editions.map((entry) => ({ ...entry })), labels: editions_default.labels, refreshMs: refresh_ms() };
}
function activate(context) {
  context.features.register("monthly-editions", { contractVersion: 1, resolve });
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  activate,
  resolve
});
