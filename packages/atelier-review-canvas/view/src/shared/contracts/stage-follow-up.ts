import type { TaskReference } from './tasks'

/** How much the follow-up matters: required to finish the original goal, a suggested fix, or a longer-term improvement. */
export type FollowUpPriority = 'required' | 'suggested' | 'later'

export interface StageFollowUp {
  key?: string
  dropped?: boolean
  title: string
  why: string
  scope?: string
  refs?: string[]
  priority?: FollowUpPriority
}

export interface TaskFollowUpProposal {
  key: string
  title: string
  why: string
  scope: string | null
  refs: string[]
  /** Absent on proposals from stages older than the field. */
  priority?: FollowUpPriority
  stageName: string
  recordId: string | null
  createdTask: TaskReference | null
}
