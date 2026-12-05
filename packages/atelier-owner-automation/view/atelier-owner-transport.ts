import type { WorkspaceTransport } from './transport'
import type { OwnerScoreboard, OwnerStatus } from '@atelier-shared/contracts/atelier-owner'

export interface OwnerSendResult { accepted: true; conversationId: string; messageId: string }

/** Client view of the Atelier Owner procedures. Older daemons do not have
 * them; callers treat a failed or malformed read as "owner not available". */
export interface OwnerAPI {
  status(): Promise<OwnerStatus>
  scoreboard(input?: { days?: number }): Promise<OwnerScoreboard>
  openChat(): Promise<{ conversationId: string }>
  /** `requestId` is the delivery's transport attempt id. Without
   * `conversationId` the daemon picks the latest active chat, so a chat on screen passes its own. */
  send(content: string, requestId: string, images?: string[], conversationId?: string): Promise<OwnerSendResult>
}

export function ownerTransport(transport: WorkspaceTransport): OwnerAPI {
  return {
    status: () => transport.call('owner.status', {}),
    scoreboard: (input = {}) => transport.call('owner.scoreboard', input),
    openChat: () => transport.call('owner.openChat', {}),
    send: (content, requestId, images, conversationId) => transport.call('owner.send', { content, ...(images?.length ? { images } : {}), ...(conversationId ? { conversationId } : {}) }, requestId)
  }
}

/** Shape guard for owner.status: a stub transport or an unrelated reply must
 * hide the owner section rather than break the page. */
export function isOwnerStatus(value: unknown): value is OwnerStatus {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as Partial<OwnerStatus>
  return !!v.settings && typeof v.settings === 'object' && typeof v.settings.enabled === 'boolean' && Array.isArray(v.bets)
}
