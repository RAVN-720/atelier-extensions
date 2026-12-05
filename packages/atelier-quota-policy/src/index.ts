import { createObservationPolicy } from './observations'
import { createCauseSnapshot } from './cause'
export const quotaPolicy = {
  contractVersion: 1,
  autoStartsAt: (resetAt: number) => resetAt - 4 * 3_600_000,
  observations: ({ snapshot, settings, now, history, latched, usedGains }: any) => createObservationPolicy(usedGains).quotaObservations(snapshot, settings, now, history, latched).map(item => ({
    ...item,
    title: `${item.accountName} · ${{ lowRemaining: '剩餘額度偏低', lowUsage: '用量偏低', surplus: '重設前尚有剩餘額度', unreadable: '讀不到額度', poolLow: '自動化額度快用完', pace: '額度消耗過快' }[item.rule]}`,
    message: item.message ?? `已使用 ${item.usedPercent ?? '—'}%，剩餘 ${item.remainingPercent ?? '—'}%。`
  })),
  cause: ({ alarm, ...host }: any) => createCauseSnapshot(host)(alarm)
}
export function activate(context: { features: { register(id: string, feature: object): void } }) { context.features.register('quota-policy', quotaPolicy) }
