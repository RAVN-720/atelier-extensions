export interface ViewState {
  active: boolean
  params: Record<string, string | null>
}

export interface ViewBridge {
  onState(listener: (state: ViewState) => void): () => void
  getDeviceState(): Promise<unknown>
  setDeviceState(value: import('./state').InspirationState): Promise<void>
  onDeviceState(listener: (value: unknown) => void): () => void
  emit(name: string, value?: unknown): void
}

export const bridge = (globalThis as typeof globalThis & { atelierView?: ViewBridge }).atelierView
