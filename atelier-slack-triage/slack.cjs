'use strict'

// Only these read methods and the app-level Socket Mode handshake are exposed.
const stamp = value => typeof value === 'string' && /^\d{1,15}\.\d{1,6}$/.test(value)
const allowedChannel = value => typeof value === 'string' && /^[CG][A-Z0-9]{1,32}$/.test(value)
const second = ms => (ms / 1000).toFixed(6)
class SlackError extends Error {
  constructor(code, delay = 60000) {
    super(code)
    this.delay = delay
  }
}
const errors = new Set(['not_authed','invalid_auth','token_revoked','token_expired','account_inactive',
  'missing_scope','not_in_channel','channel_not_found','thread_not_found','invalid_cursor','ratelimited','not_allowed_token_type'])
const safe = e => e instanceof SlackError ? e : new SlackError('sync_failed')
// A private conversation the list still returns can be closed, left or shared from another organization. Its
// cursor keeps the code and is tried again hourly; it says nothing about the token's scopes.
const unreadable = new Set(['channel_not_found','not_in_channel'])

async function api(request, token, method, fields, signal, scopes = []) {
  if (!['auth.test','conversations.list','search.messages','conversations.history','conversations.replies','usergroups.list','apps.connections.open'].includes(method))
    throw new SlackError('invalid_method')
  // A reader passes a function, because each round may bring a new value.
  if (typeof token === 'function') token = token()
  if (typeof token !== 'string' || !/^[!-~]{1,8192}$/.test(token)) throw new SlackError('invalid_auth')
  try {
    const encoded = new URLSearchParams(fields).toString()
    const search = method === 'search.messages' || method === 'conversations.list'
    const response = await request('https://slack.com/api/' + method + (search ? '?' + encoded : ''), {
      method:search ? 'GET' : 'POST', redirect:'error',
      headers: { Authorization:'Bearer ' + token, 'Content-Type':'application/x-www-form-urlencoded' },
      body: search ? undefined : encoded,
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)])
    })
    if (response.status === 429) {
      const seconds = Number(response.headers.get('Retry-After'))
      throw new SlackError('ratelimited', Number.isSafeInteger(seconds) && seconds > 0 ? seconds * 1000 : 60000)
    }
    if (!response.ok) throw new SlackError('unavailable')
    const granted = response.headers?.get?.('x-oauth-scopes')
    if (granted && scopes.some(scope => !granted.split(/,\s*/).includes(scope))) throw new SlackError('missing_scope')
    const data = await response.json()
    if (!data.ok) throw new SlackError(errors.has(data.error) ? data.error : 'request_failed')
    return data
  } catch (e) { throw safe(e) }
}

async function identify(userToken, request = globalThis.fetch, scopes = []) {
  const identity = await api(request, userToken, 'auth.test', {}, new AbortController().signal, scopes)
  const { team_id: teamId, user_id: userId, url } = identity
  if (identity.bot_id || !/^T[A-Z0-9]+$/.test(teamId) || !/^[UW][A-Z0-9]+$/.test(userId)
      || !/^https:\/\/[a-z0-9-]+\.slack\.com\/?$/i.test(url)) throw new SlackError('invalid_identity')
  return { teamId, userId, url }
}

