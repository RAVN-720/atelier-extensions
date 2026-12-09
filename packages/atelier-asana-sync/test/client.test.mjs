import test from 'node:test'
import assert from 'node:assert/strict'
import { asanaClient, daemonClient } from '../client.mjs'
import { runSync } from '../sync.mjs'

test('follows opaque offsets only on the original endpoint', async () => {
  const pages = [], token = 'fixture'
  const client = asanaClient(token, async (url, options) => {
    pages.push(new URL(url))
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers.authorization, 'Bearer fixture')
    return Response.json(pages.length === 1 ? { data: [1], next_page: { offset: 'a+b/c', uri: 'https://other.test' } } : { data: [2] })
  })
  assert.deepEqual(await client.list('/tasks', { workspace: '42' }), [1, 2])
  assert.deepEqual(pages.map(url => [url.hostname, url.pathname, url.searchParams.get('offset')]), [
    ['app.asana.com', '/api/1.0/tasks', null], ['app.asana.com', '/api/1.0/tasks', 'a+b/c']
  ])
})

test('refuses repeated pagination cursors and incomplete responses', async () => {
  const client = asanaClient('fixture', async () => Response.json({ data: [], next_page: { offset: 'again' } }))
  await assert.rejects(client.list('/tasks'), /pagination/)
  await assert.rejects(asanaClient('fixture', async () => Response.json({})).get('/users/me'), /response/)
})

test('validates account and workspace before calling the planner', async () => {
  const config = { workspaceGid: '10', assigneeEmail: 'owner@example.org' }
  for (const user of [{ gid: '20', email: 'other@example.org', workspaces: [{ gid: '10' }] },
    { gid: '20', email: config.assigneeEmail, workspaces: [{ gid: '11' }] }]) {
    await assert.rejects(runSync({ config, token: 'fixture', network: async () => Response.json({ data: user }),
      call() { assert.fail('scope mismatch must stop before reading the planner') } }), /does not match/)
  }
})

test('keeps the daemon bearer on loopback', () => {
  assert.throws(() => daemonClient({ ATELIER_URL: 'https://elsewhere.example' }), /local daemon/)
})
