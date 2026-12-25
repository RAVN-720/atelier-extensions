import policy from '../tools/view-reads/transitions.json'

/** Rust compiles the state transitions before bundling. Keep promises, timers,
 * and visibility listeners local to the iframe. */
function transitions(initial = 0) {
  let state = initial
  return (event: readonly number[]) => {
    const action = event[state]
    state = action & policy.mask
    return action
  }
}

/** A burst of refreshes shares one receipt including the trailing read. */
export function createRefreshChannel<T>(read: () => Promise<T>, apply: (value: T) => void, onError?: (error: unknown) => void) {
  // A host read can remain pending indefinitely. A stopped channel must not
  // keep the detached component, its callbacks or its last result alive.
  let readNow: typeof read | undefined = read
  let publish: typeof apply | undefined = apply
  const move = transitions()
  let version = 0
  let drain: Promise<void> | null = null
  function change(event: readonly number[]) {
    if (move(event) & policy.invalidate) version++
  }
  function refresh(): Promise<void> {
    const action = move(policy.Refresh)
    if (action & policy.join) return drain!
    if (!(action & policy.start)) return Promise.resolve()
    // Install the receipt before calling read(), which can reenter refresh().
    let finish!: () => void
    const receipt = new Promise<void>(resolve => { finish = resolve })
    drain = receipt
    void (async () => {
      try {
        do {
          const current = version
          try {
            const value = await readNow!()
            if (version === current) publish?.(value)
          } catch (error) {
            if (version === current) onError?.(error)
          }
        } while (move(policy.Finish) & policy.start)
      } finally { move(policy.Reset); drain = null; finish() }
    })()
    return receipt
  }
  return {
    refresh,
    invalidate: () => change(policy.Invalidate),
    setEnabled: (next: boolean) => change(next ? policy.Enable : policy.Disable),
    stop() {
      change(policy.Stop)
      readNow = undefined
      publish = undefined
      onError = undefined
    }
  }
}

/** One request per visible view. A stale callback after abort cannot rearm
 * the timer. Timebox stops on null even when a wake arrived during the read. */
export function pollInForeground({ read, onForegroundChange, isActive, stopOnNull = false }: {
  read: (signal: AbortSignal) => Promise<number | null>
  onForegroundChange?: (foreground: boolean) => void
  isActive?: () => boolean
  stopOnNull?: boolean
}) {
  let readNow: typeof read | undefined = read
  let nativeActive = isActive?.() ?? true
  const visible = () => nativeActive && document.visibilityState !== 'hidden'
  const foreground = visible()
  const move = transitions(foreground ? 0 : policy.paused)
  let request: AbortController | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  function stop() {
    clearTimeout(timer)
    request?.abort()
    request = null
  }
  async function load() {
    clearTimeout(timer)
    const current = new AbortController()
    request = current
    let delay: number | null | undefined
    try {
      delay = await readNow!(current.signal)
    } finally {
      if (request === current && !current.signal.aborted) {
        const event = delay === undefined ? policy.Failed : delay !== null ? policy.Delay : stopOnNull ? policy.StopOnNull : policy.Idle
        const action = move(event)
        if (action & policy.schedule) timer = setTimeout(tick, action & policy.immediate ? 0 : delay!)
      }
    }
  }
  const tick = () => { if (move(policy.Tick) & policy.start) void load() }
  const now = () => { if (move(policy.Wake) & policy.start) void load() }
  const update = () => {
    const next = visible()
    const action = move(next ? policy.Show : policy.Hide)
    if (action & policy.abort) stop()
    if (action & policy.notify) {
      onForegroundChange?.(next)
      if (next) tick()
    }
  }
  const background = () => { nativeActive = false; update() }
  const resume = () => { nativeActive = true; update() }
  document.addEventListener('visibilitychange', update)
  document.addEventListener('atelier:background', background)
  document.addEventListener('atelier:resume', resume)
  onForegroundChange?.(foreground)
  if (foreground) tick()
  const dispose = () => {
    if (move(policy.Dispose) & policy.abort) stop()
    readNow = undefined
    onForegroundChange = undefined
    document.removeEventListener('visibilitychange', update)
    document.removeEventListener('atelier:background', background)
    document.removeEventListener('atelier:resume', resume)
  }
  return Object.assign(dispose, { now })
}
