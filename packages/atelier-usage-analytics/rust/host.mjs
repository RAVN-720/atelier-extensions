import { buildTokenEfficiencyReport, stream, evaluate } from '../src/efficiency/report'

// The SDK owns account identifiers, strings and cursors. The guest only sees
// numeric slots and presence flags. Never keep a cursor row beyond its step.
const model = runtime => runtime?.startsWith('claude') ? 2 : runtime === 'codex' ? 1 : 0
export function runWeight(row) {
  const [weight, estimated] = evaluate(2, 4, put => {
    put(model(row.runtime)); put(row.inputTokens ?? 0); put(row.cachedInputTokens ?? NaN); put(row.outputTokens ?? 0)
  })
  return { weight, estimated }
}
const kinds = ['task', 'chat', 'session']
let formats

function ranking(host, window) {
  const { isAccountId, seededAccounts } = host
  const names = [], ids = [], titles = [], details = [], selectors = []
  const result = stream(0, guest => {
    formats ??= JSON.parse(Buffer.from(guest.memory.buffer, guest.display_ptr(), guest.display_len()).toString())
    const accounts = new Map(), groups = kinds.map(() => new Map())
    const read = host.rankingEntries || host.rankingRows
    for (const row of read.call(host, window.rangeStart, window.rangeEnd)) {
      const runtime = model(row.runtime)
      const account = isAccountId(row.account) ? row.account : runtime === 2 ? 'claude' : null
      if (window.account && account !== window.account) continue
      if (!accounts.has(account)) {
        const id = names.push(account)
        accounts.set(account, account && seededAccounts.includes(account) ? -id : id)
      }
      const source = row.source === 'task' ? 0 : row.source === 'chat' ? 1 :
        row.source === 'voice' ? 2 : row.source === 'narration' ? 3 : 4
      const selector = guest.identity(source, row.taskTitle != null, !!row.chatTaskId && row.chatTaskTitle != null,
        !!row.ownerName, row.chatTitle != null)
      const slot = formats[selector]
      const id = slot.id ? row[slot.id] : 'label:' + (row.label || slot.fallback)
      const keys = groups[slot.kind]
      let group = keys.get(id)
      if (group === undefined) {
        group = 3 * ids.length + slot.kind
        keys.set(id, group)
        ids.push(id)
        selectors.push(selector)
        titles.push(slot.title && row[slot.title])
        details.push(slot.details && row[slot.details])
      }
      if (!guest.rank_run(runtime, row.inputTokens ?? 0, row.cachedInputTokens ?? NaN,
        row.outputTokens ?? 0, row.at, accounts.get(account), group)) throw new Error('Invalid usage records')
    }
    const order = [...seededAccounts, ...names.filter(id => id && !seededAccounts.includes(id)).sort(), 'unknown']
    for (const id of names) guest.account_position(order.indexOf(id ?? 'unknown'))
  })
  const accounts = rows => rows.map(([id, weightedTokens, share]) => ({ account: names[id] ?? 'unknown', weightedTokens, share }))
  // Resolve display text only for the selected entries. The original UTF-16
  // labels and the first matching metadata survive even on zero-weight rows.
  const entries = result.entries.map(({ row, accounts, ...totals }) => {
    const slot = formats[selectors[row]], id = ids[row], title = titles[row]
    const label = slot.prefix ? slot.prefix + title : slot.fallback ? title || slot.fallback : title
    const detail = slot.truncate ? id.slice(0, slot.truncate) : slot.detail ?? details[row]
    const allAccounts = accounts.map(i => names[i]).filter(id => id !== null)
    return { kind: kinds[slot.kind], id, label, detail, openable: slot.open, ...totals,
      accounts: allAccounts.filter(id => seededAccounts.includes(id)), allAccounts }
  })
  return { ...window, totalWeightedTokens: result.totalWeightedTokens,
    accounts: accounts(result.accounts), allAccounts: accounts(result.allAccounts), entries }
}

function pacing(host, window, now) {
  const { rangeStart, rangeEnd, account, cap } = window
  const provider = host.quotaAccountId(account)
  const samples = host.pacingSamples(provider, now, rangeStart)
  const rows = (host.pacingRows || host.pacingWork).call(host, account, rangeStart, rangeEnd)
  const gains = host.usedGains(samples.map(s => ({
    at: s.at, usedPercent: s.used, resetAtMs: s.resetAt, accountKey: s.accountKey
  })))
  const hours = stream(1, guest => {
    if (!guest.begin_pacing(rangeStart, rangeEnd, cap)) throw new Error('Invalid usage records')
    samples.forEach((s, i) => guest.pace_sample(s.at, s.used, s.resetAt ?? NaN, gains[i]?.gain ?? 0))
    const legacy = 'work' in rows
    for (const r of legacy ? rows.work : rows)
      guest.pace_work(r.bucket, r.tokens, (legacy ? rows.points.get(r.taskId) : r.points) ?? 0)
  })
  const key = samples.at(-1)?.accountKey
  return { ...window, hours, alarmSince: key ? host.paceAlarmSince(provider, key) : null }
}

export function createUsageAnalytics(host) {
  return {
    ranking: window => ranking(host, window),
    pacing: (window, now) => pacing(host, window, now),
    efficiency: (input, now) => buildTokenEfficiencyReport(host.efficiency, input, now)
  }
}
export function activate(context) {
  context.features.register('usage-analytics', { createService: createUsageAnalytics })
}
