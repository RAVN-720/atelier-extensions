import viewCatalog from '../../../messages.compiled.json'
import { compiledMessages } from '../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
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

const UNSUPPORTED = '主機版本尚未支援這項操作。請更新主機後重試，內容已保留。'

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
