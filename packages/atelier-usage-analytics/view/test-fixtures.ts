import type { ProviderAccountList } from './accounts'
import type { UsageRanking, UsageRankingInput } from '@atelier-shared/contracts/system'

export const accounts: ProviderAccountList = { accounts: [
  { id: 'codex1', vendor: 'codex', name: 'Codex 1', color: 'teal', status: 'active', inUse: false },
  { id: 'codex2', vendor: 'codex', name: 'Codex Main', color: 'blue', status: 'active', inUse: true },
  { id: 'claude', vendor: 'claude', name: 'Claude 1', color: 'violet', status: 'active', inUse: true },
  { id: 'codex-12345678', vendor: 'codex', name: 'Former account', color: 'pink', status: 'removed', inUse: false }
] }

export function ranking(input: UsageRankingInput = {}): UsageRanking {
  const common = { detail: 'Atelier', runs: 9, inputTokens: 159_000_000, cachedInputTokens: 0, outputTokens: 400_000, share: 21, lastAt: 0 }
  const entries: UsageRanking['entries'] = [
    { ...common, kind: 'task', id: 'mock-task-2', label: 'Switch provider lanes', openable: true, accounts: ['codex1'], weightedTokens: 162_200_000, estimated: true },
    { ...common, kind: 'chat', id: 'mock-chat-1', label: 'Discord 搬遷', openable: true, accounts: ['codex2'], weightedTokens: 34_280_000, estimated: false },
    { ...common, kind: 'task', id: 'mock-task-1', label: 'Restart the desktop app', openable: true, accounts: ['codex2'], weightedTokens: 27_960_000, estimated: false },
    { ...common, kind: 'session', id: 'label:draft', label: '回覆草稿', openable: false, accounts: [], weightedTokens: 10_172_000, estimated: true }
  ]
  return {
    rangeStart: 0, rangeEnd: 1, account: input.account ?? null, totalWeightedTokens: 234_612_000,
    accounts: [{ account: 'codex1', weightedTokens: 162_200_000, share: 69 }, { account: 'codex2', weightedTokens: 62_240_000, share: 27 }],
    entries: entries.filter(entry => !input.account || entry.accounts.includes(input.account))
  }
}
