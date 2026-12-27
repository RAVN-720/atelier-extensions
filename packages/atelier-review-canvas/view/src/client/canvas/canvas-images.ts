import { readConfirmed, saveConfirmed, trackRead } from '../../../../../../view-ui/confirmed'
import { CallError } from '../transport'
import viewCatalog from '../../../../messages.compiled.json'
import { compiledMessages } from '../../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { useEffect, useState } from 'react'
import type { CanvasAssetImage, CanvasImage } from '../../shared/contracts/canvas'
import type { WorkspaceClient } from '../transport'

/**
 * Canvas pictures, shared by the panel, the viewer and the send sheet. They are
 * content addressed, so cached bytes are always right. Small copies and full
 * ones each have a budget of characters; the least recently used go first, and
 * never one that is on screen or that a screen waits for.
 */
type Size = CanvasAssetImage['size']
const BUDGET: Record<Size, number> = { preview: 24_000_000, full: 120_000_000 }
const images: Record<Size, Map<string, string>> = { preview: new Map(), full: new Map() }
const held: Record<Size, number> = { preview: 0, full: 0 }
const inflight = new Map<string, Promise<string>>()
/** Screens showing a picture, or waiting for it: counted before it is read. */
const pins: Record<Size, Map<string, number>> = { preview: new Map(), full: new Map() }
const keyOf = (client: WorkspaceClient, image: CanvasImage) => `${(client as Partial<WorkspaceClient>).connection?.url ?? ''}|${image.sha256}`

/** The picture, now the most recently used. */
function touch(size: Size, key: string): string | null {
  const store = images[size], src = store.get(key)
  if (!src) return null
  store.delete(key)
  store.set(key, src)
  return src
}
function trim(size: Size) {
  for (const [key, src] of images[size]) {
    if (held[size] <= BUDGET[size]) return
    if (pins[size].has(key)) continue
    images[size].delete(key)
    held[size] -= src.length
  }
}
function pin(size: Size, key: string): () => void {
  touch(size, key)
  pins[size].set(key, (pins[size].get(key) ?? 0) + 1)
  return () => {
    const left = (pins[size].get(key) ?? 1) - 1
    if (left) pins[size].set(key, left)
    else pins[size].delete(key)
    trim(size)
  }
}

export function loadCanvasImage(client: WorkspaceClient, canvasId: string, image: CanvasImage, size: Size): Promise<string> {
  const key = keyOf(client, image), cached = touch(size, key)
  if (cached) return Promise.resolve(cached)
  const slot = `${size}|${canvasId}|${key}`, running = inflight.get(slot)
  if (running) return running
  const read = new Promise<CanvasAssetImage>(resolve => resolve(client.call<CanvasAssetImage>('canvas.asset', { canvasId, sha256: image.sha256, size })))
    .then(asset => {
      if (!asset?.dataBase64) throw new Error(uiText('無法讀取截圖'))
      const src = `data:${asset.mimeType};base64,${asset.dataBase64}`
      if (size === 'preview') saveConfirmed(['canvas.asset', canvasId, key], src)
      const known = touch(size, key)
      if (known) return known
      images[size].set(key, src)
      held[size] += src.length
      trim(size)
      return src
    })
    .finally(() => inflight.delete(slot))
  inflight.set(slot, read)
  return read
}

/** Warm the pages next to the one being read. */
export function preloadCanvasImage(client: WorkspaceClient, canvasId: string, image: CanvasImage | null | undefined, size: Size = 'full') {
  if (image) void loadCanvasImage(client, canvasId, image, size).catch(() => {})
}

/** Full when cached, else the small copy while the full one is read. `failed` only while there is nothing to show. A thumbnail never falls back to a full picture. */
export function useCanvasImage(client: WorkspaceClient, canvasId: string, image: CanvasImage | null | undefined, size: Size, enabled = true): { src: string | null; failed: boolean; retry: () => void } {
  const key = image ? keyOf(client, image) : ''
  const [, setVersion] = useState(0)
  const [failedKey, setFailedKey] = useState('')
  const [attempt, setAttempt] = useState(0)
  const shownSize: Size | null = images[size].has(key) ? size : images.preview.has(key) ? 'preview' : null
  // Before the read: what it brings in never pushes it out again.
  useEffect(() => key && enabled ? pin(size, key) : undefined, [size, key, enabled])
  useEffect(() => shownSize ? pin(shownSize, key) : undefined, [shownSize, key])
  useEffect(() => {
    if (!image || !enabled || images[size].has(key)) return
    let live = true
    if (!images.preview.has(key)) void readConfirmed<string>(['canvas.asset', canvasId, key]).then(src => {
      if (!live || !src || !/^data:image\/(png|jpeg|webp);base64,/.test(src) || images.preview.has(key)) return
      images.preview.set(key, src)
      held.preview += src.length
      trim('preview')
      setVersion(version => version + 1)
    })
    const read = (which: Size) => trackRead(loadCanvasImage(client, canvasId, image, which), ['canvas.asset', canvasId, key, which]).then(() => { if (live) setVersion(version => version + 1) })
    if (size === 'full' && !images.preview.has(key)) void read('preview').catch(() => {})
    let timer: ReturnType<typeof setTimeout> | undefined
    read(size).then(() => { if (live) setFailedKey('') }, error => {
      if (!live) return
      if (error instanceof CallError && error.definitive) setFailedKey(key)
      else timer = setTimeout(() => setAttempt(n => n + 1), 5000)
    })
    return () => { live = false; clearTimeout(timer) }
    // The picture's identity is captured through key.
  }, [client, canvasId, key, size, enabled, attempt]) // eslint-disable-line react-hooks/exhaustive-deps
  const src = shownSize ? images[shownSize].get(key)! : null
  return { src, failed: !src && !!key && failedKey === key, retry: () => { setFailedKey(''); setAttempt(value => value + 1) } }
}

export function resetCanvasImagesForTests() {
  for (const size of ['preview', 'full'] as const) { images[size].clear(); pins[size].clear(); held[size] = 0 }
  inflight.clear()
}
