import type { PacingWindow, RankingWindow, UsageAnalyticsHost } from '@atelier-main/usage-analytics'
import type { EfficiencyReportInput } from '@atelier-shared/contracts/efficiency'
import { buildTokenEfficiencyReport, stream, evaluate } from './efficiency/report'
import type { QuotaPacing, UsageAccount, UsageRankEntry, UsageRanking, UsageRankKind } from '@atelier-shared/contracts/system'

type Row = ReturnType<UsageAnalyticsHost['rankingRows']>[number]

type Tokens = Pick<Row, 'runtime' | 'inputTokens' | 'cachedInputTokens' | 'outputTokens'>
const modelCode = (runtime: Row['runtime']) => runtime?.startsWith('claude') ? 2 : runtime === 'codex' ? 1 : 0
function tokens(row: Tokens, put: (n: number) => void) {
  put(modelCode(row.runtime))
  put(row.inputTokens ?? 0)
  put(row.cachedInputTokens ?? NaN)
  put(row.outputTokens ?? 0)
}
export function runWeight(row: Tokens) {
  const [weight, estimated] = evaluate<[number, boolean]>(2, 4, put => tokens(row, put))
  return { weight, estimated }
}

/** Group a run under the task, chat or automation it belongs to. A task's own chat counts as the task. */
function owner(row: Row): { kind: UsageRankKind; id: string; label: string; detail: string | null; openable: boolean } {
  if (row.source === 'task') return row.taskTitle != null
    ? { kind: 'task', id: row.sourceId, label: row.taskTitle, detail: row.projectName, openable: true }
    : { kind: 'task', id: row.sourceId, label: '已刪除的任務', detail: row.sourceId.slice(0, 8), openable: false }
  if (row.source === 'chat') {
    if (row.chatTaskId && row.chatTaskTitle != null) return { kind: 'task', id: row.chatTaskId, label: row.chatTaskTitle, detail: row.chatProjectName, openable: true }
    if (row.ownerName) return { kind: 'session', id: row.sourceId, label: `負責人：${row.ownerName}`, detail: '負責人對話', openable: true }
    return row.chatTitle != null
      ? { kind: 'chat', id: row.sourceId, label: row.chatTitle, detail: row.chatProjectName, openable: true }
      : { kind: 'chat', id: row.sourceId, label: '已刪除的對話', detail: row.sourceId.slice(0, 8), openable: false }
  }
  const label = row.label || (row.source === 'voice' ? '語音' : row.source === 'narration' ? '旁白' : '其他自動化')
  return { kind: 'session', id: `label:${label}`, label, detail: row.source === 'voice' || row.source === 'narration' ? '語音' : '自動化', openable: false }
}

type AccountRow = [number, number, number]
type Entry = Omit<UsageRankEntry, keyof ReturnType<typeof owner> | 'accounts'> & { row: number; accounts: number[] }
type Ranked = { totalWeightedTokens: number; entries: Entry[]; accounts: AccountRow[]; allAccounts: AccountRow[] }

