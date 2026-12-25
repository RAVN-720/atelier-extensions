// Timers belong to Node. Each scheduler has a private Rust state machine.
const moduleBytes = new WebAssembly.Module(Buffer.from('__WASM__', 'base64'))
const create = () => new WebAssembly.Instance(moduleBytes).exports
exports.policy = create()
exports.startTranslationScheduler = function startTranslationScheduler(host) {
  const state = create()
  let timer, due
  async function pass(fromWake) {
    if (!state.begin(fromWake)) return
    try {
      if (!host.active()) return
      while (state.poll() && host.active() && host.next()) {
        const more = await host.translate()
        host.changed()
        if (!more) break
      }
    } catch (error) { console.error('[workflow-prompts] translating failed:', error) }
    finally { state.finish() }
  }
  function wake() {
    const delay = state.wake()
    if (delay) {
      due = setTimeout(() => { due = undefined; void pass(1) }, delay)
      due.unref()
    }
  }
  function tick() {
    const delay = state.poll()
    if (delay) {
      timer = setTimeout(() => { void pass(0); tick() }, delay)
      timer.unref()
    }
  }
  host.wake.translate = wake
  tick()
  return () => {
    state.stop()
    clearTimeout(timer)
    clearTimeout(due)
    if (host.wake.translate === wake) host.wake.translate = () => undefined
  }
}

// The shared guest only retains small, wiped scratch space. A long field
// uses an independent instance, released before reading the next answer.
function field(input, index) {
  if (input.length > 0x3fffffff) throw new RangeError('Translation field exceeds Wasm address space')
  const engine = input.length > 4096 ? create() : exports.policy
  const pointer = engine.reserve_field(input.length)
  const bytes = Buffer.from(engine.memory.buffer, pointer, input.length * 2)
  try {
    bytes.write(input, 'utf16le')
    if (index) return engine.reply_index()
    const size = engine.normalize_reply()
    return bytes.toString('utf16le', 0, size * 2)
  } finally { bytes.fill(0) }
}
exports.replyIndex = input => field(input, true)
exports.replyText = input => field(input, false)
