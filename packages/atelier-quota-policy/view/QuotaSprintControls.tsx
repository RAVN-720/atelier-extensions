import viewCatalog from '../messages.compiled.json'
import { compiledMessages, getLocale, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../view-ui/Controls'
import { useEffect, useRef, useState } from 'react'
import type { BudgetProvider, BudgetSnapshot, QuotaSprintMode, QuotaSprintProvider } from '../src/shared/quota'
import { quotaSprintProvider } from '../src/shared/quota'
import { labels, blockers } from '../src/shared/settings.json'
import './quota-sprint.css'

const date = (at: number) => new Date(at).toLocaleString(getLocale(), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

/** Shared wording for the phone and desktop; scheduling remains daemon-owned. */
export function quotaSprintLabel(provider: BudgetProvider): string {
  const sprint = provider.sprint
  // Rust resolves precedence, including stale blocked flags on an active sprint.
  const mode = sprint ? labels[
    Number(!!sprint.active) | (Number(sprint.source === 'manual') << 1) |
    (Number(sprint.until != null) << 2) | (Number(sprint.autoStartsAt != null) << 3) |
    ((blockers.indexOf(sprint.blocked ?? '') + 1) << 4)
  ] : 'absent'
  switch (mode) {
    case 'absent': return msg`${provider.name}：尚未取得衝刺狀態`
    case 'auto': case 'manual': case 'autoUntil': case 'manualUntil':
      return msg`${provider.name}：${mode === 'manual' || mode === 'manualUntil' ? uiText('手動') : uiText('自動')}衝刺中${mode === 'autoUntil' || mode === 'manualUntil' ? msg`，到 ${date(sprint!.until!)} 重置` : ''}`
    case 'unreadable': return msg`${provider.name}：讀不到額度，暫不衝刺`
    case 'exhausted': return msg`${provider.name}：額度已用完，無法衝刺`
    case 'no_reset': return msg`${provider.name}：重置時間未知，暫不衝刺`
    case 'scheduled': return msg`${provider.name}：每週額度重置前 4 小時（${date(sprint!.autoStartsAt!)}）自動開啟衝刺`
    default: return msg`${provider.name}：未開啟衝刺，使用一般限制`
  }
}

export function QuotaSprintControls({ snapshot, scope, provider, onChange }: {
  snapshot: BudgetSnapshot; scope: object; provider?: QuotaSprintProvider; onChange: (mode: QuotaSprintMode, provider: QuotaSprintProvider) => Promise<unknown>
}) {
  useUiLocale()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const revision = useRef(0)
  const locked = useRef(false)
  useEffect(() => {
    ++revision.current; locked.current = false; setBusy(false); setError('')
    return () => { ++revision.current }
  }, [scope, provider])
  async function choose(mode: QuotaSprintMode, selected: QuotaSprintProvider) {
    if (locked.current) return
    locked.current = true
    const token = ++revision.current
    setBusy(true); setError('')
    try { await onChange(mode, selected) }
    catch (error) { if (token === revision.current) setError(error instanceof Error ? error.message : String(error)) }
    finally { if (token === revision.current) { locked.current = false; setBusy(false) } }
  }
  return <section className="quota-sprint-controls" aria-label={uiText("衝刺模式")}>
    {(provider ? [provider] : ['codex', 'claude'] as const).map(selected => {
      const providers = snapshot.providers.filter(account => quotaSprintProvider(account.id) === selected)
      if (!providers.length) return null
      const name = selected === 'codex' ? 'Codex' : 'Claude'
      const current = snapshot.sprintModes?.[selected] ?? snapshot.sprintMode ?? 'auto'
      return <section key={selected} className="quota-sprint-provider" aria-label={msg`${name} 衝刺模式`}>
        <h2>{name} {uiText("衝刺模式")}</h2>
        <div className="quota-sprint-choices" role="group" aria-label={msg`${name} 衝刺模式選擇`}>
          {([['auto', uiText('自動')], ['on', uiText('開啟')], ['off', uiText('關閉')]] as const).map(([mode, label]) => <Pressable key={mode}
            className={`btn ${current === mode ? 'primary' : ''}`} aria-pressed={current === mode}
            disabled={busy} onClick={() => void choose(mode, selected)}>{label}</Pressable>)}
        </div>
        <div className="quota-sprint-status" aria-live="polite">{providers.map(account => <p key={account.id} data-append-key={account.id}>{quotaSprintLabel(account)}</p>)}</div>
      </section>
    })}
    <p className="page-subtitle">{uiText("開啟後可超過一般額度上限，直到帳號重置。關閉會恢復一般限制，包含消耗過快煞車。")}</p>
    {busy && <p role="status" className="page-subtitle">{uiText("正在儲存…")}</p>}
    {error && <p role="alert">{error}</p>}
  </section>
}
