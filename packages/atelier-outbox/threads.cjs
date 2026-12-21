'use strict'
// 訊息匣: one list of conversation threads over both queues, this package's proposals and core task-outbox drafts.
// Pure data shaping for the view; no procedure calls.

const sources = ['slack', 'github', 'asana', 'slides']
const names = { slack: 'Slack', github: 'GitHub', asana: 'Asana', slides: 'Google 簡報' }

function sourceOf(service = '') {
  const value = String(service).toLowerCase()
  if (value.startsWith('slack')) return 'slack'
  if (value.startsWith('github')) return 'github'
  if (value.startsWith('asana')) return 'asana'
  if (value.includes('slides') || value.includes('簡報')) return 'slides'
  return 'other'
}

const slackLink = /^https:\/\/([a-z0-9-]+)\.slack\.com\/archives\/([A-Z0-9]+)(?:\/p(\d{10})(\d{6}))?(?:\?(?:.*&)?thread_ts=(\d{10}\.\d{6}))?/
const githubLink = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:pull|issues)\/(\d+)(?:#discussion_r(\d+))?/
const asanaLink = /^https:\/\/app\.asana\.com\/(?:0\/\d+\/(\d+)|1\/\d+\/(?:project\/\d+\/)?task\/(\d+))/
const slidesLink = /^https:\/\/docs\.google\.com\/presentation\/d\/([^/?#]+)[^?#]*(?:\?(?:[^#]*&)?disco=([^&#]+))?(?:[^#]*#slide=([^&]+))?/

/** Where a reply lands, as one key per conversation: a Slack thread, a PR or its review thread, an Asana task, a Slides comment. */
function locate(source, target = '') {
  let m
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
  return { key: 'other:' + target, place: '', thread: false }
}

const coreTitles = {
  'slack.post': '回覆 Slack 討論串', 'github.comment': 'PR 留言', 'github.reply': 'PR 審查留言', 'github.description': 'PR 說明',
  'asana.comment': 'Asana 任務留言', 'asana.description': 'Asana 任務說明', 'asana.complete': 'Asana 任務狀態', 'asana.assign': 'Asana 任務改派'
}
// Core send states fold into this package's tabs.
const states = ['pending', 'attention', 'scheduled', 'sending', 'sent', 'superseded', 'dismissed']

/** One draft as the view shows it; `ref` is what its queue needs to decide it. */
function fromOutbox(item) {
  const source = sourceOf(item.service)
  const where = locate(source, item.target)
  return {
    key: 'x:' + item.id, origin: 'outbox', id: item.id, ref: { id: item.id, revision: item.revision }, item,
    source, service: item.service, project: item.project, projectId: item.projectId, task: item.task, taskId: item.taskId,
    title: item.title, place: item.recipient || where.place, recipient: item.recipient, context: item.context || '',
    target: item.target, thread: where.key, body: item.body ?? '', editable: item.state === 'pending',
    state: states.includes(item.state) ? item.state : 'pending', proposedAt: null,
    sendAt: item.state === 'scheduled' ? item.sendAt ?? null : null, createdAt: item.createdAt ?? 0,
    sentAt: item.state === 'sent' ? item.sentAt ?? item.sendAt ?? item.createdAt ?? 0 : null,
    receipt: item.receipt || '', reason: item.reason || '', actions: item.actions, attachments: item.attachments || [],
    reschedulable: item.state === 'scheduled'
  }
}

// Asana rich text arrives as an HTML body; show its text and leave the markup to the agent.
const markup = body => typeof body === 'string' && /^\s*<body[\s>]/i.test(body)
const plain = body => body.replace(/<br\s*\/?>|<\/(p|li|h\d)>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').trim()

function fromCore(item) {
  const source = sourceOf(item.action)
  const html = markup(item.body)
  const where = locate(source, item.target)
  const title = coreTitles[item.action] || item.action
  return {
    key: 'c:' + item.id, origin: 'core', id: item.id, ref: { id: item.id, revision: item.revision }, item,
    source, service: names[source], project: item.project, projectId: item.projectId, task: item.task, taskId: item.taskId,
    title: source === 'slack' && !where.thread ? 'Slack 頻道訊息' : title, place: where.place, recipient: '', context: '',
    target: item.target, thread: where.key, body: html ? plain(item.body) : item.body ?? '', editable: item.state === 'pending' && item.body !== null && !html,
    state: item.state, proposedAt: item.proposedAt ?? null, sendAt: item.sendAt ?? null, createdAt: item.createdAt,
    sentAt: item.state === 'sent' ? item.sentAt ?? item.createdAt : null, receipt: item.url || '', reason: item.reason || '',
    actions: undefined, attachments: [], reschedulable: !!item.reschedulable
  }
}

/** The person a recipient names, or '' for a channel, group or address: "Mei Chen（#sales）" is Mei Chen. */
function personOf(recipient) {
  const name = String(recipient ?? '').split(/[（(·|,，、]/)[0].trim().replace(/^@/, '')
  return /[#/:]|頻道|群組|channel/i.test(name) || !/^\p{L}/u.test(name) ? '' : name
}

const rank = state => states.indexOf(state)
/** The tab a thread belongs to: its most urgent draft. */
function threadState(thread) {
  return thread.drafts.reduce((best, d) => rank(d.state) < rank(best) ? d.state : best, 'dismissed')
}
const latest = thread => Math.max(0, ...thread.drafts.map(d => Math.max(d.createdAt || 0, d.sentAt || 0)))
const nextSend = thread => Math.min(Infinity, ...thread.drafts.filter(d => d.sendAt && ['scheduled', 'pending'].includes(d.state)).map(d => d.sendAt),
  ...thread.drafts.filter(d => d.state === 'pending' && d.proposedAt).map(d => d.proposedAt))

/** Drafts grouped by the conversation they answer, newest draft first inside each thread's header fields. */
function groupThreads(drafts) {
  const map = new Map()
  for (const d of drafts) {
    const key = d.projectId + '\u0000' + d.thread
    if (!map.has(key)) map.set(key, { id: key, drafts: [] })
    map.get(key).drafts.push(d)
  }
  return [...map.values()].map(t => {
    t.drafts.sort((a, b) => a.createdAt - b.createdAt)
    // This package's drafts carry a written title; core drafts only name their action.
    const open = [...t.drafts].reverse().filter(d => d.state === 'pending')
    const lead = open.find(d => d.origin === 'outbox') || open[0] || [...t.drafts].reverse().find(d => d.origin === 'outbox') || t.drafts[t.drafts.length - 1]
    return { ...t, source: lead.source, service: lead.service, project: lead.project, projectId: lead.projectId, task: lead.task, taskId: lead.taskId,
      title: lead.title, place: lead.place, target: lead.target, state: threadState(t), latest: latest(t), nextSend: nextSend(t),
      pending: t.drafts.filter(d => d.state === 'pending').length }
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

module.exports = { sources, names, sourceOf, personOf, locate, fromOutbox, fromCore, groupThreads, threadState, orders, groupRows, states }
