import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Button, Pressable } from '../../../view-ui/Controls'
import { EmptyState, List, ListItem } from '../../../view-ui/Layout'
import { useCallback, useRef, useState } from 'react'
import { ChartBar, Bot, ClipboardList, MessageCircle, UserRound } from 'lucide-react'
import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
import { AccountName, AccountSelect, accountChoices, accountLabel, accountStyle, type AccountLabel, type ProviderAccountList } from './accounts'
import type { ViewBridge } from '../../../view-ui/bridge'
import type { UsageAccount, UsageRankEntry, UsageRanking as Ranking, UsageRankKind } from '@atelier-shared/contracts/system'
import { useSustainedText } from '../../../view-ui/useSustainedText'
import { useViewResource } from '../../../tools/view-reads/resource'
import './usage-ranking.css'

const WINDOWS = [{ days: 1, get label() { return uiText('24 小時') } }, { days: 7, get label() { return uiText('7 天') } }, { days: 14, get label() { return uiText('14 天') } }] as const
const KINDS: Array<{ id: UsageRankKind | 'all'; label: string }> = [{ id: 'all', get label() { return uiText('全部') } }, { id: 'task', get label() { return uiText('任務') } }, { id: 'chat', get label() { return uiText('對話') } }, { id: 'session', get label() { return uiText('自動化') } }]

/** 84_955_917 → "85M"; 1_234 → "1.2K". */
export function formatTokens(value: number): string {
  const abs = Math.abs(value)
  const [unit, size] = abs >= 1e9 ? ['B', 1e9] : abs >= 1e6 ? ['M', 1e6] : abs >= 1e3 ? ['K', 1e3] : ['', 1]
  const scaled = value / size
  return `${unit && Math.abs(scaled) < 10 ? scaled.toFixed(1).replace(/\.0$/, '') : Math.round(scaled)}${unit}`
}

/**
 * Which tasks, chats and automated sessions spent the most quota, so a quota
 * that runs out early can be traced to the work that used it. Shared by the
 * overlay's 用量 section and the phone's 用量與額度 settings page.
 */
