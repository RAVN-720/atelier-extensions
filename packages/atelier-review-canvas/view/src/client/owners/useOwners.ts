import { useEffect, useMemo, useReducer } from 'react'
import type { OwnerAvatar, OwnerMention, OwnerProfile, OwnerSummary } from '../../shared/contracts/owners'
import { useConfirmedRead } from '../useConfirmedRead'
import type { WorkspaceTransport } from '../transport'

export { useConfirmedRead } from '../useConfirmedRead'

/** Avatar image bytes by avatar id, per client. Summaries carry only id and status; the bytes of a ready
 * avatar are fetched once through owners.avatar and kept for the client's lifetime (an id never changes image). */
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
    }
  }, [cache])
  // A transport that answers something other than a list (a test double, an old daemon) shows no bytes.
  const list = Array.isArray(owners) ? owners : []
  const missing = list.flatMap(o => o.avatar?.status === 'ready' && !o.avatar.dataUrl && !cache.bytes.has(o.avatar.id) ? [o.avatar.id] : []).join('\n')
  useEffect(() => { for (const id of missing ? missing.split('\n') : []) loadAvatar(client, cache, id) }, [client, cache, missing])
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
  const { value, error, reload } = useConfirmedRead<OwnerSummary[]>(client, 'owners', signal => client.call('owners.list', {}, undefined, signal))
  const owners = useAvatarBytes(client, value)
  return { owners: owners ?? null, error, reload }
}

const RESIDENT_POLL_MS = 60_000
/** Every current and past resident conversation id, archived owners included, cached per client.
 * `known` turns true once a read answered (or failed): until then a conversation's residency is unknown. */
export function useResidentConversations(client: WorkspaceTransport): { ids: ReadonlySet<string>; known: boolean } {
  const { value, error } = useConfirmedRead<{ conversationIds: string[] } | null>(client, 'resident-conversations',
    signal => client.call('owners.residentConversations', {}, undefined, signal), () => RESIDENT_POLL_MS)
  const ids = useMemo(() => new Set(Array.isArray(value?.conversationIds) ? value.conversationIds : []), [value])
  return { ids, known: value !== undefined || error !== null }
}

export function useOwnerProfile(client: WorkspaceTransport, ownerId: string | null): { profile: OwnerProfile | null; error: string | null; reload(): void } {
  const { value, error, reload } = useConfirmedRead<OwnerProfile>(client, ownerId && `owner:${ownerId}`, signal => client.call('owners.get', { ownerId }, undefined, signal))
  const profiles = useAvatarBytes(client, useMemo(() => value && [value], [value]))
  return { profile: profiles?.[0] ?? null, error, reload }
}

const EMPTY: OwnerMention[] = []
const pending = (m: OwnerMention) => m.status === 'queued' || m.status === 'thinking'
/** @mentions made from one chat or work session; polls faster while one is still being answered. */
export function useOwnerMentions(client: WorkspaceTransport, source: { kind: 'chat' | 'work_session'; id: string } | null): { mentions: OwnerMention[]; reload(): void } {
  const key = source && `mentions:${source.kind}:${source.id}`
  const { value, reload } = useConfirmedRead<OwnerMention[]>(client, key, signal => client.call('owners.mentions', { sourceKind: source!.kind, sourceId: source!.id }, undefined, signal),
    list => Array.isArray(list) && list.some(pending) ? 2000 : 10_000)
  return { mentions: value ?? EMPTY, reload }
}
