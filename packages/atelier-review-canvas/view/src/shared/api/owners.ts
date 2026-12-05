import type { ChatMessage } from '../contracts/chat'
import type { OwnerAvatar, OwnerChatSummary, OwnerCreateInput, OwnerMention, OwnerProfile, OwnerRun, OwnerSummary, UserDayReport } from '../contracts/owners'

export type OwnersAPI = {
  userDay: (input: { date?: string }) => Promise<UserDayReport>
  presence: (input: { surface: 'phone' | 'desktop' }) => Promise<{ ok: true }>
  list: () => Promise<OwnerSummary[]>
  get: (input: { ownerId: string }) => Promise<OwnerProfile>
  create: (input: OwnerCreateInput) => Promise<OwnerSummary>
  update: (input: { requestId: string; ownerId: string; name?: string; persona?: string; loop?: string; projectId?: string | null }) => Promise<OwnerSummary>
  archive: (input: { requestId: string; ownerId: string }) => Promise<OwnerSummary>
  /** New avatar job (a generating one is returned as is). The image bytes come from `avatar`. */
  regenerateAvatar: (input: { requestId: string; ownerId: string }) => Promise<OwnerAvatar>
  setAvatar: (input: { requestId: string; ownerId: string; path: string }) => Promise<OwnerAvatar>
  /** The user's message into one open chat (the default chat without `conversationId`), queued behind a running owner turn. */
  send: (input: { ownerId: string; content: string; images?: string[]; conversationId?: string }) => Promise<{ accepted: true; conversationId: string; messageId: string }>
  /** One chat's dialogue only (open or archived; the default chat without `conversationId`): the user's messages, the owner's replies and owners.say posts. */
  history: (input: { ownerId: string; limit?: number; before?: string; conversationId?: string }) => Promise<ChatMessage[]>
  /** A new open chat with the owner. */
  newChat: (input: { requestId: string; ownerId: string }) => Promise<OwnerChatSummary>
  /** Takes a chat off the screen; it stays stored and readable. */
  archiveChat: (input: { requestId: string; ownerId: string; conversationId: string }) => Promise<{ ok: true }>
  restoreChat: (input: { requestId: string; ownerId: string; conversationId: string }) => Promise<OwnerChatSummary>
  /** A loop owner's background runs, newest first; `before` is a run id. */
  runs: (input: { ownerId: string; limit?: number; before?: string }) => Promise<OwnerRun[]>
  /** One chat, or every open chat of the owner without `conversationId`. */
  markRead: (input: { ownerId: string; conversationId?: string }) => Promise<{ ok: true }>
  /** @mentions made from one chat or work session, oldest first. */
  mentions: (input: { sourceKind: OwnerMention['sourceKind']; sourceId: string }) => Promise<OwnerMention[]>
  /** One avatar's image bytes; summaries carry only id and status. */
  avatar: (input: { avatarId: string }) => Promise<OwnerAvatar>
  /** Every current and past resident conversation id, archived owners included. */
  residentConversations: () => Promise<{ conversationIds: string[] }>
  /** failed → queued. */
  retryMention: (input: { requestId: string; mentionId: string }) => Promise<OwnerMention>
}
