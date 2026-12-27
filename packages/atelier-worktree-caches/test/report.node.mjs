import bundled from '../index.cjs'
import { setImmediate as tick } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compiled, reportStream } from '../src/child.mjs'

test('byte framing preserves incomplete UTF-8 and trailing JS whitespace at arbitrary chunk boundaries', () => {
  const spaces = '\t\v\f\r\n \xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'
  for (const raw of [
    Buffer.alloc(0), Buffer.from(spaces), Buffer.from('first\n \n\n'),
    Buffer.from('header\n  字🙂\u0085' + spaces),
    Buffer.concat([Buffer.from('a\n'), Buffer.from([0xe2, 0x82]), Buffer.from(spaces)])
  ]) {
    for (let at = 0; at <= raw.length; at++) {
      const stream = reportStream(raw.length)
      assert.ok(stream.write(raw.subarray(0, at)))
      assert.ok(stream.write(raw.subarray(at)))
      assert.equal(stream.finish(), raw.toString().trimEnd().split('\n').at(-1))
      assert.equal(stream.finish(), null)
    }
  }
})

test('diagnostics count against the byte limit after compaction and streams have separate memory', () => {
  const diagnostic = Buffer.from('x\n'.repeat(32768)), tail = Buffer.from('字🙂'.repeat(20000))
  const n = diagnostic.length + tail.length
  const accept = reportStream(n), reject = reportStream(n - 1)
  for (const stream of [accept, reject]) assert.ok(stream.write(diagnostic))
  assert.ok(accept.write(tail))
  assert.equal(reject.write(tail), false)
  assert.equal(reject.write(Buffer.alloc(0)), false)
  assert.equal(reject.finish(), null)
  assert.equal(accept.finish(), tail.toString())
})

test('ownership refresh cannot extend a snapshot, child deadline or byte limit', () => {
  const policy = new WebAssembly.Instance(compiled).exports
  const started = 1700000000000
  assert.equal(policy.child_timeout(), 1800000)
  assert.equal(policy.request_timeout(), 90000)
  for (const elapsed of [0, 50000, 599999, 899999, 900000, 1800000]) {
    const at = started + elapsed
    for (const previous of [started - 599999, started - 1, at - 10]) {
      const deadline = Math.min(at + 90000, started + 900000, started + 1800000, previous + 600000)
      assert.equal(policy.refresh_deadline(at, started, previous), deadline)
      for (const now of [deadline - 1, deadline, deadline + 1])
        for (const bytes of [1, 16777216, 16777217])
          assert.equal(!!policy.refresh_allowed(at, now, deadline, bytes),
            bytes <= 16777216 && now < deadline && at <= now && now - at < 600000)
    }
  }
})

function stalledService() {
  return bundled.createWorktreeCacheService({
    worktreeOwners: () => new Promise(() => {})
  }, fileURLToPath(import.meta.url), undefined, 'darwin')
}

test('stop releases a stalled first ownership read and queued callers before a child exists', async () => {
  const service = stalledService()
  const waiting = service.run({ source: 'daily', dryRun: true })
  const queued = service.run({ source: 'host', dryRun: true })
  await service.stopChildren()
  assert.deepEqual(await Promise.race([Promise.all([waiting, queued]), tick('stuck')]), [null, null])
})

test('a stalled first read fails closed within the same budget as retries', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1700000000000 })
  const service = stalledService()
  const waiting = service.run({ source: 'daily', dryRun: true })
  t.mock.timers.tick(90000)
  const result = await Promise.race([waiting, tick('stuck')])
  assert.equal(result?.skipped?.['worktree-caches'], 'refs-unavailable')
})

test('the relay accepts only exact, ordered, newline-terminated authorization requests', () => {
  const { control_step: step } = new WebAssembly.Instance(compiled).exports
  const prefix = 'ATELIER_REFRESH_OWNERS_'
  const lines = [prefix + 'V1', prefix + 'V2 1', prefix + 'V2 2']
  for (const [completion, requested, sent, expected] of [
    [false, 0, 0, lines[0]], [false, 1, 1], [true, 0, 0, lines[1]],
    [true, 1, 0], [true, 1, 1, lines[2]], [true, 2, 2]
  ]) {
    const check = (line, end = 10) => {
      let state = 0
      for (let i = 0; state >= 0 && i < line.length; i++) {
        state = step(state, line.charCodeAt(i), completion, requested, sent)
      }
      if (state >= 0) state = step(state, end, completion, requested, sent)
      if (state === -1) state = 0 // unrelated line skipped through LF
      const result = line === expected && end === 10 ? -3 - requested : line.startsWith(prefix) ? -2 : 0
      assert.equal(state, result)
    }
    for (const line of lines) {
      check(line)
      check(line + '\r')
      check(line + 'x')
      for (let i = 0; i <= line.length; i++) {
        check(line.slice(0, i), 65536)
        for (let byte = 0; byte < 256; byte++) {
          if (byte !== 10) check(line.slice(0, i) + String.fromCharCode(byte) + line.slice(i + 1))
        }
      }
    }
  }
})
