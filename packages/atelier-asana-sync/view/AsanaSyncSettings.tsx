import { Review } from '../../../service/Review'
import { msg, t as uiText, useLocale as useUiLocale } from '../messages'
import { Button, Pressable } from '../../../view-ui/Controls'
import { SettingsSection } from '../../../view-ui/Settings'
import { syncTime } from '../../../view-ui/Connections'
import { Dialog } from '../../../view-ui/Overlay'
import { ArrowLeftRight, ArrowRight, Plus } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { ViewBridge } from './bridge'
import type { Account, Rule, SyncView } from './contracts'
import { ConnectionPanel } from './ConnectionPanel'
import { LoadingSkeleton } from './LoadingSkeleton'
import { accountLabel, blankRule, directionText, failureText, ruleTitle, sameRule } from './rule-model'
import { RuleEditor } from './RuleEditor'
import { useAsanaSync, type AsanaSync } from './useAsanaSync'
import './asana-sync.css'

export function AsanaSyncSettings({ view }: { view: ViewBridge }) {
  useUiLocale()
  const sync = useAsanaSync(view)
  const [drafts] = useState(() => new Map<string, Selection>())
  const { data, active, readError, staleError, writeError, uncertain, writing } = sync
  const alerts = <>
    {staleError && <p className="as-error" role="alert">{uiText("最新同步資料讀取失敗，顯示的是上次結果：")}{staleError}</p>}
    {writeError && <div className="as-error" role="alert">
      <span>{writeError}</span>
      {uncertain
        ? <><span>{uiText("主機可能已收到變更，請確認結果。")}</span><Pressable type="button" className="as-link" disabled={Boolean(writing)} onClick={() => void sync.retryWrite()}>{uiText("確認上次變更")}</Pressable></>
        : <Pressable type="button" className="as-link" onClick={sync.clearWriteError}>{uiText("知道了")}</Pressable>}
    </div>}
  </>
  return <section className="asana-sync" aria-label={uiText("Asana 設定")} aria-busy={!data && !readError} inert={!active || undefined}>
    {active && data && <Review call={(name: string, input: unknown) => view.call('atelier-asana-sync.' + name, input)} />}
    {data ? <ConnectionPanel sync={sync} alerts={alerts} detail={account =>
      <Rules key={account.id} account={account} drafts={drafts} sync={sync} data={data}/>}>
      {data.accounts.length > 1 && data.rules.length > 1 && <Priority data={data} sync={sync}/>}
    </ConnectionPanel> : readError
      ? <><p className="as-error" role="alert">{uiText("讀不到 Asana 設定：")}{readError}</p><Button onClick={sync.retryRead}>{uiText("重試讀取")}</Button></>
      : <LoadingSkeleton label={uiText("Asana 設定")}/>}
  </section>
}

type Selection = { draft: Rule; base: Rule; fresh: boolean }
const select = (rule: Rule, fresh = false): Selection => ({ draft: rule, base: rule, fresh })

// Asana imports a task only once. Priority across accounts is independent of which account is open.
function Priority({ data, sync }: { data: SyncView; sync: AsanaSync }) {
  const { rules, accounts } = data
  const [selected, choose] = useState(rules[0].id)
  const position = Math.max(0, rules.findIndex(rule => rule.id === selected))
  const move = (offset: number) => {
    if (sync.writing || sync.uncertain) return
    const next = [...rules]
    const [current] = next.splice(position, 1)
    next.splice(position + offset, 0, current)
    choose(current.id)
    void sync.write('saveRules', { rules: next })
  }
  return <SettingsSection title={uiText('同步優先順序')}>
    <p className="priority">{uiText("同一張任務符合多條規則時，採用最上方的規則。")}</p>
    <div className="as-list">
      {rules.map((rule, i) => {
        const owner = accounts.find(account => account.id === rule.accountId)
        return <Pressable key={rule.id} className="rule" aria-pressed={position === i} onClick={() => choose(rule.id)}>
          <span>{i + 1}</span>
          <span className="rule-text">
            <strong>{ruleTitle(rule, rules)}</strong>
            <small>{owner?.email || (owner && accountLabel(owner))} · {rule.labels.atelierProject ?? uiText('Atelier 專案')}{!rule.enabled && uiText(' · 已暫停')}</small>
          </span>
        </Pressable>
      })}
    </div>
    <div className="priority-controls">
      <Button disabled={sync.lockedLook || sync.uncertain || position === 0} onClick={() => move(-1)}>{uiText("上移規則")}</Button>
      <Button disabled={sync.lockedLook || sync.uncertain || position === rules.length - 1} onClick={() => move(1)}>{uiText("下移規則")}</Button>
    </div>
  </SettingsSection>
}

