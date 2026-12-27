import { useSyncExternalStore } from 'react'
import { pollInForeground } from '../../../../../../view-ui/reads'
import { watchClient } from '../../../../../../view-ui/watch'
import policy from '../../../roster.json'
import { sameJson, shareStructure } from '../structural-share'
import type { WorkspaceTransport } from '../transport'

interface OwnerAvatar { id: string; status: 'generating' | 'ready' | 'failed'; dataUrl?: string }
export interface OwnerSummary { id: string; handle: string; name: string; avatar: OwnerAvatar | null }

type Avatar = { dataUrl?: string; request?: AbortController; retry?: ReturnType<typeof setTimeout>; stage: number }
const rosters = new WeakMap<WorkspaceTransport, ReturnType<typeof createRoster>>()

/** One roster per transport. Keep only mention fields and the current avatar
 * slots across remounts. Requests, timers and the watch belong to subscribers. */
function createRoster(client: WorkspaceTransport) {
  let owners: OwnerSummary[] | null = null
  let snapshot: OwnerSummary[] | null = null
  const slots = new Map<string, Avatar>()
  const listeners = new Set<() => void>()
  let stop: (() => void) | undefined
  function publish() {
    if (!owners) return
    const next = shareStructure(snapshot, owners.map(owner => {
      const avatar = owner.avatar
      const dataUrl = avatar?.status === 'ready' && !avatar.dataUrl && slots.get(avatar.id)?.dataUrl
      return dataUrl ? { ...owner, avatar: { ...avatar, dataUrl } } : owner
    }))
    if (snapshot === next) return
    snapshot = next
    for (const listener of listeners) listener()
  }
  function cancel(slot: Avatar) {
    slot.request?.abort()
    clearTimeout(slot.retry)
    slot.request = slot.retry = undefined
    slot.stage = 0
  }
  async function load(id: string, slot: Avatar) {
    const request = slot.request = new AbortController()
    try {
      const avatar = await client.call<OwnerAvatar>('owners.avatar', { avatarId: id }, undefined, request.signal)
      if (request.signal.aborted) return
      if (avatar?.status === 'ready' && avatar.dataUrl) {
        slot.dataUrl = avatar.dataUrl
        publish()
      }
    } catch { /* Retry while the roster still references this avatar. */ }
    finally {
      if (!request.signal.aborted) {
        slot.request = undefined
        if (!slot.dataUrl) {
          const [delay, stage] = policy.retries[slot.stage]
          slot.stage = stage
          slot.retry = setTimeout(() => { slot.retry = undefined; pump() }, delay)
        }
        // A transport can throw synchronously. Never recurse through the whole roster.
        queueMicrotask(pump)
      }
    }
  }
  function pump() {
    if (!listeners.size) return
    let running = 0
    for (const slot of slots.values()) if (slot.request) running++
    for (const [id, slot] of slots) {
      if (!policy.start[running]) break
      const state = Number(!!slot.dataUrl) | Number(!!slot.request) << 1 | Number(!!slot.retry) << 2
      if (policy.start[running] & (1 << state)) { running++; void load(id, slot) }
    }
  }
  async function read(signal: AbortSignal) {
    try {
      const rows = await client.call<OwnerSummary[]>('owners.list', {}, undefined, signal)
      if (signal.aborted) return null
      const next = rows.map(({ id, handle, name, avatar }) => ({
        id, handle, name, avatar: avatar ? { id: avatar.id, status: avatar.status, dataUrl: avatar.dataUrl } : null
      }))
      if (sameJson(owners, next)) return policy.poll
      owners = next
      const wanted = new Set<string>()
      for (const { avatar } of owners) if (avatar?.status === 'ready' && !avatar.dataUrl) wanted.add(avatar.id)
      for (const [id, slot] of slots) if (!wanted.has(id)) { slots.delete(id); cancel(slot) }
      for (const id of wanted) if (!slots.has(id)) slots.set(id, { stage: 0 })
      publish()
      pump()
    } catch { /* The composer keeps the last confirmed roster until the next poll. */ }
    return policy.poll
  }
  return {
    snapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener)
      if (listeners.size === 1) {
        // Resuming the host starts a fresh poll, superseding any queued
        // workspace events from before suspension.
        let poll: ReturnType<typeof pollInForeground> | undefined
        const pause = () => { poll?.(); poll = undefined }
        const resume = () => { pause(); poll = pollInForeground({ read }) }
        document.addEventListener('atelier:background', pause)
        document.addEventListener('atelier:resume', resume)
        resume()
        const unwatch = watchClient(client, () => poll?.now())
        stop = () => {
          document.removeEventListener('atelier:background', pause)
          document.removeEventListener('atelier:resume', resume)
          pause(); unwatch()
          for (const slot of slots.values()) cancel(slot)
        }
        pump()
      }
      return () => {
        if (!listeners.delete(listener) || listeners.size) return
        const close = stop
        stop = undefined
        close?.()
      }
    }
  }
}

export function useOwners(client: WorkspaceTransport) {
  let roster = rosters.get(client)
  if (!roster) rosters.set(client, roster = createRoster(client))
  return { owners: useSyncExternalStore(roster.subscribe, roster.snapshot, roster.snapshot) }
}
