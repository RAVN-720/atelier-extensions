import type {
  ChatMessage,
  ChatRailSnapshot,
  ChatRuntime,
  Conversation,
  OverlayInitialMessageResult
} from '../contracts/chat'
import type { RunTranscript } from '../contracts/transcripts'
import type { ChatAttachmentFile, ChatAttachmentReadInput, ChatAttachmentUploadInput } from '../chat-attachments'

export type ChatRailUpdate = { conversationId: string; deleted?: true }

export type ChatAPI = {
  conversations: () => Promise<Conversation[]>
  /**
   * Create an empty project-bound conversation and return it ready to open.
   */
  create: (input: { projectId?: string | null; runtime?: ChatRuntime }) => Promise<Conversation>
  history: (input: { conversationId: string; limit?: number; before?: string; includeExecution?: boolean }) => Promise<ChatMessage[]>
  messageTranscript: (input: { conversationId: string; messageId: string; before?: number; offset?: number }) => Promise<RunTranscript>
  /**
   * Sends a message; deltas stream via onChatDelta. Resolves with the final reply.
   * `context` is UI state for this turn; the transcript never stores it.
   */
  send: (input: { conversationId?: string | null; content: string; images?: string[]; context?: string }) => Promise<{ conversationId: string; reply: string }>
  /**
   * Classify a brand-new overlay message with Codex Spark, then either run a
   * project-bound chat or create a workflow-backed backlog task.
   */
  routeInitial: (input: { content: string; images?: string[]; title?: string; notes?: string | null; allowedProjectIds?: string[]; allowedWorkflowIds?: string[]; reportSource?: import('../contracts/tasks').TaskReportSource; externalSource?: import('../creation').TaskExternalSource }) => Promise<OverlayInitialMessageResult>
  readAttachment: (input: ChatAttachmentReadInput) => Promise<ChatAttachmentFile>
  saveAttachment: (input: ChatAttachmentUploadInput) => Promise<{ path: string }>
  /**
   * Patch conversation metadata. Changing `runtime` or `projectId` also
   * clears the CLI session binding: the execution context changed, so the
   * next turn must not resume a session that ran somewhere else.
   */
  update: (input: {
    id: string
    title?: string
    pinned?: boolean
    archived?: boolean
    runtime?: ChatRuntime
    projectId?: string | null
  }) => Promise<Conversation>
  /** Delete this chat and, when task-bound, its task and all sibling chats. Live work must stop first. */
  /** A task-owned chat deletes its task. */
  deleteConversation: (input: { id: string }) => Promise<void>
  /**
   * Append a finalized voice-transcript turn (user or assistant) as a normal
   * ChatMessage. Creates a conversation when `conversationId` is null and
   * clears any stale `cliSessionId` so subsequent typed turns don't resume
   * against a CLI session that never saw these voice turns.
   */
  appendVoiceTurn: (input: {
    conversationId?: string | null
    role: 'user' | 'assistant'
    content: string
  }) => Promise<{ conversationId: string }>
  /** Subscribe to streaming deltas. Returns an unsubscribe function. */
  onDelta: (cb: (payload: { conversationId: string; text: string }) => void) => () => void
  /** Conversations currently on the floating work rail. */
  railSnapshot: () => Promise<ChatRailSnapshot>
  /**
   * Stop the turn a conversation currently has in flight: the rail item is
   * parked as settled and the detached CLI's process group is killed, so the
   * user can send the next message straight away. A turn whose process lives
   * on the other host (an Autopilot turn spawned by the daemon) is stopped by
   * handing the request to that host. Answers `{ ok: false }` with a reason
   * when there is nothing to stop or the owning host could not be reached.
   */
  interruptTurn: (input: { conversationId: string; turnId?: string }) => Promise<{
    ok: boolean
    reason?: 'stale_turn' | 'stop_pending' | 'unknown_conversation' | 'not_running' | 'not_owned' | 'host_unreachable'
    killed?: boolean
    forwardedTo?: 'desktop' | 'daemon'
  }>
  /**
   * Delete, edit or send now a message still waiting behind a running turn.
   * Sending now stops the running turn and runs this message next in the same
   * session. Refused (with a reason its sender reads) once a turn picked it up.
   */
  changeQueued: (input: { conversationId: string; messageId: string; change: 'delete' | 'edit' | 'steer'; content?: string }) => Promise<{ ok: true }>
  /** Any rail state change, from any window or the daemon; `deleted` marks a conversation removed anywhere. Returns unsubscribe. */
  onRailUpdate: (cb: (payload: ChatRailUpdate) => void) => () => void
}
