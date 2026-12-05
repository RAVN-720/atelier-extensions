type Attempt = Readonly<{ key: string; id: string }>

const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')

/** Reuse the request ID after an indeterminate response so retrying a write cannot apply it twice. */
export class CommandAttempts {
  private pending = new Map<string, Attempt>()

  begin(key: string): Attempt {
    const attempt = { key, id: this.pending.get(key)?.id ?? newId() }
    this.pending.set(key, attempt)
    return attempt
  }

  accept(attempt: Attempt): void {
    if (this.pending.get(attempt.key) === attempt) this.pending.delete(attempt.key)
  }

  reject(attempt: Attempt, error: unknown): void {
    if (error instanceof Error && (error as Error & { definitive?: boolean }).definitive === true) this.accept(attempt)
  }
}
