const assert = require('node:assert/strict')
const { test } = require('node:test')
const { activate } = require('../index.cjs')
const { TRANSLATION_LIMITS, translationAnswers, translationPrompt } = require('../dist/translation.js')

const minute = 60_000
const day = 24 * 60 * minute
const start = 2 * day
const target = { kind: 'step', id: 'dev', locale: 'zh-Hant' }
class Blocked extends Error {}

function fixture() {
  const db = {}
  const jobs = new Map()
  const texts = new Map()
  const saved = new Map()
  const counts = new Map()
  const jobKey = job => JSON.stringify([job.kind, job.id, job.locale])
  const dayKey = now => Math.floor(now / day)
  const used = now => counts.get(dayKey(now)) ?? 0
  const host = {
    ask(_db, job, now) {
      const key = jobKey(job)
      jobs.set(key, { error: null, failed_at: null, attempts: 0, missing_sha: null, ...jobs.get(key), ...job, asked_at: now })
    },
    localesByRecency(_db, preferred) {
      return [...new Set([preferred, ...[...jobs.values()].sort((a, b) => b.asked_at - a.asked_at).map(job => job.locale)])]
    },
    removeLocale(_db, locale) {
      for (const [key, job] of jobs) if (job.locale === locale) jobs.delete(key)
    },
    recentJobs(_db, after, limit) {
      return [...jobs.values()].filter(job => job.asked_at > after).sort((a, b) => b.asked_at - a.asked_at).slice(0, limit)
    },
    job: (_db, job) => jobs.get(jobKey(job)),
    missing(_db, job) {
      return (texts.get(job.id) ?? []).filter(sentence => !saved.has(JSON.stringify([job.locale, sentence])))
        .map(sentence => ({ sentence, text: null, words: [] }))
    },
    save(_db, locale, answers) {
      for (const answer of answers) saved.set(JSON.stringify([locale, answer.sentence]), answer)
    },
    settle(_db, job, result) {
      const row = jobs.get(jobKey(job))
      if (row) Object.assign(row, result)
    },
    dailyLeft: (_db, limit, now) => used(now) < limit,
    takeDaily(_db, limit, now) {
      if (used(now) >= limit) return false
      counts.set(dayKey(now), used(now) + 1)
      return true
    },
    returnDaily(_db, now) { counts.set(dayKey(now), Math.max(0, used(now) - 1)) },
    isBlocked: error => error instanceof Blocked
  }
  let service
  activate({ onDispose() {}, features: { register(id, feature) { if (id === 'workflow-translation') service = feature.createTranslationService(host) } } })
  return { db, host, jobs, saved, texts, used, service }
}

const replyTo = (prompt, limit = Infinity) => JSON.stringify(prompt.split('\n').filter(line => line.startsWith('{"id":"t')).slice(0, limit)
  .map(line => { const { id, sentence } = JSON.parse(line); return { id, text: `譯文 ${sentence}` } }))
const stateOf = (f, job = target) => f.host.job(f.db, job)

test('keeps cached sentences, normalizes new lines, and preserves only accepted word marks', () => {
  const rows = [
    { sentence: 'Do A.', text: '做 A。', words: ['A', 'Do'] },
    { sentence: 'Do B.', text: null, words: [] }
  ]
  const prompt = translationPrompt('zh-Hant', rows)
  assert.match(prompt, /"text":"做 A。","words":\["A","Do"\]/)
  const answer = JSON.stringify([null, { id: 't9', text: 'ignored' }, { id: 't0', text: 'ignored replacement', words: ['A', 5] }, { id: 't1', text: '  一句\n 話。 ' }])
  assert.deepEqual(translationAnswers(rows, 'Example []\n' + answer), [
    { sentence: 'Do A.', text: null, words: [{ part: 'A', found: 'A' }, { part: 'Do', found: null }] },
    { sentence: 'Do B.', text: '一句 話。', words: [] }
  ])
  assert.deepEqual(translationAnswers(rows, 'nothing'), [])
})

test('keeps a partial reply, requires a new ask after failure, and then reads only the missing sentence', async () => {
  const f = fixture()
  f.texts.set(target.id, ['Run the tests.', 'Read the diff.'])
  assert.equal(f.service.next(f.db, start), null)
  f.service.ask(f.db, target, start)
  await f.service.translate(f.db, target, async prompt => replyTo(prompt, 1), start)
  assert.equal(stateOf(f).error, '有幾句沒有翻譯')
  assert.equal(f.saved.size, 1)
  assert.equal(f.service.next(f.db, start + 2 * minute), null)
  f.service.ask(f.db, target, start + 1)
  assert.equal(f.service.next(f.db, start + minute - 1), null)
  assert.equal(f.service.next(f.db, start + minute).id, target.id)
  await f.service.translate(f.db, target, async prompt => {
    assert.doesNotMatch(prompt, /Run the tests\./)
    return replyTo(prompt)
  }, start + minute)
  assert.equal(stateOf(f).error, null)
  assert.equal(f.saved.size, 2)
  assert.equal(f.service.next(f.db, start + minute), null)
})

