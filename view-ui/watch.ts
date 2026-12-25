import { pollInForeground } from './reads'

interface WatchTransport {
  watch(onChange: () => void, signal: AbortSignal, onChat?: (id: string) => void, onAccounts?: () => void): Promise<void>
}
interface Listener { change(): void; chat?: (id: string) => void; accounts?: () => void }
interface Hub { listeners: Set<Listener>; close(): void }
const hubs = new WeakMap<WatchTransport, Hub>()

/** A single visible stream per client. The Rust polling policy owns retry and
 * visibility transitions. A late event from an aborted stream must not reach
 * a later subscription. */
function open(client: WatchTransport, listeners: Set<Listener>) {
  let transport: WatchTransport | undefined = client
  const dispose = pollInForeground({
    async read(signal) {
      // Defer the transport until the first listener has a teardown handle.
      await Promise.resolve()
      if (signal.aborted || !transport) return null
      try {
        await transport.watch(
          () => { if (!signal.aborted) for (const { change } of [...listeners]) change() },
          signal,
          id => { if (!signal.aborted) for (const { chat } of [...listeners]) chat?.(id) },
          () => { if (!signal.aborted) for (const { accounts } of [...listeners]) accounts?.() }
        )
      } catch { /* Readers continue polling while the stream is unavailable. */ }
      return 5000
    }
  })
  return () => { transport = undefined; dispose() }
}

export function watchClient(client: WatchTransport, change: () => void, chat?: (id: string) => void, accounts?: () => void) {
  let target: WatchTransport | undefined = client
  let hub = hubs.get(client)
  let subscription: Listener | undefined = { change, chat, accounts }
  if (hub) {
    hub.listeners.add(subscription)
  } else {
    const listeners = new Set([subscription])
    hub = { listeners, close: open(client, listeners) }
    hubs.set(client, hub)
  }
  return () => {
    if (!hub || !target || !subscription) return
    hub.listeners.delete(subscription)
    subscription = undefined
    if (!hub.listeners.size) {
      // Remove this generation before aborting. Abort handlers can resubscribe.
      hubs.delete(target)
      hub.close()
    }
    target = undefined
    hub = undefined
  }
}