type RankingHost = UsageAnalyticsHost & {
  rankingEntries?(rangeStart: number, rangeEnd: number): Iterable<Row>
}
function rankUsage(window: RankingWindow, host: RankingHost): UsageRanking {
  const { isAccountId, seededAccounts } = host
  const groups = [new Map<string, number>(), new Map<string, number>(), new Map<string, number>()]
  const ids = new Map<UsageAccount | null, number>()
  const owners: ReturnType<typeof owner>[] = []
  const result = stream<Ranked>(0, guest => {
    // Finish the cursor before returning to the host. IteratorClose also runs
    // when classification or the guest throws partway through a ranking.
    const rows = host.rankingEntries
      ? host.rankingEntries(window.rangeStart, window.rangeEnd)
      : host.rankingRows(window.rangeStart, window.rangeEnd)
    for (const row of rows) {
      const account = isAccountId(row.account) ? row.account : row.runtime?.startsWith('claude') ? 'claude' : null
      if (window.account && window.account !== account) continue
      let index = ids.get(account)
      if (index === undefined) {
        index = (ids.size + 1) * (account && seededAccounts.includes(account) ? -1 : 1)
        ids.set(account, index)
      }
      const who = owner(row)
      const kind = who.kind === 'task' ? 0 : who.kind === 'chat' ? 1 : 2
      const keys = groups[kind]
      let group = keys.get(who.id)
      if (group === undefined) {
        group = 3 * owners.length + kind
        keys.set(who.id, group)
        owners.push(who)
      }
      if (!guest.rank_run(modelCode(row.runtime), row.inputTokens ?? 0, row.cachedInputTokens ?? NaN,
        row.outputTokens ?? 0, row.at, index, group)) throw new Error('Invalid usage records')
    }
  })
  const names = [...ids.keys()]
  const order = [...seededAccounts, ...names.filter((id): id is UsageAccount => !!id && !seededAccounts.includes(id)).sort(), 'unknown']
  const accounts = (values: AccountRow[]) => values.map(([id, weightedTokens, share]) =>
    ({ account: names[id] ?? 'unknown' as const, weightedTokens, share }))
    .sort((a, b) => order.indexOf(a.account) - order.indexOf(b.account))
  const entries = result.entries.map(({ row, accounts, ...entry }) => {
    const allAccounts = accounts.map(id => names[id]).filter((id): id is UsageAccount => id !== null)
      .sort((a, b) => order.indexOf(a) - order.indexOf(b))
    return { ...owners[row], ...entry, accounts: allAccounts.filter(id => seededAccounts.includes(id)), allAccounts }
  })
  return { ...window, totalWeightedTokens: result.totalWeightedTokens, accounts: accounts(result.accounts), allAccounts: accounts(result.allAccounts), entries }
}

// Newer hosts attach point credit to each token bucket before crossing the
// feature boundary. Older hosts supply task IDs and a separate credit map.
type PacingHost = UsageAnalyticsHost & {
  pacingRows?(...range: Parameters<UsageAnalyticsHost['pacingWork']>): readonly { bucket: number; tokens: number; points: number | null }[]
}
function calculatePacing(window: PacingWindow, now: number, host: PacingHost): QuotaPacing {
  const { rangeStart, rangeEnd, account, cap } = window
  const providerId = host.quotaAccountId(account)
  const samples = host.pacingSamples(providerId, now, rangeStart)
  const source = host.pacingRows ? host.pacingRows(account, rangeStart, rangeEnd) : host.pacingWork(account, rangeStart, rangeEnd)
  // Same gain rule as the pace alarm: rounding flicker, a reset or a switched account is not use.
  const gains = host.usedGains(samples.map(sample => ({ at: sample.at, usedPercent: sample.used, resetAtMs: sample.resetAt, accountKey: sample.accountKey })))
  const hours = stream<QuotaPacing['hours']>(1, guest => {
    if (!guest.begin_pacing(rangeStart, rangeEnd, cap)) throw new Error('Invalid usage records')
    samples.forEach(({ at, used, resetAt }, i) => guest.pace_sample(at, used, resetAt ?? NaN, gains[i]?.gain ?? 0))
    if ('work' in source) {
      for (const row of source.work) guest.pace_work(row.bucket, row.tokens, source.points.get(row.taskId) ?? 0)
    } else {
      for (const row of source) guest.pace_work(row.bucket, row.tokens, row.points ?? 0)
    }
  })
  const accountKey = samples.at(-1)?.accountKey
  return { ...window, hours, alarmSince: accountKey ? host.paceAlarmSince(providerId, accountKey) : null }
}

export function createUsageAnalytics(host: UsageAnalyticsHost) {
  return {
    ranking: (window: RankingWindow) => rankUsage(window, host),
    pacing: (window: PacingWindow, now: number) => calculatePacing(window, now, host),
    efficiency: (input: EfficiencyReportInput, now: number) => buildTokenEfficiencyReport(host.efficiency, input, now)
  }
}

export function activate(context: { features: { register(id: string, implementation: object): void } }): void {
  context.features.register('usage-analytics', { createService: createUsageAnalytics })
}
