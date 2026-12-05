export interface ViewState {
  active: boolean
  revision?: number
  params: Record<string, string | null>
  theme?: Record<string, string>
}

export interface ViewMediaItem {
  id: string
  page: string
  width: number
  height: number
  label?: string | null
  caption?: string | null
  status?: string
}

export interface ViewMediaRequest {
  title: string
  items: ViewMediaItem[]
  openId: string
  image: { procedure: string; input?: Record<string, unknown>; key: string; progressive?: boolean }
}

export interface ViewBridge {
  onState(listener: (state: ViewState) => void): () => void
  call(path: string, input?: unknown): Promise<unknown>
  /** The host's full-screen gallery; resolves when the user closes it. */
  openMedia(request: ViewMediaRequest): Promise<void>
}
