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
