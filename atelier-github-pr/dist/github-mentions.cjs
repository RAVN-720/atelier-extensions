'use strict'

// Keep all search text in variables. The host permits only this read on the GraphQL endpoint.
const githubQuery = 'query Mentions($owner:String!,$name:String!,$query:String!){repository(owner:$owner,name:$name){nameWithOwner mentionableUsers(first:10,query:$query){nodes{login name}}}}'
const pull = /^https:\/\/github\.com\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_.-]+)\/pull\/[1-9]\d*\/?(?:#discussion_r[1-9]\d*)?$/

async function githubMentions({ target, query, request }) {
  const match = pull.exec(target)
  if (!match || /^\.{1,2}$/.test(match[2])) throw new Error('請確認 GitHub PR 網址。')
  const [, owner, name] = match
  const result = await request('/graphql', 'POST', { query: githubQuery, variables: { owner, name, query } })
  const repo = result?.data?.repository
  const users = repo?.mentionableUsers?.nodes
  if (result?.errors?.length || repo?.nameWithOwner?.toLowerCase() !== (owner + '/' + name).toLowerCase() || !Array.isArray(users))
    throw new Error('無法查詢此 GitHub 儲存庫可標註的人。')
  const people = new Map()
  for (const user of users) {
    const id = user?.login
    if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,38}$/.test(id)) continue
    const detail = typeof user.name === 'string' && user.name.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 120)
    people.set(id.toLowerCase(), { id, label: '@' + id, ...(detail ? { detail } : {}) })
  }
  return [...people.values()].slice(0, 10)
}

module.exports = { githubMentions, githubQuery }
