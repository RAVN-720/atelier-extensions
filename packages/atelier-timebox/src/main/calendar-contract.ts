export interface CalendarBusyEvent {
  id: string
  title: string
  start: number
  end: number
}

export interface CalendarBlockWrite {
  blockId: string
  date: string
  kind: 'focus' | 'fragment'
  title: string
  start: number
  end: number
  description: string | null
}

export interface CalendarSource {
  readonly kind: string
  readonly displayName?: string
  busyEvents(date: string): Promise<CalendarBusyEvent[]>
  createBlock(block: CalendarBlockWrite): Promise<string>
  updateBlock(eventId: string, block: CalendarBlockWrite): Promise<'updated' | 'not_found' | void>
  removeBlock(eventId: string): Promise<void>
}

export interface CalendarProviderStatus {
  clientConfigured: boolean
  connected: boolean
  calendarName: string
  calendarId: string | null
  lastError: string | null
}

export interface CalendarSelection {
  id: string
  name: string
  color: string | null
  primary: boolean
  busyOnly: boolean
  selected: boolean
}

export interface CalendarProviderSources {
  state: 'not_configured' | 'disconnected' | 'connected' | 'needs_reauth'
  error: string | null
  calendars: CalendarSelection[]
}

export interface CalendarProvider {
  status(): CalendarProviderStatus
  source(): CalendarSource | null
  listSources(): Promise<CalendarProviderSources>
  selectCalendars(input: { calendarIds: string[] }): Promise<CalendarProviderSources>
  startAuth(input?: { redirectUri?: string }): { url: string; redirectUri: string; scopes: string[] }
  connect(input: { code: string }): Promise<CalendarProviderStatus>
  disconnect(): CalendarProviderStatus
}
