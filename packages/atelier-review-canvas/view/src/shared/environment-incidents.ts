/** Identity is a visit, not a graph node: rework must not inherit an old block. */
export function environmentStepId(taskId: string, visitId?: string | null): string {
  return visitId ? `visit:${visitId}` : `task:${taskId}`
}
export interface EnvironmentIncidentLink {
  id: string
  taskId: string
  nodeId: string
  title: string
  host: string
  stepId: string
  blockedNodeId: string | null
  blockedVisitId: string | null
  createdAt: number
  resolvedAt: number | null
  resolutionKind?: string | null
}
