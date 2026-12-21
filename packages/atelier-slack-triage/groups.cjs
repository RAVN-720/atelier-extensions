'use strict'
const { api, assertOrigin } = require('./slack.cjs')
const { createMentions } = require('./mentions.cjs')

const refreshAfter = 3600000
/** Slack's search allows about 20 calls a minute for every reader together. */
const perTurn = 2
const turn = 60000

/**
 * Messages that tag a user group the connected person belongs to. Membership is
 * read from Slack every hour. Each group has its own search cursor, and the
 * groups take turns so many memberships do not use up the search limit.
 */
function createGroupMentions({ fetch: request = globalThis.fetch, now = Date.now, ...options }) {
  const { userToken, verify, teamId, userId, url } = options
  const controller = new AbortController(),
    { signal } = controller
  const readers = new Map()
  let timer,
    inflight,
    loadedAt = null,
    error = null
  async function refresh() {
    if (loadedAt !== null && now() - loadedAt < refreshAfter) return
    if (verify) await verify()
    if (signal.aborted) return
    const data = await api(request, userToken, 'usergroups.list', { include_users: 'true' }, signal)
    if (signal.aborted) return
    assertOrigin(data, teamId, url)
    const mine = new Set(
      (data.usergroups || [])
        .filter(
          (g) =>
            /^S[A-Z0-9]+$/.test(g.id) &&
            !g.date_delete &&
            (!g.team_id || g.team_id === teamId) &&
            g.users?.includes(userId),
        )
        .map((g) => g.id),
    )
    for (const [id, reader] of readers)
      if (!mine.has(id)) {
        reader.stop()
        readers.delete(id)
      }
    for (const id of mine)
      if (!readers.has(id)) readers.set(id, createMentions({ ...options, fetch: request, now, group: id }))
    loadedAt = now()
  }
  async function read(count) {
    try {
      await refresh()
      error = null
    } catch (e) {
      error = e.message
      // A known membership keeps working while Slack cannot be asked again.
      if (!readers.size) return
    }
    for (const [id, reader] of [...readers].slice(0, count)) {
      if (signal.aborted) return
      await reader.poll()
      readers.delete(id)
      readers.set(id, reader)
    }
  }
  function poll(count = Infinity) {
    if (!inflight)
      inflight = read(count).finally(() => {
        inflight = null
      })
    return inflight
  }
  function start() {
    if (timer || signal.aborted) return
    timer = setInterval(() => void poll(perTurn), turn)
    timer.unref()
    void poll(perTurn)
  }
  function stop() {
    controller.abort()
    clearInterval(timer)
    for (const reader of readers.values()) reader.stop()
  }
  return {
    start,
    stop,
    poll,
    ids: () => [...readers.keys()],
    status: () => ({ error: error || [...readers.values()].map((r) => r.status().error).find(Boolean) || null }),
  }
}

module.exports = { createGroupMentions }