function Rules({ sync, data, account, drafts }: { sync: AsanaSync; data: SyncView; account: Account; drafts: Map<string, Selection> }) {
  useUiLocale()
  const rules = useMemo(() => data.rules.filter(row => row.accountId === account.id), [data.rules, account.id])
  const [selection, setSelection] = useState<Selection>(() => drafts.get(account.id) ??
    (rules[0] ? select(rules[0]) : select(blankRule([account]), true)))
  useEffect(() => {
    if (!sameRule(selection.draft, selection.base)) drafts.set(account.id, selection)
    else drafts.delete(account.id)
  }, [account.id, selection, drafts])
  const [discard, setDiscard] = useState<(() => void) | null>(null)
  const [creating, setCreating] = useState<string | null>(() => drafts.get(account.id)?.draft.id ?? null)
  const { draft, base, fresh } = selection
  const dirty = !sameRule(draft, base)

  // A refresh replaces the saved copy; unsaved edits stay on top of it.
  useEffect(() => {
    setSelection(current => {
      const saved = rules.find(row => row.id === current.draft.id)
      if (saved) return sameRule(current.draft, current.base) || sameRule(current.draft, saved) ? select(saved) : { ...current, base: saved, fresh: false }
      if (current.fresh) return current
      return rules[0] ? select(rules[0]) : select(blankRule([account]), true)
    })
  }, [rules, account])

  const guard = (next: () => void) => { if (dirty) setDiscard(() => next); else next() }
  const busy = Boolean(sync.writing) || sync.uncertain
  const lock = sync.lockedLook || sync.uncertain
  const index = rules.findIndex(row => row.id === draft.id)
  const move = async (offset: number) => {
    if (busy || index < 0 || data.accounts.length !== 1) return
    const next = [...data.rules]
    const [row] = next.splice(index, 1)
    next.splice(index + offset, 0, row)
    await sync.write('saveRules', { rules: next })
  }
  const title = ruleTitle(draft, rules)
  const run = data.lastRun
  const failure = run && !data.running ? failureText(run.failure, run.httpStatus) : null

  const connected = account.connected
  const showEditor = rules.length > 0 || creating === draft.id
  if (!connected && !showEditor) return null
  const add = () => guard(() => {
    const rule = blankRule([account])
    setCreating(rule.id)
    setSelection(select(rule, true))
  })
  const cancel = () => guard(() => {
    setCreating(null)
    setSelection(rules[0] ? select(rules[0]) : select(blankRule([account]), true))
  })
  return <SettingsSection title={uiText("同步規則")} action={showEditor && fresh
    ? <Button onClick={cancel}>{uiText("取消")}</Button>
    : connected && <Button disabled={data.rules.length >= 20} onClick={add}>
      <Plus size={16} aria-hidden="true"/>{uiText('新增規則')}
    </Button>}>
    {rules.length > 0 && <nav className="as-list" aria-label={uiText("同步規則")}>
      {rules.map(rule => {
        const current = rule.id === draft.id
        const result = data.lastRun?.rules[rule.id]
        const problem = rule.enabled && result ? failureText(result.failure, result.httpStatus) ?? failureText(result.mentionFailure, result.mentionStatus) : null
        return <Pressable type="button" className="rule" key={rule.id} aria-current={current} onClick={() => { if (!current) guard(() => setSelection(select(rule))) }}>
          <span className="rule-ico">{rule.writeback ? <ArrowLeftRight aria-hidden="true"/> : <ArrowRight aria-hidden="true"/>}</span>
          <span className="rule-text">
            <strong>{ruleTitle(rule, rules)}</strong>
            <small>{rule.labels.atelierProject ?? uiText('Atelier 專案')} · {directionText(rule)}{rule.enabled ? '' : uiText(' · 已暫停')}</small>
            {problem && <small className="rule-problem">{problem}</small>}
          </span>
        </Pressable>
      })}
      {rules.length > 1 && data.accounts.length === 1 && <>
        <p className="priority">{uiText("同一張任務符合多條規則時，採用最上方的規則。")}</p>
        <div className="priority-controls">
          <Button disabled={lock || fresh || index <= 0} aria-disabled={busy || undefined} onClick={() => void move(-1)}>{uiText("上移規則")}</Button>
          <Button disabled={lock || fresh || index < 0 || index >= rules.length - 1} aria-disabled={busy || undefined} onClick={() => void move(1)}>{uiText("下移規則")}</Button>
        </div>
      </>}
      <div className="last-run">
        <p role="status">{data.running ? uiText('正在同步…') : run ? msg`上次同步 ${syncTime(run.at)}${run.idle ? uiText(' · 沒有啟用的規則') : msg` · 匯入 ${run.totals.imported} 張`}${run.totals.mentions ? msg` · tag 我的留言 ${run.totals.mentions} 筆` : ''}${run.writeback.completed ? msg` · 回寫 ${run.writeback.completed} 張` : ''}` : uiText('還沒有同步過')}</p>
        {failure && <p className="rule-problem">{failure}</p>}
        <Button disabled={lock || data.running || !rules.some(rule => rule.enabled)} aria-disabled={busy || undefined}
          onClick={() => { if (!busy) void sync.write('runNow') }}>{data.accounts.length > 1 ? uiText('同步所有帳號') : uiText('立即同步')}</Button>
      </div>
    </nav>}
    {showEditor && <RuleEditor key={draft.id} sync={sync} account={account} saved={data.rules} draft={draft} isNew={fresh} dirty={dirty} title={title}
      onChange={rule => setSelection(current => ({ ...current, draft: rule }))}
      notice={discard && <Dialog onEscape={() => setDiscard(null)} className="confirm" role="alertdialog" aria-labelledby="as-discard">
        <strong id="as-discard">{uiText("捨棄變更？")}</strong>
        <p className="hint">{uiText("目前規則的修改尚未儲存。")}</p>
        <div className="actions">
          <Button onClick={() => setDiscard(null)}>{uiText("繼續編輯")}</Button>
          <Button variant="danger" onClick={() => { const next = discard; setDiscard(null); next() }}>{uiText("捨棄變更")}</Button>
        </div>
      </Dialog>}/>}
  </SettingsSection>
}
