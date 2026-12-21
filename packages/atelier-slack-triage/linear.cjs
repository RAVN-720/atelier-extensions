'use strict'
const { createHash } = require('node:crypto')

// Stable IDs make recovery possible even if the write succeeded but its response was lost.
function uuid(key) {
  const h = createHash('sha256')
    .update('slack-triage:v1:' + key)
    .digest('hex')
  return [h.slice(0, 8), h.slice(8, 12), '4' + h.slice(13, 16), 'a' + h.slice(17, 20), h.slice(20, 32)].join('-')
}
function check(ok) {
  if (!ok) throw new Error('請確認 Linear 連線、團隊、負責人及工單狀態。')
}
const fields = 'id identifier url title team { key } state { type } assignee { id }'
function linear(token, request = globalThis.fetch) {
  async function query(query, variables = {}, guard = () => {}) {
    const authorization = typeof token === 'function' ? await token() : token
    check(authorization)
    guard()
    const res = await request('https://api.linear.app/graphql', {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json', authorization },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(18000),
    })
    check(res.ok)
    const r = await res.json()
    check(!r.errors?.length && r.data)
    return r.data
  }
  function item(issue, team) {
    check(
      issue?.team?.key === team &&
        issue.identifier.startsWith(team + '-') &&
        issue.id &&
        /^https:\/\/linear\.app\//.test(issue.url),
    )
    return {
      ticket: issue.identifier,
      uuid: issue.id,
      url: issue.url,
      title: issue.title,
      canceled: issue.state?.type === 'canceled',
    }
  }
  async function identity() {
    const { viewer } = await query('query { viewer { id active organization { id } } }')
    check(viewer?.active && viewer.organization?.id)
    return { id: viewer.id, org: viewer.organization.id }
  }
  async function teamInfo(team, owner) {
    const data = await query('query($key:String!){teams(filter:{key:{eq:$key}}){nodes{id}} viewer {id}}', {
      key: team,
    })
    check(data.teams.nodes.length === 1)
    if (owner) {
      const { user } = await query('query($id:String!){user(id:$id){id active}}', { id: owner })
      check(user?.id === owner && user.active)
    }
    return { teamId: data.teams.nodes[0].id, assigneeId: owner || data.viewer.id }
  }
  async function lookup(team, code) {
    check(code.startsWith(team + '-'))
    const { issue } = await query(
      'query($id:String!){issue(id:$id){' + fields + ' attachments(first:50){nodes{url}}}}',
      { id: code },
    )
    return { ...item(issue, team), links: issue.attachments.nodes.map((a) => a.url) }
  }
  async function search(team, text) {
    const { issues } = await query(
      'query($key:String!,$text:String!){issues(first:10,filter:{team:{key:{eq:$key}},title:{containsIgnoreCase:$text}}){nodes{' +
        fields +
        '}}}',
      { key: team, text },
    )
    return issues.nodes.map((issue) => item(issue, team))
  }
  async function create(route, key, title, description, guard) {
    const { teamKey, owner } = route
    const id = uuid(key),
      { teamId, assigneeId } = await teamInfo(teamKey, owner)
    const read = async () =>
      (await query('query($id:ID!){issues(filter:{id:{eq:$id}}){nodes{' + fields + ' description}}}', { id }))
        .issues.nodes[0]
    let saved = await read()
    if (!saved) {
      const { issueCreate } = await query(
        'mutation($input:IssueCreateInput!){issueCreate(input:$input){success issue{id}}}',
        { input: { id, teamId, assigneeId, title, description } },
        guard,
      )
      check(issueCreate?.success && issueCreate.issue?.id === id)
      saved = await read()
    }
    check(
      saved?.id === id &&
        saved.title === title &&
        saved.assignee?.id === assigneeId &&
        saved.description?.includes(key),
    )
    return item(saved, teamKey)
  }
  async function append(ref, key, text, url, guard) {
    const id = uuid('comment:' + key)
    let after = null
    for (let page = 0; page < 20; page++) {
      const { issue } = await query(
        'query($id:String!,$after:String){issue(id:$id){comments(first:50,after:$after){nodes{id body} pageInfo{endCursor hasNextPage}}}}',
        { id: ref.uuid, after },
      )
      const { nodes, pageInfo } = issue.comments
      const clean = (s) =>
        s
          .replace(/\[[^\]]+\]\(<(https?:\/\/[^>]+)>\)/g, '$1')
          .replace(/<([^<>|]+)\|[^<>]+>/g, '$1')
          .replace(/<@[^>]+>|@[\w.]+|[\s<>]/g, '')
      if (
        nodes.some(
          (c) =>
            c.id === id ||
            c.body.includes(url.split('?')[0]) ||
            (clean(text).length > 15 && clean(c.body).includes(clean(text))),
        )
      )
        return
      if (!pageInfo.hasNextPage) {
        const { commentCreate } = await query(
          'mutation($input:CommentCreateInput!){commentCreate(input:$input){success comment{id}}}',
          { input: { id, issueId: ref.uuid, body: text + '\n\n' + url } },
          guard,
        )
        check(commentCreate?.success && commentCreate.comment?.id === id)
        const { comment } = await query('query($id:String!){comment(id:$id){body issue{id}}}', { id })
        check(comment?.issue?.id === ref.uuid && comment.body.includes(url))
        return
      }
      after = pageInfo.endCursor
      check(after)
    }
    throw new Error('工單留言過多，請人工確認。')
  }
  return { identity, teamInfo, lookup, search, create, append }
}
module.exports = { linear, uuid }
