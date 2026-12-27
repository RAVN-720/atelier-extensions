import { useEffect, useMemo, useReducer } from 'react'
import { useConfirmedRead } from '../useConfirmedRead'
import type { WorkspaceTransport } from '../transport'

interface OwnerAvatar { id: string; status: 'generating' | 'ready' | 'failed'; dataUrl?: string }
export interface OwnerSummary { id: string; handle: string; name: string; avatar: OwnerAvatar | null }

// Confirmed reads survive remounts. Discard chat histories and pending interactions before caching.
async function readMentions(client: WorkspaceTransport, signal: AbortSignal): Promise<OwnerSummary[]> {
  const rows = await client.call<OwnerSummary[]>('owners.list', {}, undefined, signal)
  return rows.map(({ id, handle, name, avatar }) => ({
    id, handle, name,
    avatar: avatar ? { id: avatar.id, status: avatar.status, dataUrl: avatar.dataUrl } : null
  }))
}

/** The confirmed owner list is shared across readers. Keep only its current avatar ids. */
interface AvatarCache { bytes: Map<string, string>; inflight: Map<string, AbortController>; queued: Set<string>; failures: Map<string, number>; retries: Map<string, ReturnType<typeof setTimeout>>; listeners: Set<() => void> }
const avatarCaches = new WeakMap<WorkspaceTransport, AvatarCache>()
function avatarCacheFor(client: WorkspaceTransport): AvatarCache {
  let cache = avatarCaches.get(client)
  if (!cache) { cache = { bytes: new Map(), inflight: new Map(), queued: new Set(), failures: new Map(), retries: new Map(), listeners: new Set() }; avatarCaches.set(client, cache) }
  return cache
}
/** Waits before refetching after the 1st, 2nd and later failures. */
export const AVATAR_RETRY_MS = [10_000, 30_000, 60_000] as const
function loadAvatar(client: WorkspaceTransport, cache: AvatarCache, id: string): void {
  if (cache.bytes.has(id) || cache.inflight.has(id) || cache.retries.has(id)) return
  // Leave transport connections available for page content and the live stream.
  // A whole owner's roster must not queue image reads ahead of the next page.
  if (cache.inflight.size >= 2) { cache.queued.add(id); return }
  const controller = new AbortController()
  cache.inflight.set(id, controller)
  const failed = () => {
    if (controller.signal.aborted) return
    const attempt = (cache.failures.get(id) ?? 0) + 1
    cache.failures.set(id, attempt)
    // Retried with backoff while an avatar hook is mounted; the tile shows meanwhile. Unmounted, the next mount fetches again.
    cache.retries.set(id, setTimeout(() => {
      cache.retries.delete(id)
      if (cache.listeners.size) loadAvatar(client, cache, id)
    }, AVATAR_RETRY_MS[Math.min(attempt, AVATAR_RETRY_MS.length) - 1]))
  }
  void client.call<OwnerAvatar>('owners.avatar', { avatarId: id }, undefined, controller.signal).then(avatar => {
    if (controller.signal.aborted) return
    if (avatar?.status !== 'ready' || !avatar.dataUrl) { failed(); return }
    cache.failures.delete(id)
    cache.bytes.set(id, avatar.dataUrl)
    for (const listener of [...cache.listeners]) listener()
  }, failed).finally(() => {
    if (cache.inflight.get(id) !== controller) return
    cache.inflight.delete(id)
    if (!cache.listeners.size) return
    for (const next of cache.queued) {
      if (cache.inflight.size >= 2) break
      cache.queued.delete(next)
      loadAvatar(client, cache, next)
    }
  })
}

/** Fills `dataUrl` on ready avatars from the client's avatar cache, fetching the ones it lacks. */
function useAvatarBytes<T extends OwnerSummary>(client: WorkspaceTransport, owners: T[] | undefined): T[] | undefined {
  const [version, render] = useReducer(n => n + 1, 0)
  const cache = avatarCacheFor(client)
  useEffect(() => {
    cache.listeners.add(render)
    return () => {
      cache.listeners.delete(render)
      if (cache.listeners.size) return
      cache.queued.clear()
      // The last reader left: free the HTTP connections for the destination page.
      // Remove ownership immediately; a transport ignoring abort cannot block a return.
      for (const controller of cache.inflight.values()) controller.abort()
      cache.inflight.clear()
      for (const timer of cache.retries.values()) clearTimeout(timer)
      cache.retries.clear()
      cache.failures.clear()
    }
  }, [cache])
  useEffect(() => {
    if (!Array.isArray(owners)) return
    const wanted = new Set<string>()
    for (const { avatar } of owners) if (avatar?.status === 'ready' && !avatar.dataUrl) wanted.add(avatar.id)
    for (const id of cache.queued) if (!wanted.has(id)) cache.queued.delete(id)
    for (const [id, controller] of cache.inflight) if (!wanted.has(id)) {
      cache.inflight.delete(id)
      controller.abort()
    }
    for (const [id, timer] of cache.retries) if (!wanted.has(id)) {
      clearTimeout(timer)
      cache.retries.delete(id)
    }
    for (const id of cache.failures.keys()) if (!wanted.has(id)) cache.failures.delete(id)
    for (const id of cache.bytes.keys()) if (!wanted.has(id)) cache.bytes.delete(id)
    for (const id of wanted) loadAvatar(client, cache, id)
  }, [client, cache, owners])
  // `version` marks new bytes in the cache.
  return useMemo(() => !Array.isArray(owners) ? owners : owners.map(owner => {
    const avatar = owner.avatar
    if (avatar?.status !== 'ready' || avatar.dataUrl) return owner
    const dataUrl = cache.bytes.get(avatar.id)
    return dataUrl ? { ...owner, avatar: { ...avatar, dataUrl } } : owner
  }), [owners, cache, version]) // eslint-disable-line react-hooks/exhaustive-deps
}

/** Owner list. `null` only until the first successful read. */
export function useOwners(client: WorkspaceTransport): { owners: OwnerSummary[] | null; error: string | null; reload(): void } {
  const { value, error, reload } = useConfirmedRead<OwnerSummary[]>(client, 'owners', signal => readMentions(client, signal))
  const owners = useAvatarBytes(client, value)
  return { owners: owners ?? null, error, reload }
}
