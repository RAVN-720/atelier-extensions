import { CallError } from './transport'

const callId = () => typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID()
  : Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')

export type CommandAttempt = Readonly<{ key: string; id: string }>

/** In-memory retry identity, not a durable outbox. Unknown failures reuse the
 * command ID; definitive refusal or acceptance retires only that attempt.
 * A late ACK cannot erase the newer replay of the same command/ID. */
export class CommandAttempts {
  private pending = new Map<string, CommandAttempt>()

  begin(key: string, suppliedId?: string): CommandAttempt {
    const attempt = { key, id: suppliedId ?? this.pending.get(key)?.id ?? callId() }
    this.pending.set(key, attempt)
    return attempt
  }

  accept(attempt: CommandAttempt): void {
    if (this.pending.get(attempt.key) === attempt) this.pending.delete(attempt.key)
  }

  reject(attempt: CommandAttempt, error: unknown): void {
    if (error instanceof CallError && error.definitive) this.accept(attempt)
  }

  clear(): void { this.pending.clear() }
}
