import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

/** A refusal whose message is plain Traditional Chinese the settings page may show as is. */
export class UserError extends Error {}

export const MAX_RULES = 20
export const gid = value => typeof value === 'string' && /^\d{1,30}$/.test(value)
export const atelierId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value)
const plainObject = value => value != null && typeof value === 'object' && !Array.isArray(value)

function label(value) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : null
}

function labels(raw, keys) {
  const source = plainObject(raw) ? raw : {}
  return Object.fromEntries(keys.map(key => [key, label(source[key])]).filter(([, value]) => value))
}

function ids(raw, check, max, what) {
  if (!Array.isArray(raw) || !raw.length || raw.length > max || !raw.every(check)) throw new UserError(`${what}請選 1 到 ${max} 個。`)
  if (new Set(raw).size !== raw.length) throw new UserError(`${what}有重複的選項。`)
  return [...raw]
}

const sameIds = (a = [], b = []) => a.length === b.length && a.every(value => b.includes(value))

/**
 * Whether saving `rule` must prove its workflows can start agent work: a new
 * rule, a changed workflow or Atelier project, or a paused rule switched back
 * on. A stored rule left as it was may be saved even if its workflow has since
 * become ineligible, so other rules stay independently editable; its imports
 * still stop at the workflow check until someone repairs it.
 */
export function needsWorkflowCheck(rule, previous) {
  return !previous || !sameIds(rule.workflowIds, previous.workflowIds) || rule.atelierProjectId !== previous.atelierProjectId
    || (rule.enabled && !previous.enabled)
}

/**
 * Validates the rules the settings page saves, in priority order. Only the
 * migrated version 1 rule may keep a workspace-wide scope (no project), and
 * only with every status.
 */
export function normalizeRules(input, accounts, previous = []) {
  if (!Array.isArray(input) || input.length > MAX_RULES) throw new UserError(`規則最多 ${MAX_RULES} 條。`)
  const known = new Map(previous.map(rule => [rule.id, rule]))
  const seen = new Set()
  return input.map((raw, index) => {
    const position = `第 ${index + 1} 條規則`
    if (!plainObject(raw)) throw new UserError(`${position}格式不正確。`)
    const id = raw.id == null || raw.id === '' ? randomUUID() : raw.id
    if (typeof id !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(id) || seen.has(id)) throw new UserError(`${position}的識別碼不正確。`)
    seen.add(id)
    const name = typeof raw.name === 'string' ? raw.name.trim() : ''
    if (!name || name.length > 80) throw new UserError(`${position}需要 1 到 80 字的名稱。`)
    const account = accounts.find(row => row.id === raw.accountId)
    if (!account) throw new UserError(`${position}的 Asana 帳號已不存在。`)
    if (!gid(raw.workspaceGid)) throw new UserError(`${position}請選工作區。`)
    const workspaceWide = raw.projectGid == null
    if (workspaceWide ? known.get(id)?.projectGid !== null : !gid(raw.projectGid)) throw new UserError(`${position}請選 Asana 專案。`)
    const statusMode = raw.statusMode === 'sections' ? 'sections' : raw.statusMode === 'all' ? 'all' : null
    if (!statusMode || (workspaceWide && statusMode !== 'all')) throw new UserError(`${position}請選「全部狀態」或至少一個狀態。`)
    const sectionGids = statusMode === 'all' ? [] : ids(raw.sectionGids, gid, 50, `${position}的狀態`)
    // Before the first successful account lookup a migrated rule can have no
    // assignee. Keep that exact rule (or pause it) without blocking other edits.
    const stored = known.get(id)
    if (workspaceWide && stored.assigneeGids?.length === 0 && (!raw.enabled || stored.enabled)
        && isDeepStrictEqual(raw, { ...stored, enabled: raw.enabled === true })) {
      return { ...stored, enabled: raw.enabled }
    }
    const assigneeGids = ids(raw.assigneeGids, gid, 50, `${position}的負責人`)
    if (!atelierId(raw.atelierProjectId)) throw new UserError(`${position}請選 Atelier 專案。`)
    // A stored rule with no workflow (a migrated version 1 rule) may stay as it is; picking one repairs it.
    const keepsEmpty = Array.isArray(raw.workflowIds) && !raw.workflowIds.length && known.get(id)?.workflowIds?.length === 0
    const workflowIds = keepsEmpty ? [] : ids(raw.workflowIds, atelierId, 10, `${position}的流程`)
    const limit = raw.limit == null ? 20 : raw.limit
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new UserError(`${position}每輪匯入上限需介於 1 到 100。`)
    const rawLabels = plainObject(raw.labels) ? raw.labels : {}
    return {
      id, name, enabled: raw.enabled === true, accountId: account.id, workspaceGid: raw.workspaceGid,
      projectGid: workspaceWide ? null : raw.projectGid, assigneeGids, statusMode, sectionGids,
      atelierProjectId: raw.atelierProjectId, workflowIds, writeback: raw.writeback === true,
      ...(raw.mentions === true ? { mentions: true } : {}), limit,
      labels: {
        project: label(rawLabels.project), atelierProject: label(rawLabels.atelierProject),
        assignees: labels(rawLabels.assignees, assigneeGids), sections: labels(rawLabels.sections, sectionGids),
        workflows: labels(rawLabels.workflows, workflowIds)
      }
    }
  })
}

/**
 * The part of a rule match every account reads alike: the task is open, in the
 * rule's workspace and assigned to a chosen person. Project memberships, and
 * so statuses, depend on which projects the reading account can see.
 */
export function mayMatchRule(task, rule) {
  return Boolean(gid(task?.gid)) && task.completed === false && task.workspace?.gid === rule.workspaceGid &&
    rule.assigneeGids.includes(task.assignee?.gid)
}

/** Rule match on Asana's own fields: any selected assignee AND any selected status. */
export function matchesRule(task, rule) {
  if (!mayMatchRule(task, rule)) return false
  if (rule.projectGid == null) return true
  const memberships = Array.isArray(task.memberships) ? task.memberships.filter(row => row?.project?.gid === rule.projectGid) : []
  if (!memberships.length) return false
  return rule.statusMode === 'all' || memberships.some(row => rule.sectionGids.includes(row.section?.gid))
}

/**
 * Picks the rule that owns a task: the first enabled rule, in the user's
 * order, that matches the task as that rule's own account read it, since
 * accounts see different project memberships. `copyOf(rule, task)` returns
 * that copy, undefined when the account cannot see the task, or null when the
 * rule's read failed this round. An unread higher rule the task could match
 * defers it instead of letting a lower rule take it: `task` (read by
 * `readerAccountId`) settles that fully for a rule on the same account, and
 * for another account only the fields every account reads alike can rule it out.
 */
export function ownerOf(task, rules, copyOf, readerAccountId) {
  for (const rule of rules) {
    if (!rule.enabled) continue
    const copy = copyOf(rule, task)
    if (copy === null) {
      const couldMatch = rule.accountId === readerAccountId ? matchesRule(task, rule) : mayMatchRule(task, rule)
      if (couldMatch) return { deferred: true, rule }
    } else if (copy && matchesRule(copy, rule)) return { rule }
  }
  return null
}
