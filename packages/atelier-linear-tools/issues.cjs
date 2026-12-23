'use strict'
const { createHash } = require('node:crypto')

// Stable IDs make recovery possible even if the write succeeded but its response was lost.
function uuid(key) {
  const h = createHash('sha256')
    .update('atelier-linear-tools:v1:' + key)
    .digest('hex')
  return [h.slice(0, 8), h.slice(8, 12), '4' + h.slice(13, 16), 'a' + h.slice(17, 20), h.slice(20, 32)].join('-')
}
class LinearError extends Error {}
function check(ok, message = '請確認 Linear 金鑰、團隊和負責人。') {
  if (!ok) throw new LinearError(message)
}
const fields = 'id identifier url title project { id } team { key } state { type } assignee { id }'

/** The few Linear GraphQL calls issue writing needs. `token` may be a function read for every call. */
function linear(token, request = globalThis.fetch) {
  async function query(query, variables = {}, guard = () => {}) {
    const authorization = typeof token === 'function' ? await token() : token
    check(authorization)
    guard()
    let res
    try {
      res = await request('https://api.linear.app/graphql', {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json', authorization },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(18000),
      })
    } catch {
      throw new LinearError('無法連上 Linear，請稍後重試。')
    }
    check(res.ok, res.status === 401 ? 'Linear 金鑰無效，請更換保管庫項目。' : undefined)
    const r = await res.json()
    check(!r.errors?.length && r.data)
    return r.data
  }
  function item(issue, team, project) {
    check(!project || issue?.project?.id === project, '找不到這個專案的工單。')
    check(
      issue?.team?.key === team &&
        issue.identifier.startsWith(team + '-') &&
        issue.id &&
        /^https:\/\/linear\.app\//.test(issue.url),
      '找不到這個團隊的工單。',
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
    const { viewer } = await query('query { viewer { id name active organization { id name } } }')
    check(viewer?.active && viewer.organization?.id, 'Linear 金鑰無效，請更換保管庫項目。')
    return { id: viewer.id, name: viewer.name || '', org: viewer.organization.id, orgName: viewer.organization.name || '' }
  }
  async function sources(team, cursor) {
    const page = 'pageInfo { hasNextPage endCursor }'
    const data = team
      ? await query('query($key:String!,$after:String){teams(filter:{key:{eq:$key}}){nodes{projects(first:50,after:$after){nodes{id name} ' + page + '}}}}', { key: team, after: cursor })
      : await query('query($after:String){teams(first:50,after:$after){nodes{key name} ' + page + '}}', { after: cursor })
    const result = team ? data.teams.nodes[0]?.projects : data.teams
    check(result, '找不到這個 Linear 團隊代號。')
    return { options: result.nodes.map(n => ({ id: team ? n.id : n.key, name: n.name })), cursor: result.pageInfo.hasNextPage ? result.pageInfo.endCursor : null }
  }
  async function teamInfo(team, owner, project) {
    const data = project
      ? await query('query($key:String!,$project:ID!){teams(filter:{key:{eq:$key}}){nodes{id projects(first:1,filter:{id:{eq:$project}}){nodes{id name}}}} viewer {id}}', { key: team, project })
      : await query('query($key:String!){teams(filter:{key:{eq:$key}}){nodes{id}} viewer {id}}', { key: team })
    check(data.teams.nodes.length === 1, '找不到這個 Linear 團隊代號。')
    const target = data.teams.nodes[0].projects?.nodes[0]
    check(!project || target?.id === project, '請選擇此團隊的 Linear 專案。')
    if (owner) {
      const { user } = await query('query($id:String!){user(id:$id){id active}}', { id: owner })
      check(user?.id === owner && user.active, '找不到這位 Linear 負責人。')
    }
    return { teamId: data.teams.nodes[0].id, assigneeId: owner || data.viewer.id, projectName: target?.name || '' }
  }
  async function lookup(team, code, project) {
    check(code.startsWith(team + '-'), '請輸入這個團隊的工單編號，例如 ' + team + '-12。')
    const { issue } = await query('query($id:String!){issue(id:$id){' + fields + '}}', { id: code })
    return item(issue, team, project)
  }
  async function search(team, text, project) {
    const { issues } = await query(
      'query($filter:IssueFilter!){issues(first:10,filter:$filter){nodes{' + fields + '}}}',
      { filter: { team: { key: { eq: team } }, title: { containsIgnoreCase: text }, ...(project && { project: { id: { eq: project } } }) } },
    )
    return issues.nodes.map((issue) => item(issue, team, project))
  }
  /** Creates the issue once for a key: a retry reads it back first. */
  async function create({ teamKey, assignee, linearProjectId }, key, title, description, guard) {
    const id = uuid(key),
      { teamId, assigneeId } = await teamInfo(teamKey, assignee, linearProjectId)
    const read = async () =>
      (await query('query($id:ID!){issues(filter:{id:{eq:$id}}){nodes{' + fields + ' description}}}', { id }))
        .issues.nodes[0]
    let saved = await read()
    if (!saved) {
      const { issueCreate } = await query(
        'mutation($input:IssueCreateInput!){issueCreate(input:$input){success issue{id}}}',
        { input: { id, teamId, assigneeId, title, description, ...(linearProjectId && { projectId: linearProjectId }) } },
        guard,
      )
      check(issueCreate?.success && issueCreate.issue?.id === id)
      saved = await read()
    }
    check(saved?.id === id && saved.title === title && saved.description?.includes(key))
    return item(saved, teamKey, linearProjectId)
  }
  return { identity, sources, teamInfo, lookup, search, create }
}

module.exports = { linear, uuid, LinearError }
