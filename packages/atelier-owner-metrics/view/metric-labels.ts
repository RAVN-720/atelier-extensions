import type {OwnerKpiId} from '@atelier-shared/contracts/atelier-owner'
export const ownerKpiLabels: Record<OwnerKpiId, string> = {
  lead_time: '交付前置時間',
  points_per_attention_hour: '每小時注意力完成點數',
  self_initiated_share: '自發工作占比',
  project_progress: '專案進度'
}


export {OWNER_KPI_BETTER} from '../src/kpi-policy'
