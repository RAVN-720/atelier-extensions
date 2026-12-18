'use strict'

const endpoint = 'https://api.linear.app/graphql'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const batchSize = 50
const issueQuery = 'query($ids:[ID!]!,$first:Int!){issues(filter:{id:{in:$ids}},first:$first,includeArchived:true){nodes{id state{name type}}}}'

function issueState(type, name) {
  const label = typeof name === 'string' ? name : ''
  switch (type) {
    case 'triage':
    case 'backlog': return 'backlog'
    case 'unstarted': return 'todo'
    case 'started': return /review/i.test(label) ? 'in_review' : 'in_progress'
    case 'completed': return 'done'
    case 'canceled': return /duplicate/i.test(label) ? 'duplicate' : 'canceled'
    default: return null
  }
}

async function graphql(network, key, query, variables, signal) {
  let response
  try {
    response = await network(endpoint, {
      method: 'POST', redirect: 'error', signal,
      headers: { 'content-type': 'application/json', authorization: key },
      body: JSON.stringify({ query, variables })
    })
  } catch { return { error: 'network' } }
  if (response.status === 404) return { error: 'http_404' }
  if (response.status === 401 || response.status === 403) return { error: 'auth' }

  let payload
  try { payload = await response.json() }
  catch { return { error: 'http_' + response.status } }
  if (payload?.errors?.length) {
    const code = payload.errors[0]?.extensions?.code
    if (code === 'NOT_FOUND' || code === 'ENTITY_NOT_FOUND') return { error: 'not_found' }
    if (code === 'RATELIMITED') return { error: 'rate_limited' }
    if (['AUTHENTICATION_ERROR', 'FORBIDDEN', 'UNAUTHENTICATED'].includes(code)) return { error: 'auth' }
    return { error: 'graphql_error' }
  }
  if (!response.ok || !payload?.data) return { error: 'http_' + response.status }
  return { data: payload.data }
}

async function readIssues(network, key, ids) {
  const result = await graphql(network, key, issueQuery, { ids, first: ids.length }, AbortSignal.timeout(30_000))
  if (result.error) return result
  const nodes = result.data.issues?.nodes
  const found = new Map()
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (typeof node?.id === 'string' && node.state) found.set(node.id.toLowerCase(), node.state)
  }
  return { found }
}

async function readStatuses({ targets, fetch: network, apiKeyFor }) {
  const reads = new Map()
  const byKey = new Map()
  for (const target of targets) {
    if (typeof target.externalId !== 'string' || !uuid.test(target.externalId)) {
      reads.set(target.url, { error: 'unsupported_issue_id' })
      continue
    }
    const key = apiKeyFor(target.projectId)
    if (!key) {
      reads.set(target.url, { error: 'missing_api_key' })
      continue
    }
    const group = byKey.get(key)
    if (group) group.push(target)
    else byKey.set(key, [target])
  }

  for (const [key, group] of byKey) {
    for (let offset = 0; offset < group.length; offset += batchSize) {
      const batch = group.slice(offset, offset + batchSize)
      const result = await readIssues(network, key, batch.map(target => target.externalId))
      for (const target of batch) {
        if (result.error) {
          reads.set(target.url, { error: result.error })
          continue
        }
        const state = result.found.get(target.externalId.toLowerCase())
        const mapped = state ? issueState(state.type, state.name) : null
        reads.set(target.url, mapped
          ? { state: mapped, stateLabel: String(state.name) }
          : { error: state ? 'unknown_state' : 'not_found' })
      }
    }
  }
  return reads
}

const watchQuery = `query($issue:String!, $filter:CommentFilter, $first:Int, $last:Int, $before:String, $root:String, $thread:Boolean!) {
  viewer { id }
  comment(id:$root) @include(if:$thread) { id archivedAt parent { id } issue { identifier } }
  issue(id:$issue) {
    identifier
    comments(orderBy:createdAt, first:$first, last:$last, before:$before, filter:$filter) {
      pageInfo { hasPreviousPage startCursor }
      nodes { id createdAt url body parent { id } botActor { id } user { id displayName } }
    }
  }
}`

