// Timers belong to Node. Each scheduler has a private Rust state machine.
const moduleBytes = new WebAssembly.Module(Buffer.from('__WASM__', 'base64'))
const create = () => new WebAssembly.Instance(moduleBytes, { queue }).exports
exports.startTranslationScheduler = function startTranslationScheduler(host) {
  const state = create()
  let timer, due
  async function pass(fromWake) {
    if (!state.begin(fromWake)) return
    try {
      if (!host.active()) return
      while (state.poll() && host.active() && host.next()) {
        const more = await host.translate()
        host.changed()
        if (!more) break
      }
    } catch (error) { console.error('[workflow-prompts] translating failed:', error) }
    finally { state.finish() }
  }
  function wake() {
    const delay = state.wake()
    if (delay) {
      due = setTimeout(() => { due = undefined; void pass(1) }, delay)
      due.unref()
    }
  }
  function tick() {
    const delay = state.poll()
    if (delay) {
      timer = setTimeout(() => { void pass(0); tick() }, delay)
      timer.unref()
    }
  }
  host.wake.translate = wake
  tick()
  return () => {
    state.stop()
    clearTimeout(timer)
    clearTimeout(due)
    if (host.wake.translate === wake) host.wake.translate = () => undefined
  }
}

// Normalization has no imports. Reuse one wiped scratch guest per answer batch for long
// fields up to 512 KiB of linear memory. Discard larger or interrupted guests.
function field(input, index) {
  if (input.length > 0x3fffffff) throw new RangeError('Translation field exceeds Wasm address space')
  const isolated = input.length > 4096
  const engine = isolated ? frame?.scratch ?? create() : exports.policy
  if (isolated && frame) frame.scratch = undefined
  const pointer = engine.reserve_field(input.length)
  const bytes = Buffer.from(engine.memory.buffer, pointer, input.length * 2)
  try {
    bytes.write(input, 'utf16le')
    const value = index ? engine.reply_index() : bytes.toString('utf16le', 0, engine.normalize_reply() * 2)
    if (isolated && frame?.answers && engine.memory.buffer.byteLength <= 512 * 1024) frame.scratch = engine
    return value
  } finally { bytes.fill(0) }
}
exports.replyIndex = input => field(input, true)
exports.replyText = input => field(input, false)

// The guest invokes these host operations synchronously. Restore the previous
// binding on reentry and on exceptions; no active job survives an await.
const { createHash } = require('node:crypto')
const { lastJsonValue } = require('../dist/model-json.js')
let frame, idle
function invoke(context, method, ...args) {
  const previous = frame, guest = idle ?? create()
  idle = undefined
  frame = context
  try {
    const result = guest[method](...args)
    idle = guest // Never reuse an interrupted guest.
    return result
  } finally { frame = previous }
}

function fingerprint(rows) {
  const hash = createHash('sha256').update('[')
  for (let i = 0; i < rows.length; i++) {
    const { sentence, text, words } = rows[i]
    if (i) hash.update(',')
    hash.update(JSON.stringify([sentence, text, words]))
  }
  return hash.update(']').digest('hex')
}

const fields = ['sentence', 'text', 'words']
const errors = [null, '有幾句沒有翻譯', '翻譯失敗']
const fragments = new Map()
const queue = {
  literal(ptr, size) {
    const key = ptr * 65536 + size // static template fragments below 64 KiB
    let text = fragments.get(key)
    if (text === undefined) {
      text = Buffer.from(exports.policy.memory.buffer, ptr, size).toString()
      fragments.set(key, text)
    }
    frame.prompt += text
  },
  locale() { frame.prompt += frame.locale },
  row_id(i) { frame.prompt += i },
  property(i, key) { return key === 1 ? frame.rows[i].text !== null : frame.rows[i].words.length },
  emit(i, key) { frame.prompt += JSON.stringify(frame.rows[i][fields[key]]) },
  answer_index(i) { return exports.replyIndex(String(frame.answers[i]?.id)) },
  normalize(i) {
    const text = frame.answers[i]?.text
    frame.normalized = typeof text === 'string' ? exports.replyText(text) : ''
    return frame.normalized.length
  },
  begin_answer(i, useText) {
    frame.source = frame.rows[i]
    frame.marks = []
    frame.saved.push({ sentence: frame.source.sentence, text: useText ? frame.normalized : null, words: frame.marks })
  },
  mark(i, j) {
    const words = frame.answers[i].words
    const found = Array.isArray(words) ? words[j] : null
    frame.marks.push({ part: frame.source.words[j], found: typeof found === 'string' ? found : null })
  },
  remove_locale(i) { frame.host.removeLocale(frame.db, frame.locales[i]) },
  load_job(i) {
    const { host, db, jobs } = frame
    frame.before = host.job(db, jobs[i])
    frame.rows = host.missing(db, jobs[i])
    frame.sha = undefined
    return !frame.rows.length ? 0 : frame.before?.error ? 2 : 1
  },
  unchanged() { return frame.before?.missing_sha === (frame.sha ??= fingerprint(frame.rows)) },
  previous(i) { return frame.before[['attempts', 'failed_at', 'asked_at'][i]] ?? NaN },
  settle(code, attempts) {
    const { host, db, job, now, sha } = frame
    host.settle(db, job, { error: errors[code], failed_at: code ? now : null, missing_sha: sha, attempts })
  },
  take() { return frame.host.takeDaily(frame.db, exports.policy.daily(), frame.now) },
  refund() { frame.host.returnDaily(frame.db, frame.now) }
}

