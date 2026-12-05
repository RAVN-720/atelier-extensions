import assert from 'node:assert/strict'
import { appendFileSync, readFileSync } from 'node:fs'

const { answers, log, node, daemonUrl } = JSON.parse(readFileSync(process.env.IMPORT_TEST_FIXTURE, 'utf8'))
const none = { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } }

globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body)
  const respond = payload => ({ ok: true, json: async () => payload })
  appendFileSync(log, JSON.stringify({ url, ...body }) + '\n')
  assert.equal(init.method, 'POST')
  if (url === daemonUrl + '/call') {
    assert.ok(Object.hasOwn(answers, body.path), `Unexpected daemon call: ${body.path}`)
    assert.deepEqual(init.headers, {
      'content-type': 'application/json',
      'x-atelier-agent-run': '1',
      authorization: 'Bearer mock-daemon-token'
    })
    return respond({ ok: true, result: answers[body.path] })
  }
  assert.equal(url, 'https://api.linear.app/graphql')
  assert.deepEqual(init.headers, { 'content-type': 'application/json', authorization: 'mock-linear-token' })
  if (body.query.includes('users(')) {
    return respond({ data: { users: { nodes: [{ id: 'user', name: 'Sam', email: body.variables.email }] } } })
  }
  if (body.query.includes('issues(')) {
    return respond({ data: { issues: { nodes: [node], pageInfo: { hasNextPage: false } } } })
  }
  assert.match(body.query, /inverseRelations/)
  return respond({ data: { issue: { ...node, relations: none, inverseRelations: none } } })
}
