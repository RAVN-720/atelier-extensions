export interface ViewState {
  active: boolean
  revision?: number
  params: Record<string, string | null>
  theme?: Record<string, string>
}

export interface ViewBridge {
  onState(listener: (state: ViewState) => void): () => void
  call(path: string, input?: unknown): Promise<unknown>
  emit(name: string, value?: unknown): void
}
