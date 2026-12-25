import viewCatalog from '../../../messages.compiled.json'
import { compiledMessages } from '../../../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
/**
 * The one way a client reaches the daemon's workspace API (`/mobile/call`).
 * The phone implements it over HTTPS, the desktop overlay over IPC; everything
 * above this line (cache, outbox, screens) is shared between them.
 */
export interface WorkspaceTransport {
  call<T>(path: string, input?: unknown, requestId?: string, signal?: AbortSignal): Promise<T>
  /** Resolves when the stream ends. `onChange` carries no payload: refetch. `onChat` names a
   * conversation whose reply is streaming: only a view showing it re-reads it. `onAccounts`: the provider accounts changed. */
  watch(onChange: () => void, signal: AbortSignal, onChat?: (conversationId: string) => void, onAccounts?: () => void): Promise<void>
}

/** A transport bound to one daemon; `connection.url` keys this device's local stores. */
export interface WorkspaceClient extends WorkspaceTransport { readonly connection: { url: string } }

/** `definitive` means the daemon answered: retrying needs a new request ID. `code` is the daemon's
 * refusal marker when the transport carries it (the desktop bridge does). */
export class CallError extends Error {
  constructor(message: string, readonly definitive: boolean, readonly code?: string) { super(message) }
}

/** Wall-clock limit through body reception. Model calls and image-bearing
 * question forms need more time than ordinary workspace reads. */
export function callTimeoutMs(path: string): number {
  // Capture still waits for model placement; unlock/connect have bounded routing
  // and use the ordinary command deadline, including on an unreachable host.
  return path === 'mobile.taskSuggest' || path === 'mobile.voiceTranscribe' || path === 'mobile.routeInitial' || path === 'mobile.voiceRoute' ? 180_000
    // The first planning draft of a day waits for Jev to classify uncached tasks; a report may ask the replanning model.
    // A new chapter without a glyph asks a model for one (bounded at 15 s); a cover is shrunk by the host.
    : path === 'mobile.voiceStart' || path === 'interaction.get' || path === 'interaction.image' || path === 'timebox.planningDraft' || path === 'timebox.report' ? 60_000
    : path === 'mobile.voiceRead' ? 5_000
    : path === 'system.budget' || path === 'system.consumeQuotaReset' ? 45_000
    : 20_000
}

const UNSUPPORTED = '主機版本尚未支援這項操作。請更新主機後重試，內容已保留。'
/** Shared wording for a refused call, whichever transport carried it. */
export function callErrorMessage(path: string, body: { error?: string; code?: string }, status: number): string {
  return path === 'mobile.voiceTranscribe' && body.code === 'accepted_unknown'
    ? uiText('這段錄音已送達，尚未收到轉錄結果。請稍候再重試同一段錄音。')
    : body.error === 'Procedure unavailable on mobile'
      ? uiText(UNSUPPORTED)
      : body.error || msg`連線失敗（${status}）`
}

/** The host answered that it does not have this procedure: an older version, or the feature is off there. */
export function isUnavailable(error: unknown): boolean {
  return error instanceof CallError && (error.code === 'canvas_off' || error.message === UNSUPPORTED || error.message === uiText(UNSUPPORTED) || /^(Procedure unavailable on mobile|Preview has no )/.test(error.message))
}

/** Why a call failed, in the words a row has room for: an answer as it is, no answer by its kind. */
export function plainFailure(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return error instanceof CallError && error.definitive ? text : /逾時|time(d )?\s?out|abort/i.test(text) ? uiText('連線逾時') : uiText('連線中斷')
}

/** Workspace writes retain caller-supplied idempotency IDs through the host adapter. */
export type WorkspaceAction = <T>(path: string, input?: unknown, requestId?: string) => Promise<T>
