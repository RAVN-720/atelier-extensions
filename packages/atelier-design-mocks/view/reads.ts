import { readConfirmed, saveConfirmed, trackRead } from '../../../view-ui/confirmed'
import { useEffect, useRef, useState } from 'react'
import { createRefreshChannel } from '../../../view-ui/reads'
import type { DesignMockImage, DesignMockList, DesignMockView } from '@atelier-shared/contracts/design-mocks'
import type { ViewBridge } from './bridge'
import limits from './limits.json'

// Share one reader while mounted. Only bounded, confirmed data survives
// navigation. A pending bridge promise must not own a detached panel.
function reader<T>(limit: number, read: (view: ViewBridge, taskId: string, id: string) =>
  Promise<{ version: string; value: T }>, remember: (value: T) => boolean = () => true) {
  type Snapshot = { slot: string; version: string; value: T | null; failures: number }
  const history = new Map<string, Snapshot>()
  const live = new Map<string, ReturnType<typeof connect>>()
  function connect(taskId: string, id: string, snapshot: Snapshot) {
    const cacheKey = ['design', snapshot.slot]
    const clients = new Map<(next: Snapshot) => void, ViewBridge>()
    let pending = false
    const query = { clients, snapshot, get pending() { return pending }, channel: createRefreshChannel(
      () => { pending = true; return trackRead(read(clients.values().next().value!, taskId, id), cacheKey) },
      next => {
        const { slot, version, value } = query.snapshot
        query.snapshot = { slot, version: next.version, value: value && version === next.version ? value : next.value, failures: 0 }
        history.delete(slot)
        if (remember(next.value)) {
          history.set(slot, query.snapshot)
          if (!value || version !== next.version) saveConfirmed(cacheKey, next)
        }
        if (history.size > limit) history.delete(history.keys().next().value!)
        notify()
      },
      () => { query.snapshot = { ...query.snapshot, failures: query.snapshot.failures + 1 }; notify() }
    ) }
    function notify() {
      pending = false
      for (const client of clients.keys()) client(query.snapshot)
    }
    if (!snapshot.value) void readConfirmed<{version: string; value: T}>(cacheKey).then(saved => {
      if (!saved || !clients.size || query.snapshot.value || typeof saved.version !== 'string') return
      if (id ? typeof saved.value !== 'string' || !/^data:image\/(png|jpeg|webp);base64,/.test(saved.value)
        : !Array.isArray((saved.value as DesignMockList)?.pages) || (saved.value as DesignMockList).taskId !== taskId) return
      query.snapshot = { ...query.snapshot, version: saved.version, value: saved.value }
      for (const client of clients.keys()) client(query.snapshot)
    }).catch(() => {})
    return query
  }
  function useRead(view: ViewBridge, taskId: string | null, mock: DesignMockView | null, revision: unknown, active: boolean) {
    const id = mock?.id ?? '', sha = mock?.sha256
    const slot = JSON.stringify([taskId, id]), key = slot + (sha ?? "")
    const [last, setLast] = useState<Snapshot>()
    const previous = useRef<string | null>(null)
    const snapshot = live.get(key)?.snapshot ?? (last?.slot === slot ? last : history.get(slot))
      ?? { slot, version: '', value: null, failures: 0 }
    useEffect(() => {
      if (!taskId) { setLast(undefined); return }
      const query = live.get(key) ?? connect(taskId, id, snapshot)
      live.set(key, query)
      query.clients.set(setLast, view)
      if (last && last.slot !== slot) setLast(query.snapshot)
      return () => {
        query.clients.delete(setLast)
        if (!query.clients.size) { query.channel.stop(); live.delete(key) }
      }
    }, [view, key])
    useEffect(() => {
      if (!taskId || !active) return
      const query = live.get(key)!
      if (sha && query.snapshot.version === sha) return
      // A new panel joins. Only list revisions request a trailing read.
      const refresh = !sha && previous.current === key
      previous.current = key
      if (query.pending && !refresh) return
      void query.channel.refresh()
    }, [view, key, revision, active])
    return snapshot
  }
  return Object.assign(useRead, { reset: () => history.clear() })
}

export const useList = reader<DesignMockList>(limits.tasks, async (view, taskId) => {
  const list = await view.call('design.list', { taskId }) as DesignMockList
  if (!Array.isArray(list?.pages)) throw new Error('design.list')
  return { value: list, version: list.revision }
})

export const usePreview = reader<string>(limits.images, async (view, taskId, mockId) => {
  const image = await view.call('design.image', { taskId, mockId, size: 'preview' }) as DesignMockImage
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(image?.mimeType) || typeof image.dataBase64 !== 'string') throw new Error('design.image')
  return { version: image.sha256, value: `data:${image.mimeType};base64,${image.dataBase64}` }
}, src => src.length - src.indexOf(',') - 1 <= limits.encodedPreview)
