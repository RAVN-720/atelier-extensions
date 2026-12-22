'use strict'
// The Slack conversation a draft answers, read live for 訊息匣 when its pane opens.
// Read-only: the text goes to the view and nowhere else; nothing here is stored.

const { binding, secretName } = require('./slack-dm.cjs')

const permalink = /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.slack\.com)\/archives\/([CDG][A-Z0-9]{1,32})\/p([1-9]\d{15})(?:\?thread_ts=([1-9]\d{9}\.\d{6})(?:&cid=\2)?)?$/
const stamp = /^\d{10}\.\d{6}$/
const person = /^[UW][A-Z0-9]{1,32}$/
const READER = 'atelier-slack-triage'
// Messages people wrote, as opposed to joins, topic changes and deletions.
const spoken = new Set([undefined, 'thread_broadcast', 'file_share', 'me_message', 'bot_message'])
// Slack answers these when this account cannot see the conversation; another account may.
const unreadable = new Set(['missing_scope', 'not_in_channel', 'channel_not_found', 'not_authed', 'invalid_auth',
  'account_inactive', 'token_revoked', 'token_expired', 'no_permission', 'access_denied', 'team_access_not_granted', 'ekm_access_denied'])
const EARLIER = 15, LATER = 20, REPLIES = 200, LOOKUPS = 10

/** Where a Slack message link points: workspace host, conversation, message and the thread it sits in. */
function place(url) {
  const m = typeof url === 'string' && permalink.exec(url)
  if (!m || m[1] === 'app.slack.com') return null
  const [, workspace, channel, digits, thread] = m
  const ts = digits.slice(0, 10) + '.' + digits.slice(10)
  if (thread && thread > ts) return null
  return { workspace, channel, ts, root: thread || ts }
}

function refuse(message, code) {
  return Object.assign(new Error(message), { code })
}
const NO_ACCOUNT = '沒有能讀取這段對話的 Slack 帳號。'
const UNAVAILABLE = '目前無法讀取 Slack 對話，請再試一次。'

/**
 * Reads with the account Outbox sends DM replies with: the one connected for the project and workspace, then the
 * Slack items Slack 同步 shared. For a DM bound to its receiving user, only that user's account reads it.
 */
