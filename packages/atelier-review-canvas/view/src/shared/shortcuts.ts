import viewCatalog from '../../../messages.compiled.json'
import { compiledMessages } from '../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
/**
 * One source of truth for Atelier's configurable keyboard shortcuts, shared by
 * the main process (Electron `globalShortcut` registration), the preload bridge
 * and the renderer (in-app listener + the Settings recorder).
 *
 * Accelerators are stored in Electron's accelerator syntax so the same string
 * can be handed to `globalShortcut.register` and matched against a browser
 * `KeyboardEvent` without a second dialect.
 */

export type ShortcutActionId = 'commandPalette' | 'newTask' | 'toggleVoice' | 'toggleMute'

/**
 * - `app`: renderer-only. Never leaves the window, so it cannot swallow input
 *   from other applications.
 * - `global`: registered with the OS for the whole app lifetime — needed when
 *   the action must work from the overlay windows or with Atelier in the back.
 * - `voice-live`: registered with the OS *only while a voice session is live*.
 *   This is what lets ⌘M mute the mic during a call while leaving the system's
 *   ⌘M (minimize) untouched the rest of the time.
 */
export type ShortcutScope = 'app' | 'global' | 'voice-live'

export interface ShortcutAction {
  id: ShortcutActionId
  label: string
  hint: string
  scope: ShortcutScope
  defaultAccelerator: string
}

export const SHORTCUT_ACTIONS: readonly ShortcutAction[] = [
  {
    id: 'toggleMute',
    get label() { return uiText('切換麥克風靜音') },
    get hint() { return uiText('只在語音進行中生效，其餘時間不攔截') },
    scope: 'voice-live',
    defaultAccelerator: 'CommandOrControl+M'
  },
  {
    id: 'toggleVoice',
    get label() { return uiText('開始／結束語音模式') },
    get hint() { return uiText('在任何 app 中都可觸發') },
    scope: 'global',
    defaultAccelerator: 'CommandOrControl+Alt+Shift+V'
  },
  {
    id: 'newTask',
    get label() { return uiText('建立 Task') },
    get hint() { return uiText('只在 Atelier 視窗內生效') },
    scope: 'app',
    defaultAccelerator: 'C'
  },
  {
    id: 'commandPalette',
    get label() { return uiText('開啟 Command Palette') },
    get hint() { return uiText('只在 Atelier 視窗內生效') },
    scope: 'app',
    defaultAccelerator: 'CommandOrControl+K'
  }
]

export type ShortcutMap = Record<ShortcutActionId, string>

export const DEFAULT_SHORTCUTS: ShortcutMap = Object.fromEntries(
  SHORTCUT_ACTIONS.map((a) => [a.id, a.defaultAccelerator])
) as ShortcutMap

export function shortcutAction(id: ShortcutActionId): ShortcutAction {
  const action = SHORTCUT_ACTIONS.find((a) => a.id === id)
  if (!action) throw new Error(`Unknown shortcut action: ${id}`)
  return action
}

/** Why a shortcut is not currently doing anything. */
export type ShortcutIssueReason = 'invalid' | 'duplicate' | 'reserved' | 'registration'

export interface ShortcutIssue {
  reason: ShortcutIssueReason
  message: string
}

export interface ShortcutsState {
  shortcuts: ShortcutMap
  /** Populated when the OS refused an accelerator, so Settings never fails silently. */
  issues: Partial<Record<ShortcutActionId, ShortcutIssue>>
}

// ─── Accelerator grammar ───

/** Canonical modifier order, so two spellings of the same combo compare equal. */
const MODIFIER_ORDER = ['CommandOrControl', 'Command', 'Control', 'Alt', 'Shift'] as const
type Modifier = (typeof MODIFIER_ORDER)[number]

const MODIFIER_ALIASES: Record<string, Modifier> = {
  commandorcontrol: 'CommandOrControl',
  cmdorctrl: 'CommandOrControl',
  mod: 'CommandOrControl',
  command: 'Command',
  cmd: 'Command',
  meta: 'Command',
  super: 'Command',
  control: 'Control',
  ctrl: 'Control',
  alt: 'Alt',
  option: 'Alt',
  altgr: 'Alt',
  shift: 'Shift'
}

/** Named (non-character) keys Electron accepts that we also want to record. */
const NAMED_KEYS = [
  'Space', 'Tab', 'Enter', 'Escape', 'Backspace', 'Delete', 'Insert', 'Home', 'End',
  'PageUp', 'PageDown', 'Up', 'Down', 'Left', 'Right'
] as const

const NAMED_KEY_LOOKUP = new Map(NAMED_KEYS.map((k) => [k.toLowerCase(), k as string]))

/** Punctuation keys, stored as the literal character Electron expects. */
const PUNCTUATION_KEYS = new Set([',', '.', '/', '\\', ';', "'", '[', ']', '`', '-', '='])

