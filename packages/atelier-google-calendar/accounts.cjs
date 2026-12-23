'use strict'

const { createHash } = require('node:crypto')
const tag = value => createHash('sha256').update(value).digest('hex').slice(0, 32)
const INDEX = 'accounts.json'
const DEFAULT = 'default'
const CHANGED = '連線已變更，請重新整理。'
const UNKNOWN_OWNER = '無法確認這是原本的 Google 帳號，請從帳號列表新增連線。'
const DESTINATION = '請到設定選擇時間盒的寫入帳號。'

// Keep existing artifacts and untagged Timebox event IDs bound to the original account.
// Other accounts each have their own provider, state, session and managed calendar.
function createDirectory(storage, time, ws, createProvider, Failure) {
  const original = createProvider(storage, time, ws)
  const entries = new Map([[DEFAULT, original]])
  const invalid = message => { throw new Failure(message) }
  const mount = id => {
    if (!/^[a-f0-9]{32}$/.test(id)) invalid(CHANGED)
    if (!entries.has(id)) {
      const scoped = { vault: storage.vault }
      for (const op of ['exists', 'read', 'write', 'remove', 'displayPath'])
        scoped[op] = (key, ...args) => storage[op](id + '.' + key, ...args)
      entries.set(id, createProvider(scoped, time, ws))
    }
    return entries.get(id)
  }
  const owner = original.account.read()?.account
  let index = storage.exists(INDEX) ? JSON.parse(storage.read(INDEX))
    : { version: 1, owner: owner ? tag(owner) : null, ids: [], writer: DEFAULT }
  if (index.version !== 1 || !Array.isArray(index.ids)) invalid(CHANGED)
  for (const id of index.ids) mount(id)
  const save = patch => {
    const next = { ...index, ...patch }
    storage.write(INDEX, JSON.stringify(next))
    index = next
  }

  const active = () => [...entries].filter(([, entry]) => entry.provider.status().connected)
  const linked = () => active().map(([, entry]) => entry.account.read()).filter(Boolean)
  const get = id => {
    const entry = entries.get(id)
    if (!entry?.provider.status().connected) invalid(CHANGED)
    return entry
  }
  const status = () => ({
    connections: active().map(([id, entry]) => ({
      ...entry.account.status(), id, write: index.writer === id, selectedCount: entry.account.count(),
    }))
  })

  // A pasted grant has no account.json. Calendar visibility does not prove
  // identity (another user can have write access to a shared calendar).
  async function clientOwner() {
    if (index.clientOwner) return index.clientOwner
    if (original.account.status().kind !== 'client') return null
    const { fresh } = await original.loadSources()
    const primary = fresh?.find(row => row.primary)?.id
    return primary ? tag(primary.toLowerCase()) : null
  }

  let linking = null
  async function link({ id, credential, add }) {
    const broker = typeof credential === 'string' && ws.oauth.connection(credential)
    const email = broker?.account?.toLowerCase()
    const reject = (message = CHANGED) => {
      if (broker && linking !== credential && !linked().some(row => row.credential === credential)) ws.credentials.release(credential)
      invalid(message)
    }
    if (!email || broker.provider !== 'google' || linking) reject()
    const key = tag(email)
    const existing = active().find(([, entry]) => entry.account.read()?.account === email)
    const legacy = original.account.status().kind === 'client'
    // The old link command explicitly migrated a pasted grant. Adding from the list
    // keeps the client connection unless the person selected it for migration.
    // A disconnected slot with only state.json can still own untagged
    // Timebox event IDs. An unrelated new account always gets a new prefix.
    const used = original.account.used() || storage.exists('state.json') || index.clientOwner
    const useOriginal = index.owner === key || (!index.owner && (legacy ? !add : !used || index.clientOwner === key))
    const slot = existing?.[0] ?? (useOriginal ? DEFAULT : key)
    if (id !== undefined && (id !== slot || !entries.get(id)?.provider.status().connected)) reject()
    if (linked().some(row => row.credential === credential && row.account !== email)) reject()
    linking = credential
    try {
      if (slot === DEFAULT && legacy) {
        const before = original.generation()
        const identity = await clientOwner()
        if (identity !== key || before !== original.generation()) {
          linking = null
          reject(UNKNOWN_OWNER)
        }
      }
      const entry = slot === DEFAULT ? original : mount(slot)
      if (slot !== DEFAULT && !index.ids.includes(slot)) {
        // Persist the storage prefix before writing a grant so a crash cannot orphan it.
        save({ ids: [...index.ids, slot] })
      }
      const result = await entry.account.link({ credential, expectedAccount: email })
      if (slot === DEFAULT && index.owner !== key) save({ owner: key })
      return { ...result, id: slot }
    } finally {
      linking = null
    }
  }

  function disconnect(id) {
    const connections = active()
    if (id === undefined && connections.length > 1) invalid('請選擇要移除的帳號。')
    const key = id ?? connections[0]?.[0] ?? DEFAULT
    const entry = id === undefined ? entries.get(key) : get(key)
    // Reserve the legacy slot before erasing its identity. Never adopt its previous
    // calendar or untagged event ids for a newly added, unrelated account.
    if (key === DEFAULT) {
      const account = entry.account.read()?.account
      if (account && (!storage.exists(INDEX) || index.owner !== tag(account))) save({ owner: tag(account) })
    }
    entry.provider.disconnect()
    return entry.account.status()
  }

  // Read access is additive. One failed grant must not hide other accounts' meetings.
  async function busyEvents(date) {
    const rows = active()
    const generations = rows.map(([, entry]) => entry.generation())
    const results = await Promise.allSettled(rows.map(([, entry]) => entry.busy(date)))
    const events = new Map()
    if (!results.some(result => result.status === 'fulfilled')) throw results[0]?.reason ?? new Failure(CHANGED)
    for (const [i, result] of results.entries()) {
      if (result.status !== 'fulfilled') continue
      const [slot, entry] = rows[i]
      if (entry.generation() !== generations[i] || !entry.provider.status().connected) continue
      for (const copy of result.value) {
        const id = slot === DEFAULT ? copy.id : copy.id + '~' + slot
        const key = copy.dedupeKey.startsWith('uid:') ? copy.dedupeKey : slot + ':' + copy.dedupeKey
        const previous = events.get(key)
        if (!previous) events.set(key, { ...copy, id })
        else if (!previous.titled && copy.titled) Object.assign(previous, { title: copy.title, titled: true })
      }
    }
    return [...events.values()].map(({ id, title, start, end }) => ({ id, title, start, end }))
      .sort((a, b) => a.start - b.start || a.end - b.end)
  }

  // The Timebox host has one flat calendar picker. Only the settings view sees
  // provider-local ids. Opaque ids keep even long Google IDs within the host limit.
  // Timebox submits the entire selection. Bind its ids to the visible roster
  // so clearing a box from an older picker cannot deselect an unseen account.
  const selectionId = (roster, slot, id) => tag(roster + '\n' + slot + '\n' + id)
  let listedRoster
  function flatten(groups, roster) {
    const usable = groups.some(group => group.sources.state === 'connected')
    return {
      state: usable ? 'connected' : 'needs_reauth',
      error: groups.map(g => g.sources.error).find(Boolean) ?? null,
      calendars: groups.flatMap(({ slot, label, sources }) => sources.calendars.map(calendar => ({
        ...calendar, id: selectionId(roster, slot, calendar.id), name: label + ' · ' + calendar.name
      })))
    }
  }
  async function calendars(input) {
    const rows = active()
    if (!rows.length || (rows.length === 1 && rows[0][0] === DEFAULT)) {
      if (input !== undefined && listedRoster && listedRoster !== DEFAULT) invalid(CHANGED)
      const result = await (input === undefined ? original.provider.listSources() : original.provider.selectCalendars(input))
      listedRoster = DEFAULT
      return result
    }
    const ids = input === undefined ? null : original.calendarIdsInput(input?.calendarIds)
    const groups = await Promise.all(rows.map(async ([slot, entry]) => {
      const before = entry.generation()
      const { sources, fresh } = await entry.loadSources()
      if (before !== entry.generation()) invalid(CHANGED)
      return { slot, entry, before, label: entry.account.read()?.account ?? 'OAuth', sources, fresh }
    }))
    const roster = tag(JSON.stringify(groups.map(g => [g.slot, !!g.fresh])))
    if (ids) {
      if (!ids.length && listedRoster !== roster) invalid(CHANGED)
      const known = new Set()
      for (const group of groups) {
        if (!group.fresh) invalid(group.sources.error ?? CHANGED)
        if (group.before !== group.entry.generation()) invalid(CHANGED)
        for (const c of group.fresh) known.add(selectionId(roster, group.slot, c.id))
      }
      if (ids.some(id => !known.has(id))) invalid(CHANGED)
      for (const group of groups) {
        const selected = group.fresh.filter(c => ids.includes(selectionId(roster, group.slot, c.id))).map(c => c.id)
        group.sources = group.entry.saveSelection(group.fresh, selected)
      }
    }
    listedRoster = roster
    return flatten(groups, roster)
  }

  async function route(eventId, method, ...args) {
    const match = typeof eventId === 'string' && /^g:([a-f0-9]{32}):(.+)$/.exec(eventId)
    const slot = match ? match[1] : DEFAULT
    const source = get(slot).provider.source()
    if (!source) invalid(CHANGED)
    const result = await source[method](match ? match[2] : eventId, ...args)
    // Timebox recreates a missing block on the default writer. Never allow a
    // missing event from a different account to migrate silently on update.
    if (result === 'not_found' && slot !== index.writer) invalid(CHANGED)
    return result
  }
  const provider = {
    startAuth(input) {
      if (index.owner) invalid('請從設定連接 Google 帳號。')
      return original.provider.startAuth(input)
    },
    async connect(input) {
      if (index.owner) invalid('請從設定連接 Google 帳號。')
      if (linking) invalid(CHANGED)
      linking = true
      try {
        const before = original.generation()
        return await original.provider.connect(input, async primary => {
          const key = tag(primary.toLowerCase())
          if ((original.account.used() || index.clientOwner) && await clientOwner() !== key) invalid(UNKNOWN_OWNER)
          if (before !== original.generation() || index.ids.includes(key)) invalid(CHANGED)
          // Persist before creating the calendar, including a retry after a vault failure.
          save({ clientOwner: key })
        })
      } finally {
        linking = null
      }
    },
    status() {
      const rows = active()
      const writer = rows.find(([id]) => id === index.writer)
      if (writer) return writer[1].provider.status()
      if (rows.length) return { ...rows[0][1].provider.status(), calendarId: null, lastError: DESTINATION }
      return original.provider.status()
    },
    source() {
      if (!active().some(([, entry]) => entry.provider.source())) return null
      return {
        kind: 'google', displayName: 'Google 日曆', busyEvents,
        async createBlock(block) {
          const slot = index.writer
          const source = entries.get(slot)?.provider.source()
          if (!source) invalid(DESTINATION)
          const remoteId = await source.createBlock(block)
          return slot === DEFAULT ? remoteId : 'g:' + slot + ':' + remoteId
        },
        async updateBlock(id, block) { return route(id, 'updateBlock', block) },
        async removeBlock(id) { return route(id, 'removeBlock') }
      }
    },
    listSources: () => calendars(),
    selectCalendars: input => calendars(input),
    disconnect() { disconnect(); return provider.status() }
  }

  return {
    provider, linked,
    dispose() { for (const entry of entries.values()) entry.dispose() },
    async validateDestination(account, calendarId) {
      const target = active().find(([, entry]) => entry.account.read()?.account === account)
      if (!target) invalid(CHANGED)
      const { fresh } = await target[1].loadSources()
      if (!fresh?.some(calendar => calendar.id === calendarId && calendar.writable)) invalid('請選擇可寫入的日曆。')
    },
    commands: {
      status: ({ all }) => all ? status() : original.account.status(),
      link,
      disconnect: ({ id }) => disconnect(id),
      async sources({ id }) {
        const { fresh, sources } = await get(id).loadSources()
        return { ...sources, stale: !fresh }
      },
      select: ({ id, calendarIds }) => get(id).provider.selectCalendars({ calendarIds }),
      destination({ id }) {
        if (get(id).account.status().state !== 'connected') invalid(CHANGED)
        save({ writer: id })
      }
    }
  }
}

module.exports = { createDirectory }