test('backs off repeat failures and retries a changed set of missing sentences immediately', async () => {
  const f = fixture()
  f.texts.set(target.id, ['Original sentence.'])
  f.service.ask(f.db, target, start)
  for (const at of [start, start + minute, start + 3 * minute]) {
    assert.equal(f.service.next(f.db, at).id, target.id)
    assert.equal(await f.service.translate(f.db, target, async () => '[]', at), true)
    f.service.ask(f.db, target, at + 1)
  }
  assert.equal(stateOf(f).attempts, 3)
  assert.equal(f.used(start), 3)
  assert.equal(f.service.next(f.db, start + 4 * minute), null)
  f.texts.set(target.id, ['Replacement sentence.'])
  assert.equal(f.service.next(f.db, start + 4 * minute).id, target.id)
})

test('returns a blocked call to its day and does not grow the retry delay', async () => {
  const f = fixture()
  f.texts.set(target.id, ['Run the tests.'])
  for (let i = 0; i < 6; i++) {
    const now = start + i * minute
    f.service.ask(f.db, target, now)
    assert.equal(f.service.next(f.db, now).id, target.id)
    assert.equal(await f.service.translate(f.db, target, async () => { throw new Blocked() }, now), false)
    assert.equal(f.service.next(f.db, now), null)
  }
  assert.equal(f.used(start), 0)
  assert.equal(stateOf(f).attempts, 1)
})

test('packs 40 sentences per call and respects the 60 daily calls', async () => {
  const f = fixture()
  f.texts.set(target.id, Array.from({ length: 41 }, (_, index) => `Sentence ${index}.`))
  f.service.ask(f.db, target, start)
  await f.service.translate(f.db, target, async prompt => replyTo(prompt), start)
  assert.equal(f.used(start), 2)
  assert.equal(f.saved.size, 41)
  for (let i = f.used(start); i < TRANSLATION_LIMITS.runsPerDay; i++) f.host.takeDaily(f.db, TRANSLATION_LIMITS.runsPerDay, start)
  f.texts.set(target.id, ['New sentence.'])
  assert.equal(f.service.next(f.db, start), null)
  f.service.ask(f.db, target, start + day)
  assert.equal(f.service.next(f.db, start + day).id, target.id)
})

test('evicts the least recently asked language from the queue and retains its cache', async () => {
  const f = fixture()
  f.texts.set(target.id, ['Keep the cache.'])
  f.service.ask(f.db, target, start)
  await f.service.translate(f.db, target, async prompt => replyTo(prompt), start)
  for (const [index, locale] of ['de', 'ja', 'fr'].entries()) f.service.ask(f.db, { ...target, locale }, start + index + 1)
  assert.deepEqual([...f.jobs.values()].map(row => row.locale), ['de', 'ja', 'fr'])
  assert.equal(f.saved.size, 1)
  assert.equal(f.service.next(f.db, start + day + 3), null)
})

test('serializes scheduler wakes and stops new dispatches after removal', async () => {
  const { startTranslationScheduler } = require('../dist/scheduler.js')
  const originalSet = global.setTimeout, originalClear = global.clearTimeout
  const timers = new Map()
  global.setTimeout = (fn, ms) => { const token = { unref() {} }; timers.set(token, { fn, ms }); return token }
  global.clearTimeout = token => timers.delete(token)
  const fire = ms => { const row = [...timers].find(([, value]) => value.ms === ms); assert.ok(row); timers.delete(row[0]); row[1].fn() }
  let finish, calls = 0, changed = 0, active = true
  const host = { active: () => active, next: () => true, translate: () => { calls++; return new Promise(resolve => { finish = resolve }) }, changed: () => changed++, wake: { translate() {} } }
  let stop
  try {
    stop = startTranslationScheduler(host)
    host.wake.translate(); fire(1500)
    host.wake.translate(); fire(1500)
    assert.equal(calls, 1)
    active = false
    finish(true)
    await Promise.resolve(); await Promise.resolve()
    assert.equal(calls, 1)
    assert.equal(changed, 1)
    stop()
    assert.equal(timers.size, 0)
    host.wake.translate()
    assert.equal(timers.size, 0)
  } finally { stop?.(); global.setTimeout = originalSet; global.clearTimeout = originalClear }
})

test('disposes only its own scheduler wake when a replacement is present', () => {
  const { startTranslationScheduler } = require('../dist/scheduler.js')
  const host = { active: () => false, next: () => false, translate: async () => false, changed() {}, wake: { translate() {} } }
  const old = startTranslationScheduler(host), newer = startTranslationScheduler(host), wake = host.wake.translate
  old()
  assert.equal(host.wake.translate, wake)
  newer()
})