function normalizeKeyToken(raw: string): string | null {
  const token = raw.trim()
  if (!token) return null
  if (/^[a-zA-Z0-9]$/.test(token)) return token.toUpperCase()
  if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(token)) return token.toUpperCase()
  const named = NAMED_KEY_LOOKUP.get(token.toLowerCase())
  if (named) return named
  if (PUNCTUATION_KEYS.has(token)) return token
  return null
}

export interface ParsedAccelerator {
  modifiers: Modifier[]
  key: string
}

/** Parse an accelerator string; returns null when it is not a usable combo. */
export function parseAccelerator(accelerator: string): ParsedAccelerator | null {
  if (typeof accelerator !== 'string') return null
  const parts = accelerator.split('+').map((p) => p.trim()).filter(Boolean)
  if (parts.length === 0) return null
  const modifiers = new Set<Modifier>()
  let key: string | null = null
  for (const part of parts) {
    const modifier = MODIFIER_ALIASES[part.toLowerCase()]
    if (modifier) {
      modifiers.add(modifier)
      continue
    }
    // A second non-modifier token means the combo has two keys — not a shortcut.
    if (key) return null
    key = normalizeKeyToken(part)
    if (!key) return null
  }
  if (!key) return null
  return {
    modifiers: MODIFIER_ORDER.filter((m) => modifiers.has(m)),
    key
  }
}

/** Canonical spelling of an accelerator, or null when it cannot be parsed. */
export function normalizeAccelerator(accelerator: string): string | null {
  const parsed = parseAccelerator(accelerator)
  if (!parsed) return null
  return [...parsed.modifiers, parsed.key].join('+')
}

/**
 * Combos that would break the OS or the app itself. Blocked before the user can
 * assign them, since discovering it by losing ⌘Q is a bad way to find out.
 */
export const RESERVED_ACCELERATORS: readonly string[] = [
  'CommandOrControl+Q', 'Command+Q',
  'CommandOrControl+W', 'Command+W',
  'CommandOrControl+Tab', 'Command+Tab',
  'CommandOrControl+Space', 'Command+Space',
  'CommandOrControl+H', 'Command+H',
  'Alt+Tab',
  // Bare keys the app itself relies on everywhere (modals, forms, navigation).
  'Escape', 'Enter', 'Tab', 'Space'
]

const RESERVED_SET = new Set(
  RESERVED_ACCELERATORS.map((a) => normalizeAccelerator(a)).filter((a): a is string => a !== null)
)

export function isReservedAccelerator(accelerator: string): boolean {
  const normalized = normalizeAccelerator(accelerator)
  return normalized !== null && RESERVED_SET.has(normalized)
}

// ─── Display ───

const MAC_MODIFIER_SYMBOLS: Record<Modifier, string> = {
  CommandOrControl: '⌘',
  Command: '⌘',
  Control: '⌃',
  Alt: '⌥',
  Shift: '⇧'
}

const OTHER_MODIFIER_LABELS: Record<Modifier, string> = {
  CommandOrControl: 'Ctrl',
  Command: 'Win',
  Control: 'Ctrl',
  Alt: 'Alt',
  Shift: 'Shift'
}

const MAC_KEY_SYMBOLS: Record<string, string> = {
  Enter: '↩', Escape: '⎋', Backspace: '⌫', Delete: '⌦', Tab: '⇥', Space: '␣',
  Up: '↑', Down: '↓', Left: '←', Right: '→'
}

/** Human-readable form for the UI (⌘M on macOS, Ctrl+M elsewhere). */
export function formatAccelerator(accelerator: string, platform = detectPlatform()): string {
  const parsed = parseAccelerator(accelerator)
  if (!parsed) return accelerator
  const mac = platform === 'darwin'
  const key = mac ? (MAC_KEY_SYMBOLS[parsed.key] ?? parsed.key) : parsed.key
  if (mac) return [...parsed.modifiers.map((m) => MAC_MODIFIER_SYMBOLS[m]), key].join('')
  return [...parsed.modifiers.map((m) => OTHER_MODIFIER_LABELS[m]), key].join('+')
}

function detectPlatform(): string {
  const nav = typeof navigator === 'undefined' ? undefined : navigator
  if (nav && /Mac|iPhone|iPad/i.test(nav.platform || nav.userAgent || '')) return 'darwin'
  return 'other'
}

// ─── KeyboardEvent bridging ───

const CODE_TO_KEY: Record<string, string> = {
  Space: 'Space', Tab: 'Tab', Enter: 'Enter', NumpadEnter: 'Enter', Escape: 'Escape',
  Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End',
  PageUp: 'PageUp', PageDown: 'PageDown',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Semicolon: ';', Quote: "'",
  BracketLeft: '[', BracketRight: ']', Backquote: '`', Minus: '-', Equal: '='
}

/**
 * Key name for an accelerator, derived from `event.code` when available.
 * `event.key` is unreliable under Option on macOS (⌥M yields "µ") and under
 * Shift (⇧1 yields "!"), so the physical code wins and `key` is the fallback.
 */
