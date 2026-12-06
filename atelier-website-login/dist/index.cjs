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
  websiteLoginDriver: () => websiteLoginDriver
});
module.exports = __toCommonJS(index_exports);
var wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
var websiteLoginDriver = {
  async run(session) {
    await session.prepare();
    let state = "waiting";
    for (let attempt = 0; attempt < 30; attempt++) {
      state = (await session.inspect()).state;
      if (state === "ready") {
        await session.submit();
        return;
      }
      await wait(200);
    }
    if (state === "signed-in") return;
    throw new Error(state === "wrong-origin" ? "\u7DB2\u7AD9\u8DF3\u5230\u53E6\u4E00\u500B origin\uFF0C\u5E33\u5BC6\u5C1A\u672A\u586B\u5165\uFF1B\u9700\u8981\u7368\u7ACB\u6388\u6B0A\u8A72\u767B\u5165\u7DB2\u7AD9\u3002" : "\u767B\u5165\u6B04\u4F4D\u5C1A\u672A\u51FA\u73FE\uFF0C\u5E33\u5BC6\u5C1A\u672A\u586B\u5165\u3002");
  }
};
function activate(context) {
  context.features.register("website-login", websiteLoginDriver);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  activate,
  websiteLoginDriver
});
