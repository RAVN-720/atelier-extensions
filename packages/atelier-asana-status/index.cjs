'use strict'

const api = 'https://app.asana.com/api/1.0/tasks/'
const invalid = { error: 'invalid_response' }
const incomplete = { state: 'todo', stateLabel: 'Incomplete' }
const blocked = { state: 'blocked', stateLabel: 'Blocked' }
const completed = { state: 'done', stateLabel: 'Completed' }

async function get(network, url, key) {
  let response
  try {
    response = await network(url, {
      redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { authorization: 'Bearer ' + key }
    })
  } catch { return { error: 'network' } }
  if (response.status === 401 || response.status === 403) return { error: 'auth' }
  if (response.status === 404) return { error: 'not_found' }
  if (response.status === 429) return { error: 'rate_limited' }
  if (!response.ok) return { error: 'http_' + response.status }
  try {
    const payload = await response.json()
    return payload && Object.hasOwn(payload, 'data') ? payload : invalid
  } catch { return invalid }
}

async function readTask(network, gid, key) {
  const task = await get(network, api + gid + '?opt_fields=completed', key)
  if (task.error) return task
  if (task.data?.gid !== gid || typeof task.data.completed !== 'boolean') return invalid
  if (task.data.completed) return completed

  const url = new URL(api + gid + '/dependencies?opt_fields=completed&limit=100')
  const seen = new Set()
  for (;;) {
    const page = await get(network, url.toString(), key)
    if (page.error) return page
    if (!Array.isArray(page.data)) return invalid
    if (page.data.some(dependency => dependency?.completed === false)) return blocked
    if (!page.data.every(dependency => dependency?.completed === true)) return invalid
    if (page.next_page === null) return incomplete
    const offset = page.next_page?.offset
    if (typeof offset !== 'string' || !offset || seen.has(offset)) return invalid
    seen.add(offset)
    url.searchParams.set('offset', offset)
  }
}

async function readStatuses({ targets, fetch: network, apiKeyFor }) {
  const results = new Map()
  for (const { url, externalId, projectId } of targets) {
    if (typeof externalId !== 'string' || !/^\d+$/.test(externalId)) {
      results.set(url, { error: 'unsupported_issue_id' })
      continue
    }
    const key = apiKeyFor(projectId)
    results.set(url, key ? await readTask(network, externalId, key) : { error: 'missing_api_key' })
  }
  return results
}

exports.activate = context => context.quickLinks.registerStatusProvider('asana', readStatuses)
