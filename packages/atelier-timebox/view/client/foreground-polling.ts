/** A read loop whose lifetime follows both Web visibility and native App state.
 * Returning null stops polling until foreground; a delay schedules the next read.
 * Each request owns its abort signal, so an ignored abort cannot re-arm the loop.
 * `now()` reads at once; while a read is in flight it never cancels it, and reads
 * once more right after it lands (a slow link still sees a streaming reply grow).
 */
export function pollInForeground({ read, onForegroundChange, isActive = () => true }: {
  read: (signal: AbortSignal) => Promise<number | null>
  isActive?: () => boolean
  onForegroundChange?: (foreground: boolean) => void
}) {
  let nativeActive = isActive()
  let disposed = false
  let foreground = nativeActive && document.visibilityState !== 'hidden'
  let reading = false
  let again = false
  let request: AbortController | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    clearTimeout(timer)
    request?.abort()
    request = null
    reading = false
  }
  const load = async () => {
    if (disposed || !foreground || reading) return
    clearTimeout(timer)
    const current = new AbortController()
    request = current
    reading = true
    try {
      const delay = await read(current.signal)
      if (!disposed && foreground && request === current && !current.signal.aborted && delay !== null) {
        timer = setTimeout(() => void load(), again ? 0 : delay)
      }
    } finally {
      if (request === current) { reading = false; again = false }
    }
  }
  const now = () => {
    if (disposed || !foreground) return
    if (reading) { again = true; return }
    void load()
  }
  const update = () => {
    const next = nativeActive && document.visibilityState !== 'hidden'
    if (next === foreground) return
    foreground = next
    if (!next) stop()
    onForegroundChange?.(next)
    if (next) void load()
  }
  const background = () => { nativeActive = false; update() }
  const resume = () => { nativeActive = true; update() }
  document.addEventListener('visibilitychange', update)
  document.addEventListener('atelier:background', background)
  document.addEventListener('atelier:resume', resume)
  onForegroundChange?.(foreground)
  if (foreground) void load()
  const dispose = () => {
    disposed = true
    stop()
    document.removeEventListener('visibilitychange', update)
    document.removeEventListener('atelier:background', background)
    document.removeEventListener('atelier:resume', resume)
  }
  return Object.assign(dispose, { now })
}