export function keyFromKeyboardEvent(event: Pick<KeyboardEvent, 'code' | 'key'>): string | null {
  const code = event.code || ''
  if (/^Key[A-Z]$/.test(code)) return code.slice(3)
  if (/^Digit[0-9]$/.test(code)) return code.slice(5)
  if (/^Numpad[0-9]$/.test(code)) return code.slice(6)
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code
  const mapped = CODE_TO_KEY[code]
  if (mapped) return mapped
  return normalizeKeyToken(event.key ?? '')
}

export interface ShortcutKeyboardEvent {
  code: string
  key: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
}

/**
 * Build an accelerator from a keypress. The platform-primary modifier (⌘ on
 * macOS, Ctrl elsewhere) records as `CommandOrControl` so a recorded shortcut
 * stays meaningful if the same prefs travel to another OS.
 */
export function acceleratorFromKeyboardEvent(
  event: ShortcutKeyboardEvent,
  platform = detectPlatform()
): string | null {
  const key = keyFromKeyboardEvent(event)
  if (!key) return null
  const mac = platform === 'darwin'
  const modifiers: Modifier[] = []
  const primary = mac ? event.metaKey : event.ctrlKey
  if (primary) modifiers.push('CommandOrControl')
  // On macOS Ctrl is a distinct, still-usable modifier; elsewhere it *is* the
  // primary one and was already recorded above.
  if (mac && event.ctrlKey) modifiers.push('Control')
  if (event.altKey) modifiers.push('Alt')
  if (event.shiftKey) modifiers.push('Shift')
  return [...MODIFIER_ORDER.filter((m) => modifiers.includes(m)), key].join('+')
}

/** Exact match — a shortcut with no modifiers must not fire while ⌘ is held. */
export function eventMatchesAccelerator(
  event: ShortcutKeyboardEvent,
  accelerator: string,
  platform = detectPlatform()
): boolean {
  const parsed = parseAccelerator(accelerator)
  if (!parsed) return false
  if (keyFromKeyboardEvent(event) !== parsed.key) return false
  const mac = platform === 'darwin'
  const want = new Set(parsed.modifiers)
  const wantPrimary = want.has('CommandOrControl') || want.has(mac ? 'Command' : 'Control')
  const wantSecondaryControl = mac && want.has('Control')
  const primaryDown = mac ? event.metaKey : event.ctrlKey
  const secondaryControlDown = mac ? event.ctrlKey : false
  return primaryDown === wantPrimary
    && secondaryControlDown === wantSecondaryControl
    && event.altKey === want.has('Alt')
    && event.shiftKey === want.has('Shift')
}

/** True when the combo carries at least one modifier. */
export function hasModifier(accelerator: string): boolean {
  const parsed = parseAccelerator(accelerator)
  return parsed !== null && parsed.modifiers.length > 0
}

// ─── Validation & resolution ───

/**
 * Reject an assignment before it is stored. Returns null when the change is
 * fine, otherwise the reason to show in Settings.
 */
export function validateShortcutAssignment(
  current: ShortcutMap,
  actionId: ShortcutActionId,
  accelerator: string
): ShortcutIssue | null {
  const normalized = normalizeAccelerator(accelerator)
  if (!normalized) {
    return { reason: 'invalid', message: uiText('這不是有效的快捷鍵組合') }
  }
  if (isReservedAccelerator(normalized)) {
    return { reason: 'reserved', message: msg`${formatAccelerator(normalized)} 是系統或 Atelier 保留的按鍵` }
  }
  const clash = SHORTCUT_ACTIONS.find(
    (a) => a.id !== actionId && normalizeAccelerator(current[a.id]) === normalized
  )
  if (clash) {
    return { reason: 'duplicate', message: msg`${formatAccelerator(normalized)} 已指派給「${clash.label}」` }
  }
  return null
}

/**
 * Turn whatever was persisted into a complete, conflict-free map. Unknown keys,
 * unparseable accelerators and duplicates all fall back to the default for that
 * action, so a hand-edited or half-migrated prefs file still boots.
 */
export function resolveShortcuts(stored: unknown): ShortcutMap {
  const raw = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>
  const resolved = {} as ShortcutMap
  const taken = new Set<string>()
  const pending: ShortcutActionId[] = []

  // Explicit user choices claim their combo first; defaults only fill the gaps.
  for (const action of SHORTCUT_ACTIONS) {
    const value = raw[action.id]
    const normalized = typeof value === 'string' ? normalizeAccelerator(value) : null
    if (!normalized || isReservedAccelerator(normalized) || taken.has(normalized)) {
      pending.push(action.id)
      continue
    }
    resolved[action.id] = normalized
    taken.add(normalized)
  }
  for (const id of pending) {
    // A default already claimed by someone else leaves the action unassigned
    // rather than silently double-binding one combo to two actions.
    const fallback = normalizeAccelerator(shortcutAction(id).defaultAccelerator)!
    resolved[id] = taken.has(fallback) ? '' : fallback
    if (resolved[id]) taken.add(fallback)
  }
  return resolved
}
