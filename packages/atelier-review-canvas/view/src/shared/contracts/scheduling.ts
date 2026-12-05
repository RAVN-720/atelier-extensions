import type { ClayColor } from './visual'

export interface CalendarEvent {
  id: string
  title: string
  date: string
  startMinute: number | null
  durationMinutes: number | null
  notes: string | null
  color: ClayColor
  createdAt: number
  updatedAt: number
}

export type AgentScheduleRepeat = 'once' | 'hourly' | 'daily' | 'weekly'

/** 'scheduled' waits for its time, 'done' is a spent one-off, 'failed' keeps the last error visible. */
export type AgentScheduleStatus = 'scheduled' | 'running' | 'done' | 'failed'

/** An unattended prompt Autopilot sends into a brand-new chat at `nextRunAt`. */
export interface AgentSchedule {
  id: string
  title: string
  prompt: string
  runtime: 'codex' | 'claude'
  model: string | null
  repeat: AgentScheduleRepeat
  enabled: boolean
  status: AgentScheduleStatus
  /** Epoch ms of the next firing; null once nothing more is due. */
  nextRunAt: number | null
  lastRunAt: number | null
  lastError: string | null
  /** Conversation the last firing opened. */
  lastConversationId: string | null
  /** Configured local `HH:MM` for a daily schedule; null for other repeats. */
  timeOfDay: string | null
  createdAt: number
  updatedAt: number
}
