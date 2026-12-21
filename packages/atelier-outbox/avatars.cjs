'use strict'
// Photos for the people 訊息匣 names: who a draft answers, and the account behind "我".
// Every answer comes from the local cache at once. Missing or old entries refresh in the background
// with the project's own connections, read-only, and a photo that cannot be confirmed stays an initial.
const { createHash } = require('node:crypto')
const { fromOutbox, fromCore, personOf } = require('./threads.cjs')

const HOUR = 3_600_000, DAY = 24 * HOUR
const FRESH = DAY, RETRY = HOUR, KEEP = 30 * DAY
const MAX_BYTES = 256 * 1024
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function check(ok) { if (!ok) throw new Error('Avatar unavailable') }

const slackMessage = /^https:\/\/([a-z0-9-]+\.slack\.com)\/archives\/([CDG][A-Z0-9]+)\/p(\d{10})(\d{6})(?:\?(?:[^#]*&)?thread_ts=(\d{10}\.\d{6}))?/
const slackHost = /^https:\/\/([a-z0-9-]+\.slack\.com)\//
const githubItem = /^https:\/\/github\.com\/([A-Za-z0-9-]+\/[A-Za-z0-9_.-]+)\/(?:pull|issues)\/([1-9]\d*)\/?(?:#(discussion_r|issuecomment-)([1-9]\d*))?/
const asanaTask = /^https:\/\/app\.asana\.com\/(?:0\/\d+|1\/\d+\/(?:project\/\d+\/)?task)\/([1-9]\d*)/

const words = name => String(name ?? '').normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []
/** Whether a draft's written name can be this account: one name's words all appear in the other. */
function sameName(a, b) {
  const x = words(a), y = words(b)
  if (!x.length || !y.length) return false
  return x.every(w => y.includes(w)) || y.every(w => x.includes(w)) || x.join('') === y.join('')
}

const types = [
  ['image/png', b => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))],
  ['image/jpeg', b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['image/gif', b => b.subarray(0, 4).toString('latin1') === 'GIF8'],
  ['image/webp', b => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP']
]

function createAvatars({ db, slackAccount, directAccount, isClosed = () => false, fetch = globalThis.fetch, now = Date.now, limit = 4 }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS outbox_avatars (person TEXT PRIMARY KEY, mime TEXT, data BLOB, checked INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS outbox_avatar_refs (
      ref TEXT PRIMARY KEY, project_id TEXT NOT NULL, person TEXT, checked INTEGER NOT NULL, retry INTEGER NOT NULL
    );
  `)
  let epoch = 0
  const queued = new Map()
  let active = 0

  async function json(url, token, init = {}) {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10_000), ...init,
      headers: { Authorization: 'Bearer ' + token, ...init.headers } })
    check(response.ok)
    return response.json()
  }
  async function slackCall(token, method, params) {
    const data = await json('https://slack.com/api/' + method, token, { method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() })
    check(data.ok === true)
    return data
  }
  const githubCall = (token, path) => json('https://api.github.com' + path, token)
  const asanaCall = async (token, path) => (await json('https://app.asana.com/api/1.0' + path, token)).data

  /** A Slack account needs users:read, or users.profile:read, to show a photo. */
  async function slackPerson(account, user) {
    check(/^[UW][A-Z0-9]+$/.test(user))
    let names = [], profile
    try {
      const { user: found } = await slackCall(account.token, 'users.info', { user })
      profile = found.profile || {}
      names = [found.real_name, found.name]
    } catch { profile = (await slackCall(account.token, 'users.profile.get', { user })).profile || {} }
    return { person: 'slack:' + account.teamId + ':' + user, url: profile.image_72,
      names: [...names, profile.real_name, profile.display_name] }
  }
  async function slackFace(ref) {
    const host = slackHost.exec(ref.target)?.[1]
    const account = host && await slackAccount(ref.projectId, host)
    if (!account?.token) return null
    if (ref.me) return slackPerson(account, account.userId)
    const [, , channel, seconds, micros, parent] = slackMessage.exec(ref.target) || []
    if (!channel) return null
    const ts = seconds + '.' + micros
    // A reply lookup also returns its thread's first message.
    const { messages } = await slackCall(account.token, 'conversations.replies',
      { channel, ts: parent || ts, oldest: ts, latest: ts, inclusive: 'true', limit: '2' })
    check(Array.isArray(messages))
    const authors = [ts, parent].map(at => at && messages.find(m => m.ts === at)?.user).filter(Boolean)
    // The other side of a 1:1 conversation is known without comparing names.
    if (channel[0] === 'D') {
      const other = authors.find(user => user !== account.userId)
      return other ? slackPerson(account, other) : null
    }
    for (const user of new Set(authors)) {
      const found = await slackPerson(account, user)
      if (found.names.some(name => sameName(name, ref.name))) return found
    }
    return null
  }

  const githubPerson = user => ({ person: 'github:' + user.id, url: user.avatar_url, names: [user.login, user.name] })
  async function githubFace(ref) {
    const account = await directAccount(ref.projectId, 'GitHub')
    if (!account?.token) return null
    if (ref.me) return githubPerson(await githubCall(account.token, '/user'))
    const [, repo, number, kind, id] = githubItem.exec(ref.target) || []
    if (!repo || /\/\.{1,2}$/.test(repo)) return null
    const path = kind === 'discussion_r' ? '/pulls/comments/' + id : kind ? '/issues/comments/' + id : '/issues/' + number
    const { user } = await githubCall(account.token, '/repos/' + repo + path)
    if (!user) return null
    if (sameName(user.login, ref.name)) return githubPerson(user)
    const full = await githubCall(account.token, '/users/' + encodeURIComponent(user.login))
    return sameName(full.name, ref.name) ? githubPerson(full) : null
  }

  const asanaPerson = user => ({ person: 'asana:' + user.gid, url: user.photo?.image_60x60, names: [user.name] })
  async function asanaFace(ref) {
    const account = await directAccount(ref.projectId, 'Asana')
    if (!account?.token) return null
    if (ref.me) return asanaPerson(await asanaCall(account.token, '/users/me?opt_fields=name,photo.image_60x60'))
    const task = asanaTask.exec(ref.target)?.[1]
    if (!task) return null
    const fields = ['created_by', 'assignee', 'followers'].flatMap(who => [who + '.name', who + '.photo.image_60x60'])
    const found = await asanaCall(account.token, '/tasks/' + task + '?opt_fields=' + fields.join(','))
    // Everyone who commented on a task follows it. Two people with a matching name prove neither.
    const people = new Map([found.created_by, found.assignee, ...found.followers || []].filter(Boolean).map(user => [user.gid, user]))
    const matches = [...people.values()].filter(user => sameName(user.name, ref.name))
    return matches.length === 1 ? asanaPerson(matches[0]) : null
  }
  const lookups = { slack: slackFace, github: githubFace, asana: asanaFace }

  /** Photo bytes without any credential: the URL came from the service, the image host never sees a token. */
  async function download(address) {
    const url = new URL(address)
    check(url.protocol === 'https:' && !url.port && !url.username && /\.[a-z]{2,}$/i.test(url.hostname) && !/\.(?:local|localhost|internal)$/i.test(url.hostname))
    if (/(?:^|\.)githubusercontent\.com$/.test(url.hostname)) url.searchParams.set('s', '72')
    const response = await fetch(url.href, { redirect: 'error', signal: AbortSignal.timeout(10_000) })
    check(response.ok && !(Number(response.headers.get('content-length')) > MAX_BYTES))
    const data = Buffer.from(await response.arrayBuffer())
    check(data.length && data.length <= MAX_BYTES)
    const mime = types.find(([, matches]) => matches(data))?.[0]
    check(mime)
    return { mime, data }
  }

  const imageRow = person => db.prepare('SELECT mime,data,checked FROM outbox_avatars WHERE person=?').get(person)
  const refRow = ref => db.prepare('SELECT person,checked,retry FROM outbox_avatar_refs WHERE ref=?').get(ref.id)
  const downloads = new Map()
  async function saveImage({ person, url }) {
    const old = imageRow(person)
    if (old?.mime && old.checked > now() - FRESH) return
    if (!downloads.has(person)) downloads.set(person, (url ? download(url) : Promise.resolve({ mime: null, data: null }))
      .finally(() => downloads.delete(person)))
    const image = await downloads.get(person)
    if (isClosed()) return
    db.prepare(`INSERT INTO outbox_avatars(person,mime,data,checked) VALUES(?,?,?,?)
      ON CONFLICT(person) DO UPDATE SET mime=excluded.mime,data=excluded.data,checked=excluded.checked`).run(person, image.mime, image.data, now())
  }
  async function refresh(ref) {
    const started = epoch
    const current = () => !isClosed() && started === epoch
    const save = (person, wait) => db.prepare(`INSERT INTO outbox_avatar_refs(ref,project_id,person,checked,retry) VALUES(?,?,?,?,?)
      ON CONFLICT(ref) DO UPDATE SET person=excluded.person,checked=excluded.checked,retry=excluded.retry`)
      .run(ref.id, ref.projectId, person, now(), now() + wait)
    try {
      const found = await lookups[ref.source](ref)
      if (!current()) return
      if (!found) return void save(null, RETRY)
      check(/^\w+:[\w:]+$/.test(found.person) && !/undefined|null/.test(found.person))
      let wait = FRESH
      try { await saveImage(found) } catch { wait = RETRY }
      if (current()) save(found.person, wait)
    } catch {
      // Keep the photo already confirmed for this person; transport errors may carry credentials, so none is logged.
      if (current()) save(refRow(ref)?.person ?? null, RETRY)
    }
  }
  function pump() {
    for (const [id, ref] of queued) {
      if (active >= limit) return
      if (ref.running) continue
      ref.running = true; active++
      // A refresh that cannot write its result ends here; the next request asks again.
      void refresh(ref).catch(() => {}).finally(() => { active--; queued.delete(id); if (!isClosed()) pump() })
    }
  }

  function refs(items, core) {
    const wanted = []
    for (const d of [...items.map(fromOutbox), ...core.map(fromCore)]) {
      if (!lookups[d.source] || typeof d.target !== 'string') continue
      const name = personOf(d.recipient)
      if (name) wanted.push({ key: d.key, role: 'who', id: hash([d.projectId, d.source, d.target, name]), projectId: d.projectId, source: d.source, target: d.target, name })
      if (d.state === 'sent') {
        const scope = d.source === 'slack' ? slackHost.exec(d.target)?.[1] ?? '' : ''
        wanted.push({ key: d.key, role: 'me', id: hash([d.projectId, d.source, scope, true]), projectId: d.projectId, source: d.source, target: d.target, me: true })
      }
    }
    return wanted
  }
  return {
    /** Who each draft shows and the photos known now; `pending` asks the view to look again shortly. */
    list(items, core = []) {
      const people = {}, images = {}
      let pending = false
      const at = now()
      for (const ref of refs(items, core)) {
        const row = refRow(ref)
        if (!row || row.retry <= at) {
          if (!queued.has(ref.id)) queued.set(ref.id, { ...ref, running: false })
          pending = true
        }
        if (!row?.person) continue
        if (!(row.person in images)) {
          const image = imageRow(row.person)
          images[row.person] = image?.mime ? 'data:' + image.mime + ';base64,' + Buffer.from(image.data).toString('base64') : null
        }
        if (images[row.person]) people[ref.key] = { ...people[ref.key], [ref.role]: row.person }
      }
      for (const person of Object.keys(images)) if (!images[person]) delete images[person]
      db.prepare('DELETE FROM outbox_avatar_refs WHERE checked<?').run(at - KEEP)
      db.prepare('DELETE FROM outbox_avatars WHERE checked<?').run(at - KEEP)
      pump()
      return { people, images, pending }
    },
    /** A changed connection can mean another account or new permissions: look everyone up again. */
    reset(projectId) {
      epoch++
      db.prepare('DELETE FROM outbox_avatar_refs WHERE project_id=?').run(projectId)
    }
  }
}

module.exports = { createAvatars, sameName }
