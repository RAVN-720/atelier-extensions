import { createHash } from 'node:crypto'
import { gid, matchesRule } from './rules.mjs'
import { SOURCE, RuleStopped, eligibleWorkflows, linkMatches, routeOwned, scopeFields, shorten, taskUrl, unavailable } from './import.mjs'

const day = 86_400_000
/** The first round after the switch goes on also picks up what is still waiting from the last days. */
const firstLookback = 3 * day
/** Asana's search index lags; every round reads this much again and skips what it already handled. */
const overlap = 30 * 60_000
const maxPages = 20
const searchFields = `${scopeFields},parent.gid,created_by.gid,created_by.name,html_notes,modified_at`
const storyFields = 'gid,type,created_at,created_by.gid,created_by.name,html_text'

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const attribute = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]

/** Asana marks a real mention with the person's gid on the link; typed text cannot carry it. */
export const mentions = (html, userGid) => typeof html === 'string'
  && [...html.matchAll(/<a\b[^>]*>/g)].some(([tag]) => attribute(tag, 'data-asana-gid') === userGid)

/** A comment as plain text: names for people, a name with its address for other links. */
export function plainText(html) {
  return String(html ?? '')
    .replace(/(<a\b[^>]*>)([\s\S]*?)<\/a>/g, (_, tag, inner) => {
      const href = attribute(tag, 'href')
      return !href || attribute(tag, 'data-asana-type') === 'user' || inner === href ? inner : `${inner} (${href})`
    })
    .replace(/<li\b[^>]*>/g, '\n- ').replace(/<(?:br|hr)\b[^>]*>|<\/(?:p|h\d|ul|ol|pre|blockquote|tr)>/g, '\n').replace(/<[^>]*>/g, '')
    .replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (whole, decimal, hex, name) => {
      const code = decimal ? Number(decimal) : hex ? parseInt(hex, 16) : null
      if (code !== null) return code <= 0x10ffff ? String.fromCodePoint(code) : ''
      return entities[name.toLowerCase()] ?? whole
    })
    .replace(/\n{3,}/g, '\n\n').trim()
}

/** Tasks the account's user follows that changed since `after`; being tagged makes a person a follower. */
async function changedTasks(asana, workspaceGid, userGid, after) {
  const tasks = new Map()
  let before
  for (let page = 0; page < maxPages; page++) {
    const rows = await asana.get(`/workspaces/${workspaceGid}/tasks/search`, { 'followers.any': userGid, 'modified_at.after': new Date(after).toISOString(),
      'modified_at.before': before, sort_by: 'modified_at', limit: 100, opt_fields: searchFields })
    if (!Array.isArray(rows)) throw new Error('Invalid Asana search result')
    const size = tasks.size
    for (const task of rows) if (gid(task?.gid)) tasks.set(task.gid, task)
    if (rows.length < 100) return [...tasks.values()]
    if (tasks.size === size) break
    before = rows.at(-1).modified_at
  }
  throw new Error('Too many changed Asana tasks')
}

/** What other people wrote to the user on one task and the user has not answered there, oldest first. */
async function waitingMentions(asana, task, userGid, after) {
  const comments = (await asana.list(`/tasks/${task.gid}/stories`, { opt_fields: storyFields })).filter(story => story?.type === 'comment')
  const own = Math.max(0, ...comments.filter(row => row.created_by?.gid === userGid).map(row => Date.parse(row.created_at)))
  const described = { gid: `description-${task.gid}`, created_at: task.created_at, created_by: task.created_by, html_text: task.html_notes }
  return [described, ...comments].map(row => ({ id: row.gid, at: Date.parse(row.created_at), author: row.created_by, html: row.html_text }))
    .filter(row => row.at >= after && row.at > own && row.author?.gid !== userGid && mentions(row.html, userGid))
    .map(row => ({ id: row.id, at: row.at, author: row.author?.name || 'Asana 成員', authorId: row.author?.gid, text: plainText(row.html) }))
    .sort((a, b) => a.at - b.at)
}

function describe(task, waiting, account) {
  const name = (typeof task.name === 'string' && task.name.trim()) || `Asana ${task.gid}`
  const time = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Taipei' }).format
  const who = account.name || '你'
  const comments = waiting.map(row => `${row.author} · ${time(row.at)}（台北時間）\n${row.text}`)
  return {
    name,
    title: shorten(`Asana 留言：${name}`, 500),
    notes: shorten([
      `${[...new Set(waiting.map(row => row.author))].join('、')} 在 Asana 任務「${name}」tag 了 ${who}。`,
      '要處理的是下面的留言，例如 review、確認或回答問題，不是整張 Asana 任務。先看同專案有沒有已在處理同一件事的任務，有的話沿用它的結論。',
      `Asana 任務負責人：${task.assignee?.name || '沒有指派'}。原任務的完成狀態和負責人維持不變。`,
      ...comments, `Asana 任務：${taskUrl(task)}`
    ].join('\n\n'), 11_000)
  }
}

