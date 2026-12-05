import type { QuotaNotice } from '../contracts/system'
import type {
  FeedbackSession,
  GuideAnnotation,
  GuideStep,
  OverlayCommand,
  OverlayHtmlSceneBounds,
  OverlayMirrorClick,
  OverlayMirrorSource,
  OverlayMirrorTarget,
  OverlaySubtitlePrefs,
  OverlaySurfaceTone,
  OverlayVoiceCommand,
  OverlayVoiceState,
  TaskHandoff
} from '../contracts/overlay'
import type { ChatAttention } from '../contracts/chat'
import type { ShortcutActionId, ShortcutsState } from '../shortcuts'

/** What the overlay's drill-in panel can be asked to show. */
/** An owner opens on one of its chats when `conversationId` names it (an owner notice opens the chat it was posted in). */
export type WorkspaceOpenTarget = { kind: 'task' | 'chat'; id: string } | { kind: 'owner'; id: string; conversationId?: string }

/** `code` is the daemon's machine-readable refusal marker (e.g. `timebox_stale_proposal`) when it sent one. */
export type WorkspaceCallOutcome = { ok: true; result: unknown } | { ok: false; message: string; definitive: boolean; code?: string }

/** Desktop carrier for the shared client's `WorkspaceTransport` (see src/client). */
export type WorkspaceBridgeAPI = {
  /** The daemon this desktop talks to; partitions the local cache. */
  host: () => Promise<string>
  call: (path: string, input?: unknown, requestId?: string) => Promise<WorkspaceCallOutcome>
  /** Content-free invalidation: something changed on the daemon. Returns unsubscribe. */
  onChange: (cb: () => void) => () => void
  /** The provider accounts changed. */
  onAccounts: (cb: () => void) => () => void
  /** Main asks this window to open a task or conversation (a tapped notification). Returns unsubscribe. */
  onOpen: (cb: (target: WorkspaceOpenTarget) => void) => () => void
}

export type AppAPI = {
  /** Report IME composition for this window only; no text leaves the renderer. */
  reportImeComposition: (composing: boolean) => void
}

export interface OwnerNotice { ownerId: string; conversationId: string; noticeId: string; title: string; message: string }

export type NotifyAPI = {
  onOwner: (cb: (payload: OwnerNotice) => void) => () => void
  openOwner: (ownerId: string, conversationId?: string) => void
  onQuota: (cb: (payload: QuotaNotice) => void) => () => void
  openBudget: () => void
  /** Fires in the overlay window when a handoff notification should show. Returns unsubscribe. */
  onHandoff: (cb: (payload: TaskHandoff) => void) => () => void
  /** Fires in the overlay window when a floating chat needs the user. Returns unsubscribe. */
  onChatAttention: (cb: (payload: ChatAttention) => void) => () => void
  /** Notification tapped: open that conversation in the overlay. */
  openChat: (conversationId: string) => void
  /** Overlay is done showing; main process hides the window. */
  dismiss: () => void
  /** User clicked the bubble: open this task in the overlay. */
  openTask: (taskId: string) => void
}

export type FeedbackAPI = {
  /** Fires in the FEEDBACK window with its session payload. Returns unsubscribe. */
  onSession: (cb: (session: FeedbackSession) => void) => () => void
  /** Start a screen region capture (button or Cmd+Shift+F). */
  capture: () => void
  /** Fires in the FEEDBACK window with a captured region image. Returns unsubscribe. */
  onCaptured: (cb: (payload: { dataUrl: string }) => void) => () => void
  /** Close the review window. */
  close: () => void
}

export type ShortcutsAPI = {
  /** The renderer owning the WebRTC session reports whether voice is live. */
  setVoiceLive: (live: boolean) => void
  /** An OS-registered shortcut fired. Returns unsubscribe. */
  onTrigger: (cb: (actionId: ShortcutActionId) => void) => () => void
}

export type CaptureAPI = {
  /** Fires in the CAPTURE overlay with the frozen screen image. Returns unsubscribe. */
  onImage: (cb: (payload: { dataUrl: string }) => void) => () => void
  /** Region selected: send the cropped image back. */
  done: (dataUrl: string) => void
  cancel: () => void
}