// The host validates the whole batch. Never let one unsafe link invalidate
// other comments, or remove the thread evidence from a valid permalink.
function commentUrl(url, id) {
  if (typeof url !== 'string' || url.length > 1024 || !/^https:\/\/linear\.app\/[^\s?#\\]+(?:#comment-(?:[a-f0-9-]{36}|[a-z0-9_-]{1,32}))?$/i.test(url)) return
  if (!url.includes('#') || url.endsWith('#comment-' + id) || /#comment-[a-z0-9_-]{1,32}$/i.test(url)) return url
}

const overlapStart = at => Math.max(0, at - 86400000)
const validTime = at => Number.isSafeInteger(at) && at >= 0 && Number.isFinite(new Date(at).getTime())
const validPosition = p => validTime(p?.at) && typeof p.id === 'string' && (uuid.test(p.id) || p.id === '')
const later = (a, b) => a.at > b.at || (a.at === b.at && a.id > b.id)
const validPage = value => typeof value === 'string' && value.length > 0 && JSON.stringify(value).length <= 600

function parseCursor(value) {
  if (value == null) return null
  const cursor = JSON.parse(value)
  if (!validPosition(cursor) || (cursor.from !== undefined && (!validTime(cursor.from) || cursor.from > cursor.at)) ||
      (cursor.seen !== undefined && (!Array.isArray(cursor.seen) || !cursor.seen.every(id => typeof id === 'string' && uuid.test(id)))) ||
      (cursor.before !== undefined && !validPage(cursor.before)) ||
      (cursor.resume !== undefined && !validPosition(cursor.resume))) throw Error('Invalid Linear cursor')
  // Empty ID sets the caller's explicit start. Upgrade a legacy high-water
  // cursor with one day of overlap, including lower IDs at the same instant.
  cursor.from ??= cursor.id ? overlapStart(cursor.at) : cursor.at
  cursor.seen ??= cursor.id ? [cursor.id] : []
  return cursor
}

function commentsBatch({ nodes, pageInfo }, viewerId, root, cursor) {
  const events = []
  let bytes = 2
  const comments = nodes.map(node => ({ ...node, at: Date.parse(node.createdAt) }))
    .filter(node => uuid.test(node.id) && validTime(node.at) && node.at >= (cursor?.from ?? 0) &&
      (!root || node.id === root || node.parent?.id === root))
    .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
  if (!comments.length && !cursor) return { events, cursor: null }
  // Keep a fixed lower bound. The largest timestamp is diagnostic, never
  // proof that all earlier replies are already visible.
  const from = cursor?.from ?? (nodes.length === 100 ? overlapStart(comments[0].at) : 0)
  const next = { at: cursor?.at ?? from, id: cursor?.id ?? '', from }
  const seen = new Set(cursor?.seen)
  for (const { id, at, user, botActor, body, url } of comments) {
    if (seen.has(id) || (cursor?.resume && !later({ id, at }, cursor.resume))) continue
    if (user?.id && user.id !== viewerId && !botActor && typeof user.displayName === 'string' &&
        user.displayName.trim() && user.displayName.length <= 200 && !user.displayName.includes('\0')) {
      const summary = typeof body === 'string' ? body.replaceAll('\0', '').slice(0, 4000) : ''
      const event = { id, at, author: user.displayName, summary: summary.trim() ? summary : '[attachment]' }
      const link = commentUrl(url, id)
      if (link) event.url = link
      const size = Buffer.byteLength(JSON.stringify(event)) + (events.length ? 1 : 0)
      if (events.length === 100 || bytes + size > 200 * 1024) {
        const last = events.at(-1)
        next.resume = { at: last.at, id: last.id }
        next.before = cursor?.before
        break
      }
      bytes += size
      events.push(event)
      seen.add(id)
      if (later({ at, id }, next)) Object.assign(next, { at, id })
    }
  }
  // Drain dense ranges one page per poll, then scan again for late data.
  // Keep the cursor below 2048 characters. The host's unique source ID
  // constraint covers replays outside this small recent-ID cache.
  if (cursor && !next.resume && pageInfo?.hasPreviousPage) {
    if (!validPage(pageInfo.startCursor)) return { error: 'unavailable' }
    next.before = pageInfo.startCursor
  }
  next.seen = [...seen].slice(-28)
  return { events, cursor: JSON.stringify(next) }
}

async function readComments(input) {
  const { projectId, target, signal } = input
  if (!projectId || typeof target !== 'string') return { error: 'denied' }
  const [issue, rootId, ...extra] = target.split('.')
  const root = rootId?.toLowerCase()
  if (!/^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(issue) || (root !== undefined && !uuid.test(root)) || extra.length) return { error: 'denied' }
  let key, cursor
  try {
    key = input.apiKeyFor?.()
    cursor = parseCursor(input.cursor)
  } catch { return { error: 'denied' } }
  if (!key) return { error: 'denied' }

  const filter = {}
  if (root) filter.or = [{ id: { eq: root } }, { parent: { id: { eq: root } } }]
  if (cursor) filter.createdAt = { gte: new Date(cursor.from).toISOString() }
  const deadline = AbortSignal.timeout(10_000)
  const result = await graphql(fetch, key, watchQuery, { issue, filter, thread: !!root, root, ...(cursor ? { last: 100, before: cursor.before } : { first: 100 }) },
    signal ? AbortSignal.any([signal, deadline]) : deadline)
  if (result.error === 'auth') return { error: 'denied' }
  if (result.error === 'http_404' || result.error === 'not_found' || result.data?.issue === null) return { error: 'missing' }
  const { viewer, issue: record, comment } = result.data ?? {}
  if (!viewer?.id || !Array.isArray(record?.comments?.nodes)) return { error: 'unavailable' }
  if (record.identifier !== issue) return { error: 'missing' }
  if (root && (comment?.id !== root || comment.issue?.identifier !== issue || comment.parent || comment.archivedAt)) {
    return { error: 'missing' }
  }
  return commentsBatch(record.comments, viewer.id, root, cursor)
}

function activate(context) {
  context.quickLinks.registerStatusProvider('linear', readStatuses)
  // V1 passes the same frozen input to both methods. Cache only that poll's
  // sanitized result, never its credential. A transient error must reach read
  // so the host backs off rather than permanently disabling the watch.
  const polls = new WeakMap()
  context.features.register('watch-linear', {
    contractVersion: 1,
    async authorize(input) {
      const batch = await readComments(input)
      if (batch.error === 'denied') return false
      polls.set(input, batch)
      return true
    },
    async read(input) {
      const batch = polls.get(input)
      polls.delete(input)
      return batch ?? readComments(input)
    }
  })
}

module.exports = { activate }
