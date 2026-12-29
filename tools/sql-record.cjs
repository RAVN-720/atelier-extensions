// Hosted tests only. Instrument argument evaluation, including SDK adapters and mocks,
// without wrapping SQLite itself (which would also see test setup and fixture queries).
const { createHash } = require('node:crypto')
const { appendFileSync, mkdirSync } = require('node:fs')
const { registerHooks } = require('node:module')
const { join } = require('node:path')
const { fileURLToPath } = require('node:url')
const { threadId } = require('node:worker_threads')
const { isRegExp } = require('node:util/types')

const output = process.env.ATELIER_SQL_RECORDINGS
if (output) {
  mkdirSync(output, { recursive: true })
  const log = join(output, process.pid + '-' + threadId + '.jsonl')
  const seen = new Set()
  let parser
  function record(location, value) {
    const entry = JSON.stringify([location, value])
    if (!seen.has(entry)) {
      appendFileSync(log, entry + '\n')
      seen.add(entry)
    }
  }
  // Evaluate the receiver and its property once, before the arguments. The
  // wrapper invokes the original method with exactly the original this value.
  globalThis[Symbol.for('atelier.recordSQL')] = (location, receiver, method, optionalReceiver, optionalCall) => {
    if (optionalReceiver && receiver == null) return
    const fn = receiver[method]
    if (optionalCall && fn == null) return
    return (...args) => {
      const text = args[0]
      if (isRegExp(receiver) || typeof text !== 'string') record(location, null)
      else if (parser.looksLikeSql(text)) record(location, text)
      // A string with no recognizable SQL still needs review. Never copy
      // arbitrary values from unrelated methods into the public inventory.
      else record(location, false)
      return Reflect.apply(fn, receiver, args)
    }
  }
  registerHooks({
    load(url, context, nextLoad) {
      const result = nextLoad(url, context)
      if (!url.startsWith('file:') || result.source == null) return result
      const path = fileURLToPath(url).replaceAll('\\', '/')
      const match = path.match(/\/packages\/([a-z0-9-]+)\/(.+\.[cm]?js)$/)
      if (!match || path.includes('/node_modules/')) return result
      const source = result.source.toString()
      if (!/prepare|exec/.test(source)) return result
      parser ??= require('./sql-calls.mjs')
      const { calls, serverScript } = parser
      const [, id, file] = match
      if (!serverScript(file)) return result
      const digest = createHash('sha256').update(source).digest('hex')
      const edits = []
      for (const { hook, offset } of calls(file, source)) {
        if (!hook) continue
        const { end, calleeEnd, method, optionalReceiver, optionalCall } = hook
        const location = JSON.stringify([id, file, digest, offset])
        const chain = optionalReceiver && !optionalCall ? '?.' : ''
        edits.push([offset, offset, 'globalThis[Symbol.for("atelier.recordSQL")](' + location + ',('],
          [end, calleeEnd, `),"${method}",${optionalReceiver},${optionalCall})${chain}`])
      }
      let code = source
      // Inner receivers can start at the same offset as an outer call.
      for (const [start, end, insertion] of edits.reverse().sort(([a], [b]) => b - a)) {
        code = code.slice(0, start) + insertion + code.slice(end)
      }
      return { ...result, source: code }
    }
  })
}