function assertOrigin(raw, teamId, workspace, channel) {
  for (const team of [raw.team,raw.team_id,raw.teamId,raw.channel?.team_id,raw.channel?.context_team_id])
    if (team && team !== teamId) throw new SlackError('invalid_identity')
  const id=typeof raw.channel==='string'?raw.channel:raw.channel?.id
  if (channel && id && channel!==id) throw new SlackError('invalid_identity')
  if (raw.permalink && workspace) {
    const link=new URL(raw.permalink)
    if(link.origin!==new URL(workspace).origin || link.username || link.password ||
        (channel && !link.pathname.startsWith('/archives/'+channel+'/')))
      throw new SlackError('invalid_identity')
  }
}
function createSlack({db,teamId,userId,userToken,appToken,verify,url:workspace,channels,mentions=false,subscriptions,privateType,sharedWorkspace=()=>false,since,days=30,daysByChannel={},onMessage,
  fetch: request=globalThis.fetch, WebSocket: Socket=globalThis.WebSocket, now=Date.now}) {
  if (!Array.isArray(channels) || !channels.every(allowedChannel) || !Number.isInteger(days) || days < 1 || days > 365
      || !/^T[A-Z0-9]+$/.test(teamId) || !/^[UW][A-Z0-9]+$/.test(userId)) throw new SlackError('invalid_settings')
  const scope = new Set(channels), owner = teamId + ':' + userId + (privateType ? ':' + privateType : '')
  let lastList = null
  async function discover() {
    if (!privateType || (lastList && now() - lastList < 300000)) return
    const found = new Set(), cursors = new Set()
    let cursor = ''
    do {
      const data = await api(request,userToken,'conversations.list',{
        types:privateType, team_id:teamId, limit:'200', ...(cursor && {cursor}),
      },signal)
      if (signal.aborted) return
      assertOrigin(data,teamId,workspace)
      if (!Array.isArray(data.channels)) throw new SlackError('invalid_response')
      for (const item of data.channels) {
        // One-to-one conversations have D ids; group DMs have C ids, or G ids in older workspaces.
        if (!item['is_'+privateType] || !(privateType === 'im' ? /^D[A-Z0-9]+$/ : /^[CG][A-Z0-9]+$/).test(item.id))
          throw new SlackError('invalid_response')
        found.add(item.id)
      }
      cursor = data.response_metadata?.next_cursor
      if (cursor && cursors.has(cursor)) throw new SlackError('pagination_gap')
      cursors.add(cursor)
    } while (cursor)
    scope.clear()
    for (const channel of found) {
      scope.add(channel)
      insert.run(owner,channel,'',second(since))
    }
    lastList = now()
  }
  const controller = new AbortController(), {signal} = controller
  let timer, reconnect, socket, helloTimer, connected = false, inflight, running = false, failures = 0
  let socketError = null, reconnectAt = null
  db.exec(`CREATE TABLE IF NOT EXISTS slack_read_cursors (
    owner TEXT NOT NULL, channel TEXT NOT NULL, root TEXT NOT NULL, low TEXT NOT NULL,
    high TEXT NOT NULL DEFAULT '', cursor TEXT NOT NULL DEFAULT '', due INTEGER NOT NULL DEFAULT 0,
    synced INTEGER, error TEXT, manual INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(owner,channel,root));
    CREATE INDEX IF NOT EXISTS slack_read_due ON slack_read_cursors(owner,channel,due,root);
    CREATE TABLE IF NOT EXISTS slack_envelopes (
    owner TEXT NOT NULL, event TEXT NOT NULL, received INTEGER NOT NULL, PRIMARY KEY(owner,event));
    CREATE INDEX IF NOT EXISTS slack_envelope_age ON slack_envelopes(received);
    CREATE TABLE IF NOT EXISTS slack_read_limits (
    owner TEXT NOT NULL, method TEXT NOT NULL, retry INTEGER NOT NULL, PRIMARY KEY(owner,method));`)
  const accepted = db.prepare('SELECT 1 FROM slack_envelopes WHERE owner=? AND event=?')
  const accept = db.prepare('INSERT OR IGNORE INTO slack_envelopes(owner,event,received) VALUES(?,?,?)')
  const purge = db.prepare('DELETE FROM slack_envelopes WHERE received<?')
  const insert = db.prepare('INSERT OR IGNORE INTO slack_read_cursors(owner,channel,root,low) VALUES(?,?,?,?)')
  const forget = db.prepare('DELETE FROM slack_read_cursors WHERE owner=? AND channel=? AND root=?')
  const limit = db.prepare('SELECT retry FROM slack_read_limits WHERE owner=? AND method=?')
  const delay = db.prepare('INSERT OR REPLACE INTO slack_read_limits(owner,method,retry) VALUES(?,?,?)')
  const save = db.prepare('UPDATE slack_read_cursors SET low=?, high=?, cursor=?, due=?, synced=?, error=?, manual=? WHERE owner=? AND channel=? AND root=? AND manual=?')

  const next = db.prepare(`SELECT * FROM slack_read_cursors WHERE owner=?
    AND (channel IN (SELECT value FROM json_each(?)) OR (channel,root) IN
      (SELECT json_extract(value,'$.channel'),json_extract(value,'$.root') FROM json_each(?))) AND due<=?
    AND (root='')=? ORDER BY due,root,channel LIMIT 1`)
  const health = db.prepare(`SELECT min(synced) AS synced, max(error) AS error,
    min(CASE WHEN synced IS NULL THEN 0 ELSE 1 END) AS ready FROM slack_read_cursors WHERE owner=? AND channel=?`)
  for (const channel of scope) {
    const count = daysByChannel[channel] ?? days
    if (!Number.isInteger(count) || count < 1 || count > 365) throw new SlackError('invalid_settings')
    insert.run(owner,channel,'',second(Math.max(0,now() - count * 86400000)))
  }
  const reset = db.prepare(`UPDATE slack_read_cursors SET low='0.000000',high='',cursor='',due=?,
    manual=CASE WHEN ? THEN manual+1 ELSE manual END,synced=NULL,error=NULL
    WHERE owner=? AND channel=? AND root=?`)
  function remember(channel, threadTs) {
    if (signal.aborted || !scope.has(channel) || !stamp(threadTs)) throw new SlackError('invalid_thread')
    insert.run(owner,channel,threadTs,privateType ? second(since) : '0.000000')
  }
  function track(channel, threadTs) {
    if (signal.aborted || !scope.has(channel) || !stamp(threadTs)) return
    remember(channel,threadTs)
    reset.run(-1,0,owner,channel,threadTs)
  }
  async function syncThread(channel,threadTs) {
    while (inflight) await inflight
    remember(channel,threadTs)
    reset.run(-2,1,owner,channel,threadTs)
    await poll()
    if (signal.aborted) return
    const row = db.prepare('SELECT error FROM slack_read_cursors WHERE owner=? AND channel=? AND root=?')
      .get(owner,channel,threadTs)
    if (!row) throw new SlackError('thread_not_found')
    if (row.error) throw new SlackError(row.error)
  }
  function status() {
    const all = Array.from(scope, channel => ({channel, ...health.get(owner,channel)}))
    // Private conversations that cannot be read are listed by id and left out of the reader's health.
    const skipped = privateType ? all.filter(r => unreadable.has(r.error)).map(r => r.channel) : []
    const rows = all.filter(r => !skipped.includes(r.channel))
    const ready = rows.length > 0 && rows.every(r => r.ready)
    const retries = ['history','replies'].map(k => limit.get(owner,k)?.retry).filter(t => t > now())
    const watchedError = subscriptions && db.prepare('SELECT error FROM slack_read_cursors WHERE owner=? AND error IS NOT NULL LIMIT 1').get(owner)
    const error = socketError || rows.find(row => row.error)?.error || watchedError?.error || null
    return {connected, lastSync: ready ? Math.min(...rows.map(r => r.synced)) : null,
      retryAt: retries.length ? Math.min(...retries) : reconnectAt,
      error, gap: !connected || !ready || !!error, ...(privateType && {skipped})}
  }
  async function deliver(channel, raw, eventId = null, manual = false) {
    if (signal.aborted || (!scope.has(channel)&&!mentions) || raw.type !== 'message' || raw.subtype === 'message_replied') return
    const deleted = raw.subtype === 'message_deleted' || raw.subtype === 'tombstone'
    const m = raw.subtype === 'message_changed' ? raw.message : deleted ? raw.previous_message || raw : raw
    assertOrigin(raw,teamId,workspace,channel)
    assertOrigin(m,teamId,workspace,channel)
    const ts = deleted ? raw.deleted_ts || m.ts : m.ts
    const threadTs = m.thread_ts || ts
    if (!stamp(ts) || !stamp(threadTs)) throw new SlackError('invalid_message')
    const user = m.user || ''
    if(!subscriptions&&!scope.has(channel)&&!m.text?.includes("<@"+userId+">")&&!m.text?.includes("<@"+userId+"|"))return
    await onMessage({teamId,channel,ts,threadTs,user, text: deleted ? '' : m.text || '',
      ...(subscriptions && { subscribed: m.subscribed === true || m.reply_users?.includes(userId) || m.parent_user_id === userId }),
      bot: !!m.bot_id || m.subtype === 'bot_message', self: user === userId, deleted, manual,
      editedTs: m.edited?.ts || null, eventId,
      files: deleted ? [] : (m.files || []).map(f => ({id:f.id, name:f.name || f.title || ''}))})
    if (signal.aborted || !scope.has(channel)) return
    if (deleted && threadTs === ts) forget.run(owner,channel,ts)
    else if (!deleted && (user || m.bot_id || m.reply_count)) remember(channel,threadTs)
  }

  // Pin both boundaries across pages. A crash between durable delivery and
  // checkpoint repeats the page; the consumer deduplicates by message revision.
  async function page(row, method) {
    const {channel, root, low, cursor, manual} = row
    const high = row.high || second(now())
    try {
      const result = await api(request, userToken, 'conversations.' + method, {
        channel, oldest:low, latest:high, inclusive:'true', limit:'100',
        ...(root && {ts:root}), ...(cursor && {cursor})
      }, signal)
      if (signal.aborted) return
      assertOrigin(result,teamId,workspace,channel)
      if (!Array.isArray(result.messages)) throw new SlackError('invalid_response')
      const messages = root ? result.messages : result.messages.reverse()
      for (const message of messages) {
        if (signal.aborted) return
        if (root && message.ts !== root && message.thread_ts !== root) throw new SlackError('invalid_thread')
        await deliver(channel,message,null,!!manual)
      }
      if (signal.aborted) return
      const more = result.response_metadata?.next_cursor || ''
      if ((more && more === cursor) || (!more && result.has_more)) throw new SlackError('pagination_gap')
      if (more) save.run(low,high,more,manual ? -2 : now(),row.synced,null,manual,owner,channel,root,manual)
      else save.run(high,'','',now() + (root ? 300000 : 60000),now(),null,0,owner,channel,root,manual)
    } catch (err) {
      if (signal.aborted) return
      const e = safe(err)
      if (e.message === 'ratelimited') delay.run(owner,method,now()+e.delay)
      if (root && e.message === 'thread_not_found') { forget.run(owner,channel,root); return }
      const skipped = privateType && unreadable.has(e.message)
      save.run(low,high,e.message === 'invalid_cursor' ? '' : cursor,now()+(skipped ? 3600000 : e.delay),row.synced,e.message,manual,owner,channel,root,manual)
    }
  }
  async function sync() {
    if (verify && (scope.size || subscriptions || privateType)) await verify()
    if (privateType) {
      try {
        await discover()
        socketError = null
      } catch (e) { socketError = safe(e).message; return }
    }
    if (signal.aborted) return
    const configured = JSON.stringify([...scope])
    const watched = subscriptions ? subscriptions() : []
    for (const {channel,root} of watched)
      insert.run(owner,channel,root,second(since || 0))
    const active = JSON.stringify(watched)
    if (signal.aborted) return
    purge.run(now()-7*86400000)
    for (const method of ['history','replies']) {
      // Use persisted due times across all enabled channels. A restart or a
      // low method quota must not starve the channels at the end of the list.
      for (let budget = 20; budget > 0; budget--) {
        if (signal.aborted || limit.get(owner,method)?.retry > now()) break
        const row = next.get(owner,configured,active,now(),Number(method === 'history'))
        if (!row) break
        await page(row,method)
      }
    }
  }
  function poll() {
    if (signal.aborted) return Promise.resolve()
    if (!inflight) inflight = sync().finally(() => { inflight = null })
    return inflight
  }
  function startPoll() {
    void poll().catch(() => { socketError = 'sync_failed' })
  }
  function retry(ms) {
    if (signal.aborted) return
    connected = false
    reconnectAt = now() + ms
    clearTimeout(reconnect)
    reconnect = setTimeout(connect,ms)
    reconnect.unref()
  }
  async function connect() {
    if (signal.aborted) return
    reconnectAt = null
    try {
      if(verify) await verify(true)
      if(signal.aborted) return
      const { url } = await api(request,appToken,'apps.connections.open',{},signal)
      if (signal.aborted) return
      const address = new URL(url)
      if (address.protocol !== 'wss:' || !address.hostname.endsWith('.slack.com') || address.username || address.password || address.port)
        throw new SlackError('invalid_socket')
      const current = new Socket(url)
      socket = current
      function lost() {
        if (socket !== current || signal.aborted) return
        socket = null
        clearTimeout(helloTimer)
        retry(Math.min(60000,1000 * 2 ** Math.min(failures++,6)))
        current.close()
      }
      helloTimer = setTimeout(lost,20000)
      helloTimer.unref()
      current.onclose = current.onerror = lost
      current.onmessage = async ({data}) => {
        if (signal.aborted || socket !== current) return
        try {
          const envelope = JSON.parse(data)
          if (envelope.type === 'disconnect') return lost()
          if (envelope.type === 'hello') {
            clearTimeout(helloTimer)
            connected = true
            failures = 0
            socketError = null
            return
          }
          const p = envelope.payload
          // With several users in a team an app event alone is not evidence of access.
          // Unattributed events fall back to each user's authenticated polling rounds.
          const forUser = !sharedWorkspace() || p?.authorizations?.some(a =>
            a.user_id === userId && !a.is_bot && (!a.team_id || a.team_id === teamId))
          if (forUser && envelope.type === 'events_api' && p?.team_id === teamId && p.event?.type === 'message'
            && (scope.has(p.event.channel)||(mentions&&/^[CGD][A-Z0-9]+$/.test(p.event.channel))) && !accepted.get(owner,p.event_id)) {
            await deliver(p.event.channel,p.event,p.event_id)
            if (!signal.aborted) accept.run(owner,p.event_id,now())
          }
          if (!signal.aborted && current === socket && envelope.envelope_id)
            current.send(JSON.stringify({envelope_id:envelope.envelope_id}))
        } catch {
          socketError = 'event_failed'
          lost()
        }
      }
    } catch (err) {
      if (signal.aborted) return
      const e = safe(err)
      socketError = e.message
      retry(e.delay)
    }
  }
  function start() {
    if (running || signal.aborted) return
    running = true
    timer = setInterval(startPoll,60000)
    timer.unref()
    startPoll()
    if (appToken && (scope.size||mentions)) void connect()
  }
  function stop() {
    controller.abort()
    clearInterval(timer)
    clearTimeout(reconnect)
    clearTimeout(helloTimer)
    connected = false
    socket?.close()
  }
  return {start,stop,poll,status,track,syncThread}
}
module.exports = {identify,createSlack,api,SlackError,assertOrigin}
