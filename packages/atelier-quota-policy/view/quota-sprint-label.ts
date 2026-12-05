import type { BudgetProvider } from '../src/shared/contracts/system'

const date = (at: number) => new Date(at).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

/** Shared wording for the phone and desktop; scheduling remains daemon-owned. */
export function quotaSprintLabel(provider: BudgetProvider): string {
  const sprint = provider.sprint
  if (!sprint) return `${provider.name}：尚未取得衝刺狀態`
  if (sprint.active) return `${provider.name}：${sprint.source === 'manual' ? '手動' : '自動'}衝刺中${sprint.until != null ? `，到 ${date(sprint.until)} 重置` : ''}`
  if (sprint.blocked === 'unreadable') return `${provider.name}：讀不到額度，暫不衝刺`
  if (sprint.blocked === 'exhausted') return `${provider.name}：額度已用完，無法衝刺`
  if (sprint.blocked === 'no_reset') return `${provider.name}：重置時間未知，暫不衝刺`
  if (sprint.autoStartsAt != null) return `${provider.name}：每週額度重置前 4 小時（${date(sprint.autoStartsAt)}）自動開啟衝刺`
  return `${provider.name}：未開啟衝刺，使用一般限制`
}
