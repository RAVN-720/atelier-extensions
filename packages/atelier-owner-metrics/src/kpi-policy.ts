import type {OwnerKpiId,OwnerKpiWindow} from '@atelier-shared/contracts/atelier-owner'
/** Lead time improves downward; the other KPIs upward. */
export const OWNER_KPI_BETTER: Record<OwnerKpiId, 'lower' | 'higher'> = {
  lead_time: 'lower', points_per_attention_hour: 'higher', self_initiated_share: 'higher', project_progress: 'higher'
}

export function ownerKpiValue(kpi: OwnerKpiId, window: OwnerKpiWindow): number | null {
  switch (kpi) {
    case 'lead_time': return window.leadTimeHours
    case 'points_per_attention_hour': return window.pointsPerAttentionHour
    case 'self_initiated_share': return window.selfShare
    case 'project_progress': return window.progress
  }
}
