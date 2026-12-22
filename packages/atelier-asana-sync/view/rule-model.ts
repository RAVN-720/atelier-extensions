import { msg, t as uiText } from '../messages'
import type { Account, Failure, Rule, SyncView } from './contracts'
import { nextId } from './useAsanaSync'

/** The status picker's "every status" choice; it excludes the named statuses. */
export const ALL = '__all__'
export const ALL_LABEL = '全部狀態'
export const limits = { assignees: 50, sections: 50, workflows: 10 }

export function blankRule(accounts: Account[]): Rule {
  const account = accounts.find(row => row.connected) ?? accounts[0]
  return {
    id: nextId(), name: '', enabled: true, accountId: account?.id ?? '', workspaceGid: account?.workspaces?.[0]?.gid ?? '',
    projectGid: null, assigneeGids: [], statusMode: 'all', sectionGids: [], atelierProjectId: '', workflowIds: [],
    writeback: false, limit: 20, labels: { project: null, atelierProject: null, assignees: {}, sections: {}, workflows: {} }
  }
}

/** Only the migrated first rule may cover a whole workspace; every other rule names its project. */
export const workspaceWide = (rule: Rule, saved: Rule[]) => rule.projectGid === null && saved.some(row => row.id === rule.id && row.projectGid === null)

export function ruleTitle(rule: Rule, saved: Rule[]): string {
  return rule.name || (workspaceWide(rule, saved) ? uiText('整個工作區') : rule.labels.project ?? uiText('新規則'))
}

const names = (ids: string[], labels: Record<string, string>) => ids.map(id => labels[id] ?? uiText('未知')).join('、')
export const assigneeText = (rule: Rule) => names(rule.assigneeGids, rule.labels.assignees)
export const statusText = (rule: Rule) => rule.statusMode === 'all' ? uiText(ALL_LABEL) : names(rule.sectionGids, rule.labels.sections)
export const directionText = (rule: Rule) => rule.writeback ? uiText('匯入並回寫') : uiText('只匯入')

export function routeText(names: string[]): string {
  if (!names.length) return uiText('請選擇第一步由 Codex 或 Claude 執行的工作流程。')
  if (names.length === 1) return msg`直接使用「${names[0]}」處理匯入的任務。`
  return msg`每張匯入的任務，由 Jev 從這 ${names.length} 個工作流程中選擇一個。`
}

/** Edits that change what the rule does; display labels follow from them. */
const behavior = ({ labels, name, mentions, ...rest }: Rule) => JSON.stringify({ ...rest, mentions: mentions === true, name: (name || labels.project || '').slice(0, 80) })
export const sameRule = (a: Rule, b: Rule) => behavior(a) === behavior(b)

/**
 * A stored rule without a workflow (migrated from version 1) may be saved as
 * it is, e.g. paused; switching it on or changing its project needs a workflow.
 */
const keepsEmptyWorkflows = (rule: Rule, saved: Rule[]) => !rule.workflowIds.length && saved.some(row => row.id === rule.id
  && !row.workflowIds.length && row.atelierProjectId === rule.atelierProjectId && (row.enabled || !rule.enabled))

/** The first choice a rule still needs before it can be previewed (`forPreview`) or saved. */
export function missingChoice(rule: Rule, saved: Rule[], forPreview = false): string | null {
  if (!rule.accountId) return uiText('請先連結 Asana 帳號。')
  if (!rule.workspaceGid) return uiText('請選 Asana 工作區。')
  if (rule.projectGid === null && !workspaceWide(rule, saved)) return uiText('請選 Asana 專案。')
  // A legacy account may need to reconnect before its assignee is known.
  if (!forPreview && !rule.enabled && workspaceWide(rule, saved)
      && saved.some(row => row.id === rule.id && sameRule(rule, { ...row, enabled: false }))) return null
  if (!rule.assigneeGids.length) return uiText('請選要匯入誰的任務。')
  if (rule.statusMode === 'sections' && !rule.sectionGids.length) return uiText('請選「全部狀態」或至少一個狀態。')
  if (!rule.atelierProjectId) return uiText('請選 Atelier 專案。')
  if (!rule.workflowIds.length && (forPreview || !keepsEmptyWorkflows(rule, saved))) return uiText('請至少選一個工作流程。')
  return null
}

/** The list the server saves: saved rules in order, with the draft in its place or appended. */
export function withDraft(saved: Rule[], draft: Rule): Rule[] {
  const named = { ...draft, name: ruleTitle(draft, saved).slice(0, 80) }
  return saved.some(row => row.id === draft.id) ? saved.map(row => row.id === draft.id ? named : row) : [...saved, named]
}

const failures: Record<Failure, string> = {
  get account() { return uiText('Asana 帳號需要重新連結') },
  get vault() { return uiText('保管庫目前無法解密 Asana 權杖') },
  get asana() { return uiText('Asana 讀取失敗') },
  get atelier() { return uiText('Atelier 建立任務失敗，下一輪會再試') },
  get atelier_outdated() { return uiText('這版 Atelier 不支援，請先更新 Atelier') },
  get workflow() { return uiText('流程無法自動開始，請重新選流程') },
  get jev() { return uiText('Jev 無法選流程，請確認 Jev 選路擴充已啟用') },
  get routing() { return uiText('Jev 沒有從這條規則的流程中選出一個') },
  get mentions() { return uiText('Asana 不允許這個帳號搜尋任務或讀取留言，無法處理 tag 我的留言') },
  get verify() { return uiText('沒有確認任務已建立，下一輪會再試') }
}
export function failureText(failure: Failure | undefined, httpStatus?: number): string | null {
  if (!failure) return null
  return failure === 'asana' && httpStatus ? `${failures.asana}（HTTP ${httpStatus}）` : failures[failure] ?? uiText('同步沒有完成')
}

export function accountLabel(account: Account): string {
  if (account.kind === 'legacy' && !account.name) return uiText('原本的 Asana 連線')
  return account.name ?? account.email ?? uiText('Asana 帳號')
}

export function heroSubtitle(data: SyncView): string {
  const { accounts } = data
  if (!accounts.length) return uiText('尚未連結 Asana')
  const attention = accounts.some(row => row.needsReconnect || !row.connected) ? uiText(' · 需要重新連結') : ''
  if (accounts.length > 1) return msg`${accounts.length} 個 Asana 帳號${attention}`
  const [account] = accounts
  const workspaces = account.workspaces?.map(row => row.name).filter(Boolean).join('、')
  return [accountLabel(account), workspaces].filter(Boolean).join(' · ') + attention
}
