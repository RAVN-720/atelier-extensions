import type { HumanStageHandoff } from './workflow-execution'

// ─── Screen tutor (guide overlay) ───────────────────────────

export interface GuideAnnotation {
  kind: 'box' | 'underline' | 'label'
  /** Relative coordinates over the captured screen (0–1), x/y = top-left */
  x: number
  y: number
  w: number
  h: number
  text?: string
  /** Auto-remove after this many ms (agent-pushed marks) */
  ttlMs?: number
}

/**
 * A single agent-authored visual explanation rendered inside the transparent
 * screen overlay. Content is isolated in a scriptless, opaque-origin iframe;
 * coordinates are normalized to the host display (0–1).
 */
export interface OverlayHtmlScene {
  html: string
  css?: string
  x: number
  y: number
  w: number
  h: number
  ariaLabel?: string
  /** Auto-remove after this many ms. Omit to keep it until overlay.clear. */
  ttlMs?: number
}

/** Display-relative bounds of the agent HTML scene currently on screen. */
export interface OverlayHtmlSceneBounds {
  x: number
  y: number
  w: number
  h: number
  ariaLabel?: string
}

/**
 * Optional binding for a targeted overlay: describes a real macOS window whose
 * visibility, bounds and Space should own the marks overlay. Every field is
 * optional so callers can supply whatever they have — bundle id is the most
 * stable identifier, cgWindowId is the tightest but ages out when the app
 * relaunches, and windowTitle is a substring match on CGWindowName.
 *
 * `displayId` is the Electron `Display.id` the caller expects the target to
 * live on; when set, the mark is suppressed unless the resolved window is on
 * that display. Omit `target` entirely to keep the legacy multi-display
 * broadcast behavior.
 */
export interface OverlayTargetDescriptor {
  bundleId?: string
  windowTitle?: string
  cgWindowId?: number
  displayId?: number
}

/** A desktopCapturer window selector used by the live overlay mirror. */
export interface OverlayMirrorTarget extends OverlayTargetDescriptor {
  /** Electron source id, when the caller already enumerated desktop sources. */
  sourceId?: string
}

export interface OverlayMirrorCrop {
  /** Normalized source-window crop. */
  x: number
  y: number
  w: number
  h: number
}

/** A live, optionally interactive copy of one native window inside the overlay. */
export interface OverlayMirrorScene {
  target: OverlayMirrorTarget
  /** Destination bounds, normalized to the chosen display. */
  x: number
  y: number
  w: number
  h: number
  /** Destination display. Omit to use the display under the cursor. */
  displayId?: number
  fps: number
  fit: 'contain' | 'cover' | 'fill'
  crop: OverlayMirrorCrop
  interactive: boolean
  ariaLabel?: string
  ttlMs?: number
}

export interface OverlayMirrorSource {
  sourceId: string
  name: string
  cgWindowId: number
}

export interface OverlayMirrorClick {
  cgWindowId: number
  /** Normalized coordinates in the complete captured source frame. */
  x: number
  y: number
  button: 'left' | 'right' | 'middle'
}

/** Agent → overlay surface commands (daemon `overlay.*` handlers broadcast these). */
export type OverlayCommand =
  | { type: 'annotate'; items: GuideAnnotation[]; replace?: boolean; target?: OverlayTargetDescriptor }
  | { type: 'render-html'; scene: OverlayHtmlScene }
  | { type: 'mirror-window'; scene: OverlayMirrorScene }
  /** Stop only the live mirror; HTML and annotations stay. */
  | { type: 'stop-mirror' }
  /** Drop only the HTML scene; annotations stay. The user's dismiss pill sends this. */
  | { type: 'clear-html' }
  | { type: 'clear' }
  | { type: 'hide' }

export interface OverlayVoiceState {
  status: 'idle' | 'connecting' | 'live' | 'error'
  error: string
  speaking: boolean
  muted: boolean
  silenced: boolean
  captionsVisible: boolean
  captions: Array<{ role: 'user' | 'assistant'; text: string }>
  /**
   * Chat the live session's turns are being written into. Known up front when
   * the overlay started voice from an open conversation, and filled in once the
   * first turn lazily creates one otherwise. `null` while nothing is bound —
   * a chat-view session owns its own persistence and publishes nothing here.
   */
  conversationId: string | null
}

/**
 * Resolution-independent placement for the live-voice subtitle box. The anchor
 * is bottom-center of the viewport; offsets are normalized (0..1) fractions of
 * the viewport width/height, positive-x = right, positive-y = up.
 * `fontScale` multiplies the base subtitle font size and is clamped by the
 * renderer to sensible min/max bounds.
 */
export interface OverlaySubtitlePrefs {
  offsetX: number
  offsetY: number
  fontScale: number
  /** User-resized box width in px. Undefined = responsive default. */
  width?: number
  /** User-resized message body max-height in px. Undefined = responsive default. */
  height?: number
}

/** Global overlay → main renderer. The main renderer remains the WebRTC owner. */
export type OverlayVoiceCommand =
  | { type: 'toggleMute' }
  | { type: 'toggleSilenced' }
  | { type: 'toggleCaptions' }
  | { type: 'stop' }
  | {
      type: 'ensureLive'
      /**
       * Bind the session to this chat: its transcript seeds the realtime
       * context and every finalized turn is appended back to it. Omitted (the
       * guide, the control chip) keeps the old behaviour — the first turn
       * lazily creates a conversation, so a session nobody talked into leaves
       * no empty chat behind.
       */
      conversationId?: string | null
    }
  | { type: 'appendText'; text: string }
  | { type: 'endGuide' }

export interface GuideStep {
  narration: string
  annotations: GuideAnnotation[]
  done: boolean
}

/** Payload handed to the floating review window when a human stage opens. */
export interface FeedbackSession {
  taskId: string
  /** The exact live stage visit; omitted by older single-stage callers. */
  visitId?: string | null
  taskTitle: string
  stageName: string
  stageGoal: string | null
  branchOptions: string[]
  /** See TaskWorkflowStage.branchNames */
  branchNames?: Record<string, Record<string, string>>
  /** See TaskWorkflowStage.hasDefaultExit */
  hasDefaultExit?: boolean
  handoff?: HumanStageHandoff | null
}

/** Broadcast when a workflow task parks at a human stage (agent → human handoff). */
export interface TaskHandoff {
  taskId: string
  taskTitle: string
  stageName: string
  stageGoal: string | null
  workflowName: string | null
}

/** Dominant tone behind one transparent overlay controls window. */
export type OverlaySurfaceTone = 'light' | 'dark'
