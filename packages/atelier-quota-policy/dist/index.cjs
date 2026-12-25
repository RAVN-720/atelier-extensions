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
  quotaPolicy: () => quotaPolicy
});
module.exports = __toCommonJS(host_exports);

// src/pace-wasm.json
var wasm = "AGFzbQEAAAABswEaYAJ/fwF/YAN/f38Bf2ABfwF8YAF/AX9gAX8AYAJ/fwF8YAJ8fwBgAn9/AGAAAX9gAAF8YAZ8fHx8fHwAYAV8fHx8fwBgCXx/f39/f39/fwBgBH9/f38AYAAAYAN/f3wAYAV/f39/fwBgAXwBfGAFf3x/f3wBf2AJfHx/f3x8fHx/AGABfABgBXx8f3x/AGAHf398fHx/fAF/YAN/f38AYAZ/f39/f38Bf2AFf39/f38BfwKABCEDZW52AmF0AAIDZW52CWhhc19yZXNldAADA2VudgVyZXNldAACA2VudgdwcmVwYXJlAAQDZW52BGdhaW4AAgNlbnYHZWxhcHNlZAACA2VudgR1c2VkAAIGcmVwb3J0BHJlYWQABQZyZXBvcnQGbnVtYmVyAAYGcmVwb3J0BHRleHQABwZyZXBvcnQHYWR2YW5jZQAIA2Vudg9uZXh0X2V2ZW50X3RpbWUACQNlbnYFZGVsdGEACANlbnYEZW1pdAAKA2Vudgl0aW1lc3RhbXAAAgNlbnYGc29ydGVkAAcDZW52BnNlbGVjdAADA2VudgtyZXBvcnRfcG9vbAALA2VudgtzYW1wbGVfdGltZQACA2VudgxzYW1wbGVfdXNhZ2UAAgNlbnYMc2FtZV9hY2NvdW50AAMDZW52DHdlZWtseV91c2FnZQAJA2Vudgx3ZWVrbHlfcmVzZXQACQNlbnYLaGFzX2FjY291bnQACANlbnYLY2FwX3BlcmNlbnQACQNlbnYGc3ByaW50AAgDZW52DnJlcG9ydF9hY2NvdW50AAwDZW52B3B1Ymxpc2gABgZyZXBvcnQFZmllbGQADQZyZXBvcnQFcXVlcnkADQZyZXBvcnQIYm9va21hcmsADgZyZXBvcnQFY291bnQABAZyZXBvcnQHc2V0dGluZwAFAyEgDwAEEA4HBxAREQkSAgkJExQVFggICRcXDRcYABkABBcEBQFwAQICBQMBAAEGCAF/AUGAgAELB54BDwZtZW1vcnkCAA5hdXRvX3N0YXJ0c19hdAApDWNoYW5nZXNfc2luY2UAKgVjbGVhcgArBmRlY2lkZQAsC2RlZmF1bHRfY2FwAC0EZmlyZQAuB21pbmltdW0ALwdvYnNlcnZlADAFcGVha3MAMQZyZXBvcnQAMgZzYW1wbGUAMwZ0aXRsZXMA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ICcgByAHIAdiGyIqICcgKmMbIAcgGadBAXEbISdCASEZCyAfICmgIR8gDSAWcSEXIBNBAWohEyAgICigISBBACENICREAAAAAEB3S0FmRQ0AICQgIiAiICJiGyIiICIgJCAkICRiGyIpICIgKWQbISIgISAjICSjoCEhCyAMRAAAAAAAAPh/IApBAXEbISlEAAAAAAAAWUAgAaEhJBCZgICAACANciEPQQAhCgJAIBdFDQAQmYCAgABBAXMhCgsgKSANIA9BAXEgFiAXIAogASAEYyAkIAVjICQgBmQgByAAoSAdZXEQmoCAgAAgFSEKDAALC0EAIBQgEkGwp4GAABC5gICAAAALIBMgE0HEo4GAABC6gICAAAALIAlBsAhqJICAgIAAC7sEBAd/AXwBfgF8I4CAgIAAQcAAayIBJICAgIAAIAFCAjcDCCABQQE6ACAgAUEoakEIaiECIAFBCGpBCGohAyABQSBqIQRBACEFQQAhBgJAAkACQANAIAUiB0EDRg0BIAdBAWohBSAAIAdBgN3bAWy4oCEIIAEpAwghCQJAAkADQCABQgI3AwgCQAJAIAlCAlINACABQShqIAQQp4CAgAAgASkDCCEJIAEoAihFDQMgASsDMCAIZQ0BIAlCAlENBAwICyACIAMpAwg3AwggAiADKQMANwMAIAEgCTcDKCAJQgFSDQNCAiEJIAErAzAgCGVFDQMLIAEoAjggBmohBgwACwsgCUICUg0ECyABIAEpAzg3AxggASABKQMwNwMQIAEgASkDKCIJNwMIIAhEAAAAAEB3S0GgIQogBiEHAkACQANAIAFCAjcDCAJAAkAgCUICUg0AIAFBKGogBBCngICAACABKQMIIQkgASgCKEUNAyABKwMwIApjDQEgCUICUQ0EDAcLIAIgAykDCDcDCCACIAMpAwA3AwAgASAJNwMoIAlCAVINA0ICIQkgASsDMCAKY0UNAwsgByABKAI4IAZqIgYgByAGShshBwwACwsgCUICUg0DCyABIAEpAzg3AxggASABKQMwNwMQIAEgASkDKDcDCCAIIAcQm4CAgAAMAAsLIAFBwABqJICAgIAADwtBgICBgABBJ0GchIGAABC3gICAAAALQYCAgYAAQSdBnISBgAAQt4CAgAAAC4YXBAF/AXwGfwF+I4CAgIAAQeAAayIFJICAgIAAQeyLgYAAQQsQiYCAgABB94uBgABBCkEBQQAQnICAgABBgYyBgABBChCJgICAAEGLjIGAAEEKQQFBABCcgICAAEGVjIGAAEEIEImAgIAAIABBBBCIgICAAEGdjIGAAEEQEImAgIAAIABEAAAAAHCZZMGgIgZBBBCIgICAAEGtjIGAAEEDEImAgIAAIABBBBCIgICAAEHqioGAAEEBEImAgIAAAkACQAJAIAEgAWINAEGUioGAAEEPEImAgIAAIAFEAAAAAAAAWUCiQQIQiICAgABBo4qBgABBLhCJgICAAAJAAkACQAJAIAINACADRAAAAAAAAAAAZEUNAQtB0YqBgABBAhCJgICAAAJAAkAgAkUNAEHTioGAAEEWEImAgIAAIANEAAAAAAAAAABkRQ0BQfWKgYAAQQIQiYCAgAAgA0QAAAAAgIQuQaNBAxCIgICAAEHrioGAAEEKEImAgIAAQemKgYAAQQEQiYCAgAAMBAsgA0QAAAAAAAAAAGQNAgtB6YqBgABBARCJgICAAAtB6oqBgABB94qBgAAgBCACQQFzcSIEGyECQQFBHCAEGyEEDAMLIANEAAAAAICELkGjQQMQiICAgABB64qBgABBChCJgICAAEHpioGAAEEBEImAgIAAC0H3ioGAACECQRwhBAwBC0GTi4GAAEHZABCJgICAAAwBCyACIAQQiYCAgAALIABEAAAAAHCZlMGgIQMgBSAAOQNAIAUgBjkDOCAFIAY5AzAgBSAAOQMoIAUgADkDIEGshIGAAEGzBSAFQSBqQQUQnYCAgABBACEHIAVBADYCUCAFQgA3A0ggBUICNwMgIAUgBUHfAGo2AjggBUEIakEIaiEIIAVBIGpBCGohCSAFQThqIQpBACELQQAhAgJAAkACQANAIAciBEEDRg0BIAVByABqIAtqIQwgBEEBaiEHIAYgBEGA3dsBbLigIQEgBSkDICENAkACQANAIAVCAjcDIAJAAkAgDUICUg0AIAVBCGogChCmgICAACAFKQMgIQ0gBSgCCEUNAyAFKwMQIAFlDQEgDUICUQ0EDAgLIAggCSkDCDcDCCAIIAkpAwA3AwAgBSANNwMIIA1CAVINA0ICIQ0gBSsDECABZUUNAwsgBSgCGCACaiECDAALCyANQgJSDQQLIAUgBSkDGDcDMCAFIAUpAxA3AyggBSAFKQMIIg03AyAgAUQAAAAAQHdLQaAhASACIQQCQAJAA0AgBUICNwMgAkACQCANQgJSDQAgBUEIaiAKEKaAgIAAIAUpAyAhDSAFKAIIRQ0DIAUrAxAgAWMNASANQgJRDQQMBwsgCCAJKQMINwMIIAggCSkDADcDACAFIA03AwggDUIBUg0DQgIhDSAFKwMQIAFjRQ0DCyAEIAUoAhggAmoiAiAEIAJKGyEEDAALCyANQgJSDQMLIAUgBSkDGDcDMCAFIAUpAxA3AyggBSAFKQMINwMgIAwgBDYCACALQQRqIQsMAAsLQd+JgYAAQSgQiYCAgAAgBSAFKAJQNgIwIAUgBSkDSDcCKCAFQQA2AjQgBUEoaiEKRAAAAAAAAAAAIQFBACECA0ACQAJAIAJBDEYNACAKIAJqKAIAIQQgAkUNAUGHioGAAEECEImAgIAADAELIAUgADkDQCAFIAA5AzggBSAAOQMwIAUgADkDKCAFIAY5AyBB25iBgABBtgggBUEgakEFEJ2AgIAAQZGhgYAAQRsQiYCAgAAQnoCAgABBACECAkADQBCKgICAAEUNAUGsoYGAAEEDEImAgIAAQa+hgYAAQQVBAUEAEJyAgIAAQbShgYAAQQIQiYCAgABBtqGBgABBBEHamIGAAEEBEJyAgIAAQbqhgYAAQQwQiYCAgABBxqGBgABBCRCHgICAAEEEEIiAgIAAQfWKgYAAQQIQiYCAgAAQpYCAgABBz6GBgABBChCJgICAAAJAQdmhgYAAQQsQh4CAgABEAAAAAAAAAABhDQBB5KGBgABBDhCJgICAAAsgAkEBaiECDAALCyACEJ+AgIAAIAUgADkDUCAFIAY5A0hBs5SBgABBwQEgBUHIAGpBAhCdgICAAEH0lYGAAEEREImAgIAAQQEhAgJAAkADQAJAEIqAgIAADQAgAkEBcQ0CDAMLAkAgAkEBcQ0AQYeKgYAAQQIQiYCAgAALQdaYgYAAQQRB2piBgABBARCcgICAAEGJioGAAEEBEImAgIAAEKWAgIAAQQAhAgwACwtBhZaBgABBDRCJgICAAAsgBSAFKQNQNwMoIAUgBSkDSDcDIEGSloGAAEHxASAFQSBqQQIQnYCAgABBg5iBgABBGxCJgICAAAJAAkAQioCAgABFDQBBnpiBgABBBBCHgICAAEQAAAAAAAAAAGRFDQBBnpiBgABBBBCHgICAACIBQQAQiICAgABBuJiBgABBDxCJgICAAEHHmIGAAEEFEIeAgIAAIAGjQQEQiICAgABBzJiBgABBBhCJgICAAEHSmIGAAEEEEIeAgIAAQQAQiICAgAAMAQtBopiBgABBFhCJgICAAAsgBUKAgICAgICAisAANwMYIAUgADkDECAFIAY5AwhBxYyBgABB9wIgBUEIakEDEJ2AgIAAQbCMgYAAQRUQiYCAgABBASECAkADQBCKgICAAEUNAUGRioGAAEEDEImAgIAAQQAhAkHko4GAAEEGQQFBABCcgICAAEHqo4GAAEECEImAgIAAQa+hgYAAQQVBAUEAEJyAgIAAQbShgYAAQQIQiYCAgAAQpYCAgABB7KOBgABBEBCJgICAAEH8o4GAAEEGEIeAgIAAQQAQiICAgAAMAAsLAkAgAkEBcUUNAEGKioGAAEEHEImAgIAACyAFIAUpAxg3AzAgBSAFKQMQNwMoIAUgBSkDCDcDIEHSj4GAAEHsAiAFQSBqQQMQnYCAgABBvI+BgABBFhCJgICAAEEBIQIDQAJAEIqAgIAADQBBASEEAkAgAkEBcUUNAEGKioGAAEEHEImAgIAACyAFIAA5AyggBSADOQMgQdiSgYAAQf0AIAVBIGpBAhCdgICAAEG+koGAAEEaEImAgIAAA0ACQBCKgICAAA0AAkAgBEEBcUUNAEGKioGAAEEHEImAgIAAC0HVk4GAAEEaEImAgIAAQQAhBCAFQQApAqSUgYAANwIwIAVBACkCnJSBgAA3AiggBUEsaiELQQEhBwNAIAsgBEEDdGohAgJAA0AgBEEBaiIEQQNGDQEgAkF8aiEIIAIoAgAhCiACQQhqIgkhAiAIKAIAIgggChCggICAACIBIANkRQ0AIAkhAiABIABlRQ0AC0GRioGAAEEDEImAgIAAIAggChCJgICAAEGslIGAAEEHEImAgIAAIAFBBBCIgICAAEEAIQcMAQsLAkAgB0EBcUUNAEGKioGAAEEHEImAgIAACyAFQeAAaiSAgICAAA8LQZGKgYAAQQMQiYCAgABBgqSBgABBAhCHgICAAEEEEIiAgIAAQYSkgYAAQQIQiYCAgABBhqSBgABBCEGOpIGAAEEEEJyAgIAAQZKkgYAAQQIQiYCAgABBr6GBgABBBUGOpIGAAEEEEJyAgIAAQQAhBAwACwtBkYqBgABBAxCJgICAAEEAIQJBlKSBgABBBEEBQQAQnICAgABBmKSBgABBAhCJgICAABClgICAAEGapIGAAEEGEImAgIAAQZ6YgYAAQQQQh4CAgABBABCIgICAAEGgpIGAAEEFEImAgIAADAALCyAGIAFEAAAAAEB3S0GioEEEEIiAgIAAQYmKgYAAQQEQiYCAgAAgBLdBABCIgICAACACQQRqIQIgAUQAAAAAAADwP6AhAQwACwtBgICBgABBJ0GchIGAABC3gICAAAALQYCAgYAAQSdBnISBgAAQt4CAgAAAC04BAX9BACEHAkAgAEUNACABRQ0AIAJEAAAAAAAAAABmRQ0AIAJEAAAAAAAAWUBlRQ0AIAMgBGVFDQBBAkEBIAIgBmYbQQEgBRshBwsgBwsIAEHhpIGAAAsFAEHHAQsLAEQAAAAAcJlkQQsVACAAIAFBAXRBAXIgAhC4gICAAAALRwEBfyOAgICAAEEgayIDJICAgIAAIAMgATYCECADIAA2AgwgA0EBOwEcIAMgAjYCGCADIANBDGo2AhQgA0EUahCjgICAAAALzQICAX8BfiOAgICAAEEgayIEJICAgIAAAkACQAJAIAAgAksNACABIAJLDQFBgYCAgACtQiCGIQUgACABTQ0CIAQgADYCCCAEIAE2AgwgBCAFIARBDGqthDcDGCAEIAUgBEEIaq2ENwMQQaeAgYAAIARBEGogAxC4gICAAAALIAQgADYCCCAEIAI2AgwgBEGBgICAAK1CIIYiBSAEQQxqrYQ3AxggBCAFIARBCGqthDcDEEGGgYGAACAEQRBqIAMQuICAgAAACyAEIAE2AgggBCACNgIMIARBgYCAgACtQiCGIgUgBEEMaq2ENwMYIAQgBSAEQQhqrYQ3AxBBv4GBgAAgBEEQaiADELiAgIAAAAsgBCABNgIIIAQgAjYCDCAEIAUgBEEMaq2ENwMYIAQgBSAEQQhqrYQ3AxBBv4GBgAAgBEEQaiADELiAgIAAAAtfAgF/AX4jgICAgABBIGsiAySAgICAACADIAE2AgwgAyAANgIIIANBgYCAgACtQiCGIgQgA0EIaq2ENwMYIAMgBCADQQxqrYQ3AxBBz4CBgAAgA0EQaiACELiAgIAAAAvVBgIIfwF+AkACQCABDQAgBUEBaiEGIAAoAgghB0EtIQgMAQtBK0F/IAAoAggiB0GAgIABcSIBGyEIIAFBFXYgBWohBgsCQAJAIAdBgICABHENAEEAIQIMAQsCQAJAIANBEEkNACACIAMQvICAgAAhAQwBCwJAIAMNAEEAIQEMAQsgA0EDcSEJQQAhCkEAIQECQCADQQRJDQAgA0EMcSELQQAhCkEAIQEDQCABIAIgCmoiDCwAAEG/f0pqIAxBAWosAABBv39KaiAMQQJqLAAAQb9/SmogDEEDaiwAAEG/f0pqIQEgCyAKQQRqIgpHDQALIAlFDQELIAIgCmohDANAIAEgDCwAAEG/f0pqIQEgDEEBaiEMIAlBf2oiCQ0ACwsgASAGaiEGCwJAAkACQAJAAkACQAJAAkACQAJAIAYgAC8BDCIMTw0AIAdBgICACHENBCAMIAZrIQ1BACEGIAdBHXZBA3EOBAMBAgEDCyAAKAIAIgEgACgCBCIMIAggAiADEL2AgIAARQ0HQQEPCyANIQYMAQsgDUH+/wNxQQF2IQYLIAdB////AHEhCSAAKAIEIQsgACgCACEMIAZB//8DcSIKRQ0BIAsoAhAhAEEAIQFBASEHA0AgDCAJIAARgICAgACAgICAAA0GIAFBAWoiAUH//wNxIApPDQIMAAsLIAAgACkCCCIOp0GAgID/eXFBsICAgAJyNgIIQQEhByAAKAIAIgkgACgCBCILIAggAiADEL2AgIAADQQgDCAGQf//A3FGDQIgCygCECEKQQAhASAMIAZrQf//A3EhDAwBC0EBIQcgDCALIAggAiADEL2AgIAADQMgDCAEIAUgCygCDBGBgICAAICAgIAADQMCQCANQf//A3EgBkH//wNxRw0AQQAPCyALKAIQIQpBACEBIA0gBmtB//8DcSEAA0AgDCAJIAoRgICAgACAgICAACIHDQQgAUEBaiIBQf//A3EgAEkNAAwECwsCQANAIAlBMCAKEYCAgIAAgICAgAANASABQQFqIgFB//8DcSAMTw0CDAALC0EBDwsgCSAEIAUgCygCDBGBgICAAICAgIAADQEgACAONwIIQQAPCyABIAQgBSAMKAIMEYGAgIAAgICAgAAhBwsgBwvrBgEIfwJAAkAgASAAQQNqQXxxIgIgAGsiA0kNACABIANrIgRBAnYiBUUNACAEQQNxIQZBACEHQQAhAQJAIAIgAEYNAEEAIQhBACEBAkAgACACayIJQXxLDQBBACEIQQAhAQNAIAEgACAIaiICLAAAQb9/SmogAkEBaiwAAEG/f0pqIAJBAmosAABBv39KaiACQQNqLAAAQb9/SmohASAIQQRqIggNAAsLIAAgCGohAgNAIAEgAiwAAEG/f0pqIQEgAkEBaiECIAlBAWoiCQ0ACwsgACADaiEJAkAgBkUNACAJIARB/P///wdxaiICLAAAQb9/SiEHIAZBAUYNACAHIAIsAAFBv39KaiEHIAZBAkYNACAHIAIsAAJBv39KaiEHCyAHIAFqIQgDQCAJIQMgBUUNAiAFQcABIAVBwAFJGyIHQQNxIQYCQAJAIAdBAnQiBEHwB3EiAQ0AQQAhAgwBCyADIAFqIQBBACECIAMhAQNAIAFBDGooAgAiCUF/c0EHdiAJQQZ2ckGBgoQIcSABQQhqKAIAIglBf3NBB3YgCUEGdnJBgYKECHEgAUEEaigCACIJQX9zQQd2IAlBBnZyQYGChAhxIAEoAgAiCUF/c0EHdiAJQQZ2ckGBgoQIcSACampqaiECIAFBEGoiASAARw0ACwsgBSAHayEFIAMgBGohCSACQQh2Qf+B/AdxIAJB/4H8B3FqQYGABGxBEHYgCGohCCAGRQ0ACyADIAdB/AFxQQJ0aiICKAIAIgFBf3NBB3YgAUEGdnJBgYKECHEhAQJAIAZBAUYNACACKAIEIglBf3NBB3YgCUEGdnJBgYKECHEgAWohASAGQQJGDQAgAigCCCICQX9zQQd2IAJBBnZyQYGChAhxIAFqIQELIAFBCHZB/4EccSABQf+B/AdxakGBgARsQRB2IAhqIQgMAQsCQCABDQBBAA8LIAFBA3EhAkEAIQlBACEIAkAgAUEESQ0AIAFBfHEhBUEAIQhBACEJA0AgCCAAIAlqIgEsAABBv39KaiABQQFqLAAAQb9/SmogAUECaiwAAEG/f0pqIAFBA2osAABBv39KaiEIIAUgCUEEaiIJRw0ACyACRQ0BCyAAIAlqIQEDQCAIIAEsAABBv39KaiEIIAFBAWohASACQX9qIgINAAsLIAgLRgACQCACQX9GDQAgACACIAEoAhARgICAgACAgICAAEUNAEEBDwsCQCADDQBBAA8LIAAgAyAEIAEoAgwRgYCAgACAgICAAAu/AgEHfyOAgICAAEEQayICJICAgIAAQQohAyAAKAIAIgQhBQJAIARB6AdJDQBBCiEDIAQhBQNAIAJBBmogA2oiBkF8aiAFIgAgAEGQzgBuIgVBkM4AbGsiB0H//wNxQeQAbiIIQQF0LwDrp4GAADsAACAGQX5qIAcgCEHkAGxrQf//A3FBAXQvAOungYAAOwAAIANBfGohAyAAQf+s4gRLDQALCwJAAkAgBUEJSw0AIAUhAAwBCyACQQZqIANBfmoiA2ogBSAFQf//A3FB5ABuIgBB5ABsa0H//wNxQQF0LwDrp4GAADsAAAsCQAJAIARFDQAgAEUNAQsgAkEGaiADQX9qIgNqIABBAXQtAOyngYAAOgAACyABQQFBAUEAIAJBBmogA2pBCiADaxC7gICAACEDIAJBEGokgICAgAAgAwsTAEHAp4GAAEErIAAQt4CAgAAAC18CAX8BfiOAgICAAEEgayIDJICAgIAAIAMgATYCCCADIAA2AgwgA0GBgICAAK1CIIYiBCADQQxqrYQ3AxggAyAEIANBCGqthDcDEEHEg4GAACADQRBqIAIQuICAgAAACwu8KQEAQYCAAQuzKWFzc2VydGlvbiBmYWlsZWQ6IHNlbGYucGVla2VkLmlzX25vbmUoKRZzbGljZSBpbmRleCBzdGFydHMgYXQgwA0gYnV0IGVuZHMgYXQgwAAgaW5kZXggb3V0IG9mIGJvdW5kczogdGhlIGxlbiBpcyDAEiBidXQgdGhlIGluZGV4IGlzIMAAEnJhbmdlIHN0YXJ0IGluZGV4IMAiIG91dCBvZiByYW5nZSBmb3Igc2xpY2Ugb2YgbGVuZ3RoIMAAEHJhbmdlIGVuZCBpbmRleCDAIiBvdXQgb2YgcmFuZ2UgZm9yIHNsaWNlIG9mIGxlbmd0aCDAAHJ1c3QvaGlzdG9yeS5ycwBydXN0L29ic2VydmF0aW9ucy5ycwAvcnVzdGMvMjBkZGQwMTcxNmE4N2MwZmNmMDZhZTQ3NTJkODVhNGFiYzE1YmNkZi9saWJyYXJ5L2NvcmUvc3JjL2l0ZXIvYWRhcHRlcnMvcGVla2FibGUucnMAL3J1c3RjLzIwZGRkMDE3MTZhODdjMGZjZjA2YWU0NzUyZDg1YTRhYmMxNWJjZGYvbGlicmFyeS9jb3JlL3NyYy9zbGljZS9tb2QucnMAJmNvcHlfZnJvbV9zbGljZTogc291cmNlIHNsaWNlIGxlbmd0aCAowCspIGRvZXMgbm90IG1hdGNoIGRlc3RpbmF0aW9uIHNsaWNlIGxlbmd0aCAowAEpABtBAABaAAAAJAEAABEAAABXSVRIIHJ1bnMgQVMgKFNFTEVDVCByLmNyZWF0ZWRfYXQgQVMgc3RhcnQsIENBU0UgV0hFTiByLmNvbXBsZXRlZF9hdCBJUyBOT1QgTlVMTCBUSEVOIHIuY29tcGxldGVkX2F0CiAgICAgIFdIRU4gci5zdGF0dXMgPSAncnVubmluZycgVEhFTiA/IFdIRU4gci5zdGF0dXMgPSAnZmFpbGVkJyBUSEVOIENPQUxFU0NFKHIudXNlcl9wYXVzZWRfYXQsIENBU1Qoci5vdXRwdXRfc3VibWl0dGVkX2F0IEFTIElOVEVHRVIpLCByLmNyZWF0ZWRfYXQpIEVORCBBUyAiZW5kIgogICAgRlJPTSB0YXNrX3N0YWdlX3JlY29yZHMgciBKT0lOIHdvcmtmbG93X25vZGVzIG4gT04gbi5pZCA9IHIubm9kZV9pZCBXSEVSRSByLmNyZWF0ZWRfYXQgPCA/IEFORCBuLmFzc2lnbmVlX3R5cGUgSU4gKCdjb2RleCcsJ2NsYXVkZScpKSwgdmFsaWQgQVMgKAogICAgICBTRUxFQ1Qgc3RhcnQsICJlbmQiIEZST00gcnVucyBXSEVSRSAiZW5kIiA+ID8gQU5EICJlbmQiID4gc3RhcnQKICAgICksIGV2ZW50cyBBUyAoCiAgICAgIFNFTEVDVCBNQVgoc3RhcnQsID8pIEFTIGF0LCAxIEFTIGRlbHRhIEZST00gdmFsaWQKICAgICAgVU5JT04gQUxMIFNFTEVDVCAiZW5kIiwgLTEgRlJPTSB2YWxpZCBXSEVSRSAiZW5kIiA8ID8KICAgICkgU0VMRUNUIGF0LCBTVU0oZGVsdGEpIEFTIGRlbHRhIEZST00gZXZlbnRzIEdST1VQIEJZIGF0IE9SREVSIEJZIGF0CkNvbmN1cnJlbnQgc3RhZ2UgcnVucyAocGVhayBwZXIgaG91cik6IDsgIAotIG5vbmUKLSAKVG9rZW4gbGVkZ2VyOiAlIG9mIHNlc3Npb24gdG9rZW5zIGF0dHJpYnV0ZWQgdG8gQXRlbGllciB3b3JrIChzY2FuIHN0aWxsIGNhdGNoaW5nIHVwKS4gTUIgdW5yZWFkLCA7IGZpZ3VyZXMgYmVsb3cgYXJlIHBhcnRpYWwuClRva2VuIGxlZGdlcjogbm8gcmVhZGluZ3MgaW4gdGhpcyB3aW5kb3c7IHRva2VuIGZpZ3VyZXMgYmVsb3cgYXJlIHVuYXZhaWxhYmxlLCBub3QgemVyby5QYWNlIGFsYXJtIHByb3ZpZGVySWQgKGFjY291bnQgYWNjb3VudEtleSkgZmlyZWQgIFRhaXBlaS4gV2luZG93IOKAkwpUb3AgdGFza3MgYnkgdG9rZW5zOlNFTEVDVCByLnRhc2tfaWQgQVMgdGFza0lkLCB0LnRpdGxlLCBTVU0oTUFYKDAsIHIuaW5wdXRfdG9rZW5zIC0gci5jYWNoZWRfaW5wdXRfdG9rZW5zKSArIHIub3V0cHV0X3Rva2VucykgQVMgdG9rZW5zLAogICAgQ09BTEVTQ0Uody5yZXdvcmtfcm91bmRzLCAwKSBBUyByZXdvcmsgRlJPTSBtb2RlbF9yZXF1ZXN0cyByIExFRlQgSk9JTiB0YXNrcyB0IE9OIHQuaWQgPSByLnRhc2tfaWQgTEVGVCBKT0lOIHdvcmtfdW5pdHMgdyBPTiB3LnRhc2tfaWQgPSByLnRhc2tfaWQKICAgIFdIRVJFIHIuYXQgPiA/IEFORCByLmF0IDw9ID8gQU5EIHIudGFza19pZCBJUyBOT1QgTlVMTCBHUk9VUCBCWSByLnRhc2tfaWQgT1JERVIgQlkgdG9rZW5zIERFU0MgTElNSVQgPwpUb3Agc3RhZ2VzIGJ5IHRva2VuczpTRUxFQ1QgQ09BTEVTQ0Uobi5uYW1lLCByLm5vZGVfaWQpIEFTIG5hbWUsIENPVU5UKERJU1RJTkNUIHIuc3RhZ2VfcmVjb3JkX2lkKSBBUyBydW5zLCBTVU0oTUFYKDAsIHIuaW5wdXRfdG9rZW5zIC0gci5jYWNoZWRfaW5wdXRfdG9rZW5zKSArIHIub3V0cHV0X3Rva2VucykgQVMgdG9rZW5zCiAgICBGUk9NIG1vZGVsX3JlcXVlc3RzIHIgTEVGVCBKT0lOIHdvcmtmbG93X25vZGVzIG4gT04gbi5pZCA9IHIubm9kZV9pZAogICAgV0hFUkUgci5hdCA+ID8gQU5EIHIuYXQgPD0gPyBBTkQgci5ub2RlX2lkIElTIE5PVCBOVUxMIEdST1VQIEJZIENPQUxFU0NFKG4ubmFtZSwgci5ub2RlX2lkKSBPUkRFUiBCWSB0b2tlbnMgREVTQyBMSU1JVCA/CkNoYW5nZSByZWNvcmRzLCBsYXN0IDI0aDpTRUxFQ1Qgb2NjdXJyZWRfYXQgQVMgYXQsIGNhdGVnb3J5LCB0aXRsZSBGUk9NIGNoYW5nZV9yZWNvcmRzIFdIRVJFIG9jY3VycmVkX2F0ID4gPyBBTkQgb2NjdXJyZWRfYXQgPD0gPyBPUkRFUiBCWSBvY2N1cnJlZF9hdApTZXR0aW5ncyBzYXZlZCwgbGFzdCAyNGg6ZXhlY3V0aW9uLXNldHRpbmdzLmpzb25xdW90YS1zZXR0aW5ncy5qc29uAAAA70kAABcAAAAGSgAAEwAAACBzYXZlZCBTRUxFQ1QgQ09BTEVTQ0UobGFuZSwgJy0nKSBBUyBsYW5lLCBTVU0oTUFYKDAsIGlucHV0X3Rva2VucyAtIGNhY2hlZF9pbnB1dF90b2tlbnMpICsgb3V0cHV0X3Rva2VucykgQVMgdG9rZW5zIEZST00gbW9kZWxfcmVxdWVzdHMKICAgIFdIRVJFIGF0ID4gPyBBTkQgYXQgPD0gPyBHUk9VUCBCWSBsYW5lIE9SREVSIEJZIHRva2VucyBERVNDClRva2VucyBieSBsYW5lOiBub25lIHJlY29yZGVkU0VMRUNUIENPVU5UKCopIEFTIHJ1bnMsIFNVTShuKSBBUyB0b3RhbCwgTUFYKG4pIEFTIHBlYWsgRlJPTSAoCiAgICBTRUxFQ1QgQ09VTlQoRElTVElOQ1QgQ0FTRSBXSEVOIGRlcHRoID4gMCBUSEVOIHRocmVhZF9pZCBFTkQpIEFTIG4gRlJPTSBtb2RlbF9yZXF1ZXN0cwogICAgV0hFUkUgYXQgPiA/IEFORCBhdCA8PSA/IEFORCBzdGFnZV9yZWNvcmRfaWQgSVMgTk9UIE5VTEwgR1JPVVAgQlkgc3RhZ2VfcmVjb3JkX2lkKQpTdWItYWdlbnRzIHBlciBzdGFnZSBydW46IHJ1bnNubyBzdGFnZSBydW5zIHJlY29yZGVkIHJ1bnMsIGF2ZXJhZ2UgdG90YWwsIG1heCBwZWFrbGFuZS1TRUxFQ1QgdC50aXRsZSwgQ09BTEVTQ0Uobi5uYW1lLCByLm5vZGVfaWQpIEFTIG5vZGUsIGUuc3RhcnRlZF9hdCBBUyBzdGFydGVkQXQsCiAgICAgIChTRUxFQ1QgQ09BTEVTQ0UoU1VNKE1BWCgwLCBtLmlucHV0X3Rva2VucyAtIG0uY2FjaGVkX2lucHV0X3Rva2VucykgKyBtLm91dHB1dF90b2tlbnMpLCAwKSBGUk9NIG1vZGVsX3JlcXVlc3RzIG0gV0hFUkUgbS5yb290X3Nlc3Npb25faWQgPSBlLnNlc3Npb25faWQgQU5EIG0uYXQgPiA/IEFORCBtLmF0IDw9ID8pIEFTIHRva2VucywKICAgICAgRVhJU1RTKFNFTEVDVCAxIEZST00gdGFza19ub2RlX3Zpc2l0cyB2IEpPSU4gYWdlbnRfaW50ZXJhY3Rpb25zIHEgT04gcS5zY29wZV9raW5kID0gJ3dvcmtmbG93LXN0YWdlJyBBTkQgcS5zY29wZV9pZCA9IHIudGFza19pZAogICAgICAgIEFORCBxLnNjb3BlX3ZlcnNpb24gPSB2Lm5vZGVfaWQgfHwgJzonIHx8IHYuYXJyaXZlZF9hdCBBTkQgcS5zdGF0dXMgPSAncGVuZGluZycgV0hFUkUgdi5pZCA9IHIudmlzaXRfaWQpIEFTIGZvcm1QZW5kaW5nCiAgICBGUk9NIHRva2VuX3VzYWdlX2V2ZW50cyBlIE5PVCBJTkRFWEVEIEpPSU4gdGFza19zdGFnZV9yZWNvcmRzIHIgT04gci5pZCA9IGUucmVmX2lkIExFRlQgSk9JTiB0YXNrcyB0IE9OIHQuaWQgPSBlLnNvdXJjZV9pZAogICAgTEVGVCBKT0lOIHdvcmtmbG93X25vZGVzIG4gT04gbi5pZCA9IHIubm9kZV9pZAogICAgV0hFUkUgZS5yb3dpZCBJTiAoCiAgICAgIFNFTEVDVCByb3dpZCBGUk9NIHRva2VuX3VzYWdlX2V2ZW50cyBXSEVSRSBlbmRlZF9hdCA+ID8KICAgICAgVU5JT04gQUxMCiAgICAgIFNFTEVDVCByb3dpZCBGUk9NIHRva2VuX3VzYWdlX2V2ZW50cyBXSEVSRSBzb3VyY2UgPSAndGFzaycgQU5EIGVuZGVkX2F0IElTIE5VTEwpCiAgICAgIEFORCBlLnNvdXJjZSA9ICd0YXNrJyBBTkQgZS5zdGFydGVkX2F0IDw9ID8KICAgICAgQU5EIChlLmVuZGVkX2F0ID4gPyBPUiAoZS5lbmRlZF9hdCBJUyBOVUxMIEFORCByLnN0YXR1cyA9ICdydW5uaW5nJykpCiAgICBPUkRFUiBCWSB0b2tlbnMgREVTQywgZS5zdGFydGVkX2F0LCBlLnJvd2lkCk9wZW4gc3RhZ2UgcnVucyBhdCBhbGFybTogOyAidGl0bGUiIG5vZGUgb3BlbiBzaW5jZSBzdGFydGVkQXQgaW4gd2luZG93Zm9ybVBlbmRpbmcsIGZvcm0gcGVuZGluZwAA9kAAAA8AAABKAAAADgAAAPZAAAAPAAAASgAAACwAAAD2QAAADwAAAEoAAAAUAAAA9kAAAA8AAAAyAAAAFAAAAPZAAAAPAAAAMgAAACcAAAD2QAAADwAAADAAAAAWAAAA9kAAAA8AAAAwAAAAJwAAAPZAAAAPAAAARAAAAA0AAAD2QAAADwAAACoAAAAOAAAA9kAAAA8AAAAlAAAACQAAAPZAAAAPAAAAJgAAAAkAAAB2QQAATQAAAPMDAAAcAAAAdkEAAE0AAAD0AwAAHAAAAHZBAABNAAAA+AMAACAAAAB2QQAATQAAAPgDAAArAAAAdGFza0lkICIsIHJld29yayByb3VuZHMgcmV3b3JrYXQgW2NhdGVnb3J5bnVsbF0gbmFtZTogIG92ZXIgIHJ1bnMAAAD2QAAADwAAADQAAAAfAAAAZGVsdGEAAAAGQQAAFAAAAIIAAAA2AAAAbWlkID4gbGVudG9rZW5za017Imxvd1JlbWFpbmluZyI6IuWJqemkmOmhjeW6puWBj+S9jiIsImxvd1VzYWdlIjoi55So6YeP5YGP5L2OIiwic3VycGx1cyI6IumHjeioreWJjeWwmuacieWJqemkmOmhjeW6piIsInVucmVhZGFibGUiOiLoroDkuI3liLDpoY3luqYiLCJwb29sTG93Ijoi6Ieq5YuV5YyW6aGN5bqm5b+r55So5a6MIiwicGFjZSI6IumhjeW6pua2iOiAl+mBjuW/qyJ99kAAAA8AAABeAAAAIwAAAGFzc2VydGlvbiBmYWlsZWQ6IGJ5dGVzIDw9IGlzaXplOjpNQVggYXMgdXNpemUgJiYgbWVtb3J5X2dyb3c6OjwwPihwYWdlcykgIT0gdXNpemU6Ok1BWAD2QAAADwAAAGEAAAAFAAAA9kAAAA8AAABmAAAAJAAAAPZAAAAPAAAAaAAAABgAAABjYWxsZWQgYE9wdGlvbjo6dW53cmFwKClgIG9uIGEgYE5vbmVgIHZhbHVlMDAwMTAyMDMwNDA1MDYwNzA4MDkxMDExMTIxMzE0MTUxNjE3MTgxOTIwMjEyMjIzMjQyNTI2MjcyODI5MzAzMTMyMzMzNDM1MzYzNzM4Mzk0MDQxNDI0MzQ0NDU0NjQ3NDg0OTUwNTE1MjUzNTQ1NTU2NTc1ODU5NjA2MTYyNjM2NDY1NjY2NzY4Njk3MDcxNzI3Mzc0NzU3Njc3Nzg3OTgwODE4MjgzODQ4NTg2ODc4ODg5OTA5MTkyOTM5NDk1OTY5Nzk4OTk=";