/**
 * Turns comments that tag a connected person into work: one on a task Atelier
 * already handles joins that task (or its open Asana parent's), one on finished
 * work opens a linked follow-up, and any other opens a new task. The first
 * enabled rule with the switch on that covers the Asana task takes it. A round
 * that could not settle a comment reads it again next time.
 */
export async function importMentions({ skips, rules, accounts, clientFor, call, intake, store, now, countsFor }) {
  const scopes = new Map()
  for (const rule of rules.filter(row => row.enabled && row.mentions)) {
    const key = `${rule.accountId}:${rule.workspaceGid}`
    scopes.set(key, [...(scopes.get(key) ?? []), rule])
  }
  for (const [key, scoped] of scopes) {
    const stop = error => {
      const refused = [402, 403].includes(error?.status)
      for (const rule of scoped) Object.assign(countsFor(rule), { mentionFailure: refused ? 'mentions' : error?.account ? 'account' : 'asana',
        ...(Number.isInteger(error?.status) ? { mentionStatus: error.status } : {}) })
    }
    const account = accounts.find(row => row.id === scoped[0].accountId), asana = clientFor(scoped[0].accountId)
    if (!asana || !gid(account?.userGid)) { stop({ account: true }); continue }
    const startedAt = now(), saved = (await store.read()).mentions?.[key]
    const since = saved?.since ?? startedAt - firstLookback, after = saved ? since - overlap : since
    // Finished tasks count only for comments written after the switch went on.
    const from = saved?.from ?? startedAt, done = { ...saved?.done }
    const receipts = []
    let waitingSince = startedAt
    const hold = waiting => { waitingSince = Math.min(waitingSince, waiting[0].at) }
    try {
      const found = []
      let read = 0, refusal
      for (const task of await changedTasks(asana, scoped[0].workspaceGid, account.userGid, after)) {
        try {
          const waiting = (await waitingMentions(asana, task, account.userGid, task.completed ? Math.max(after, from) : after)).filter(row => !done[row.id])
          read++
          if (waiting.length) found.push({ task, waiting })
        } catch (error) {
          if (!unavailable(error)) throw error
          refusal = error
        }
      }
      // One task taken out of sight is skipped; comments refused everywhere is a missing permission.
      if (refusal && !read) throw refusal
      const gids = [...new Set(found.flatMap(({ task }) => [task.gid, task.parent?.gid]).filter(gid))]
      const links = new Map(gids.length ? (await call('external.links', { source: SOURCE, externalIds: gids })).map(link => [link.externalId, link]) : [])
      const workflows = new Map(), stopped = new Set()
      for (const { task, waiting: batch } of found) {
        const rule = scoped.find(row => row.projectGid == null || task.memberships?.some(entry => entry?.project?.gid === row.projectGid))
        // Settle ignored comments individually, even when other comments in this batch must retry.
        const skipped = rule && await skips?.filter(rule.atelierProjectId)
        const waiting = batch.filter(row => {
          if (rule && !skipped?.(choices(rule.workspaceGid, task.gid, row.authorId)) && !intake.ignored?.({ projectId: rule.atelierProjectId, url: taskUrl(task), text: row.text })) return true
          done[row.id] = row.at
          return false
        })
        if (!waiting.length) continue
        const settle = () => { for (const row of waiting) done[row.id] = row.at }
        const counts = countsFor(rule), link = links.get(task.gid)
        // The import reads the live Asana task, so it has seen anything written before it.
        if (linkMatches(link, rule.atelierProjectId) && link.createdAt >= waiting.at(-1).at) { settle(); continue }
        // An assigned task is the import's; its comment settles once the task is in Atelier.
        if (!link && rules.some(row => row.enabled && matchesRule(task, row))) { hold(waiting); continue }
        if (stopped.has(rule.id) || (counts.mentioned ?? 0) + (counts.mentionsMerged ?? 0) >= rule.limit) { hold(waiting); continue }
        try {
          if (!workflows.has(rule.id)) workflows.set(rule.id, await eligibleWorkflows(call, rule))
          const receivedAt = now()
          const { merged, taskId } = await deliver({ task, waiting, rule, account, allowed: workflows.get(rule.id), links, call, intake, store })
          const last = waiting.at(-1)
          if (taskId) {
            const sender = gid(last.authorId) && waiting.every(row => row.authorId === last.authorId)
            receipts.push({ projectId: rule.atelierProjectId, workspace: rule.workspaceGid, taskId, gid: task.gid,
              at: receivedAt, ...(sender && { authorId: last.authorId, author: String(last.author).replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 80) }) })
          }
          counts[merged ? 'mentionsMerged' : 'mentioned'] = (counts[merged ? 'mentionsMerged' : 'mentioned'] ?? 0) + 1
          settle()
        } catch (error) {
          hold(waiting)
          if (error instanceof RuleStopped) { stopped.add(rule.id); Object.assign(counts, { mentionFailure: error.failure }) }
          else Object.assign(counts, { mentionFailure: 'atelier' })
        }
      }
    } catch (error) {
      // Nothing past the last settled comment is known, so the next round starts from the same point.
      stop(error)
      waitingSince = since
    }
    await store.update(state => {
      if (receipts.length) state.mentionSources = [...(state.mentionSources ?? []), ...receipts].slice(-500)
      state.mentions = { ...state.mentions, [key]: { from, since: waitingSince,
        done: Object.fromEntries(Object.entries(done).filter(([, at]) => at >= waitingSince - overlap - day)) } }
    })
  }
}

