const {test} = require('node:test')
const assert = require('node:assert/strict')
const {activate} = require('../index.cjs')

function fixture(t) {
  const timers = new Set(), subscriptions = new Set()
  t.mock.method(globalThis, 'setInterval', () => {
    const timer = { unref() {} }
    timers.add(timer)
    return timer
  })
  t.mock.method(globalThis, 'clearInterval', timer => timers.delete(timer))
  const host = {
    policy: { incidentMode: () => 'off' }, store: { deliverIncidentEvents() {} },
    database: () => ({}),
    onWorkflowUpdate(handler) {
      subscriptions.add(handler)
      return () => subscriptions.delete(handler)
    }
  }
  let api, dispose
  activate({features: {register: (_, value) => { api = value }}, onDispose: stop => { dispose = stop }})
  return {host, start: api.start, dispose, live: () => [timers.size, subscriptions.size]}
}

test('a failed subscription leaves no observer interval', t => {
  const {host, start, live} = fixture(t)
  assert.throws(() => start({...host, onWorkflowUpdate() { throw Error('fixture') }}), /fixture/)
  assert.deepEqual(live(), [0,0])
  start(host)()
  assert.deepEqual(live(), [0,0])
})

test('old observers cannot stop a replacement or restart after disposal', t => {
  const {host, start, dispose, live} = fixture(t)
  const first = start(host)
  first()
  start(host)
  first()
  assert.deepEqual(live(), [1,1])
  dispose()
  start(host)
  assert.deepEqual(live(), [0,0])
})
