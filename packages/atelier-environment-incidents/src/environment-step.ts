/** The durable step identity shared with the host's fulfillment gates. */
export const environmentStepId = (taskId: string, visitId?: string | null) =>
  visitId ? `visit:${visitId}` : `task:${taskId}`
