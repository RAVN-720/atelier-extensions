import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { Pressable } from '../../../view-ui/Controls'
import { useEffect, useRef, useState } from 'react'
import type { BudgetSnapshot, QuotaSprintMode, QuotaSprintProvider } from '../src/shared/contracts/system'
import { quotaSprintProvider } from '../src/shared/quota'
import { quotaSprintLabel } from './quota-sprint-label'
import './quota-sprint.css'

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
        <div className="quota-sprint-status" aria-live="polite">{providers.map(account => <p key={account.id}>{quotaSprintLabel(account)}</p>)}</div>
      </section>
    })}
    <p className="page-subtitle">{uiText("開啟後可超過一般額度上限，直到帳號重置。關閉會恢復一般限制，包含消耗過快煞車。")}</p>
    {busy && <p role="status" className="page-subtitle">{uiText("正在儲存…")}</p>}
    {error && <p role="alert">{error}</p>}
  </section>
}