function createConversation({ accounts, fetch = (...args) => globalThis.fetch(...args) }) {
  async function slack(token, method, params) {
    let response
    try {
      response = await fetch('https://slack.com/api/' + method, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(params).toString()
      })
    } catch { throw Object.assign(new Error(), { slack: 'unavailable' }) }
    if (!response.ok) throw Object.assign(new Error(), { slack: 'unavailable' })
    let data
    try { data = await response.json() } catch { throw Object.assign(new Error(), { slack: 'unavailable' }) }
    if (data?.ok !== true) throw Object.assign(new Error(), { slack: typeof data?.error === 'string' ? data.error : 'unavailable' })
    return data
  }

  async function* readers(projectId, workspace) {
    const seen = new Set()
    let connected = null
    try { connected = await accounts.read(secretName(projectId, workspace)) } catch { /* A removed vault item: try the shared ones. */ }
    if (connected?.token && (!connected.workspace || connected.workspace === workspace)) {
      seen.add(connected.token)
      yield connected.token
    }
    let shared = []
    try { shared = accounts.shared(READER) } catch { /* A host before API 1.30 shares nothing. */ }
    for (const item of shared) {
      let token
      try { token = await accounts.value(item.id) } catch { continue }
      if (typeof token !== 'string' || seen.has(token)) continue
      seen.add(token)
      yield token
    }
  }

  /** People's names from what Slack sent along, then users.info while the account may look them up. */
  async function names(token, messages, ids) {
    const people = {}
    for (const m of messages) {
      const profile = m.user_profile
      const name = profile && (profile.display_name || profile.real_name || profile.name)
      if (person.test(m.user) && typeof name === 'string' && name.trim()) people[m.user] = name.trim().slice(0, 80)
    }
    let lookups = 0
    for (const id of ids) {
      if (people[id] || lookups >= LOOKUPS) continue
      lookups++
      try {
        const { user } = await slack(token, 'users.info', { user: id })
        const name = user?.profile?.display_name || user?.real_name || user?.name
        if (typeof name === 'string' && name.trim()) people[id] = name.trim().slice(0, 80)
      } catch (error) {
        // Without users:read the host's names fill in what it knows.
        if (error.slack === 'missing_scope') break
      }
    }
    return people
  }

  function shape(m, owner) {
    const files = Array.isArray(m.files) ? m.files.map(f => String(f?.name || f?.title || '檔案').slice(0, 200)).slice(0, 10) : []
    return {
      ts: m.ts, user: person.test(m.user) ? m.user : null,
      bot: m.subtype === 'bot_message' || !!m.bot_id ? String(m.username || m.bot_profile?.name || 'Bot').slice(0, 80) : null,
      text: typeof m.text === 'string' ? m.text.slice(0, 4000) : '', files,
      mine: !!owner && m.user === owner, edited: !!m.edited,
      replies: Number.isSafeInteger(m.reply_count) && (!m.thread_ts || m.thread_ts === m.ts) ? m.reply_count : 0
    }
  }

  async function readWith(token, where, before) {
    const { workspace, channel, ts, root } = where
    const who = await slack(token, 'auth.test', {})
    if (![`https://${workspace}`, `https://${workspace}/`].includes(who.url) || !person.test(who.user_id)) return null
    if (where.proof && !binding({ workspace, teamId: who.team_id, userId: who.user_id }, where.proof)) return null
    const owner = who.bot_id ? null : who.user_id
    let kind = channel.startsWith('D') ? 'dm' : 'channel', peers = []
    try {
      const { channel: info } = await slack(token, 'conversations.info', { channel })
      if (info?.is_im) kind = 'dm'
      else if (info?.is_mpim) kind = 'group'
      if (kind === 'dm' && person.test(info?.user)) peers = [info.user]
    } catch (error) {
      if (['channel_not_found', 'not_in_channel', 'invalid_auth', 'not_authed', 'token_revoked', 'account_inactive'].includes(error.slack)) throw error
    }
    if (kind === 'group') {
      try {
        const { members } = await slack(token, 'conversations.members', { channel, limit: '50' })
        if (Array.isArray(members)) peers = members.filter(id => person.test(id) && id !== owner).slice(0, 20)
      } catch { /* The senders below name the group. */ }
    }
    let messages, earlier = false
    // A message in a thread, or any message in a channel, is answered in its thread; a DM line in the conversation.
    const threaded = root !== ts || kind === 'channel'
    if (threaded) {
      const data = await slack(token, 'conversations.replies', { channel, ts: root, limit: String(REPLIES), inclusive: 'true' })
      messages = data.messages
    } else {
      const up = before && stamp.test(before) && before <= ts ? before : ts
      const data = await slack(token, 'conversations.history', { channel, latest: up, inclusive: up === ts ? 'true' : 'false', limit: String(EARLIER) })
      messages = Array.isArray(data.messages) ? data.messages : []
      earlier = !!data.has_more
      if (!before) {
        const later = await slack(token, 'conversations.history', { channel, oldest: ts, inclusive: 'false', limit: String(LATER) })
        if (Array.isArray(later.messages)) messages = [...messages, ...later.messages]
      }
    }
    if (!Array.isArray(messages)) throw Object.assign(new Error(), { slack: 'unavailable' })
    const kept = [...new Map(messages.filter(m => m && stamp.test(m.ts) && m.type === 'message' && spoken.has(m.subtype) &&
      (!threaded || m.ts === root || m.thread_ts === root)).map(m => [m.ts, m])).values()].sort((a, b) => Number(a.ts) - Number(b.ts))
    if (!peers.length) peers = [...new Set(kept.map(m => m.user).filter(id => person.test(id) && id !== owner))].slice(0, 20)
    const mentioned = kept.flatMap(m => [...String(m.text || '').matchAll(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g)].map(x => x[1]))
    const ids = [...new Set([...peers, ...kept.map(m => m.user).filter(id => person.test(id)), ...mentioned])]
    const people = await names(token, kept, ids)
    return { kind, workspace, channel, target: ts, root, threaded, owner, peers, people, ids,
      messages: kept.map(m => shape(m, owner)), earlier }
  }

  /** `where` comes from an item the outbox holds; `before` pages back through a DM. */
  async function read(projectId, where, before) {
    let missing = false
    for await (const token of readers(projectId, where.workspace)) {
      try {
        const result = await readWith(token, where, before)
        if (result) return result
      } catch (error) {
        if (unreadable.has(error.slack)) { missing ||= error.slack === 'missing_scope'; continue }
        if (error.slack === 'ratelimited') throw refuse('暫時無法讀取：Slack 限制了讀取頻率，請稍後再試。', 'slack_unavailable')
        throw refuse(UNAVAILABLE, 'slack_unavailable')
      }
    }
    throw refuse(missing ? '連接的 Slack 帳號缺少讀取這段對話的權限。' : NO_ACCOUNT, 'slack_account_missing')
  }
  return { read }
}

module.exports = { createConversation, place }