test('streams the same fingerprint for a partial multilingual job', async () => {
  const f = fixture()
  f.texts.set(target.id, ['First', '讀取 "file"\n🌕', '\ud800', '\\'])
  f.service.ask(f.db, target, start)
  await f.service.translate(f.db, target, async prompt => replyTo(prompt, 1), start)
  const rows = f.host.missing(f.db, target)
  assert.equal(rows.length, 3)
  const old = JSON.stringify(rows.map(row => [row.sentence, row.text, row.words]))
  assert.equal(stateOf(f).missing_sha, require('node:crypto').createHash('sha256').update(old).digest('hex'))
})

test('keeps exact UTF-16 whitespace and row identity in long model replies', () => {
  const rows = [{ sentence: 'first', text: null, words: [] }]
  const raw = '\ufeff🚀\t\rA' + ' '.repeat(24000) + '\n\n\u3000B\ud800\u2029'
  const reply = JSON.stringify([
    { id: 't00000', text: raw }, { id: 't', text: 'invalid' }, { id: 't0\n', text: 'invalid' },
    { id: 't4294967296', text: 'overflow' }, { id: 't0', text: '\u00a0\n\t' }
  ])
  assert.deepEqual(translationAnswers(rows, reply), [{ sentence: 'first', text: '🚀\t\rA B\ud800', words: [] }])
})

test('restores the outer guest through nested host callbacks and fresh calls after failures', () => {
  const outer = fixture(), inner = fixture()
  for (const f of [outer, inner]) {
    f.texts.set(target.id, ['A'])
    f.service.ask(f.db, target, start)
  }
  const read = outer.host.missing
  outer.host.missing = (...args) => {
    assert.equal(inner.service.next(inner.db, start).id, target.id)
    assert.throws(() => translationPrompt('en', [{ get sentence() { throw Error('bad row') } }]), /bad row/)
    return read(...args)
  }
  assert.equal(outer.service.next(outer.db, start).id, target.id)
  assert.match(translationPrompt('en', [{ sentence: 'A', text: null, words: [] }]), /"id":"t0","sentence":"A"/)
})

test('retains the removal snapshot when the host mutates its recency array', () => {
  const f = fixture(), locales = ['en', 'fr', 'de', 'it', 'zh', 'ja']
  f.host.localesByRecency = () => locales
  f.host.removeLocale = (_db, locale) => { locales.splice(locales.indexOf(locale), 1) }
  f.service.ask(f.db, target, start)
  assert.deepEqual(locales, ['en', 'fr', 'de'])
})

test('binds interleaved model promises to the correct storage and job', async () => {
  const first = fixture(), second = fixture()
  let release
  for (const f of [first, second]) {
    f.texts.set(target.id, [f === first ? 'One' : 'Two'])
    f.service.ask(f.db, target, start)
  }
  const pending = first.service.translate(first.db, target, prompt => new Promise(resolve => {
    release = () => resolve(replyTo(prompt))
  }), start)
  await second.service.translate(second.db, target, async prompt => replyTo(prompt), start)
  release()
  await pending
  assert.equal([...first.saved.values()][0].sentence, 'One')
  assert.equal([...second.saved.values()][0].sentence, 'Two')
})

test('keeps long reply storage separate across alternating short and oversized fields', () => {
  const { policy, replyText } = require('../dist/scheduler.js')
  assert.equal(replyText(' x '), 'x')
  const bytes = policy.memory.buffer.byteLength
  for (const length of [8192, 24000, 300000, 5000, 24000]) {
    const source = 'x'.repeat(length)
    assert.equal(replyText('  ' + source + '\n\n已完成  '), source + ' 已完成')
    assert.equal(replyText(' y '), 'y')
  }
  assert.equal(policy.memory.buffer.byteLength, bytes)
})

test('replacing a scheduler for one wake releases its timers and leaves other hosts live', t => {
  const timers = new Set()
  t.mock.method(globalThis, 'setTimeout', () => {
    const timer = { unref() {} }
    timers.add(timer)
    return timer
  })
  t.mock.method(globalThis, 'clearTimeout', timer => timers.delete(timer))
  let scheduler, dispose
  activate({
    features: { register(id, api) { if (id === 'workflow-translation-scheduler') scheduler = api } },
    onDispose(callback) { dispose = callback }
  })
  const wake = {}, other = {}
  const start = wake => scheduler.start({ wake, active: () => false })
  const first = start(wake)
  wake.translate()
  assert.equal(timers.size, 2)
  const second = start(wake)
  assert.equal(timers.size, 1)
  first()
  wake.translate()
  assert.equal(timers.size, 2)
  start(other)
  assert.equal(timers.size, 3)
  second()
  assert.equal(timers.size, 1)
  dispose()
  start(other)
  assert.equal(timers.size, 0)
})
