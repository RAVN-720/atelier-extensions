/** Bound each transport request, not the size of an attachment. */
export const CHAT_ATTACHMENT_MAX_FILES = 5
/** A human stage decision (`task.completeStage`) carries annotated screenshots and voice clips uploaded through `chat.saveAttachment`. */
export const STAGE_DECISION_MAX_ATTACHMENTS = 20
export const CHAT_ATTACHMENT_LEGACY_MAX_BYTES = 10 * 1024 * 1024
export const CHAT_ATTACHMENT_CHUNK_BYTES = 1024 * 1024
export const CHAT_ATTACHMENT_UPLOAD_EXPIRED_MESSAGE = '上傳暫存已清除，請重新傳送附件。'
export interface ChatAttachmentFile { name: string; dataBase64: string; mimeType: string; totalBytes?: number; version?: string }

/** Match chat.send's conversation so the desktop router retains the original session host.
 * Omit for new chats and daemon-owned task/session/observer/owner procedures.
 * This is a routing hint, not an authorization or a client-selected host.
 */
export interface ChatAttachmentContext { conversationId?: string }
export interface ChatAttachmentUploadInput extends ChatAttachmentContext { name: string; dataBase64: string; upload?: { id: string; offset: number; totalBytes: number } }
export interface ChatAttachmentReadInput extends ChatAttachmentContext { path: string; offset?: number }