exports.policy = create()
exports.TRANSLATION_BATCH = exports.policy.batch()
exports.TRANSLATION_LIMITS = { runsPerDay: exports.policy.daily(), locales: exports.policy.locales(), longestWaitMs: exports.policy.cap() }

exports.translationPrompt = (locale, rows) => {
  const io = { locale, rows, prompt: '' }
  invoke(io, 'prompt', rows.length)
  return io.prompt
}
exports.translationAnswers = (rows, reply) => {
  const answers = lastJsonValue(reply, '[')
  const io = { rows, answers, saved: [] }
  if (Array.isArray(answers)) invoke(io, 'align', rows.length, answers.length)
  return io.saved
}

exports.createTranslationService = host => {
  const hasBudget = (db, now) => host.dailyLeft(db, exports.policy.daily(), now)
  function ask(db, job, now) {
    host.ask(db, job, now)
    const locales = Array.from(host.localesByRecency(db, job.locale))
    invoke({ host, db, locales }, 'retain', locales.length)
  }
  function next(db, now) {
    if (!hasBudget(db, now)) return null
    const jobs = host.recentJobs(db, exports.policy.recent_start(now), exports.policy.batch())
    return jobs[invoke({ host, db, jobs }, 'select_job', jobs.length, now)] ?? null
  }
  async function translate(db, job, run, now) {
    const rows = host.missing(db, job)
    const io = { host, db, now }
    function finish(failed, blocked) {
      const left = host.missing(db, job), sha = fingerprint(left), before = host.job(db, job)
      return !!invoke({ ...io, job, sha, before }, 'complete', left.length, failed, blocked)
    }
    try {
      let start = 0, end
      while ((end = invoke(io, 'reserve', start, rows.length))) {
        if (end < 0) throw Error('今天的翻譯次數已經用完')
        const batch = rows.slice(start, end)
        let reply
        try { reply = await run(exports.translationPrompt(job.locale, batch)) }
        catch (error) { invoke(io, 'rejected', host.isBlocked(error)); throw error }
        const answers = exports.translationAnswers(batch, reply)
        if (!answers.length) throw Error('翻譯沒有結果')
        host.save(db, job.locale, answers, now)
        start = end
      }
      return finish(false, false)
    } catch (error) {
      console.error('[workflow-prompts] translation failed:', error)
      return finish(true, host.isBlocked(error))
    }
  }
  return { ask, hasBudget, translate, next }
}

exports.activate = context => {
  // The host wraps one shared wake object in a new adapter on restart.
  const stops = new Map()
  let disposed = false
  context.onDispose(() => {
    disposed = true
    for (const stop of stops.values()) stop()
    stops.clear()
  })
  context.features.register('workflow-translation-scheduler', {
    start(host) {
      if (disposed) return () => {}
      const key = host.wake
      const stop = exports.startTranslationScheduler(host)
      stops.get(key)?.()
      stops.set(key, stop)
      return () => {
        if (stops.get(key) !== stop) return
        stops.delete(key)
        stop()
      }
    }
  })
  context.features.register('workflow-translation', { createTranslationService: exports.createTranslationService })
}
