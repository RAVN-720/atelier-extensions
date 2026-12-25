'use strict'
const compiled = new WebAssembly.Module(Buffer.from('__WASM__', 'base64'))
const instance = (env = {}) => new WebAssembly.Instance(compiled, { env: { unit() { throw new Error("Missing document") }, newline() { throw new Error("Missing document") }, field() {}, entry() {}, local_time() { throw new Error("Missing wall clock") }, ...env } }).exports
const policy = instance()
exports.MATTER_MIN_DELAY_MS = policy.minimum()
exports.MATTER_MAX_DELAY_MS = policy.maximum()
exports.MATTER_FALLBACK_DELAY_MS = policy.fallback()
exports.MATTER_CLOSE_CHOICE = '結案'
exports.MATTER_CONTINUE_CHOICE = '繼續追蹤'
exports.clampMatterRunAt = (at, now = Date.now()) => policy.clamp(at, now)
exports.createTimelineIndex = instance
const attention = ['none', 'notice', 'close']
exports.summaryState = (...args) => {
  const state = policy.summary(...args)
  return { attention: attention[state & 3], watching: !!(state & 4), unread: !!(state & 8) }
}
// Copy the selected label out of the bounded scratch region. Keeping a
// short sliced JS string would retain the entire decoded file tail.
exports.lastLine = text => {
  const pointer = policy.reserve(text.length)
  const scratch = Buffer.from(policy.memory.buffer, pointer, text.length * 2)
  scratch.write(text, 'utf16le')
  const length = policy.last_line()
  return length ? scratch.toString('utf16le', 0, length * 2) : null
}
exports.store = policy