/** Keep the exact destination even when the mention joins a parent or a follow-up. */
async function deliver({ task, waiting, rule, account, allowed, links, call, intake, store }) {
  const { name, title, notes } = describe(task, waiting, account)
  const url = taskUrl(task), projectId = rule.atelierProjectId, link = links.get(task.gid)
  const statusOf = async row => linkMatches(row, projectId) ? await call('task.get', { id: row.taskId }) : null
  const digest = createHash('sha256').update(notes).digest('hex').slice(0, 16)
  const submit = async extra => {
    const result = await intake.submit({ projectId, key: `mention:${waiting.at(-1).id}:${digest}`, title, notes, workflowId: [...allowed][0], ...extra })
    return { merged: result.action === 'followup', taskId: result.taskId }
  }
  const current = await statusOf(link)
  if (current && current.status !== 'canceled') {
    return submit({ workflowId: allowed.has(current.workflowId) ? current.workflowId : [...allowed][0],
      external: { source: SOURCE, externalId: task.gid, key: task.gid, url } })
  }
  const parent = await statusOf(links.get(task.parent?.gid))
  // The task it is a part of is already being worked on.
  if (parent?.status === 'in_progress') return submit({ taskId: parent.id })
  // An open task that wrote on this Asana task (an approved message) is working on it, imported or not.
  const working = link ? null : intake.lookup?.({ projectId, source: SOURCE, externalId: task.gid })
  if (working?.status === 'in_progress') return submit({ taskId: working.taskId })
  if (link) {
    // Canceled, or handled in another project: that link stays, and its comments share a task of their own.
    const taskId = (await store.read()).mentionTasks?.[task.gid]
    const open = taskId && ['backlog', 'in_progress'].includes((await call('task.get', { id: taskId }))?.status)
    const result = await submit(open ? { taskId } : {})
    await store.update(state => { state.mentionTasks = { ...state.mentionTasks, [task.gid]: result.taskId } })
    return result
  }
  const input = { content: shorten(`${title}\n\n${notes}`, 8000), title, notes, allowedProjectIds: [projectId], allowedWorkflowIds: [...rule.workflowIds],
    workflowOnly: true, externalSource: { source: SOURCE, externalId: task.gid, externalKey: task.gid, title: shorten(name, 500), url } }
  await store.update(state => {
    state.ownership[task.gid] = { accountId: rule.accountId, ruleId: rule.id, workspaceGid: rule.workspaceGid, atelierProjectId: projectId,
      mention: true, pending: true, startedAt: Date.now() }
  })
  await routeOwned({ task, rule, input, allowed, call, store })
  return { merged: false, taskId: (await store.read()).ownership[task.gid]?.taskId }
}

function choices(workspace, task, user, name) {
  if (!gid(workspace) || !gid(task)) return []
  const taskOption = { kind: 'task', subject: workspace + ':' + task, label: '任務 ' + task, labelEn: 'Task ' + task }
  if (!gid(user)) return [taskOption]
  const who = name ? name + ' (' + user + ')' : user
  return [
    { kind: 'sender', subject: workspace + ':' + user, label: '使用者 ' + who, labelEn: 'User ' + who },
    taskOption,
    { kind: 'taskSender', subject: workspace + ':' + task + ':' + user,
      label: '任務 ' + task + ' 中的 ' + who, labelEn: who + ' on task ' + task }
  ]
}

// A task link has no per-comment identity. Do not infer a sender from draft text,
// the assignee, a mixed-author batch, or mentions delivered after this draft.
export function skipOptions(state, source) {
  if (!state || !source?.projectId || !source.taskId || typeof source.target !== 'string') return []
  const matched = /^https:\/\/app\.asana\.com\/(?:0\/\d+\/(\d+)|1\/(\d+)\/(?:project\/\d+\/)?task\/(\d+))(?:\/f)?\/?(?:\?[^#\s]*)?$/.exec(source.target)
  if (!matched) return []
  const task = matched[1] || matched[3]
  const { projectId, taskId, createdAt } = source
  const row = state.mentionSources?.findLast(r => r.projectId === projectId && r.taskId === taskId && r.gid === task && r.at <= createdAt)
  const owner = state.ownership[task]
  const owned = !owner?.pending && owner?.atelierProjectId === projectId && owner.taskId === taskId
  const workspace = row?.workspace || (owned && owner.workspaceGid)
  if (!workspace || (matched[2] && matched[2] !== workspace)) return []
  return choices(workspace, task, row?.authorId, row?.author)
}
