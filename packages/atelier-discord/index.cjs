'use strict'
const { skipChoices, Problem, Reconnect, check, start, link, snowflake, webhook, bot, channels, poll } = require('./discord.cjs')
const message = e => e instanceof Problem ? e.message : '無法同步，請檢查網路、專案授權和保管庫。'
const storage = 'connections-v1'

exports.activate = context => {
  const ws = context.workspace
  const notices = require('./reconnect.cjs').reconnect(context, context.id + '.connection')
  const controller = new AbortController()
  const { signal } = controller
  let servers, loading, running = false, timer
  const health = new Map()
  const describe = id => id && ws.credentials.describe(id)
  function credential(id, projectId) {
    const item = describe(id)
    if (!item) throw new Reconnect('請重新選擇保管庫憑證。')
    check(item?.scope === 'project' && item.projectId && item.available &&
      (!projectId || projectId === item.projectId), '請選擇同一個專案中可用的憑證。')
    return item
  }
  const read = (id, project) => ws.credentials.read(credential(id, project).id)
  async function load() {
    if (!servers) {
      loading ||= ws.secrets.read(storage).finally(() => { loading = undefined })
      const saved = await loading
      check(saved == null || Array.isArray(saved))
      servers = saved || []
    }
  }
  const skips = require('./source-skips.cjs').createSkipRules(context, 'Discord', async source => {
    const match = /^discord:(\d+):(\d+):(\d+)$/.exec(source.key)
    if (!match) return []
    const [, guild, room, messageId] = match
    if (source.target !== link(guild, room) + '/' + messageId) return []
    await load()
    const server = servers.find(row => row.id === guild && row.projectId === source.projectId)
    if (!server?.bot) return []
    const receipt = server.receipts?.[messageId]
    if (receipt && (receipt.taskId !== source.taskId || receipt.room !== room)) return []
    if (!receipt && !ws.intake.current?.({projectId: source.projectId, key: source.key, target: source.target})) return []
    const route = server.routes.find(r => r.id === (receipt?.channel ?? room))
    return route ? skipChoices(server, route, receipt?.user, receipt?.name) : []
  })
  async function save(next) {
    signal.throwIfAborted()
    if (JSON.stringify(next) !== JSON.stringify(servers)) await ws.secrets.write(storage, next)
    servers = next
  }
  function release(handle) {
    if (typeof handle === 'string' && handle && !servers.some(s => s.webhook === handle || s.bot === handle)) {
      ws.credentials.withdrawShared(handle)
      ws.credentials.release(handle)
    }
  }
  // Only check saved destinations. A failed attempt to add or replace a
  // credential has its own immediate feedback and leaves the old one intact.
  async function verified(s, field, inspect) {
    const current = () => !signal.aborted && servers.some(row => row.id === s.id && row[field] === s[field])
    try {
      const result = await inspect(await read(s[field], s.projectId))
      if (current()) await notices.healthy(s.id, field)
      return result
    } catch (e) {
      if (current() && (e instanceof Reconnect || ['credential_not_granted', 'credential_not_found'].includes(e?.code))) {
        await notices.failed(s.id, field, {
          title: 'Discord 需要重新連線 · ' + (s.name || s.id),
          body: field === 'bot' ? '請重新選擇 Discord Bot 權杖。' : '請重新選擇公告頻道的 Webhook。'
        })
      }
      throw e
    }
  }
  const verifiedBot = s => verified(s, 'bot', token => bot(token, s, signal))
  function verify(s) {
    return verified(s, 'webhook', async value => {
      const fresh = await webhook(value, signal)
      if (s.id !== fresh.id || s.channel !== fresh.channel || s.webhookId !== fresh.webhookId)
        throw new Reconnect('公告頻道已變更，請重新連線。')
      return { guild: s.id, name: fresh.name, channel: s.channel, target: link(s.id, s.channel) }
    })
  }
  async function update(server) {
    const s = structuredClone(server)
    const previous = health.get(s.id)
    check(!previous?.until || previous.until <= Date.now(), 'Discord 暫時限制請求，稍後會自動重試。')
    try {
      if (!s.bot) await verify(s)
      else {
        const { get } = await verifiedBot(s)
        s.options = await channels(get, s)
        const threads = s.routes.length ? (await get('/guilds/' + s.id + '/threads/active')).threads : []
        check(Array.isArray(threads))
        let error
        for (const route of s.routes) {
          const channel = s.options.find(c => c.id === route.id)
          if (!channel) {
            error ||= new Problem('接收頻道已移除或無法存取。')
            continue
          }
          route.name = channel.name
          const rooms = [route.id, ...threads.filter(t => t.type === 11 && t.guild_id === s.id &&
            t.parent_id === route.id && snowflake(t.id)).map(t => t.id)]
          for (const room of rooms) {
            try { await poll(s, route, room, get, ws.intake, signal, skips) }
            catch (e) {
              if (signal.aborted || e.delay) throw e
              error ||= e
            }
          }
        }
        if (error) throw error
      }
      health.set(s.id, { synced: Date.now() })
    } catch (e) {
      const failures = (previous?.failures || 0) + 1
      health.set(s.id, { failures, synced: previous?.synced, until: Date.now() + (e.delay || 0),
        error: e instanceof Problem || failures > 1 ? message(e) : undefined })
      throw e
    } finally {
      // Persist successful channels even when another channel is unavailable.
      await save(servers.map(row => row.id === s.id ? s : row))
    }
  }
  function list() {
    const connections = servers.map(s => {
      const hook = describe(s.webhook), account = describe(s.bot)
      return { id: s.id, name: s.name, channel: s.channel, project: hook?.projectName, webhook: hook?.name,
        bot: s.botName, options: s.options, routes: s.routes.map(({ kind, id }) => ({ kind, id })),
        synced: health.get(s.id)?.synced,
        error: !hook?.available || (s.bot && !account?.available) ? '請重新選擇保管庫憑證。' : health.get(s.id)?.error }
    })
    return { connections }
  }
  async function change(method, input) {
    const { id, credential: handle } = input
    const current = servers.find(row => row.id === id)
    if (method === 'connect') {
      const item = credential(handle)
      check(ws.intake.projects().some(p => p.id === item.projectId), '請選擇有效的專案。')
      const hook = await webhook(await read(handle, item.projectId), signal)
      check(id ? current && hook.id === id && current.projectId === item.projectId :
        !servers.some(s => s.id === hook.id), '請確認伺服器或更換現有連線。')
      check(!current?.routes.some(r => r.id === hook.channel), '接收頻道不可兼作公告頻道。')
      const server = { routes: [], options: [], cursors: {}, roots: {}, ...current, ...hook,
        webhook: handle, projectId: item.projectId }
      await save([...servers.filter(s => s.id !== id), server])
      await notices.healthy(hook.id, 'webhook')
      release(current?.webhook)
      health.delete(hook.id)
      return { id: hook.id }
    }
    check(current)
    if (method === 'sync') { await update(current); return }
    const s = structuredClone(current)
    if (method === 'bot') {
      if (handle === null) {
        Object.assign(s, { bot: null, botId: null, botName: null, receipts: {}, routes: [], options: [], cursors: {}, roots: {} })
      } else {
        const account = await bot(await read(handle, s.projectId), s, signal)
        Object.assign(s, { bot: handle, botId: account.id, botName: account.name, options: await channels(account.get, s) })
      }
    } else if (method === 'routes') {
      check(s.bot && (!input.help || input.help !== input.feedback), '請選擇不同的求助和意見頻道。')
      const { get } = await verifiedBot(s)
      s.options = await channels(get, s)
      s.routes = []
      for (const kind of ['help', 'feedback']) {
        const room = input[kind]
        if (!room) continue
        const option = s.options.find(c => c.id === room)
        check(option)
        const prior = current.routes.find(r => r.id === room)
        const since = prior?.start || start()
        await get('/channels/' + room + '/messages?limit=1&after=' + since)
        s.routes.push({ ...option, kind, start: since })
      }
      if (s.routes.length) ws.intake.authorize(s.projectId, true)
      else { s.cursors = {}; s.roots = {} }
    }
    const next = method === 'disconnect' ? servers.filter(row => row.id !== id) :
      servers.map(row => row.id === id ? s : row)
    try { await save(next) } catch (e) {
      if (method === 'routes' && !servers.some(row => row.projectId === s.projectId && row.routes.length))
        ws.intake.authorize(s.projectId, false)
      throw e
    }
    if (current.routes.length && !next.some(row => row.projectId === s.projectId && row.routes.length))
      ws.intake.authorize(s.projectId, false)
    if (method === 'bot' && handle) await notices.healthy(s.id, 'bot')
    release(current.bot)
    release(current.webhook)
    health.delete(id)
  }
  for (const method of ['list','connect','bot','routes','sync','disconnect','agent.announcements']) {
    context.commands.register(context.id + '.' + method, async (input = {}) => {
      try {
        const agent = method === 'agent.announcements'
        if (!agent) check(ws.fromOwnView(), '請從 Discord 設定頁面操作。')
        const origin = agent && ws.currentTask()
        await load()
        if (agent) {
          const destinations = []
          for (const s of servers) if (s.projectId === origin.projectId) destinations.push(await verify(s))
          ws.verify(origin)
          return { destinations }
        }
        if (method === 'list') return list()
        check(!running, '正在同步，請稍後再試。')
        running = true
        try { return await change(method, input) || { ok: true } }
        catch (e) {
          if (['bot','connect'].includes(method)) release(input.credential)
          throw e
        } finally { running = false }
      } catch (e) { throw new context.commands.ValidationError(message(e)) }
    })
  }
  async function run() {
    if (running || signal.aborted) return
    running = true
    try {
      await load()
      for (const s of servers) if (s.bot && s.routes.length && !signal.aborted) {
        try { await update(s) } catch { /* Report on the connection, never log provider errors. */ }
      }
    } catch { /* The settings page retries storage reads. */ }
    finally { running = false }
  }
  timer = setInterval(run, 30000)
  timer.unref()
  context.onDispose(() => { clearInterval(timer); controller.abort() })
}
