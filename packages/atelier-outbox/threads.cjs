'use strict'
// 訊息匣: one list of conversation threads over both queues, this package's proposals and core task-outbox drafts.
// Pure data shaping for the view; no procedure calls.

const sources = ['slack', 'github', 'asana', 'slides', 'notion', 'discord']
const names = { discord: 'Discord', slack: 'Slack', github: 'GitHub', asana: 'Asana', slides: 'Google 簡報', notion: 'Notion' }

function sourceOf(service = '') {
  const value = String(service).toLowerCase()
  if (value === 'discord') return 'discord'
  if (value.startsWith('slack')) return 'slack'
  if (value.startsWith('github')) return 'github'
  if (value.startsWith('asana')) return 'asana'
  if (value.includes('slides') || value.includes('簡報')) return 'slides'
  if (value.startsWith('notion')) return 'notion'
  return 'other'
}

const slackLink = /^https:\/\/([a-z0-9-]+)\.slack\.com\/archives\/([A-Z0-9]+)(?:\/p(\d{10})(\d{6}))?(?:\?(?:.*&)?thread_ts=(\d{10}\.\d{6}))?/
const githubLink = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:pull|issues)\/(\d+)(?:#discussion_r(\d+))?/
const asanaLink = /^https:\/\/app\.asana\.com\/(?:0\/\d+\/(\d+)|1\/\d+\/(?:project\/\d+\/)?task\/(\d+))/
const slidesLink = /^https:\/\/docs\.google\.com\/presentation\/d\/([^/?#]+)[^?#]*(?:\?(?:[^#]*&)?disco=([^&#]+))?(?:[^#]*#slide=([^&]+))?/
const notionLink = /^https:\/\/(?:app\.notion\.com|(?:www\.)?notion\.so)\/(?:[^?#]*[-/])?([0-9a-f]{32})(?:\?(?:[^#]*&)?d=([0-9a-f]{32}))?/

/** Where a reply lands, as one key per conversation: a Slack thread, a PR or its review thread, an Asana task, a Slides or Notion comment. */
function locate(source, target = '') {
  let m
  if (source === 'discord' && (m = /^https:\/\/discord\.com\/channels\/(\d+)\/(\d+)(?:\/(\d+))?$/.exec(target))) {
    return { key: 'discord:' + m.slice(1).join(':'), place: 'Discord · ' + m[2], thread: !!m[3] }
  }
  if (source === 'slack' && (m = slackLink.exec(target))) {
    const thread = m[5] || (m[3] ? m[3] + '.' + m[4] : '')
    return { key: 'slack:' + m[1] + ':' + m[2] + ':' + thread, place: m[1] + '.slack.com · ' + m[2], thread: !!thread }
  }
  if (source === 'github' && (m = githubLink.exec(target))) {
    return { key: 'github:' + m[1].toLowerCase() + '#' + m[2] + (m[3] ? ':r' + m[3] : ''), place: m[1] + ' #' + m[2], thread: !!m[3] }
  }
  if (source === 'asana' && (m = asanaLink.exec(target))) {
    return { key: 'asana:' + (m[1] || m[2]), place: 'Asana 任務 ' + (m[1] || m[2]), thread: true }
  }
  if (source === 'slides' && (m = slidesLink.exec(target))) {
    return { key: 'slides:' + m[1] + ':' + (m[2] || m[3] || ''), place: m[3] ? '第 ' + m[3] + ' 頁' : 'Google 簡報', thread: !!m[2] }
  }
  if (source === 'notion' && (m = notionLink.exec(target))) {
    return { key: 'notion:' + m[1] + ':' + (m[2] || ''), place: 'Notion 頁面', thread: !!m[2] }
  }
  return { key: 'other:' + target, place: '', thread: false }
}

// API 1.27 returned Slack messages without a service label.
const messageSource = m => sourceOf(m.service ?? 'Slack')
const slackHost = /^https:\/\/([a-z0-9-]+\.slack\.com)\//
const slackId = /<([@#])([A-Z][A-Z0-9]+)>/g
/** The Slack ids a message or a draft shows, for one name lookup: people and channels in its text, and where it is. */
function messageRef(m) {
  if (messageSource(m) !== 'slack') return null
  const place = slackLink.exec(m.url)?.[2]
  return { projectId: m.projectId, workspace: m.workspace, ids: [...new Set([m.author, ...(place ? [place] : []), ...[...m.text.matchAll(slackId)].map(x => x[2])])] }
}
function slackRef(d) {
  const workspace = d.source === 'slack' && slackHost.exec(d.target)?.[1]
  if (!workspace) return null
  const ids = [d.body, d.context].flatMap(text => [...String(text ?? '').matchAll(slackId)].map(m => m[2]))
  for (const option of d.item?.skipOptions ?? []) ids.push(...option.label.match(/\b[UW][A-Z0-9]+\b/g) ?? [])
  const place = slackLink.exec(d.target)?.[2]
  return { projectId: d.projectId, workspace, ids: [...new Set(place ? [place, ...ids] : ids)] }
}

const ascii = /[A-Za-z0-9_]/
/**
 * Slack text for people: `<@U1>` reads "@miya" and `<#C1>` "#team", and an edit turns back into ids, so a typed
 * "@miya" is a real mention too.
 */
function slackText(names, workspace) {
  const tokens = new Map(), labels = new Map()
  for (const [key, name] of Object.entries(names || {})) {
    const [host, id] = key.split('/')
    if (host !== workspace || !name) continue
    const channel = /^[CG]/.test(id), label = (channel ? '#' : '@') + name
    // Two accounts with one name: only the first may carry it.
    if (tokens.has(label)) continue
    tokens.set(label, (channel ? '<#' : '<@') + id + '>'); labels.set(tokens.get(label), label)
  }
  const ordered = [...tokens.keys()].sort((a, b) => b.length - a.length)
  /** Text pieces, with `mention` on each name. A name ends where a longer latin word does not continue it. */
  function split(text) {
    const parts = []
    let plain = ''
    for (let i = 0; i < text.length;) {
      const before = text[i - 1], sign = text[i] === '@' || text[i] === '#'
      const label = sign && !(before && ascii.test(before)) && ordered.find(l => text.startsWith(l, i) &&
        !(ascii.test(l.at(-1)) && ascii.test(text[i + l.length] || '')))
      if (!label) { plain += text[i++]; continue }
      if (plain) parts.push({ text: plain })
      parts.push({ text: label, mention: true }); plain = ''; i += label.length
    }
    if (plain) parts.push({ text: plain })
    return parts
  }
  const raw = text => split(String(text ?? '')).map(p => p.mention ? tokens.get(p.text) : p.text).join('')
  const read = text => String(text ?? '').replace(slackId, token => labels.get(token) || token)
  /** The editable form of a message: its text, that text in pieces, and how an edit becomes a message again. */
  function edit(message) {
    const text = read(message)
    if (raw(text) === message) return { text, parts: split(text), save: raw }
    // Such as a plain "@miya" that mentions nobody: show and edit exactly what is sent.
    return { text: message, parts: [{ text: message }], save: value => value }
  }
  return { read, edit, channel: id => labels.get('<#' + id + '>') }
}

const entities = text => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
// No lookbehind: older WebKit cannot parse it. A marker right after a letter is checked in the loop instead.
const inline = /<([^<>\s][^<>]*)>|`([^`\n]+)`|\*(?!\s)([^*\n]+?)\*(?![\w*])|_(?!\s)([^_\n]+?)_(?![\w_])|~(?!\s)([^~\n]+?)~(?![\w~])/g
/**
 * Slack mrkdwn as pieces for people to read: `<@U1>` and `<#C1|team>` become names, links keep their label and
 * address, *bold*, _italic_, ~strike~, `code` and ```blocks``` keep their look. Emoji codes stay as written.
 */
function slackMarkup(text, people = {}) {
  const parts = []
  const push = part => { if (part.text) parts.push(part) }
  const segments = String(text ?? '').split(/```/)
  segments.forEach((segment, index) => {
    // An odd segment sits between fences; an unclosed fence stays text.
    if (index % 2 === 1 && index < segments.length - 1) return push({ text: entities(segment.replace(/^\n|\n$/g, '')), pre: true })
    const source = index % 2 === 1 ? '```' + segment : segment
    let at = 0
    for (const m of source.matchAll(inline)) {
      push({ text: entities(source.slice(at, m.index)) })
      at = m.index + m[0].length
      if (m[1] === undefined && m[2] === undefined && /[\w*_~]/.test(source[m.index - 1] || '')) push({ text: entities(m[0]) })
      else if (m[1] !== undefined) {
        const [target, label] = [m[1].split('|')[0], m[1].split('|').slice(1).join('|')]
        if (/^@[UW][A-Z0-9]+$/.test(target)) push({ text: '@' + (people[target.slice(1)] || label || target.slice(1)), mention: true })
        else if (/^#[CG][A-Z0-9]+$/.test(target)) push({ text: '#' + (label || target.slice(1)), mention: true })
        else if (/^!(?:here|channel|everyone)$/.test(target)) push({ text: '@' + target.slice(1), mention: true })
        else if (/^!subteam\^/.test(target)) push({ text: label || '@群組', mention: true })
        else if (/^(?:https?:\/\/|mailto:)/.test(target)) push({ text: entities(label || target.replace(/^mailto:/, '')), href: entities(target) })
        else push({ text: entities(m[0]) })
      } else if (m[2] !== undefined) push({ text: entities(m[2]), code: true })
      else if (m[3] !== undefined) push({ text: entities(m[3]), bold: true })
      else if (m[4] !== undefined) push({ text: entities(m[4]), italic: true })
      else push({ text: entities(m[5]), strike: true })
    }
    push({ text: entities(source.slice(at)) })
  })
  return parts
}

/** A conversation's other people by name: one person, or a few and how many more. */
function peopleTitle(names, shown = 3) {
  const list = names.filter(Boolean)
  if (!list.length) return ''
  return list.length <= shown ? list.join('、') : list.slice(0, shown).join('、') + ' 等 ' + list.length + ' 人'
}

const coreTitles = {
  'slack.post': '回覆 Slack 討論串', 'github.comment': 'PR 留言', 'github.reply': 'PR 審查留言', 'github.description': 'PR 說明',
  'asana.comment': 'Asana 任務留言', 'asana.description': 'Asana 任務說明', 'asana.complete': 'Asana 任務狀態', 'asana.assign': 'Asana 任務改派'
}
// Core send states fold into this package's tabs.
// Working means the newest question has no draft to decide yet.
const states = ['pending', 'attention', 'scheduled', 'sending', 'working', 'sent', 'superseded', 'dismissed']

/** One draft as the view shows it; `ref` is what its queue needs to decide it. */
function fromOutbox(item) {
  const source = sourceOf(item.service)
  const where = locate(source, item.target)
  return {
    key: 'x:' + item.id, origin: 'outbox', id: item.id, ref: { id: item.id, revision: item.revision }, item,
    source, service: item.service, project: item.project, projectId: item.projectId, task: item.task, taskId: item.taskId,
    title: item.title, place: item.recipient || where.place, recipient: item.recipient, context: item.context || '',
    target: item.target, thread: where.key, body: item.body ?? '', editable: item.state === 'pending',
    ...(item.mode === 'direct' && ['GitHub','Asana'].includes(item.service) ? { mentionPlatform: source, mentions: item.mentions || [] } : {}),
    state: states.includes(item.state) ? item.state : 'pending', proposedAt: null,
    sendAt: item.state === 'scheduled' ? item.sendAt ?? null : null, createdAt: item.createdAt ?? 0,
    sentAt: item.state === 'sent' ? item.sentAt ?? item.sendAt ?? item.createdAt ?? 0 : null,
    request:item.request || '', requestState:item.requestState || '', requestReason:item.requestReason || '',
    receipt: item.receipt || '', reason: item.reason || '', actions: item.actions, attachments: item.attachments || [],
    reschedulable: item.state === 'scheduled'
  }
}

// Only Asana uses HTML. A GitHub or Slack post may contain literal HTML examples.
const { validateMentions, slackDisplay, slackBody, githubBoundary } = require('./serialize.cjs')
const { textOf, withText, mentionsOf } = require('./rich-text.cjs')
const rich = item => (item.action === 'asana.comment' || item.action === 'asana.description') && typeof item.body === 'string'

/** Rebuild the wire body only at approval, from the original revision and the reviewed text. */
function coreEdit(d) {
  if (!d.editable) return {}
  const chips = d.mentionPlatform ? validateMentions(d.mentionPlatform, d.body, d.mentions) : undefined
  const scopes = new Set(chips?.map(m => m.scope).filter(Boolean))
  if (scopes.size > 1) throw new Error('發送帳號已變更，請重新選擇標註的成員。')
  const body = rich(d.item) ? withText(d.item.body, d.body, chips)
    : d.mentionPlatform === 'slack' ? slackBody(d.body, chips) : d.body
  return { ...(body === d.item.body ? {} : { body }), ...(scopes.size ? { mentionScope: [...scopes][0] } : {}) }
}

/** The conversation a link opens: the first source whose links it matches. */
function locateLink(url = '') {
  for (const source of sources) {
    const where = locate(source, url)
    if (!where.key.startsWith('other:')) return { source, ...where }
  }
  return { source: 'other', ...locate('other', url) }
}

/** A calendar invite reads as its event; it joins the thread of the message it answers. */
function inviteText(invite) {
  return [invite.title, invite.when + ' ' + invite.timeZone, ...invite.repeat, '邀請 ' + invite.attendees.join('、'),
    ...(invite.location ? ['地點 ' + invite.location] : []), ...(invite.meet ? ['Google Meet'] : [])].join('\n')
}
function fromInvite(item) {
  const where = locateLink(item.conversation || '')
  return {
    key: 'c:' + item.id, origin: 'core', id: item.id, ref: { id: item.id, revision: item.revision }, item, invite: item.invite,
    source: where.source, service: names[where.source] || 'Google 日曆', project: item.project, projectId: item.projectId, task: item.task, taskId: item.taskId,
    title: '日曆邀請', place: where.place, recipient: '', context: item.invite.note || '', target: item.conversation || item.target,
    thread: item.conversation ? where.key : 'calendar:' + item.id, body: inviteText(item.invite), editable: false,
    state: item.state, proposedAt: null, sendAt: item.sendAt ?? null, createdAt: item.createdAt,
    sentAt: item.state === 'sent' ? item.sentAt ?? item.createdAt : null, receipt: item.url || '', reason: item.reason || '',
    actions: undefined, attachments: [], reschedulable: false
  }
}

function coreSentAt(item) {
  if (item.state !== 'sent') return null
  if (item.action === 'slack.post') {
    // For scheduled posts the attempt can predate delivery. Use the verified
    // post permalink, never the incoming message or the parent thread timestamp.
    const receipt = slackLink.exec(item.url || '')
    if (receipt?.[3]) return Number(receipt[3] + receipt[4].slice(0, 3))
    if (item.proposedAt) return Math.max(item.proposedAt, item.sentAt || 0)
  }
  return item.sentAt ?? item.createdAt
}

function githubChips(body) {
  const chips = []
  for (const { 0: label, 1: id, index: start } of body.matchAll(/@([a-z0-9][a-z0-9_-]{0,38})/gi)) {
    const end = start + label.length
    if (githubBoundary(body, start, end)) chips.push({ start, end, label, id })
    if (chips.length === 100) break
  }
  return chips
}

function fromCore(item, directory) {
  if (item.action === 'calendar.invite' && item.invite) return fromInvite(item)
  const source = sourceOf(item.action)
  const where = locate(source, item.target)
  const title = coreTitles[item.action] || item.action
  const platform = item.mentionPlatform === source && typeof item.body === 'string' ? source : null
  const slack = platform === 'slack' && slackDisplay(item.body, directory, slackHost.exec(item.target)?.[1])
  return {
    key: 'c:' + item.id, origin: 'core', id: item.id, ref: { id: item.id, revision: item.revision }, item,
    source, service: names[source], project: item.project, projectId: item.projectId, task: item.task, taskId: item.taskId,
    title: source === 'slack' && !where.thread ? 'Slack 頻道訊息' : title, place: where.place, recipient: '', context: '',
    target: item.target, thread: where.key, body: rich(item) ? textOf(item.body) : slack ? slack.text : item.body ?? '',
    ...(platform ? { mentionPlatform: platform, mentions: slack ? slack.mentions : rich(item) ? mentionsOf(item.body)
      : source === 'github' && item.state !== 'pending' ? githubChips(item.body) : [] } : {}),
    editable: item.state === 'pending' && typeof item.body === 'string',
    state: item.state, proposedAt: item.proposedAt ?? null, sendAt: item.sendAt ?? null, createdAt: item.createdAt,
    sentAt: coreSentAt(item), receipt: item.url || '', reason: item.reason || '',
    actions: undefined, attachments: [], reschedulable: !!item.reschedulable
  }
}

const rank = state => states.indexOf(state)
// An open task may span several discussions. Only a delivered reply in this
// conversation answers its messages. Edits, invitations and action-only runs do not.
const replyActions = new Set(['slack.post', 'github.comment', 'github.reply', 'asana.comment'])
function replyTime(d) {
  if (d.state !== 'sent' || !Number.isFinite(d.sentAt) || (d.request && !d.body.trim())) return 0
  const reply = d.origin === 'core' ? replyActions.has(d.item?.action) : d.body?.trim() || d.attachments?.length
  return reply ? d.sentAt : 0
}
// Slack permalinks carry the source timestamp to the microsecond. A draft
// may have been written after the follow-up it does not address.
function channelStamp(url) {
  const m = slackLink.exec(url)
  return m?.[3] && /^[CG]/.test(m[2]) ? m[3] + m[4] : ''
}
const pendingStamp = d => d.state === 'pending' && d.source === 'slack' && !d.invite ? channelStamp(d.target) : ''
function latestStamp(thread) {
  let stamp = ''
  for (const m of thread.messages) {
    const next = channelStamp(m.url)
    if (next > stamp) stamp = next
  }
  for (const d of thread.drafts) {
    const next = d.source === 'slack' && replyTime(d) ? channelStamp(d.target) : pendingStamp(d)
    if (next > stamp) stamp = next
  }
  return stamp
}
function isEarlierReply(thread, d) {
  const stamp = pendingStamp(d)
  return !!stamp && stamp < (thread.latestSlackStamp ?? latestStamp(thread))
}
function threadFocus(thread) {
  const answered = thread.drafts.reduce((at, d) => Math.max(at, replyTime(d)), 0)
  const open = thread.messages.filter(m => !m.completed && !(answered && m.postedAt > 0 && m.postedAt <= answered))
  // Retain earlier drafts in history but exclude them from review and
  // scheduling counts. A completed follow-up belongs in the completed tab.
  const visible = thread.drafts.filter(d => !isEarlierReply(thread, d))
  const finished = !visible.length || visible.length < thread.drafts.length
  const state = open.some(m => m.attention) ? 'attention' : open.length ? 'working' : finished ? 'sent' : 'dismissed'
  return { incoming: open.at(-1), visible, state: visible.reduce((best, d) => rank(d.state) < rank(best) ? d.state : best, state) }
}
function threadState(thread) {
  return threadFocus(thread).state
}
const latest = thread => Math.max(0, ...(thread.messages || []).map(m => m.postedAt), ...thread.drafts.map(d => Math.max(d.createdAt || 0, d.sentAt || 0)))
const nextSend = thread => Math.min(Infinity, ...thread.drafts.filter(d => d.sendAt && ['scheduled', 'pending'].includes(d.state)).map(d => d.sendAt),
  ...thread.drafts.filter(d => d.state === 'pending' && d.proposedAt).map(d => d.proposedAt))

const taskOrder = ['replying', 'person', 'working', 'queued', 'paused', 'idle', 'completed']
/** The tasks handling a thread's messages, once each and the most active first. */
function threadTasks(messages) {
  const tasks = new Map()
  for (const m of messages) for (const task of m.tasks) {
    if (!m.completed) tasks.set(task.id, task)
    else if (!tasks.has(task.id)) tasks.set(task.id, { ...task, state: 'completed' })
  }
  return [...tasks.values()].sort((a, b) => taskOrder.indexOf(a.state) - taskOrder.indexOf(b.state))
}
// A DM permalink identifies one incoming message, not a new conversation.
// Keep the owning task boundary and explicit Slack reply threads separate.
function conversationKey(project, key, url, task) {
  const match = slackLink.exec(url || '')
  if (task && match?.[2].startsWith('D') && match[3] && (!match[5] || match[5] === match[3] + '.' + match[4])) {
    key = 'dm:' + match[1] + ':' + match[2] + ':' + task
  }
  return project + '\u0000' + key
}
/** One thread per conversation: its drafts, and the messages in it that tasks in progress are handling. */
function groupThreads(drafts, messages = []) {
  const map = new Map()
  for (const d of drafts) {
    const key = conversationKey(d.projectId, d.thread, d.target, d.taskId)
    if (!map.has(key)) map.set(key, { id: key, drafts: [] })
    map.get(key).drafts.push(d)
  }
  for (const m of messages) {
    const key = conversationKey(m.projectId, locate(messageSource(m), m.url).key, m.url, m.tasks.length === 1 && m.tasks[0].id)
    if (!map.has(key)) map.set(key, { id: key, drafts: [] })
    const t = map.get(key)
    t.messages = [...t.messages || [], m]
  }
  return [...map.values()].map(t => {
    t.messages = (t.messages || []).sort((a, b) => a.postedAt - b.postedAt || channelStamp(a.url).localeCompare(channelStamp(b.url)))
    t.drafts.sort((a, b) => a.createdAt - b.createdAt)
    t.latestSlackStamp = latestStamp(t)
    const { state, incoming, visible } = threadFocus(t)
    const handling = incoming && (state === 'working' || (state === 'attention' && incoming.attention))
    const message = handling ? incoming : t.messages.at(-1)
    const newest = [...visible].reverse()
    const pending = newest.filter(d => d.state === 'pending')
    // Prefer a written title to a generic action label for the same question.
    const draft = pending.find(d => d.origin === 'outbox') || pending.find(d => !d.invite) || pending[0]
    const lead = draft || newest.find(d => d.origin === 'outbox') || newest[0]
    t.tasks = threadTasks(t.messages)
    t.currentMessageId = channelStamp(message?.url) < t.latestSlackStamp ? null : message?.id ?? null
    t.currentDraftKey = draft?.key ?? null
    const activity = { state, latest: latest(t), nextSend: nextSend({ drafts: visible }), pending: pending.length }
    if (handling || !lead || (message && t.currentMessageId && state === 'sent' && visible.length < t.drafts.length)) {
      const source = messageSource(message)
      const task = threadTasks([message])[0]
      if (handling) t.tasks = [task, ...t.tasks.filter(other => other.id !== task.id)]
      return { ...t, ...activity, source, service: names[source], project: message.project, projectId: message.projectId,
        task: task.title, taskId: task.id, title: message.author || task.title,
        place: message.place || locate(source, message.url).place, target: message.url }
    }
    return { ...t, ...activity, source: lead.source, service: lead.service, project: lead.project, projectId: lead.projectId,
      task: lead.task, taskId: lead.taskId, title: lead.title, place: lead.place, target: lead.target }
  })
}

const orders = {
  activity: (a, b) => b.latest - a.latest,
  send: (a, b) => a.nextSend - b.nextSend || b.latest - a.latest,
  waiting: (a, b) => a.latest - b.latest
}

/** Group headers keep their order while rows come and go: sources in a fixed order, projects and tasks by name. */
function groupRows(rows, grouping) {
  const groups = new Map()
  for (const t of rows) {
    const key = grouping === 'none' ? '' : grouping === 'project' ? t.project : grouping === 'task' ? t.project + ' › ' + t.task : t.source
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(t)
  }
  const position = key => grouping === 'source' ? (sources.indexOf(key) + 1 || sources.length + 1) : 0
  return [...groups].sort(([a], [b]) => position(a) - position(b) || a.localeCompare(b, 'zh-Hant'))
}

module.exports = { slackRef, messageRef, messageSource, slackText, slackMarkup, peopleTitle, sources, names, sourceOf, locate, locateLink, fromOutbox, fromCore, coreEdit, groupThreads, threadState, isEarlierReply, orders, groupRows, states }
