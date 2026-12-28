'use strict'

// Only derive API paths from an inbox item's GitHub permalink. Never follow redirects or fetch pagination URLs.
const link = /^https:\/\/github\.com\/([a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+)\/(pull|issues)\/([1-9]\d*)\/?(?:#(?:issuecomment-[1-9]\d*|pullrequestreview-[1-9]\d*|discussion_r([1-9]\d*)))?$/
function githubPlace(target) {
  const match = typeof target === 'string' && link.exec(target)
  if (!match || /\/\.{1,2}$/.test(match[1])) return null
  const [, repo, type, number, thread] = match
  if (type === 'issues' && /#(?:discussion_r|pullrequestreview-)/.test(target)) return null
  return { repo, type, number, thread }
}

function unavailable(status) {
  const error = new Error('目前無法讀取 GitHub 留言，請再試一次。')
  if (Number.isInteger(status)) error.status = status
  return error
}

async function readGithub({ target, token, userId, fetch = globalThis.fetch }) {
  const where = githubPlace(target)
  if (!where || !token) throw unavailable()
  const { repo, type, number, thread } = where
  const base = 'https://github.com/' + repo + '/' + type + '/' + number
  const root = '/repos/' + repo
  const pull = root + '/pulls/' + number
  const issue = root + '/issues/' + number
  const api = 'https://api.github.com'
  async function get(path) {
    let response
    try {
      response = await fetch(api + path, {
        method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(15000),
        headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' }
      })
      if (response.ok) return { data: await response.json(), next: /rel="next"/.test(response.headers?.get('link')) }
    } catch { throw unavailable() }
    throw unavailable(response.status)
  }
  const { data: viewer } = await get('/user')
  if (!Number.isSafeInteger(viewer?.id) || viewer.id <= 0 || (userId != null && String(userId) !== String(viewer.id))) throw unavailable()

  async function list(path) {
    const all = new Map()
    for (let page = 1; ; page++) {
      const { data, next } = await get(path + '?per_page=100&page=' + page)
      if (!Array.isArray(data)) throw unavailable()
      const count = all.size
      for (const row of data) {
        if (!Number.isSafeInteger(row?.id) || row.id <= 0) throw unavailable()
        all.set(row.id, row)
      }
      if (!next && data.length < 100) return [...all.values()]
      if (all.size === count) throw unavailable()
    }
  }

  const messages = []
  function add(row, prefix, resource) {
    const location = row.issue_url ?? row.pull_request_url
    if (location && location.toLowerCase() !== (api + resource).toLowerCase()) throw unavailable()
    const id = prefix + row.id
    const created = Date.parse(row.submitted_at || row.created_at)
    if (!Number.isFinite(created) || typeof row.body !== 'string') throw unavailable()
    messages.push({
      id, url: base + '#' + id, ts: (created / 1000).toFixed(6),
      user: row.user?.login || 'ghost', mine: row.user?.id === viewer.id,
      text: row.body, edited: Date.parse(row.updated_at) > created
    })
  }

  if (type === 'issues') {
    for (const row of await list(issue + '/comments')) add(row, 'issuecomment-', issue)
  } else {
    // Pending reviews and their inline drafts are private to the reviewer.
    const [comments, reviews, inline] = await Promise.all([
      thread ? [] : list(issue + '/comments'), list(pull + '/reviews'), list(pull + '/comments')
    ])
    for (const row of comments) add(row, 'issuecomment-', issue)
    const pending = new Set()
    for (const row of reviews) {
      if (row.state === 'PENDING' || !row.submitted_at) pending.add(row.id)
      else if (!thread && row.body) add(row, 'pullrequestreview-', pull)
    }
    const visible = inline.filter(row => !pending.has(row.pull_request_review_id))
    const parent = row => row.in_reply_to_id ?? row.id
    const anchor = thread && visible.find(row => String(row.id) === thread)
    if (thread && !anchor) throw unavailable()
    for (const row of visible) {
      if (!anchor || parent(row) === parent(anchor)) add(row, 'discussion_r', pull)
    }
  }
  messages.sort((a, b) => Number(a.ts) - Number(b.ts))
  return { kind: 'github', messages, more: false }
}

module.exports = { githubPlace, readGithub }
