'use strict'

const conversation = /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.slack\.com\/archives\/([CG][A-Z0-9]{8,32})(?:\/p([1-9]\d{15})(?:\?thread_ts=([1-9]\d{9}\.\d{6})&cid=\2)?)?$/
const person = /^[UW][A-Z0-9]{1,63}$/
const text = value => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 120) : ''

async function* pages(request, path) {
  let cursor = ''
  for (let page = 0; page < 20; page++) {
    const result = await request(path + cursor)
    if (result?.ok !== true || !Array.isArray(result.members)) throw new Error('無法查詢 Slack 頻道成員。')
    yield result.members
    const next = result.response_metadata?.next_cursor
    if (!next) return
    cursor = '&cursor=' + encodeURIComponent(next)
  }
  throw new Error('這個 Slack 工作區的成員過多，無法完成查詢。')
}

async function directory(request, members) {
  const remaining = new Set(members)
  const names = []
  for await (const users of pages(request, '/users.list?limit=200')) {
    for (const user of users) {
      if (!remaining.delete(user?.id) || user.deleted || user.is_bot || user.is_app_user) continue
      const display = text(user.profile?.display_name)
      const real = text(user.real_name) || text(user.profile?.real_name)
      const handle = text(user.name)
      const name = display || real || handle
      if (!name) continue
      const detail = [real, handle].find(value => value && value !== name) || user.id
      names.push({ id: user.id, label: '@' + name, detail, search: [display, real, handle, user.id].join(' ').toLowerCase() })
    }
    if (!remaining.size) break
  }
  return names
}

// Share in-flight directory pages while typing. Always check the token and channel before consulting the cache.
// A scope identifies one project credential. Without it we do not reuse even the same user's results.
const cache = new Map()
function channelNames(request, members, key) {
  if (!key) return directory(request, members)
  const hit = cache.get(key)
  if (hit && hit.until > Date.now() && hit.members.size === members.size && [...members].every(id => hit.members.has(id))) return hit.names
  const entry = { members, names: directory(request, members), until: Date.now() + 30_000 }
  const evict = () => { if (cache.get(key) === entry) cache.delete(key) }
  cache.set(key, entry)
  if (cache.size > 10) cache.delete(cache.keys().next().value)
  entry.names.catch(evict)
  setTimeout(evict, 30_000).unref()
  return entry.names
}

async function slackMentions({ target, query, request, scope }) {
  const match = conversation.exec(target)
  if (!match || match[1] === 'app' || (match[4] && match[4].replace('.', '') > match[3])) throw new Error('請確認 Slack 頻道網址。')
  const [, workspace, channel] = match
  const me = await request('/auth.test')
  if (me?.ok !== true || me.url !== 'https://' + workspace + '.slack.com/' || !person.test(me.user_id))
    throw new Error('這個 Slack 帳號不屬於此工作區。')
  const members = new Set()
  for await (const ids of pages(request, '/conversations.members?channel=' + channel + '&limit=200')) {
    for (const id of ids) if (typeof id === 'string' && person.test(id)) members.add(id)
  }
  if (!members.size) return []
  const key = scope && JSON.stringify([scope, workspace, channel, me.user_id])
  const names = await channelNames(request, members, key)
  const needle = query.trim().toLowerCase()
  return names.filter(user => user.search.includes(needle)).slice(0, 10).map(({ id, label, detail }) => ({ id, label, detail }))
}

module.exports = { slackMentions }