// src/pace.ts
var frame;
var compiled = new WebAssembly.Module(Buffer.from(wasm, "base64"));
var unavailable = () => {
  throw new Error("No quota poll in progress");
};
var noPoll = {
  timestamp: unavailable,
  sorted: unavailable,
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
    prepare(n) {
      const active = frame;
      active.gains = [];
      active.gains = active.usedGains(active.samples.slice(0, n));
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
var automationCapPercent = (id) => pace.default_cap(id.startsWith("claude"));
var providerCap = (provider) => provider.automationCapPercent ?? automationCapPercent(provider.id);
function createPacePolicy(usedGains) {
  function evaluate(history, accountKey, now, cap, latched, exact, provider, order) {
    const samples = [];
    const count = order?.length ?? history.length;
    const ordered = provider != null;
    for (let i = 0; i < count; i++) {
      const index = ordered ? count - 1 - i : i;
      const s = history[order ? order[index] : index];
      if (ordered && s.providerId !== provider || typeof s.usedPercent !== "number") continue;
      const action = pace.sample(
        s.accountKey === accountKey,
        s.connected,
        s.usedPercent,
        s.at,
        now,
        ordered && !samples.length && !exact,
        cap
      );
      if (action === 2) return { active: false, reading: null, overCap: true };
      if (action) samples.push(s);
    }
    if (ordered) samples.reverse();
    else samples.sort((a, b) => a.at - b.at);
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
  function paceVerdict(samples, providerId, accountKey, now, latched, cap = automationCapPercent(providerId), orderedPoll = false, order) {
    return evaluate(samples, accountKey, now, cap, latched, false, orderedPoll ? providerId : void 0, order);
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
function createObservationPolicy(usedGains) {
  const { paceKey, paceMessage, paceVerdict } = createPacePolicy(usedGains);
  function quotaObservations(snapshot, settings, now = Date.now(), history = [], latched = /* @__PURE__ */ new Set()) {
    const out = [];
    let provider;
    let order;
    const usage = (connected, used) => connected && typeof used === "number" ? used : NaN;
    const instance = instantiate(void 0, void 0, {
      timestamp: (i) => history[i].at,
      sorted(ptr, count) {
        order = new Uint32Array(instance.memory.buffer, ptr, count);
      },
      select(i) {
        provider = snapshot.providers[i];
        return !provider.closing;
      },
      sample_time: (i) => history[i].providerId === provider.id ? history[i].at : NaN,
      sample_usage: (i) => usage(history[i].connected, history[i].usedPercent),
      same_account: (i) => !!history[i].accountKey && history[i].accountKey === provider.accountKey,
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
          const verdict = paceVerdict(history, id, accountKey, now, latched.has(key), providerCap(provider), true, order);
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
var titles = JSON.parse(Buffer.from(pace.memory.buffer, pace.titles(), pace.titles_len()).toString());

// rust/host.mjs
var quotaPolicy = {
  contractVersion: 1,
  autoStartsAt,
  observations({ snapshot, settings, now, history, latched, usedGains }) {
    const rows = createObservationPolicy(usedGains).quotaObservations(snapshot, settings, now, history, latched);
    for (const item of rows) {
      item.title = item.accountName + " \xB7 " + titles[item.rule];
      item.message ??= `\u5DF2\u4F7F\u7528 ${item.usedPercent ?? "\u2014"}%\uFF0C\u5269\u9918 ${item.remainingPercent ?? "\u2014"}%\u3002`;
    }
    return rows;
  },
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