export type GuideAPI = {
  close: () => void
  /** Fires in the GUIDE overlay with its session. Returns unsubscribe. */
  onSession: (cb: (payload: { goal: string }) => void) => () => void
  /** Fires while the overlay hides itself for a clean screenshot. Returns unsubscribe. */
  onCapturing: (cb: (busy: boolean) => void) => () => void
  /** Capture the overlay's display; returns the saved PNG path (daemon-readable). */
  capture: () => Promise<{ path: string }>
  /** Vision agent: decide the next teaching step + annotations for a screenshot. */
  step: (input: { goal: string; imagePath: string; history?: string[] }) => Promise<GuideStep>
  /** Clickable bounds, plus the transparent work rail bounds for local background sampling. */
  reportControlRect: (
    rects:
      | { x: number; y: number; w: number; h: number }
      | Array<{ x: number; y: number; w: number; h: number }>,
    surfaceRect?: { x: number; y: number; w: number; h: number } | null
  ) => void
  /** Fires in the GUIDE overlay when an agent paints/clears via daemon overlay.*. Returns unsubscribe. */
  onCommand: (cb: (cmd: OverlayCommand) => void) => () => void
  /** Tutorial controller → Space-local marks renderer. */
  setAnnotations: (items: GuideAnnotation[]) => void
  onAnnotations: (cb: (items: GuideAnnotation[]) => void) => () => void
  /** Bounds of the agent HTML scene on screen, so the controls window can offer a dismiss pill. */
  getHtmlScene: () => Promise<OverlayHtmlSceneBounds | null>
  onHtmlScene: (cb: (scene: OverlayHtmlSceneBounds | null) => void) => () => void
  /** Remove the agent HTML scene only; annotations and any tutorial stay. */
  dismissScene: () => void
  /** Resolve a native window selector to an Electron desktop-capture source. */
  resolveMirrorSource: (target: OverlayMirrorTarget) => Promise<OverlayMirrorSource>
  /** Forward one click from the mirror back to the current native window bounds. */
  forwardMirrorClick: (click: OverlayMirrorClick) => Promise<{ ok: true }>
  /** Dominant light/dark tone of the display behind this controls window. */
  getSurfaceTone: () => Promise<OverlaySurfaceTone>
  /** Fires when the display background crosses the adaptive tone threshold. */
  onSurfaceTone: (cb: (tone: OverlaySurfaceTone) => void) => () => void
}

export type OverlayVoiceAPI = {
  /** Main renderer publishes its authoritative WebRTC/session state. */
  publishState: (state: OverlayVoiceState) => void
  /** Global controls read the last state immediately after loading. */
  getState: () => Promise<OverlayVoiceState>
  /** Global controls subscribe to main-renderer state changes. */
  onState: (cb: (state: OverlayVoiceState) => void) => () => void
  /** Global controls send an intent; they never own microphone/audio tracks. */
  command: (command: OverlayVoiceCommand) => void
  /** Main renderer receives intents from the global controls. */
  onCommand: (cb: (command: OverlayVoiceCommand) => void) => () => void
  /** Read persisted subtitle placement (position + font scale). Fresh installs return defaults. */
  getSubtitlePrefs: () => Promise<OverlaySubtitlePrefs>
  /** Any surface can save new placement; the change is broadcast to every subtitle listener. */
  publishSubtitlePrefs: (prefs: OverlaySubtitlePrefs) => void
}

export type VoiceAPI = {
  /** Signal a live voice session: send an SDP offer, get the answer. Audio flows over WebRTC. */
  start: (input: {
    sdp: string
    voice?: string
    /** Session-level instructions injected at realtime start. */
    instructions?: string
    /** Prior turns to seed the realtime session with so voice has context. */
    initialItems?: { role: 'user' | 'assistant' | 'developer'; text: string }[]
  }) => Promise<{ answer: string; threadId: string }>
  stop: () => Promise<void>
  /** Inject text into the live thread; the model replies with speech. */
  appendText: (input: { text: string }) => Promise<void>
  /** Provider-neutral voice events (transcript deltas, final turns, errors). Returns unsubscribe. */
  onEvent: (cb: (event: { method: string; params: Record<string, unknown> }) => void) => () => void
}
