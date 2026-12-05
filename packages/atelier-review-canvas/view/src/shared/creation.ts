import type { Task, TaskComplexityAssessment, TaskPriority, TaskReportSource } from './contracts/tasks'
import type { ClayColor, ProjectIcon } from './contracts/visual'

export type TaskExternalSource = {
  reportSource?: TaskReportSource
  source: string; externalId: string; externalKey?: string | null; url?: string | null; title?: string | null
}

export type TaskCreateInput = {
  projectId?: string | null; title: string; notes?: string | null; dueDate?: string | null
  /** Epoch ms; the engine starts no stage before it (docs/task-start-time.md). */
  startAt?: number | null
  blockedBy?: string[]; priority?: TaskPriority; workflowId?: string | null; attachments?: string[]; complexity?: TaskComplexityAssessment | null
  externalSource?: TaskExternalSource
  /** Plan first, release the side children, then summarize (docs/parent-plan.md); excludes workflowId. */
  plan?: boolean
  reportSource?: TaskReportSource
}
export type EventCreateInput = {
  title: string; date: string; startMinute?: number | null; durationMinutes?: number | null; notes?: string | null; color?: ClayColor
}
export type ProjectCreateInput = {
  name: string; icon?: ProjectIcon; description?: string | null; color?: ClayColor; directory?: string | null; iconPath?: string | null
}
export type CreationRequest<T> = T & { requestId: string }
/** Accepted is the immutable command receipt; current is the entity now, including deletion. */
export type CreationReceipt<T> = { ok: true; accepted: T; current: T | null; durable?: boolean }
/** Structured so Electron IPC cannot discard the safe editing/retry classification. */
export type CreationRejection = { ok: false; error: string; code: string; disposition: 'edit' | 'retain'; retryable?: boolean }
export type CreationReply<T> = CreationReceipt<T> | CreationRejection
export type TaskCreationReply = CreationReply<Task>

export class CreationInputError extends Error {}

/** A transport-stable key: object ordering is irrelevant; array order is not. */
export function canonicalCreationInput(value: unknown): string {
  const ancestors = new Set<object>()
  const visit = (item: unknown): unknown => {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return item
    if (typeof item === 'number' && Number.isFinite(item)) return item
    if (!item || typeof item !== 'object') throw new CreationInputError('The creation input must contain only JSON values')
    if (ancestors.has(item)) throw new CreationInputError('The creation input cannot contain a cycle')
    ancestors.add(item)
    try {
      if (Array.isArray(item)) return Array.from(item, value => value === undefined ? null : visit(value))
      if (Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) throw new CreationInputError('The creation input must contain only plain objects')
      return Object.fromEntries(Object.keys(item).sort().flatMap(key => {
        const value = (item as Record<string, unknown>)[key]
        return value === undefined ? [] : [[key, visit(value)]]
      }))
    } finally { ancestors.delete(item) }
  }
  return JSON.stringify(visit(value))
}

/** Project only fields the corresponding existing writer persists. */
export function taskCreationProjection(input: TaskCreateInput) {
  return {
    projectId: input.projectId ?? null, title: input.title, notes: input.notes ?? null,
    dueDate: input.dueDate ?? null, priority: input.priority ?? 'none', workflowId: input.workflowId ?? null,
    attachments: input.attachments?.length ? input.attachments : null, complexity: input.complexity ?? null,
    ...(input.startAt != null ? { startAt: input.startAt } : {}),
    ...(input.plan ? { plan: true } : {}),
    ...(input.blockedBy?.length ? { blockedBy: input.blockedBy } : {}),
    ...(input.externalSource ? { externalSource: input.externalSource } : {}),
    ...(input.reportSource ? { reportSource: input.reportSource } : {})
  }
}
export function eventCreationProjection(input: EventCreateInput) {
  return { title: input.title, date: input.date, startMinute: input.startMinute ?? null,
    durationMinutes: input.durationMinutes ?? null, notes: input.notes ?? null, color: input.color ?? 'sky' }
}
