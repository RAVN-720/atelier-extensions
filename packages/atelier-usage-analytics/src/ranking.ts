import type { RankingWindow, UsageAnalyticsHost } from '@atelier-main/usage-analytics'
import type { UsageAccount, UsageRankEntry, UsageRanking, UsageRankKind } from '@atelier-shared/contracts/system'

/**
 * Which tasks, chats and automated sessions spent the most quota.
 *
 * Raw token totals mislead: a long Codex turn re-sends its context on every
 * model call, so one chat turn can show 85M input of which 84M are cache
 * reads. The rank therefore weighs tokens the way API prices do: cache reads
 * cost a tenth of fresh input and output costs several times more.
 */
const CACHE_WEIGHT = 0.1
const OUTPUT_WEIGHT = { codex: 8, claude: 5 } as const
const PER_KIND = 30
type Row = ReturnType<UsageAnalyticsHost['rankingRows']>[number]

const isClaude = (runtime: string | null) => !!runtime && runtime.startsWith('claude')

/** Quota weight of one recorded run, and whether it lacks the cache split. */
export function runWeight(row: Pick<Row, 'runtime' | 'inputTokens' | 'cachedInputTokens' | 'outputTokens'>): { weight: number; estimated: boolean } {
  const input = Math.max(0, row.inputTokens ?? 0)
  const cached = Math.min(input, Math.max(0, row.cachedInputTokens ?? 0))
  const output = Math.max(0, row.outputTokens ?? 0)
  const llm = row.runtime === 'codex' || isClaude(row.runtime)
  return {
    weight: input - cached + cached * CACHE_WEIGHT + output * (isClaude(row.runtime) ? OUTPUT_WEIGHT.claude : OUTPUT_WEIGHT.codex),
    estimated: llm && row.cachedInputTokens == null && input > 0
  }
}

function accountOf(row: Row, isAccountId: UsageAnalyticsHost['isAccountId']): UsageAccount | null {
  if (isAccountId(row.account)) return row.account
  // Claude had one account until accounts were kept, so older runs are attributable.
  return isClaude(row.runtime) ? 'claude' : null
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

export function rankUsage(window: RankingWindow, { rankingRows, isAccountId, seededAccounts }: UsageAnalyticsHost): UsageRanking {
  const { rangeStart, rangeEnd, account } = window
  const rows = rankingRows(rangeStart, rangeEnd)
  const inOrder = (accounts: Iterable<UsageAccount>): UsageAccount[] => {
    const present = new Set(accounts)
    return [...seededAccounts.filter(id => present.has(id)), ...[...present].filter(id => !seededAccounts.includes(id)).sort()]
  }
  const groups = new Map<string, Omit<UsageRankEntry, 'share'>>()
  const perAccount = new Map<UsageAccount | 'unknown', number>()
  let total = 0
  for (const row of rows) {
    const runAccount = accountOf(row, isAccountId)
    if (account && runAccount !== account) continue
    const { weight, estimated } = runWeight(row)
    total += weight
    perAccount.set(runAccount ?? 'unknown', (perAccount.get(runAccount ?? 'unknown') ?? 0) + weight)
    const who = owner(row)
    const key = `${who.kind}:${who.id}`
    let entry = groups.get(key)
    if (!entry) {
      entry = { ...who, accounts: [], runs: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, weightedTokens: 0, lastAt: row.at, estimated: false }
      groups.set(key, entry)
    }
    if (runAccount && !entry.accounts.includes(runAccount)) entry.accounts.push(runAccount)
    entry.runs += 1
    entry.inputTokens += row.inputTokens ?? 0
    entry.cachedInputTokens += row.cachedInputTokens ?? 0
    entry.outputTokens += row.outputTokens ?? 0
    entry.weightedTokens += weight
    entry.lastAt = Math.max(entry.lastAt, row.at)
    entry.estimated ||= estimated
  }
  const share = (value: number) => total > 0 ? Math.round(value / total * 1000) / 10 : 0
  const ranked = [...groups.values()].filter(entry => entry.weightedTokens > 0)
    .sort((a, b) => b.weightedTokens - a.weightedTokens || b.lastAt - a.lastAt)
  const entries: UsageRankEntry[] = (['task', 'chat', 'session'] as const).flatMap(kind =>
    ranked.filter(entry => entry.kind === kind).slice(0, PER_KIND))
    .sort((a, b) => b.weightedTokens - a.weightedTokens || b.lastAt - a.lastAt)
    .map(entry => ({ ...entry, accounts: inOrder(entry.accounts).filter(id => seededAccounts.includes(id)), allAccounts: inOrder(entry.accounts), weightedTokens: Math.round(entry.weightedTokens), share: share(entry.weightedTokens) }))
  const rowsOf = (weights: ReadonlyMap<UsageAccount | 'unknown', number>) => [...inOrder([...weights.keys()].filter(isAccountId)), 'unknown' as const]
    .filter(value => (weights.get(value) ?? 0) > 0)
    .map(value => ({ account: value, weightedTokens: Math.round(weights.get(value)!), share: share(weights.get(value)!) }))
  // An older client has a name for the seeded accounts and for `unknown` only.
  const known = new Map<UsageAccount | 'unknown', number>()
  for (const [id, weight] of perAccount) { const row = id === 'unknown' || seededAccounts.includes(id) ? id : 'unknown'; known.set(row, (known.get(row) ?? 0) + weight) }
  return { ...window, totalWeightedTokens: Math.round(total), accounts: rowsOf(known), allAccounts: rowsOf(perAccount), entries }
}
