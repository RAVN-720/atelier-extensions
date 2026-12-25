'use strict'
// The kernel returns exclusive UTF-16 offsets. Keep only a small reusable
// window. Larger responses get their own instance and cannot grow the cache.
const compiled = new WebAssembly.Module(Buffer.from('__WASM__', 'base64'))
const create = () => new WebAssembly.Instance(compiled).exports
const small = create()
const capacity = 4096
const base = small.reserve(capacity)
exports.lastJsonValue = function lastJsonValue(text, open) {
  if (!text.includes(open)) return undefined
  const kernel = text.length <= capacity ? small : create()
  const pointer = kernel === small ? base : kernel.reserve(text.length)
  const words = new Uint32Array(kernel.memory.buffer, pointer, text.length)
  for (let i = 0; i < words.length; i++) words[i] = text.charCodeAt(i)
  kernel.index(text.length, open.charCodeAt(0))
  let last = 0, best
  for (let i = 0; i < words.length; i++) {
    const end = words[i]
    if (end <= last || end >= 0x80000000) continue
    try { best = JSON.parse(text.slice(i, end)); last = end } catch { /* prose or a fragment */ }
  }
  return best
}
