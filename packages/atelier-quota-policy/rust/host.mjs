import { autoStartsAt, createObservationPolicy, renderSnapshot, titles } from '../src/pace'

export const quotaPolicy = {
  contractVersion: 1,
  autoStartsAt,
  observations({ snapshot, settings, now, history, latched, usedGains }) {
    const rows = createObservationPolicy(usedGains).quotaObservations(snapshot, settings, now, history, latched)
    for (const item of rows) {
      item.title = item.accountName + ' · ' + titles[item.rule]
      item.message ??= `已使用 ${item.usedPercent ?? '—'}%，剩餘 ${item.remainingPercent ?? '—'}%。`
    }
    return rows
  },
  cause: renderSnapshot
}

export function activate(context) {
  context.features.register('quota-policy', quotaPolicy)
}
