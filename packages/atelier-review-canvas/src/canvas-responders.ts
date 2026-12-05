import { parseOwnerMentions } from './shared/owner-mentions'
import type { CanvasReplyHost } from './host'

export interface CanvasResponder {
  ownerId?: string
  handle: string
  name?: string
  status: 'queued' | 'done' | 'failed' | 'disabled'
  error?: string
}
export interface ResponderJob { id: string; canvas_id: string; responders: string }
export function createCanvasResponders(host: CanvasReplyHost) {
  const { canvasSql, canvasRow, canvasHostActive, canvasResponders, findOwnerByHandle, getOwner, ownerDecision } = host
  const nextCanvasResponder = (job: ResponderJob) => canvasResponders(job).find(target => target.status === 'queued')!
  function mentionedCanvasResponders(body: string): CanvasResponder[] {
    return parseOwnerMentions(body).flatMap(handle => {
      if (handle === 'agent') return [{ handle, status: 'queued' as const }]
      const owner = findOwnerByHandle(handle)
      return owner?.status === 'active' ? [{ ownerId: owner.id, handle, name: owner.name, status: 'queued' as const }] : []
    })
  }
  function responderAvailability(job: ResponderJob) {
    const target = nextCanvasResponder(job), canvas = canvasRow(job.canvas_id)
    if (!canvas || !canvasHostActive(canvas)) return { enabled: false, reason: '主體已結束；重新開啟後才能請代理回覆。' }
    if (target?.ownerId && getOwner(target.ownerId)?.status !== 'active') return { enabled: false, reason: '這位負責人已封存。' }
    return { enabled: true }
  }
  /** Complete one recipient without losing other answers or consuming the user's original words. */
  function settleCanvasResponder(job: ResponderJob, status: CanvasResponder['status'], error?: string): boolean {
    const targets = canvasResponders(job), target = targets.find(target => target.status === 'queued')!
    target.status = status; target.error = error
    const queued = targets.some(target => target.status === 'queued'), done = targets.every(target => target.status === 'done')
    const failure = targets.find(target => target.status === 'failed') ?? targets.find(target => target.status === 'disabled')
    canvasSql().prepare('UPDATE canvas_reply_jobs SET responders=?,status=?,error=?,token_hash=NULL,completed_at=? WHERE id=?')
      .run(JSON.stringify(targets), queued ? 'queued' : done ? 'done' : failure!.status, failure?.error ?? null, queued ? null : Date.now(), job.id)
    return done
  }
  /** Canvas owner answers use a fresh Codex turn with the owner's persona. */
  function canvasOwnerSettings(target: CanvasResponder) {
    const owner = target.ownerId ? getOwner(target.ownerId) : null
    if (!owner) return null
    const decision = ownerDecision(owner.id)
    return {
      model: decision.vendor === 'codex' ? decision.model ?? undefined : undefined,
      account: decision.vendor === 'codex' ? decision.accountId ?? undefined : undefined,
      instructions: `You are ${owner.name} (@${owner.handle}).\n${owner.persona}`
    }
  }

  return { nextCanvasResponder, mentionedCanvasResponders, responderAvailability, settleCanvasResponder, canvasOwnerSettings }
}
