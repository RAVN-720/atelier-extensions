const { test } = require('node:test')
const assert = require('node:assert/strict')
const bytes = Buffer.from(require('../src/policy-wasm.json').wasm, 'base64')
const policy = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports

test('preserves insertion order, cutoff, cooldown and retry override on reused Wasm', () => {
  let seed = 87
  const draw = n => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n
  for (let i = 0; i < 1024; i++) {
    const now = 1700000000000 + draw(1000000)
    const history = Array.from({ length: i % 401 }, () => now - draw(2000000) + 10000)
    history.push(now - 900000, now - 899999)
    const current = now - draw(1000000)
    const retry = [NaN, 0, 86400000, draw(7200000)][i % 4]
    const expected = [...history.filter(at => at > now - 900000), now].slice(-100)
    policy.history_begin(now)
    for (const at of history) assert.equal(policy.history_sample(at), 1)
    const count = policy.history_finish()
    assert.deepEqual(Array.from({ length: count }, (_, j) => policy.history_at(j)), expected)
    assert.equal(!!policy.recovery_required(count), expected.length >= 5)
    const until = Number.isNaN(retry) ? (expected.length >= 5 ? now + 900000 : 0) : now + retry
    assert.equal(policy.cooldown(current, now, retry, count), Math.max(current, until))
  }
})

test('invalid times are refused and backoff caps at thirty seconds', () => {
  policy.history_begin(1)
  for (const at of [NaN, Infinity, -Infinity]) assert.equal(policy.history_sample(at), 0)
  for (let attempts = 1; attempts < 40; attempts++) {
    for (const previous of [0, 750, 30000])
      assert.equal(policy.retry_delay(previous, attempts), Math.max(previous, Math.min(30000, 50 * 2 ** (attempts - 1))))
  }
})

test('round admission on the packaged kernel keeps replay strict and separates concurrent verdicts', () => {
  const pass = policy.round_begin(0, 100, true)
  const failed = policy.round_begin(1, 1, false)
  assert.equal(pass, 2)
  assert.equal(failed, 1)
  for (const status of [-1, 1, 2, 3]) assert.equal(policy.round_begin(status, 1, true), 0)
  for (const count of [0, 101]) {
    assert.equal(policy.round_begin(0, count, false), 0)
    assert.equal(policy.round_check(pass, 0, count), 0)
  }
  const conflict = policy.round_check(pass, 2, 1)
  assert.equal(conflict, 3)
  assert.equal(policy.round_check(failed, 2, 1), failed)
  assert.equal(policy.round_check(pass, 0, 100), pass)
  assert.equal(policy.round_check(conflict, 0, 1), conflict)
  assert.equal(policy.round_check(conflict, -1, 1), 0)
})
