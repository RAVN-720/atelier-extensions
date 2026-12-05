import type { WorkspaceTransport } from './transport'

const RETRY_MS = 5000

interface Hub { listeners: Set<() => void>; chats: Set<(conversationId: string) => void>; accounts: Set<() => void>; open(): void; close(): void }
const hubs = new WeakMap<WorkspaceTransport, Hub>()

/** One change stream per workspace client, shared by every subscriber (the workspace snapshot and the
 * screens' own reads): the first subscriber opens it and the last one to leave closes it. A stream that
 * ends or cannot open reconnects after 5 s. While the page is hidden or the native app is in the
 * background none is open; returning to the foreground opens a fresh one. `onChat` receives the
 * conversations named by chat events, `onAccounts` that the provider accounts changed. */
export function watchClient(client: WorkspaceTransport, listener: () => void, onChat?: (conversationId: string) => void, onAccounts?: () => void): () => void {
  let hub = hubs.get(client)
  if (!hub) { hub = createHub(client); hubs.set(client, hub) }
  const current = hub
  // A wrapper per subscription: two subscribers passing the same function stay independent.
  const subscription = () => listener()
  const chat = onChat && ((conversationId: string) => onChat(conversationId))
  current.listeners.add(subscription)
  const account = onAccounts && (() => onAccounts())
  if (chat) current.chats.add(chat)
  if (account) current.accounts.add(account)
  if (current.listeners.size === 1) current.open()
  return () => {
    if (!current.listeners.delete(subscription)) return
    if (chat) current.chats.delete(chat)
    if (account) current.accounts.delete(account)
    if (!current.listeners.size) current.close()
  }
}

function createHub(client: WorkspaceTransport): Hub {
  const listeners = new Set<() => void>()
  const chats = new Set<(conversationId: string) => void>()
  const accounts = new Set<() => void>()
  let stream: AbortController | null = null
  let retry: ReturnType<typeof setTimeout> | undefined
  let nativeActive = true
  const notify = () => { for (const listener of [...listeners]) listener() }
  const notifyChat = (conversationId: string) => { for (const chat of [...chats]) chat(conversationId) }
  const notifyAccounts = () => { for (const account of [...accounts]) account() }
  const foreground = () => nativeActive && document.visibilityState !== 'hidden'
  const connect = () => {
    if (!listeners.size || stream || !foreground()) return
    clearTimeout(retry)
    const current = new AbortController()
    stream = current
    // A transport that cannot stream (or throws) only loses the instant refresh; readers keep polling.
    void Promise.resolve().then(() => client.watch(notify, current.signal, notifyChat, notifyAccounts)).catch(() => {}).finally(() => {
      if (stream === current) stream = null
      if (listeners.size && !current.signal.aborted) retry = setTimeout(connect, RETRY_MS)
    })
  }
  // A suspended app can leave a stream silently dead; drop it and open a fresh one on return.
  const disconnect = () => { clearTimeout(retry); stream?.abort(); stream = null }
  const visibility = () => { if (foreground()) connect(); else disconnect() }
  const background = () => { nativeActive = false; disconnect() }
  const resume = () => { nativeActive = true; visibility() }
  return {
    listeners,
    chats,
    accounts,
    open() {
      // Native state is only known from events seen while open; a reopened hub starts active.
      nativeActive = client.active !== false
      document.addEventListener('visibilitychange', visibility)
      document.addEventListener('atelier:background', background)
      document.addEventListener('atelier:resume', resume)
      connect()
    },
    close() {
      document.removeEventListener('visibilitychange', visibility)
      document.removeEventListener('atelier:background', background)
      document.removeEventListener('atelier:resume', resume)
      disconnect()
    }
  }
}
