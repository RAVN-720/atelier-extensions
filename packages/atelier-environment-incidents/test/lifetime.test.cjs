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

test('choice indices use ASCII digits with the same bounds as workflow incidents', () => {
  const {wasm} = require('../src/evidence-wasm.json')
  let selector = '', reads = 0
  const unused = () => assert.fail('selector read incident data')
  const guest = new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(wasm, 'base64')), {
    evidence: {matches: unused, same: unused, count: unused, choice_unit(i) { reads++; return selector.charCodeAt(i) }}
  }).exports
  const choose = text => {
    selector = text
    reads = 0
    return guest.match_index(text.length, 40)
  }
  assert.equal(choose('i' + '0'.repeat(8192) + '39'), 39)
  assert.equal(choose('i40' + '0'.repeat(8192)), -1)
  assert.equal(reads, 3)
  for (const value of ['i', 'i-1', 'i0.5', 'i1\n', 'i０', 'i4294967296', 'i0x9']) assert.equal(choose(value), -1)
})
