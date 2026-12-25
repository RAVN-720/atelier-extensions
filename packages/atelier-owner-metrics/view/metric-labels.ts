import viewCatalog from '../messages.compiled.json'
import { compiledMessages } from '../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import type {OwnerKpiId} from '@atelier-shared/contracts/atelier-owner'
export const ownerKpiLabels: Record<OwnerKpiId, string> = {
  get lead_time() { return uiText('交付前置時間') },
  get points_per_attention_hour() { return uiText('每小時注意力完成點數') },
  get self_initiated_share() { return uiText('自發工作占比') },
  get project_progress() { return uiText('專案進度') }
}


/** Lead time improves downward; the other KPIs upward. */
export const OWNER_KPI_BETTER: Record<OwnerKpiId, 'lower' | 'higher'> = {
  lead_time: 'lower', points_per_attention_hour: 'higher', self_initiated_share: 'higher', project_progress: 'higher'
}
