export class ValidationError extends Error {
  /** Optional machine-readable marker, e.g. `unknown_procedure`, kept on the RPC envelope. */
  readonly code?: string
  constructor(message: string, code?: string) {
    super(message)
    if (code) this.code = code
  }
}
