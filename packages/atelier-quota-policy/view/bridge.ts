export interface ViewState { active: boolean; revision?: number; params: Record<string, string | null> }
export interface ViewClient { call<T>(path: string, input?: unknown, requestId?: string): Promise<T> }
export interface ViewBridge extends ViewClient { onState(listener: (state: ViewState) => void): () => void; emit(name: string, value?: unknown): void }
