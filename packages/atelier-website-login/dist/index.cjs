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
  websiteLoginDriver: () => websiteLoginDriver
});
module.exports = __toCommonJS(host_exports);

// ../../tools/feature-host.mjs
var policy = ({ wasm }) => new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(wasm, "base64"))).exports;

// rust/policy.json
var policy_default = { wasm: "AGFzbQEAAAABCAFgA39/fwF/AwIBAAQFAXABAQEFAwEAAQcRAgZtZW1vcnkCAARzdGVwAAAKOwE5AAJAIAINAEF/QcgBIAFBAUYbDwtBACECAkAgAEEdTQ0AQX5BfUF8IAFBA0YbIAFBAkYbIQILIAIL" };

// rust/host.mjs
var { step } = policy(policy_default);
var states = ["", "ready", "signed-in", "wrong-origin"];
var websiteLoginDriver = {
  async run(session) {
    await session.prepare();
    for (let count = 1; ; count++) {
      const state = states.indexOf((await session.inspect()).state);
      const action = step(count, state, false);
      if (action === -1) {
        await session.submit();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, action));
      switch (step(count, state, true)) {
        case 0:
          continue;
        case -2:
          return;
        case -3:
          throw new Error("\u7DB2\u7AD9\u8DF3\u5230\u53E6\u4E00\u500B origin\uFF0C\u5E33\u5BC6\u5C1A\u672A\u586B\u5165\uFF1B\u9700\u8981\u7368\u7ACB\u6388\u6B0A\u8A72\u767B\u5165\u7DB2\u7AD9\u3002");
        default:
          throw new Error("\u767B\u5165\u6B04\u4F4D\u5C1A\u672A\u51FA\u73FE\uFF0C\u5E33\u5BC6\u5C1A\u672A\u586B\u5165\u3002");
      }
    }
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
