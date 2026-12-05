/** Responsibility survives an owner run finishing without resolving the blocked visit. */
export interface TaskRecoveryHandoff {
  taskId: string
  visitId: string
  title: string
  reason: 'revisit_cap' | 'blocker_loop'
  escalationAt: number
  ownerId: string | null
  createdAt: number
  nextCheckAt: number
  lastAttemptAt: number | null
  attempts: number
  resolvedAt: number | null
  takeover: { holder: string; token: string; note: string; expiresAt: number } | null
}

export interface TaskRecoveryClaimInput {
  taskId: string
  holder: string
  token: string
  note: string
  /** Renewable lease; an abandoned operator must not orphan responsibility. */
  minutes?: number
  release?: boolean
}
