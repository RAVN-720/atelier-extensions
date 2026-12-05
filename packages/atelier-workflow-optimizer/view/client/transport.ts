export class CallError extends Error { constructor(message: string, readonly definitive = false) { super(message) } }
export type WorkspaceClient = any