export function UsageRanking({ view, active, revision, list, openTask, openChat }: {
  view: ViewBridge
  active: boolean
  list: ProviderAccountList | null
  /** Workspace sample time; a new one revalidates in the background. */
  revision?: number
  openTask: (id: string) => void
  openChat: (id: string) => void
}) {
  useUiLocale()
  const [days, setDays] = useState<1 | 7 | 14>(7)
  const [account, setAccount] = useState<UsageAccount | 'all'>('all')
  const [kind, setKind] = useState<UsageRankKind | 'all'>('all')
  const read = useCallback(() => view.call('system.usageRanking', { days, ...(account === 'all' ? {} : { account }) }).then(value => value as Ranking), [view, days, account])
  const { value, error } = useViewResource(read, active, revision, { scope: view, key: `usageRanking:${days}:${account}` })
  const last = useRef<Ranking | null>(null)
  if (value) last.current = value
  else if (error) last.current = null
  const ranking = value ?? last.current
  const shownError = useSustainedText(ranking ? error : null)
  const label = useCallback((id: string) => accountLabel(list, id), [list])
  // Largest first; what no account was recorded for comes last.
  const accountRows = [...ranking?.allAccounts ?? ranking?.accounts ?? []].sort((a, b) => Number(a.account === 'unknown') - Number(b.account === 'unknown') || b.weightedTokens - a.weightedTokens)
  const entries = ranking?.entries.filter(entry => kind === 'all' || entry.kind === kind) ?? []
  const open = (entry: UsageRankEntry) => entry.kind === 'task' ? openTask(entry.id) : openChat(entry.id)
  return <section className="mobile-stack usage-ranking" aria-label={uiText("用量排行")} aria-busy={!ranking && !error}>
    <div className="usage-ranking-controls">
      <h2 className="section-label"><ChartBar size={17} aria-hidden="true"/>{uiText("用量排行")}</h2>
      <div className="usage-ranking-segment" role="group" aria-label={uiText("時間範圍")}>{WINDOWS.map(window => <Button key={window.days} type="button" aria-pressed={days === window.days} onClick={() => setDays(window.days)}>{window.label}</Button>)}</div>
      <AccountSelect label={uiText("帳號")} value={account} onChange={value => setAccount(value as UsageAccount | 'all')} options={[{ value: 'all', label: uiText('全部帳號') }, ...accountChoices(list)]}/>
    </div>
    {!ranking && error && <p className="mobile-error" role="alert">{uiText("讀不到用量：")}{error}</p>}
    {!ranking && !error && <LoadingSkeleton label={uiText("用量排行")}/>}
    {ranking && <>
      {shownError && <p className="mobile-error" role="alert">{uiText("最新用量讀取失敗，顯示的是上次結果：")}{shownError}</p>}
      {accountRows.length > 1 && <List className="usage-ranking-accounts" aria-label={uiText("各帳號用量")}>{accountRows.map(row => <ListItem key={row.account} style={accountStyle(label(row.account).color)}>
        <AccountName {...label(row.account)}/><meter min={0} max={100} value={row.share} aria-label={msg`${label(row.account).name} 佔 ${row.share}%`}/><strong>{formatTokens(row.weightedTokens)}</strong><small>{row.share}%</small>
      </ListItem>)}</List>}
      <div className="usage-ranking-segment" role="group" aria-label={uiText("類別")}>{KINDS.map(option => <Button key={option.id} type="button" aria-pressed={kind === option.id} onClick={() => setKind(option.id)}>{option.label}</Button>)}</div>
      {entries.length === 0
        ? <EmptyState className="empty">{uiText("這段時間沒有")}{kind === 'all' ? '' : KINDS.find(option => option.id === kind)!.label}{uiText("用量紀錄。")}</EmptyState>
        : <List ordered className="usage-ranking-list" aria-label={uiText("用量排行清單")}>{entries.map((entry, index) => <ListItem key={`${entry.kind}:${entry.id}`}>
          <UsageRow entry={entry} rank={index + 1} label={label} onOpen={entry.openable ? () => open(entry) : undefined}/>
        </ListItem>)}</List>}
      <p className="page-subtitle usage-ranking-note">{uiText("依加權 token 排序。快取輸入 ×0.1，輸出依 Codex ×8、Claude ×5 計算。標示「估算」的紀錄缺少快取資料，數字偏高。")}</p>
    </>}
  </section>
}

const KIND_ICON = { task: ClipboardList, chat: MessageCircle, session: Bot } as const

function UsageRow({ entry, rank, label, onOpen }: { entry: UsageRankEntry; rank: number; label: (id: string) => AccountLabel; onOpen?: () => void }) {
  useUiLocale()
  const Icon = entry.label.startsWith('負責人：') ? UserRound : KIND_ICON[entry.kind]
  const who = [entry.detail, msg`${entry.runs} 次`].filter(Boolean).join(' · ')
  const accounts = entry.allAccounts ?? entry.accounts
  const body = <>
    <span className="usage-ranking-rank" aria-hidden="true">{rank}</span>
    <span className="usage-ranking-icon" aria-hidden="true"><Icon size={16}/></span>
    <span className="usage-ranking-copy">
      <strong>{entry.label}</strong>
      <small>{who}</small>
      {accounts.length > 0 && <span className="account-dots">{accounts.map(id => <AccountName key={id} {...label(id)}/>)}</span>}
      <small>{uiText("輸入")} {formatTokens(entry.inputTokens - entry.cachedInputTokens)} {uiText("· 快取")} {formatTokens(entry.cachedInputTokens)} {uiText("· 輸出")} {formatTokens(entry.outputTokens)}{entry.estimated && <em className="usage-ranking-estimated">{uiText("估算")}</em>}</small>
    </span>
    <span className="usage-ranking-amount"><strong>{formatTokens(entry.weightedTokens)}</strong><small>{entry.share}%</small></span>
  </>
  return onOpen
    ? <Pressable type="button" className="usage-ranking-row" onClick={onOpen} aria-label={msg`${entry.label}，加權 ${formatTokens(entry.weightedTokens)}，佔 ${entry.share}%`}>{body}</Pressable>
    : <div className="usage-ranking-row">{body}</div>
}
