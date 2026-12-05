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

async function readIssues(network, key, ids) {
  let response
  try {
    response = await network(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { 'content-type': 'application/json', authorization: key },
      body: JSON.stringify({ query: issueQuery, variables: { ids, first: ids.length } })
    })
  } catch { return { error: 'network' } }
  if (response.status === 401 || response.status === 403) return { error: 'auth' }

  let payload
  try { payload = await response.json() }
  catch { return { error: 'http_' + response.status } }
  if (payload?.errors?.length) {
    const code = payload.errors[0]?.extensions?.code
    if (code === 'RATELIMITED') return { error: 'rate_limited' }
    if (['AUTHENTICATION_ERROR', 'FORBIDDEN', 'UNAUTHENTICATED'].includes(code)) return { error: 'auth' }
    return { error: 'graphql_error' }
  }
  if (!response.ok || !payload?.data) return { error: 'http_' + response.status }
  const nodes = payload.data?.issues?.nodes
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

function activate(context) {
  context.quickLinks.registerStatusProvider('linear', readStatuses)
}

module.exports = { activate }
