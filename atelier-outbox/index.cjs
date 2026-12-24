'use strict'

function check(ok) {
  if (!ok) throw new Error('Invalid outbox target, draft or provider result')
}

function id(value) {
  check((typeof value === 'string' || Number.isSafeInteger(value)) && /^[1-9]\d*$/.test(value))
  return String(value)
}

function receipt(record, mode, match) {
  if (mode === 'send') return record
  if (mode === 'find' && !match) return null
  return { ...record, match }
}

function validate({ draft, mode, externalId, since }) {
  check(['send', 'read', 'find'].includes(mode))
  if (mode === 'read') id(externalId)
  if (mode === 'find') check(Number.isFinite(Date.parse(since)))
  if (draft.action === 'asana.assign') id(draft.assignee)
  else if (draft.action === 'asana.complete') check(typeof draft.completed === 'boolean')
  else check(typeof draft.body === 'string' && draft.body.trim())
}

// GitHub reports comment creation at second precision.
function recent(item, since) {
  return Date.parse(item.created_at) >= Math.floor(Date.parse(since) / 1000) * 1000
}

async function github(input) {
  validate(input)
  const { draft: { action, target, body }, request, mode, externalId, since } = input
  const match = /^https:\/\/github\.com\/([a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+)\/pull\/([1-9]\d*)\/?(?:#discussion_r([1-9]\d*))?$/.exec(target)
  const reply = action === 'github.reply'
  check(match && !/\/\.{1,2}$/.test(match[1]) && reply === Boolean(match[3]))
  const [, repo, number, thread] = match
  const root = '/repos/' + repo
  const pull = root + '/pulls/' + number
  const url = 'https://github.com/' + repo + '/pull/' + number
  if (action === 'github.description') {
    const pr = mode === 'send' ? await request(pull, 'PATCH', { body }) : await request(pull)
    check(String(pr.number) === number)
    const key = id(pr.id)
    if (mode === 'read') check(key === String(externalId))
    return receipt({ id: key, url }, mode, pr.body === body)
  }
  check(reply || action === 'github.comment')
  const resource = reply ? pull : root + '/issues/' + number
  const comments = root + (reply ? '/pulls' : '/issues') + '/comments/'
  const belongs = item => (reply ? item.pull_request_url : item.issue_url)?.toLowerCase() === ('https://api.github.com' + resource).toLowerCase()
  let parent
  if (reply) {
    const anchor = await request(comments + thread)
    check(id(anchor.id) === thread && belongs(anchor))
    parent = id(anchor.in_reply_to_id ?? anchor.id)
  }
  const sameThread = item => belongs(item) && (!reply || String(item.in_reply_to_id) === parent)
  const result = item => ({
    id: id(item.id),
    url: url + (reply ? '#discussion_r' : '#issuecomment-') + id(item.id)
  })
  if (mode === 'send') {
    // The issue endpoint also accepts ordinary issues. Verify this is a PR first.
    if (!reply) check(String((await request(pull)).number) === number)
    const endpoint = resource + '/comments' + (reply ? '/' + parent + '/replies' : '')
    return result(await request(endpoint, 'POST', { body }))
  }
  if (mode === 'read') {
    const item = await request(comments + externalId)
    check(id(item.id) === String(externalId) && sameThread(item))
    return receipt(result(item), mode, item.body === body)
  }
  const viewer = id((await request('/user')).id)
  const from = new Date(Math.floor(Date.parse(since) / 1000) * 1000 - 1000).toISOString()
  for (let page = 1; page <= 100; page++) {
    const items = await request(resource + '/comments?per_page=100&page=' + page + '&since=' + encodeURIComponent(from))
    check(Array.isArray(items))
    const found = items.find(item => sameThread(item) && recent(item, since) && String(item.user?.id) === viewer && item.body === body)
    if (found) return receipt(result(found), mode, true)
    if (items.length < 100) return null
  }
  throw new Error('Incomplete GitHub comment search')
}

// Asana turns an approved mention into a link with the person's current name; the id is what was approved.
const mentions = html => typeof html === 'string'
  ? html.replace(/<a\b[^>]*?\sdata-asana-gid="(\d+)"[^>]*?(?:\/>|>[^<]*<\/a>)/g, '<a data-asana-gid="$1"/>') : undefined
const sameHtml = (stored, approved) => stored === approved || mentions(stored) === mentions(approved)

const storyFields = 'gid,html_text,created_at,created_by.gid,resource_subtype,target.gid'

async function asana(input) {
  validate(input)
  const { draft, request, mode, externalId, since } = input
  const match = /^https:\/\/app\.asana\.com\/(?:0\/\d+|1\/\d+\/(?:project\/\d+\/)?task)\/([1-9]\d*)(?:\/f)?\/?(?:\?[^#\s]*)?$/.exec(draft.target)
  check(match)
  const task = match[1]
  const resource = '/tasks/' + task
  const url = 'https://app.asana.com/0/0/' + task
  if (draft.action !== 'asana.comment') {
    const field = new Map([
      ['asana.description', 'html_notes'], ['asana.assign', 'assignee'], ['asana.complete', 'completed']
    ]).get(draft.action)
    check(field)
    const expected = field === 'assignee' ? draft.assignee : field === 'completed' ? draft.completed : draft.body
    const { data } = mode === 'send'
      ? await request(resource, 'PUT', { data: { [field]: expected } })
      : await request(resource + '?opt_fields=' + (field === 'assignee' ? 'assignee.gid' : field))
    check(data.gid === task && (mode !== 'read' || task === String(externalId)))
    const value = field === 'assignee' ? data.assignee?.gid : data[field]
    return receipt({ id: task, url }, mode, field === 'html_notes' ? sameHtml(value, expected) : value === expected)
  }
  const stories = resource + '/stories'
  const result = story => ({ id: id(story.gid), url: url + '/' + id(story.gid) })
  const belongs = story => story.target?.gid === task && story.resource_subtype === 'comment_added'
  if (mode === 'send') {
    const { data } = await request(stories, 'POST', { data: { html_text: draft.body } })
    return result(data)
  }
  if (mode === 'read') {
    const { data } = await request('/stories/' + externalId + '?opt_fields=' + storyFields)
    check(data.gid === String(externalId) && belongs(data))
    return receipt(result(data), mode, sameHtml(data.html_text, draft.body))
  }
  const viewer = id((await request('/users/me')).data.gid)
  let cursor = ''
  for (let page = 1; page <= 100; page++) {
    const { data, next_page } = await request(stories + '?limit=100&opt_fields=' + storyFields + cursor)
    const found = data.find(item => belongs(item) && item.created_by?.gid === viewer && recent(item, since) && sameHtml(item.html_text, draft.body))
    if (found) return receipt(result(found), mode, true)
    if (!next_page) return null
    check(typeof next_page.offset === 'string' && next_page.offset)
    cursor = '&offset=' + encodeURIComponent(next_page.offset)
  }
  throw new Error('Incomplete Asana comment search')
}

// Slack channel URL, or a message permalink whose thread the post joins.
const slackTarget = /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.slack\.com\/archives\/([CG][A-Z0-9]{8,32})(?:\/p([1-9]\d{15})(?:\?thread_ts=([1-9]\d{9}\.\d{6})&cid=\2)?)?$/
const stamp = /^\d{10}\.\d{6}$/
const scheduledId = /^Q[A-Z0-9]{6,32}$/

// Slack stores &, < and > as entities and wraps bare links and addresses it detects.
function normalize(text) {
  if (typeof text !== 'string') return undefined
  return text
    .replace(/<((?:https?|mailto):[^|>\s]+)(?:\|([^>]*))?>/g, (all, url, label) =>
      label === undefined || label === url || label === url.replace(/^mailto:/, '') ? label ?? url : all)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim()
}

async function slack(input) {
  const { draft, request, mode, externalId, since } = input
  check(['send', 'read', 'find'].includes(mode) && draft.action === 'slack.post' && typeof draft.body === 'string' && draft.body.trim())
  if (mode === 'read') check(typeof externalId === 'string' && (stamp.test(externalId) || scheduledId.test(externalId)))
  if (mode !== 'send') check(Number.isFinite(Date.parse(since)))
  const match = slackTarget.exec(draft.target)
  check(match && match[1] !== 'app')
  const [, team, channel, permalink, parent] = match
  const origin = 'https://' + team + '.slack.com'
  const message = permalink && permalink.slice(0, 10) + '.' + permalink.slice(10)
  check(!parent || parent <= message)
  const thread = parent ?? message
  let postAt
  if (draft.sendAt !== undefined) {
    check(typeof draft.sendAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})$/.test(draft.sendAt))
    postAt = Math.floor(Date.parse(draft.sendAt) / 1000)
    check(Number.isSafeInteger(postAt))
  }
  // The token must belong to the target's workspace.
  const me = await request('/auth.test')
  check(me.ok === true && me.url === origin + '/' && /^[UW][A-Z0-9]+$/.test(me.user_id))
  const link = ts => origin + '/archives/' + channel + '/p' + ts.replace('.', '') + (thread ? '?thread_ts=' + thread + '&cid=' + channel : '')
  const same = item => normalize(item.text) === normalize(draft.body)
  const mine = item => item.user === me.user_id || (!!me.bot_id && item.bot_id === me.bot_id)
  const placed = item => thread ? item.thread_ts === thread && item.ts !== thread : !item.thread_ts || item.thread_ts === item.ts
  const posted = item => stamp.test(item.ts) && mine(item) && placed(item) && same(item)

  if (mode === 'send') {
    const body = { channel, text: draft.body, ...(postAt === undefined ? {} : { post_at: postAt }), ...(thread ? { thread_ts: thread } : {}) }
    if (postAt === undefined) {
      const sent = await request('/chat.postMessage', 'POST', body)
      check(sent.ok === true && sent.channel === channel && stamp.test(sent.ts))
      return { id: sent.ts, url: link(sent.ts) }
    }
    const sent = await request('/chat.scheduleMessage', 'POST', body)
    check(sent.ok === true && sent.channel === channel && scheduledId.test(sent.scheduled_message_id))
    return { id: sent.scheduled_message_id, url: draft.target }
  }

  // Slack lists only the schedules this token created.
  async function schedules() {
    const items = []
    let cursor = ''
    for (let page = 1; page <= 20; page++) {
      const result = await request('/chat.scheduledMessages.list?channel=' + channel + '&limit=100' + cursor)
      check(result.ok === true && Array.isArray(result.scheduled_messages))
      items.push(...result.scheduled_messages.filter(item => item.channel_id === channel))
      const next = result.response_metadata?.next_cursor
      if (!next) return items
      cursor = '&cursor=' + encodeURIComponent(next)
    }
    throw new Error('Incomplete Slack schedule search')
  }
  async function messages(oldest, latest) {
    const path = (thread ? '/conversations.replies?channel=' + channel + '&ts=' + thread : '/conversations.history?channel=' + channel) +
      '&oldest=' + oldest + (latest ? '&latest=' + latest : '') + '&inclusive=true&limit=200'
    const items = []
    let cursor = ''
    for (let page = 1; page <= 20; page++) {
      const result = await request(path + cursor)
      check(result.ok === true && Array.isArray(result.messages))
      items.push(...result.messages)
      const next = result.response_metadata?.next_cursor
      if (!result.has_more || !next) return items.sort((a, b) => Number(a.ts) - Number(b.ts))
      cursor = '&cursor=' + encodeURIComponent(next)
    }
    throw new Error('Incomplete Slack message search')
  }
  const seconds = value => Math.floor(value) + '.000000'
  const now = Date.now() / 1000
  const attempt = Math.floor(Date.parse(since) / 1000)
  // A schedule Slack has posted or someone removed: look for the post around its time.
  async function afterSchedule(fallback) {
    const found = (await messages(seconds(postAt - 5), seconds(postAt + 900))).find(posted)
    if (found) return { id: found.ts, url: link(found.ts), match: true }
    if (now > postAt + 900) return fallback
    throw new Error('Slack has not shown the scheduled post yet')
  }

  if (mode === 'read') {
    if (stamp.test(externalId)) {
      const item = (await messages(externalId, externalId)).find(item => item.ts === externalId)
      check(item && mine(item) && placed(item))
      return { id: externalId, url: link(externalId), match: same(item) }
    }
    check(postAt !== undefined)
    const item = (await schedules()).find(item => item.id === externalId)
    if (item) return { id: externalId, url: draft.target, match: item.post_at === postAt && same(item) }
    const missing = { id: externalId, url: draft.target, match: false }
    if (now < postAt) {
      // Allow the schedule list a moment to show a new entry before calling it removed.
      if (now - attempt > 120) return missing
      throw new Error('Slack has not listed the schedule yet')
    }
    return afterSchedule(missing)
  }

  if (postAt !== undefined) {
    const item = (await schedules()).find(item => item.post_at === postAt && item.date_created >= attempt - 1 && same(item))
    if (item) return { id: item.id, url: draft.target, match: true }
    if (now < postAt) return null
    return afterSchedule(null)
  }
  const found = (await messages(seconds(attempt - 1))).find(posted)
  return found ? { id: found.ts, url: link(found.ts), match: true } : null
}

exports.activate = context => {
  context.features.register('github-outbox', { contractVersion: 1, execute: github, mentions: require('./github-mentions.cjs').githubMentions })
  context.features.register('asana-outbox', { contractVersion: 1, execute: asana, mentions: require('./asana-mentions.cjs').asanaMentions })
  const proposals = context.workspace && require('./workspace.cjs').activateWorkspace(context, { github, asana })
  context.features.register('slack-outbox', { contractVersion: 1, execute: slack, mentions: require('./slack-mentions.cjs').slackMentions, ...(proposals ? { proposals } : {}) })
}
