import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { build } from 'esbuild'

const result = await build({ entryPoints: ['view-ui/reads.ts'], format: 'esm', bundle: true, write: false })
const output = result.outputFiles[0]
const { createRefreshChannel, pollInForeground } = await import('data:text/javascript;base64,' + Buffer.from(output.contents).toString('base64'))

test('the browser receives only the checked transition table', () => {
  execFileSync('shasum', ['-a', '256', '-c', 'policy.sha256'], { cwd: 'tools/view-reads' })
  assert.doesNotMatch(output.text, /WebAssembly|\beval\(|new Function\(/)
})

test('reentrant reads share a receipt and coalesce invalidations without replacing content', async () => {
  const reads = [], applied = [], errors = []
  let nested
  const channel = createRefreshChannel(() => {
    reads.push(Promise.withResolvers())
    if (reads.length === 1) nested = channel.refresh()
    return reads.at(-1).promise
  }, value => applied.push(value), error => errors.push(error))
  const receipt = channel.refresh()
  assert.equal(receipt, nested)
  channel.invalidate()
  assert.equal(channel.refresh(), receipt)
  reads[0].reject('obsolete')
  await Promise.resolve()
  assert.deepEqual(errors, [])
  assert.equal(reads.length, 2)
  reads[1].resolve('current')
  await receipt
  assert.deepEqual(applied, ['current'])
  const pending = channel.refresh()
  channel.setEnabled(false)
  reads[2].resolve('hidden')
  await pending
  await channel.refresh()
  assert.equal(reads.length, 3)
  channel.setEnabled(true)
  const resumed = channel.refresh()
  channel.stop()
  reads[3].reject('disposed')
  await resumed
  assert.deepEqual(errors, [])
  assert.deepEqual(applied, ['current'])
  await channel.refresh()
  assert.equal(reads.length, 4)
})

function browser(t) {
  const doc = new EventTarget()
  doc.visibilityState = 'visible'
  const timers = new Map(), reads = [], changes = []
  const previous = globalThis.document
  globalThis.document = doc
  t.after(() => {
    if (previous === undefined) delete globalThis.document
    else globalThis.document = previous
  })
  t.mock.method(globalThis, 'setTimeout', (fn, delay) => { timers.set(fn, delay); return fn })
  t.mock.method(globalThis, 'clearTimeout', fn => { timers.delete(fn) })
  const options = {
    read(signal) {
      const job = { signal, ...Promise.withResolvers() }
      reads.push(job)
      return job.promise
    },
    onForegroundChange(value) { changes.push(value) }
  }
  return { timers, reads, changes, options, send: name => doc.dispatchEvent(new Event(name)), doc }
}

test('aborted reads cannot rearm a hidden or disposed view', async t => {
  const { timers, reads, changes, options, send, doc } = browser(t)
  const stop = pollInForeground(options)
  stop.now()
  send('atelier:background')
  assert.ok(reads[0].signal.aborted)
  stop.now()
  doc.visibilityState = 'hidden'
  send('atelier:resume')
  assert.equal(reads.length, 1)
  doc.visibilityState = 'visible'
  send('visibilitychange')
  assert.equal(reads.length, 2)
  reads[0].resolve(4000)
  await Promise.resolve()
  assert.equal(timers.size, 0)
  reads[1].resolve(3000)
  await Promise.resolve()
  assert.deepEqual([...timers.values()], [0])
  stop.now()
  assert.equal(reads.length, 3)
  assert.equal(timers.size, 0)
  stop()
  stop()
  reads[2].resolve(1000)
  await Promise.resolve()
  send('atelier:resume')
  stop.now()
  assert.deepEqual(changes, [true, false, true])
  assert.ok(reads[2].signal.aborted)
  assert.equal(reads.length, 3)
  assert.equal(timers.size, 0)
})

for (const stopOnNull of [false, true]) {
  test('a queued wake respects stopOnNull=' + stopOnNull, async t => {
    const { timers, reads, changes, options, send } = browser(t)
    const stop = pollInForeground({ ...options, isActive: () => false, stopOnNull })
    assert.equal(reads.length, 0)
    send('atelier:resume')
    assert.deepEqual(changes, [false, true])
    stop.now()
    stop.now()
    reads[0].resolve(null)
    await Promise.resolve()
    assert.deepEqual([...timers.values()], stopOnNull ? [] : [0])
    stop()
    assert.equal(timers.size, 0)
  })
}

test('stopped views release callback data even when the transport never settles', () => {
  // Retain the receipts and pending reads in the child, then collect only the
  // detached callbacks. Avoid relying on platform-specific heap sizes.
  const probe = `
    const stalled = [], detached = [], weak = []
    globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
    function mount() {
      const snapshot = { label: 'detached' }
      weak.push(new WeakRef(snapshot))
      const request = Promise.withResolvers()
      stalled.push(request)
      const channel = createRefreshChannel(() => request.promise, () => snapshot.label)
      const dispose = pollInForeground({ read: () => request.promise, onForegroundChange: () => snapshot.label })
      channel.refresh()
      channel.stop()
      dispose()
      detached.push(channel, dispose)
    }
    async function run() {
      for (let i = 0; i < 40; i++) mount()
      for (let i = 0; i < 4; i++) {
        await new Promise(resolve => setImmediate(resolve))
        globalThis.gc()
      }
      process.stdout.write(JSON.stringify([stalled.length, detached.length, weak.filter(ref => ref.deref()).length]))
    }
    await run()
  `
  const data = execFileSync(process.execPath, ['--expose-gc', '--input-type=module', '-'], { input: output.text + '\n' + probe })
  assert.deepEqual(JSON.parse(data.toString()), [40, 80, 0])
})
