import viewCatalog from '../../../../messages.compiled.json'
import { compiledMessages } from '../../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { useEffect, useState } from 'react'
import type { OutputFile } from '../../shared/contracts/transcripts'
import type { TestReportShot } from '../../shared/stage-review-content'
import type { WorkspaceClient } from '../transport'

/**
 * Decoded screenshots of a test report, shared by the table and the viewer.
 * Module-level so a refresh or a remount shows the confirmed bytes at once.
 * Keyed by daemon + task + path (registered evidence: id + sha256).
 */
const MAX_ENTRIES = 64
const images = new Map<string, string>()
const inflight = new Map<string, Promise<string>>()

const hostOf = (client: WorkspaceClient) => (client as Partial<WorkspaceClient>).connection?.url ?? ''
const keyOf = (client: WorkspaceClient, shot: TestReportShot) =>
  `${hostOf(client)}|${shot.taskId}|${shot.evidence ? `evidence:${shot.evidence.id}:${shot.evidence.sha256}` : shot.path}`

export function peekShot(client: WorkspaceClient, shot: TestReportShot): string | null {
  return images.get(keyOf(client, shot)) ?? null
}

export function loadShot(client: WorkspaceClient, shot: TestReportShot): Promise<string> {
  const key = keyOf(client, shot)
  const cached = images.get(key)
  if (cached) return Promise.resolve(cached)
  const running = inflight.get(key)
  if (running) return running
  const read = new Promise<OutputFile>(resolve => resolve(shot.evidence
    ? client.call<OutputFile>('releaseEvidence.read', { taskId: shot.taskId, evidenceId: shot.evidence.id })
    : client.call<OutputFile>('task.readOutputFile', { taskId: shot.taskId, path: shot.path })))
    .then(file => {
      if (file.kind !== 'image') throw new Error('not an image')
      const src = `data:${file.mimeType};base64,${file.dataBase64}`
      images.delete(key)
      images.set(key, src)
      while (images.size > MAX_ENTRIES) images.delete(images.keys().next().value as string)
      return src
    })
    .finally(() => inflight.delete(key))
  inflight.set(key, read)
  return read
}

/** Warm the cache for a case about to be shown (the viewer's neighbours). */
export function preloadShot(client: WorkspaceClient, shot: TestReportShot | undefined) {
  if (shot && !shot.evidence?.error) void loadShot(client, shot).catch(() => {})
}

/** One screenshot: cached bytes at once, else a read once `enabled`. `error` only while there is nothing to show. */
export function useShot(client: WorkspaceClient, shot: TestReportShot | undefined, enabled = true): { src: string | null; error: string } {
  const key = shot ? keyOf(client, shot) : ''
  const [, setVersion] = useState(0)
  const [failed, setFailed] = useState('')
  useEffect(() => {
    if (!shot || !enabled || shot.evidence?.error || images.has(key)) return
    let live = true
    loadShot(client, shot).then(
      () => { if (live) { setFailed(''); setVersion(version => version + 1) } },
      () => { if (live) setFailed(key) }
    )
    return () => { live = false }
    // The shot's identity is captured through key.
  }, [client, key, enabled]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!shot) return { src: null, error: '' }
  const src = images.get(key) ?? null
  if (src) return { src, error: '' }
  if (shot.evidence?.error) return { src: null, error: shot.evidence.error }
  return { src: null, error: failed === key ? uiText('無法讀取截圖') : '' }
}
