import { useEffect, useState } from 'react'
import type { DesignMockImage, DesignMockView } from '../src/contracts'
import type { ViewBridge } from './bridge'

/**
 * Preview bytes of the task's design mocks, keyed by mock id + sha256, so a
 * list refresh shows the confirmed bytes at once. A mock whose bytes changed
 * keeps its previous version on screen until the new one arrives.
 */
const MAX_ENTRIES = 48
const bytes = new Map<string, string>()
/** Last data URL per mock, whatever its sha. */
const latest = new Map<string, { key: string; src: string }>()
const inflight = new Map<string, Promise<string>>()
const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp'])

const keyOf = (mock: DesignMockView) => `${mock.id}|${mock.sha256}`

function store(id: string, key: string, src: string) {
  const previous = latest.get(id)
  if (previous && previous.key !== key) bytes.delete(previous.key)
  bytes.delete(key)
  bytes.set(key, src)
  latest.set(id, { key, src })
  while (bytes.size > MAX_ENTRIES) {
    const oldest = bytes.keys().next().value as string
    bytes.delete(oldest)
    for (const [slot, entry] of latest) if (entry.key === oldest) latest.delete(slot)
  }
}

function loadPreview(view: ViewBridge, taskId: string, mock: DesignMockView): Promise<string> {
  const key = keyOf(mock)
  const cached = bytes.get(key)
  if (cached) return Promise.resolve(cached)
  const running = inflight.get(key)
  if (running) return running
  const read = view.call('design.image', { taskId, mockId: mock.id, size: 'preview' }).then(value => {
    const image = value as Partial<DesignMockImage> | null
    if (!image || typeof image.mimeType !== 'string' || !IMAGE_MIMES.has(image.mimeType) || typeof image.dataBase64 !== 'string') throw new Error('design.image')
    const src = `data:${image.mimeType};base64,${image.dataBase64}`
    // The bytes answer the sha they carry; an older answer never replaces a newer one.
    store(mock.id, image.sha256 && image.sha256 !== mock.sha256 ? `${mock.id}|${image.sha256}` : key, src)
    return src
  }).finally(() => inflight.delete(key))
  inflight.set(key, read)
  return read
}

/**
 * The preview to show for one mock: cached bytes at once, otherwise a read.
 * `retryKey` (the host revision) retries a failed read on the next refresh;
 * `failed` turns true only while there is nothing to show.
 */
export function useDesignMockPreview(view: ViewBridge, taskId: string, mock: DesignMockView, retryKey?: unknown): { src: string | null; failed: boolean } {
  const key = keyOf(mock)
  const [, setVersion] = useState(0)
  const [failedKey, setFailedKey] = useState('')
  useEffect(() => {
    if (bytes.has(key)) return
    let live = true
    loadPreview(view, taskId, mock).then(
      () => { if (live) { setFailedKey(''); setVersion(v => v + 1) } },
      () => { if (live) setFailedKey(key) }
    )
    return () => { live = false }
    // mock identity is captured through key (id + sha).
  }, [view, taskId, key, retryKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const src = bytes.get(key) ?? latest.get(mock.id)?.src ?? null
  return { src, failed: !src && failedKey === key }
}

export function resetDesignMockImagesForTests() {
  bytes.clear(); latest.clear(); inflight.clear()
}
