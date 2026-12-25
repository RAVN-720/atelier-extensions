'use strict'
const compiled = new WebAssembly.Module(Buffer.from('__WASM__', 'base64'))
const instance = (env = {}) => new WebAssembly.Instance(compiled, { env: { field() {}, entry() {}, ...env } }).exports
const policy = instance()
exports.MATTER_MIN_DELAY_MS = policy.minimum()
exports.MATTER_MAX_DELAY_MS = policy.maximum()
exports.MATTER_FALLBACK_DELAY_MS = policy.fallback()
exports.MATTER_CLOSE_CHOICE = '結案'
exports.MATTER_CONTINUE_CHOICE = '繼續追蹤'
exports.clampMatterRunAt = (at, now = Date.now()) => policy.clamp(at, now)
exports.createTimelineIndex = instance
