'use strict'

function check(ok) {
  if (!ok) throw new Error('Invalid outbox target, draft or provider result')
}

function id(value) {
  check((typeof value === 'string' || Number.isSafeInteger(value)) && /^[1-9]\d*$/.test(value))
  return String(value)
}

function receipt(record, mode, match) {
  if (mode === 'send') return record
  if (mode === 'find' && !match) return null
  return { ...record, match }
}

function validate({ draft, mode, externalId, since }) {
  check(['send', 'read', 'find'].includes(mode))
  if (mode === 'read') id(externalId)
  if (mode === 'find') check(Number.isFinite(Date.parse(since)))
  if (draft.action === 'asana.assign') id(draft.assignee)
  else if (draft.action === 'asana.complete') check(typeof draft.completed === 'boolean')
  else check(typeof draft.body === 'string' && draft.body.trim())
}

// GitHub reports comment creation at second precision.
function recent(item, since) {
  return Date.parse(item.created_at) >= Math.floor(Date.parse(since) / 1000) * 1000
}

async function github(input) {
  validate(input)
  const { draft: { action, target, body }, request, mode, externalId, since } = input
  const match = /^https:\/\/github\.com\/([a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+)\/pull\/([1-9]\d*)\/?(?:#discussion_r([1-9]\d*))?$/.exec(target)
  const reply = action === 'github.reply'
  check(match && !/\/\.{1,2}$/.test(match[1]) && reply === Boolean(match[3]))
  const [, repo, number, thread] = match
  const root = '/repos/' + repo
  const pull = root + '/pulls/' + number
  const url = 'https://github.com/' + repo + '/pull/' + number
  if (action === 'github.description') {
    const pr = mode === 'send' ? await request(pull, 'PATCH', { body }) : await request(pull)
    check(String(pr.number) === number)
    const key = id(pr.id)
    if (mode === 'read') check(key === String(externalId))
    return receipt({ id: key, url }, mode, pr.body === body)
  }
  check(reply || action === 'github.comment')
  const resource = reply ? pull : root + '/issues/' + number
  const comments = root + (reply ? '/pulls' : '/issues') + '/comments/'
  const belongs = item => (reply ? item.pull_request_url : item.issue_url)?.toLowerCase() === ('https://api.github.com' + resource).toLowerCase()
  let parent
  if (reply) {
    const anchor = await request(comments + thread)
    check(id(anchor.id) === thread && belongs(anchor))
    parent = id(anchor.in_reply_to_id ?? anchor.id)
  }
  const sameThread = item => belongs(item) && (!reply || String(item.in_reply_to_id) === parent)
  const result = item => ({
    id: id(item.id),
    url: url + (reply ? '#discussion_r' : '#issuecomment-') + id(item.id)
  })
  if (mode === 'send') {
    // The issue endpoint also accepts ordinary issues. Verify this is a PR first.
    if (!reply) check(String((await request(pull)).number) === number)
    const endpoint = resource + '/comments' + (reply ? '/' + parent + '/replies' : '')
    return result(await request(endpoint, 'POST', { body }))
  }
  if (mode === 'read') {
    const item = await request(comments + externalId)
    check(id(item.id) === String(externalId) && sameThread(item))
    return receipt(result(item), mode, item.body === body)
  }
  const viewer = id((await request('/user')).id)
  const from = new Date(Math.floor(Date.parse(since) / 1000) * 1000 - 1000).toISOString()
  for (let page = 1; page <= 100; page++) {
    const items = await request(resource + '/comments?per_page=100&page=' + page + '&since=' + encodeURIComponent(from))
    check(Array.isArray(items))
    const found = items.find(item => sameThread(item) && recent(item, since) && String(item.user?.id) === viewer && item.body === body)
    if (found) return receipt(result(found), mode, true)
    if (items.length < 100) return null
  }
  throw new Error('Incomplete GitHub comment search')
}

const storyFields = 'gid,html_text,created_at,created_by.gid,resource_subtype,target.gid'

async function asana(input) {
  validate(input)
  const { draft, request, mode, externalId, since } = input
  const match = /^https:\/\/app\.asana\.com\/(?:0\/\d+|1\/\d+\/(?:project\/\d+\/)?task)\/([1-9]\d*)(?:\/f)?\/?(?:\?[^#\s]*)?$/.exec(draft.target)
  check(match)
  const task = match[1]
  const resource = '/tasks/' + task
  const url = 'https://app.asana.com/0/0/' + task
  if (draft.action !== 'asana.comment') {
    const field = new Map([
      ['asana.description', 'html_notes'], ['asana.assign', 'assignee'], ['asana.complete', 'completed']
    ]).get(draft.action)
    check(field)
    const expected = field === 'assignee' ? draft.assignee : field === 'completed' ? draft.completed : draft.body
    const { data } = mode === 'send'
      ? await request(resource, 'PUT', { data: { [field]: expected } })
      : await request(resource + '?opt_fields=' + (field === 'assignee' ? 'assignee.gid' : field))
    check(data.gid === task && (mode !== 'read' || task === String(externalId)))
    const value = field === 'assignee' ? data.assignee?.gid : data[field]
    return receipt({ id: task, url }, mode, value === expected)
  }
  const stories = resource + '/stories'
  const result = story => ({ id: id(story.gid), url: url + '/' + id(story.gid) })
  const belongs = story => story.target?.gid === task && story.resource_subtype === 'comment_added'
  if (mode === 'send') {
    const { data } = await request(stories, 'POST', { data: { html_text: draft.body } })
    return result(data)
  }
  if (mode === 'read') {
    const { data } = await request('/stories/' + externalId + '?opt_fields=' + storyFields)
    check(data.gid === String(externalId) && belongs(data))
    return receipt(result(data), mode, data.html_text === draft.body)
  }
  const viewer = id((await request('/users/me')).data.gid)
  let cursor = ''
  for (let page = 1; page <= 100; page++) {
    const { data, next_page } = await request(stories + '?limit=100&opt_fields=' + storyFields + cursor)
    const found = data.find(item => belongs(item) && item.created_by?.gid === viewer && recent(item, since) && item.html_text === draft.body)
    if (found) return receipt(result(found), mode, true)
    if (!next_page) return null
    check(typeof next_page.offset === 'string' && next_page.offset)
    cursor = '&offset=' + encodeURIComponent(next_page.offset)
  }
  throw new Error('Incomplete Asana comment search')
}

exports.activate = context => {
  context.features.register('github-outbox', { contractVersion: 1, execute: github })
  context.features.register('asana-outbox', { contractVersion: 1, execute: asana })
  if (context.workspace) require('./workspace.cjs').activateWorkspace(context, { github, asana })
}
