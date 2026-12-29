// Hosted tests only. Instrument argument evaluation, including SDK adapters and mocks,
// without wrapping SQLite itself (which would also see test setup and fixture queries).
const { createHash } = require('node:crypto')
const { appendFileSync, mkdirSync } = require('node:fs')
const { registerHooks } = require('node:module')
const { join } = require('node:path')
const { fileURLToPath } = require('node:url')
const { threadId } = require('node:worker_threads')

const output = process.env.ATELIER_SQL_RECORDINGS
if (output) {
  mkdirSync(output, { recursive: true })
  const log = join(output, process.pid + '-' + threadId + '.jsonl')
  const seen = new Set()
  globalThis[Symbol.for('atelier.recordSQL')] = (location, text) => {
    // Ambiguous non-SQL methods such as a pattern passed to a helper's
    // .exec() must never contribute arbitrary fixture values. A site with
    // no recognizable SQL remains unverified.
    if (typeof text === 'string' && /^\s*(?:select|with|insert|replace|update|delete|create|alter|drop|begin|end|commit|rollback|savepoint|release|pragma|explain|vacuum|attach|detach|reindex|analyze|--|\/\*)/i.test(text)) {
      const entry = JSON.stringify([location, text])
      if (!seen.has(entry)) {
        appendFileSync(log, entry + '\n')
        seen.add(entry)
      }
    }
    return text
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
      const { calls, serverScript } = require('./sql-calls.mjs')
      const [, id, file] = match
      if (!serverScript(file)) return result
      const digest = createHash('sha256').update(source).digest('hex')
      const edits = []
      for (const { argument, offset } of calls(file, source)) {
        if (!argument || argument.getText().startsWith("...")) continue
        const location = JSON.stringify([id, file, digest, offset])
        edits.push([argument.getStart(), 'globalThis[Symbol.for("atelier.recordSQL")](' + location + ',('], [argument.end, '))'])
      }
      let code = source
      for (const [at, insertion] of edits.sort(([a], [b]) => b - a)) code = code.slice(0, at) + insertion + code.slice(at)
      return { ...result, source: code }
    }
  })
}
