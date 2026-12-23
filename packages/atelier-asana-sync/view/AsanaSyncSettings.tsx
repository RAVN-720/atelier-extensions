import { Review } from '../../../service/Review'
import { msg, t as uiText, useLocale as useUiLocale } from '../messages'
import { Button, Pressable } from '../../../view-ui/Controls'
import { SettingsSection } from '../../../view-ui/Settings'
import { syncTime } from '../../../view-ui/Connections'
import { Dialog } from '../../../view-ui/Overlay'
import { ArrowLeftRight, ArrowRight, Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ViewBridge } from './bridge'
import type { Rule, SyncView } from './contracts'
import { ConnectionPanel } from './ConnectionPanel'
import { LoadingSkeleton } from './LoadingSkeleton'
import { blankRule, directionText, failureText, ruleTitle, sameRule } from './rule-model'
import { RuleEditor } from './RuleEditor'
import { useAsanaSync, type AsanaSync } from './useAsanaSync'
import './asana-sync.css'

export function AsanaSyncSettings({ view }: { view: ViewBridge }) {
  useUiLocale()
  const sync = useAsanaSync(view)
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
    {data ? <ConnectionPanel sync={sync} alerts={alerts}>
      <Rules sync={sync} data={data}/>
    </ConnectionPanel> : readError
      ? <><p className="as-error" role="alert">{uiText("讀不到 Asana 設定：")}{readError}</p><Button onClick={sync.retryRead}>{uiText("重試讀取")}</Button></>
      : <LoadingSkeleton label={uiText("Asana 設定")}/>}
  </section>
}

type Selection = { draft: Rule; base: Rule; fresh: boolean }
const select = (rule: Rule, fresh = false): Selection => ({ draft: rule, base: rule, fresh })

function Rules({ sync, data }: { sync: AsanaSync; data: SyncView }) {
  useUiLocale()
  const { rules, accounts } = data
  const [selection, setSelection] = useState<Selection>(() => rules[0] ? select(rules[0]) : select(blankRule(accounts), true))
  const [discard, setDiscard] = useState<(() => void) | null>(null)
  const [creating, setCreating] = useState<string | null>(null)
  const { draft, base, fresh } = selection
  const dirty = !sameRule(draft, base)

  // A refresh replaces the saved copy; unsaved edits stay on top of it.
  useEffect(() => {
    setSelection(current => {
      const saved = rules.find(row => row.id === current.draft.id)
      if (saved) return sameRule(current.draft, current.base) || sameRule(current.draft, saved) ? select(saved) : { ...current, base: saved, fresh: false }
      if (current.fresh) {
        if (current.draft.accountId || !accounts.length || !sameRule(current.draft, current.base)) return current
        return select(blankRule(accounts), true)
      }
      return rules[0] ? select(rules[0]) : select(blankRule(accounts), true)
    })
  }, [rules, accounts])

  const guard = (next: () => void) => { if (dirty) setDiscard(() => next); else next() }
  const busy = Boolean(sync.writing) || sync.uncertain
  const lock = sync.lockedLook || sync.uncertain
  const index = rules.findIndex(row => row.id === draft.id)
  const move = async (offset: number) => {
    if (busy || index < 0) return
    const next = [...rules]
    const [row] = next.splice(index, 1)
    next.splice(index + offset, 0, row)
    await sync.write('saveRules', { rules: next })
  }
  const title = ruleTitle(draft, rules)
  const run = data.lastRun
  const failure = run && !data.running ? failureText(run.failure, run.httpStatus) : null

  const connected = accounts.some(account => account.connected)
  const showEditor = rules.length > 0 || creating === draft.id
  if (!connected && !showEditor) return null
  const add = () => guard(() => {
    const rule = blankRule(accounts)
    setCreating(rule.id)
    setSelection(select(rule, true))
  })
  const cancel = () => guard(() => {
    setCreating(null)
    setSelection(rules[0] ? select(rules[0]) : select(blankRule(accounts), true))
  })
  return <SettingsSection title={uiText("同步規則")} action={showEditor && fresh
    ? <Button onClick={cancel}>{uiText("取消")}</Button>
    : connected && <Button disabled={rules.length >= 20} onClick={add}>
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
      {rules.length > 1 && <>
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
          onClick={() => { if (!busy) void sync.write('runNow') }}>{uiText("立即同步")}</Button>
      </div>
    </nav>}
    {showEditor && <RuleEditor key={draft.id} sync={sync} accounts={accounts} saved={rules} draft={draft} isNew={fresh} dirty={dirty} title={title}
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
