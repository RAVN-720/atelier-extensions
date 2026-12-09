/** One read at a time, with one trailing read for any burst of invalidations.
 * Channels are independent so an unavailable service cannot hold up its peers.
 */
export function createRefreshChannel<T>(read: () => Promise<T>, apply: (value: T) => void, onError?: (error: unknown) => void) {
  let active = true
  let running = false
  let dirty = false
  let enabled = true
  let generation = 0
  let drain: Promise<void> | null = null
  const refresh = (): Promise<void> => {
    if (!active) return Promise.resolve()
    dirty = true
    if (!enabled) return Promise.resolve()
    if (running) return drain!
    running = true
    // Create the shared receipt before invoking read(), which may synchronously
    // trigger another invalidation. Awaiters include the trailing fresh read.
    let finish!: () => void
    const receipt = new Promise<void>(resolve => { finish = resolve })
    drain = receipt
    void (async () => {
      try {
        while (active && enabled && dirty) {
          dirty = false
          const version = generation
          try {
            const value = await read()
            if (active && enabled && version === generation) apply(value)
          } catch (error) {
            // A failed obsolete request must not replace the current owner's feedback.
            if (active && enabled && version === generation) onError?.(error)
          }
        }
      } finally { running = false; drain = null; finish() }
    })()
    return receipt
  }
  return {
    refresh,
    // A mutation receipt supersedes any read started before it.
    invalidate: () => { generation++; dirty = true },
    // Visibility is owned by the caller. Pausing invalidates an in-flight
    // snapshot and retains one dirty bit; the caller refreshes on resume.
    setEnabled: (next: boolean) => { if (enabled !== next) { enabled = next; generation++ } },
    stop: () => { active = false; dirty = false }
  }
}
