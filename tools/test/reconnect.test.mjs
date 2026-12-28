import test from 'node:test'
import assert from 'node:assert/strict'
import { reconnect } from '../../service/reconnect.cjs'

const copy = { title: 'Reconnect', body: 'Choose an account.' }
function fixture() {
  const records = new Map()
  const posts = []
  const workspace = {
    notifications: { post(item) { posts.push(item) } },
    secrets: {
      async read(key) { return records.get(key) },
      async write(key, value) { records.set(key, value) },
      remove(key) { records.delete(key) }
    }
  }
  return { records, posts, workspace, launch: () => reconnect({ workspace, id: 'example' }) }
}

test('only a verified account losing access sends an item across parallel readers and restarts', async () => {
  const { posts, records, launch } = fixture()
  let notices = launch()
  const fail = () => notices.failed('room', 'account', copy)
  await fail()
  assert.equal(records.size, 0)
  await notices.healthy('room')
  await Promise.all([fail(), fail()])
  notices = launch()
  await fail()
  assert.equal(posts.length, 1)
  const { key, ...item } = posts[0]
  assert.deepEqual(item, {
    ...copy, memberId: 'member_admin', kind: 'reconnect',
    target: { kind: 'view', viewId: 'example.settings', params: { connectionId: 'room' } }
  })
  await notices.healthy('room')
  await fail()
  assert.equal(posts.length, 2)
  assert.notEqual(posts[1].key, key)
  await notices.remove('room')
  assert.equal(records.size, 0)
})

test('independent hosts use the same key and a rate limit defers to the next existing check', async t => {
  let now = 100000
  t.mock.method(Date, 'now', () => now)
  const host = fixture(), second = fixture()
  let attempts = 0
  const submit = host.workspace.notifications.post
  host.workspace.notifications.post = input => {
    if (++attempts === 1) throw Object.assign(new Error(), { code: 'rate_limited' })
    submit(input)
  }
  const watch = host.launch(), other = second.launch()
  await Promise.all([watch, other].map(n => n.healthy('room')))
  await watch.failed('room', 'account', copy)
  await watch.failed('room', 'account', copy)
  assert.equal(attempts, 1)
  now += 60_000
  await Promise.all([watch, other].map(n => n.failed('room', 'account', copy)))
  assert.equal(host.posts.length, 1)
  assert.equal(host.posts[0].key, second.posts[0].key)
})

test('a host without notifications never reads or creates state', async () => {
  const { workspace, launch, records } = fixture()
  delete workspace.notifications
  const notices = launch()
  await notices.healthy('room')
  await notices.failed('room', 'account', copy)
  assert.equal(records.size, 0)
})
