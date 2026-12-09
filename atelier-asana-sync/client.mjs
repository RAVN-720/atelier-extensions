const api = 'https://app.asana.com/api/1.0'

export function asanaClient(token, network = fetch) {
  if (!token) throw new Error('Missing project Asana credential')
  async function read(path, query) {
    if (!/^\/[a-zA-Z0-9/_-]+$/.test(path)) throw new Error('Invalid Asana API path')
    const url = new URL(api + path)
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value != null) url.searchParams.set(key, String(value))
    }
    const response = await network(url, {
      redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { authorization: `Bearer ${token}` }
    })
    if (!response.ok) throw Object.assign(new Error(`Asana GET returned HTTP ${response.status}`), { status: response.status })
    const body = await response.json()
    if (!body || !Object.hasOwn(body, 'data')) throw new Error('Invalid Asana response')
    return body
  }
  return {
    get: async (path, query) => (await read(path, query)).data,
    async list(path, query) {
      const items = [], offsets = new Set()
      let offset
      do {
        const page = await read(path, { limit: 100, ...query, offset })
        if (!Array.isArray(page.data)) throw new Error('Invalid Asana page')
        items.push(...page.data)
        if (page.next_page == null) break
        offset = page.next_page.offset
        if (typeof offset !== 'string' || !offset || offsets.has(offset)) throw new Error('Invalid Asana pagination cursor')
        offsets.add(offset)
      } while (offset)
      return items
    }
  }
}

export function daemonClient(env, network = fetch) {
  const base = new URL(env.ATELIER_DAEMON_URL || env.ATELIER_URL || `http://127.0.0.1:${env.ATELIER_PORT || 8787}`)
  if (!['127.0.0.1', '[::1]', 'localhost'].includes(base.hostname) || !['http:', 'https:'].includes(base.protocol)) {
    throw new Error('The sync must run against the local daemon')
  }
  return async (path, input) => {
    const response = await network(new URL('/call', base), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10 * 60_000),
      headers: {
        'content-type': 'application/json',
        'x-atelier-agent-run': '1',
        ...(env.ATELIER_TOKEN ? { authorization: `Bearer ${env.ATELIER_TOKEN}` } : {})
      },
      body: JSON.stringify({ path, input })
    })
    if (!response.ok) throw new Error(`Atelier ${path} returned HTTP ${response.status}`)
    const body = await response.json()
    if (body.ok !== true) throw new Error(`Atelier ${path} failed`)
    return body.result
  }
}
