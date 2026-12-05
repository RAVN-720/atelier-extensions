import { providerCap } from './shared/quota'
import type { BudgetSnapshot, QuotaNotice, QuotaSettings } from './shared/contracts/system'
import type { QuotaSample, QuotaReading } from './contracts'
import { createPacePolicy } from './pace'
export const QUOTA_POLL_MS = 5 * 60_000
export function createObservationPolicy(usedGains: (readings: QuotaReading[]) => Array<{ gain: number; elapsedMs: number } | null>) {
const { paceKey, paceMessage, paceVerdict } = createPacePolicy(usedGains)
const UNREADABLE_WARN_MS = 30 * 60_000
const BURN_WINDOW_MS = 6 * 3_600_000
type QuotaObservation = QuotaNotice & { active: boolean; episodeAtMs?: number }
const validUsed = (used: number | null | undefined): used is number => used != null && Number.isFinite(used) && used >= 0 && used <= 100
const timeLabel = (at: number) => new Date(at).toLocaleString('zh-TW', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })

function unreadableMessage(error: string | null, minutes: number): string {
  // Keep native notifications compact; the budget view retains the complete probe error.
  const reason = /憑證已過期|token_expired/i.test(error ?? '') ? '登入憑證已過期'
    : /信任|trust this folder|Quick safety check/i.test(error ?? '') ? '資料夾未完成信任'
    : /尚未登入|not logged in|\/login/i.test(error ?? '') ? '帳號尚未登入' : '未取得用量'
  return `已連續 ${minutes} 分鐘讀不到額度：${reason}。打開額度查看處理方式。`
}

