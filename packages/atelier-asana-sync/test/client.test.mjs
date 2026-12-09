import test from 'node:test'
import assert from 'node:assert/strict'
import { asanaClient, daemonClient } from '../client.mjs'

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

test('a token provider renews once after a 401; a fixed token does not retry', async () => {
  const asked = []
  const provider = async options => { asked.push(options?.refresh === true); return asked.length === 1 ? 'old' : 'new' }
  const network = async (url, options) => options.headers.authorization === 'Bearer new' ? Response.json({ data: { gid: '1' } }) : new Response('', { status: 401 })
  assert.deepEqual(await asanaClient(provider, network).get('/users/me'), { gid: '1' })
  assert.deepEqual(asked, [false, true])
  let sent = 0
  await assert.rejects(asanaClient('old', async (...args) => { sent++; return network(...args) }).get('/users/me'), error => error.status === 401)
  assert.equal(sent, 1)
})

test('keeps the daemon bearer on loopback', () => {
  assert.throws(() => daemonClient({ ATELIER_URL: 'https://elsewhere.example' }), /local daemon/)
})