/** `latched`: keys already notified, so the pace alarm clears on its own lower threshold. */
function quotaObservations(snapshot: BudgetSnapshot, settings: QuotaSettings, now = Date.now(), history: QuotaSample[] = [],
  latched: ReadonlySet<string> = new Set()): QuotaObservation[] {
  if (snapshot.checkedAt > now || now - snapshot.checkedAt > QUOTA_POLL_MS) return []
  const observations: QuotaObservation[] = []
  const providers = snapshot.providers.filter(provider => !provider.closing)
  for (const provider of providers) {
    const used = provider.weekly?.usedPercent, reset = provider.weekly?.resetAtMs
    const readable = provider.connected && validUsed(used)
    const samples = history.filter(sample => sample.providerId === provider.id && sample.at <= now).sort((a,b) => a.at - b.at)
    let unreadableSince: number | null = null
    for (const sample of samples) {
      if (sample.connected && validUsed(sample.usedPercent)) unreadableSince = null
      else unreadableSince ??= sample.at
    }
    observations.push({ key: `${provider.id}:unreadable`, accountName: provider.name, rule: 'unreadable',
      active: !readable && unreadableSince != null && now - unreadableSince >= UNREADABLE_WARN_MS,
      usedPercent: null, remainingPercent: null, resetAtMs: null, episodeAtMs: unreadableSince ?? undefined,
      message: unreadableMessage(provider.error, Math.floor((now - (unreadableSince ?? now)) / 60_000)) })
    // A pace latch belongs to one account: a switched or long-unreadable account releases it.
    const unreadableLong = observations.at(-1)!.active
    for (const key of latched) {
      if (key.startsWith(`${provider.id}:`) && key.endsWith(':pace') && (provider.sprint?.active || unreadableLong || (readable && provider.accountKey && key !== paceKey(provider.id, provider.accountKey)))) {
        observations.push({ key, accountName: provider.name, rule: 'pace', active: false, usedPercent: null, remainingPercent: null, resetAtMs: null })
      }
    }
    if (!readable || !provider.accountKey || reset == null || !Number.isFinite(reset) || reset <= now) continue
    const pace = provider.sprint?.active ? null : paceVerdict(samples, provider.id, provider.accountKey, now, latched.has(paceKey(provider.id, provider.accountKey)), providerCap(provider))
    if (pace) observations.push({ key: paceKey(provider.id, provider.accountKey), accountName: provider.name, rule: 'pace', active: pace.active,
      usedPercent: used, remainingPercent: 100 - used, resetAtMs: reset, episodeAtMs: now, ...(pace.reading ? { message: paceMessage(pace.reading) } : {}) })
    const remaining = 100 - used
    const rules: [QuotaNotice['rule'], boolean][] = [
      ['lowUsage', settings.lowUsageEnabled && used < settings.lowUsagePercent],
      ['lowRemaining', settings.lowRemainingEnabled && remaining < settings.lowRemainingPercent],
      ['surplus', settings.surplusEnabled && remaining > settings.surplusPercent && reset - now <= settings.leadHours * 3_600_000]
    ]
    observations.push(...rules.map(([rule, active]) => ({ key: `${provider.id}:${provider.accountKey}:${rule}`, active,
      accountName: provider.name, rule, usedPercent: used, remainingPercent: remaining, resetAtMs: reset })))
  }
  const readable = providers.filter(provider => provider.connected && validUsed(provider.weekly?.usedPercent))
  if (readable.length) {
    const remaining = readable.reduce((sum, provider) => sum + Math.max(0, providerCap(provider) - provider.weekly!.usedPercent), 0)
    const percent = remaining / readable.reduce((sum, provider) => sum + providerCap(provider), 0) * 100
    const resets = readable.map(provider => provider.weekly!.resetAtMs).filter((at): at is number => at != null && Number.isFinite(at) && at > now)
    const nextReset = resets.length ? Math.min(...resets) : null
    let ratePerMs = 0, coverageMs = 0
    for (const provider of readable) {
      const samples = history.filter(sample => sample.providerId === provider.id && sample.at >= now - BURN_WINDOW_MS && sample.at <= now).sort((a,b) => a.at - b.at)
      let burn = 0, coverage = 0
      for (let i = 1; i < samples.length; i++) {
        const prev = samples[i-1], next = samples[i]
        if (!prev.connected || !next.connected || !validUsed(prev.usedPercent) || !validUsed(next.usedPercent) ||
            !prev.accountKey || prev.accountKey !== next.accountKey || next.accountKey !== provider.accountKey) continue
        const elapsed = next.at - prev.at
        if (elapsed <= 0 || next.usedPercent < prev.usedPercent) continue
        coverage += elapsed; burn += next.usedPercent - prev.usedPercent
      }
      if (coverage >= 3_600_000) { ratePerMs += burn / coverage; coverageMs = Math.max(coverageMs, coverage) }
    }
    const eta = ratePerMs > 0 ? remaining / ratePerMs : null
    // A reset replenishes the pool before this projection can exhaust it.
    const exhaustAt = eta != null && (nextReset == null || now + eta < nextReset) ? now + eta : null
    observations.push({ key: 'pool:poolLow', accountName: '所有帳號', rule: 'poolLow',
      active: settings.lowRemainingEnabled && (percent < settings.lowRemainingPercent || (eta != null && eta <= 24 * 3_600_000 && nextReset != null && now + eta < nextReset)),
      usedPercent: null, remainingPercent: percent, resetAtMs: nextReset, exhaustAtMs: exhaustAt, episodeAtMs: nextReset ?? now,
      message: `可用自動化額度剩 ${Math.round(percent)}%` + (exhaustAt == null ? '。' : `；照近 ${Math.round(coverageMs / 3_600_000 * 10) / 10} 小時的用量，約 ${timeLabel(exhaustAt)} 用完。`) + (nextReset == null ? '' : `最早 ${timeLabel(nextReset)} 重設。`) })
  }
  return observations
}

function quotaNotices(snapshot: BudgetSnapshot, settings: QuotaSettings, now = Date.now(), history: QuotaSample[] = []): QuotaNotice[] {
  return quotaObservations(snapshot, settings, now, history).filter(item => item.active).map(({ active: _, episodeAtMs: __, ...notice }) => notice)
}


return { quotaObservations, quotaNotices }
}
