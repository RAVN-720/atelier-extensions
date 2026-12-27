// Node bindings for the server-side editor. The browser keeps its separate
// CSP-safe reader. Only UTF-16 windows and numeric coordinates enter Wasm.
const reader = require('../dist/shared/prompt-reader.js')
const binary = require('../src/shared/prompt-wasm.json')

const { promptSentences } = reader.editor

const moduleBytes = new WebAssembly.Module(Buffer.from(binary.wasm, 'base64'))
const absent = () => -1
const none = () => false
const noPlan = { destination: absent, accepts: none, reject: none, hide: none, blank: none, missing: absent, validate: none }
function guest({ balance = noPlan, equal = none, unit = absent, read = absent, copy = absent, hiddenIndex = absent, hiddenUnit = absent } = {}) {
  let view
  const chars = () => {
    if (view?.buffer !== exports.memory.buffer) view = new Uint16Array(exports.memory.buffer)
    return view
  }
  const { exports } = new WebAssembly.Instance(moduleBytes, { balance, env: {
    equal, unit, hidden_index: hiddenIndex, hidden_unit: hiddenUnit,
    read_units: (row, offset, ptr, size) => read(row, offset, chars(), ptr >>> 1, size),
    copy_pair: (i, j, n, ptr) => copy(i, j, n, chars(), ptr >>> 1)
  } })
  return exports
}
function buffer(engine, size) {
  if (size > 0x1fffffff) throw new RangeError('Comparison exceeds Wasm address space')
  const offset = engine.reserve(size)
  return new Uint32Array(engine.memory.buffer, offset, size)
}
function result(engine, method, error) {
  const n = engine.evaluate(method)
  if (!n) throw new Error(error)
  return buffer(engine, n)
}
const put = (data, at, text, start, size) => {
  for (let i = 0; i < size; i++) data[at + i] = text.charCodeAt(start + i)
  return at + size
}

const sentenceTexts = text => promptSentences(text).map(({start, end}) => text.slice(start, end))
function sentenceSpan(text, first, last = first) {
  const rows = promptSentences(text)
  if (first < 0 || last >= rows.length || first > last) return null
  const quote = []
  for (let i = first; i <= last; i++) quote.push(text.slice(rows[i].start, rows[i].end))
  return { from: { sentence: first, offset: 0 }, to: { sentence: last, offset: rows[last].end - rows[last].start },
    locale: null, quote: quote.join(' ') }
}

let idle
function spansOverlap(a, b) {
  if (!a || !b) return !a && !b
  const engine = idle ??= guest()
  return !!engine.overlap(a.locale === b.locale, a.from.sentence, a.from.offset, a.to.sentence, a.to.offset,
    b.from.sentence, b.from.offset, b.to.sentence, b.to.offset)
}

// Slot numbers interleave left and alternative sentences, then the right
// side. Exact comparison checks every candidate without copying substrings.
function dictionary(left, right, alias, base, next) {
  const cut = left.length * 2
  if (typeof alias === 'function') return { equal: (i, j) => alias(i, right[j]) }
  if (base === undefined) {
    const word = i => i >= cut ? right[i - cut] : (i & 1 ? alias : left)[i >>> 1]
    return {
      equal: (i, j) => word(i) === word(j),
      read(i, offset, data, at, size) {
        const value = word(i)
        if (value == null) return -1
        const n = Math.min(size, value.length - offset)
        put(data, at, value, offset, n)
        return n
      }
    }
  }
  const source = i => i >= cut ? next : base
  const range = i => i >= cut ? right[i - cut] : left[i >>> 1]
  return {
    equal(i, j) {
      const a = range(i), b = range(j)
      if (a.end - a.start !== b.end - b.start) return false
      const x = source(i), y = source(j)
      for (let k = 0; k < a.end - a.start; k++) {
        if (x.charCodeAt(a.start + k) !== y.charCodeAt(b.start + k)) return false
      }
      return true
    },
    read(i, offset, data, at, size) {
      if (i < cut && (i & 1)) return -1
      const row = range(i)
      const n = Math.min(size, row.end - row.start - offset)
      put(data, at, source(i), row.start + offset, n)
      return n
    },
    copy(i, j, n, data, at) {
      if (i + n > base.length || j + n > next.length) throw new Error('Invalid comparison range')
      put(data, at, base, i, n)
      put(data, at + n, next, j, n)
    }
  }
}

function compare(left, right, alias, mode, base, next, cells) {
  // Every callback can reenter the editor. Drop the instance and all captured
  // text after consuming its numeric result, even when a callback throws.
  const engine = guest(dictionary(left, right, alias, base, next))
  const count = left.length + right.length
  const start = 3 + count + left.length
  const input = buffer(engine, start + (mode === 2 ? count * 2 + 1 + (cells?.length ?? 0) : 0))
  input.set([left.length, right.length, base?.length ?? 0])
  if (mode === 2) {
    let at = start
    for (const list of [left, right]) for (const row of list) {
      input[at++] = row.start
      input[at++] = row.end
    }
    input[at++] = next.length
    if (cells) for (const cell of cells) {
      input[at++] = cell.base !== null && (cell.decisionId || cell.issueId || cell.movedTo) ? cell.base + 1 : 0
    }
  }
  return result(engine, mode, 'Invalid comparison input').subarray(1)
}

function diffText(base, next, sentences = promptSentences(base), cells) {
  const out = compare(sentences, promptSentences(next), null, 2, base, next, cells)
  const edits = []
  for (let i = 0; i < out.length; i += cells?.length ? 5 : 4) {
    const edit = { start: out[i], end: out[i + 1], text: next.slice(out[i + 2], out[i + 3]) }
    if (cells) edit.cell = cells.length ? cells[out[i + 4] - 1] : undefined
    edits.push(edit)
  }
  return edits
}
const index = code => (code & 0x7fffffff) - 1
function draftCells(base, next, shown) {
  const codes = compare(base, next, shown ?? [], 5)
  return next.map((edited, i) => ({ base: codes[i] ? index(codes[i]) : null,
    state: codes[i] >>> 31 ? 'same' : shown === null ? 'draft' : 'pending', edited }))
}
function pairSentences(base, next, alias = []) {
  const codes = compare(base, next, alias, typeof alias === 'function' ? 1 : 0)
  const toNew = Array.from(codes.subarray(0, base.length), code => code ? {index: index(code), same: !!(code >>> 31)} : null)
  return { toNew, added: Array.from(codes.subarray(base.length)) }
}

function layoutKernel() {
  const ids = new Map()
  return { guest: guest(), ids, intern(value) {
    if (!ids.has(value)) ids.set(value, ids.size)
    return ids.get(value)
  } }
}

function reading() {
  const text = { words: [], final: '', expected: '' }
  const kernel = guest({
    equal(i) {
      const {start, end} = text.words[i]
      return end - start === text.expected.length && text.final.startsWith(text.expected, start)
    },
    unit(i, at) {
      if (i === -1) return at === -1 ? text.expected.length : text.expected.charCodeAt(at)
      const {start, end} = text.words[i]
      return at === -1 ? end - start : text.final.charCodeAt(start + at)
    }
  })
  return { kernel, text }
}

let idleReader
function readPositions(final, count, read, standing) {
  const reader = idleReader ?? reading(), { kernel, text } = reader
  idleReader = undefined
  try {
    text.final = final
    text.words = promptSentences(final)
    kernel.begin_reading(text.words.length)
    for (let i = 0; i < count; i++) {
      for (const value of read(i)) { text.expected = value; kernel.expected() }
      if (standing) {
        const first = kernel.first_match()
        standing.push(first ? [first - 1, kernel.last_match() - 1] : null)
      }
    }
    const missing = kernel.missing()
    if (kernel.memory.buffer.byteLength <= 256 * 1024) {
      kernel.begin_reading(0)
      idleReader = reader
    }
    return missing
  } finally {
    text.words = []
    text.final = text.expected = ''
  }
}

// Node supplies Unicode case handling and Unicode property classes. The
// exposure kernel checks candidate lines, including previously hidden text.
function exposesHiddenText(hidden, next, lines, known, heads) {
  const normalize = value => value.toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, ' ').trim()
  const changed = line => line && !heads.has(line.edited) && !known.has(line.edited)
  if (!next.some(value => !known.has(value)) && !lines.some(changed)) return false
  let row = ''
  const unique = new Set()
  for (const value of hidden) {
    const words = normalize(value)
    if (words) unique.add(words)
  }
  const phrases = [...unique]
  if (!phrases.length) return false
  const engine = guest({
    hiddenIndex: (id, from) => row.indexOf(phrases[id], from),
    hiddenUnit: at => row.charCodeAt(at)
  })
  for (const words of phrases) engine.exposure_phrase(words.length, /\p{Script=Han}/u.test(words))
  const hits = new Map()
  let pending = false
  function inspect(text) {
    let start = 0
    for (;;) {
      const end = text.indexOf('\n', start)
      row = normalize(end < 0 ? text.slice(start) : text.slice(start, end))
      if (row && !hits.has(row) && engine.exposure_matches(row.length)) {
        const id = hits.size
        hits.set(row, id)
        pending = !!engine.exposure_account(id, false)
      }
      if (end < 0) break
      start = end + 1
    }
  }
  for (const value of next) if (!known.has(value)) inspect(value)
  for (const line of lines) if (changed(line)) inspect(line.edited)
  for (const visible of [known, heads]) for (const value of visible) {
    if (!pending) return false
    const id = value === null ? undefined : hits.get(normalize(value))
    if (id !== undefined) pending = !!engine.exposure_account(id, true)
  }
  return pending
}

function draftSentences(text, shown) {
  const rows = promptSentences(text)
  if (rows.length < 2 || !shown.length) return rows
  const n = shown.reduce((sum, row) => row ? sum + 1 + row.length : sum, 2 + 2 * rows.length + text.length)
  if (n > 0x1fffffff) throw new RangeError('Draft exceeds Wasm address space')
  const engine = guest(), data = buffer(engine, n)
  data.set([rows.length, text.length])
  let at = 2
  for (const row of rows) { data[at++] = row.start; data[at++] = row.end }
  at = put(data, at, text, 0, text.length)
  for (const value of shown) if (value) {
    data[at++] = value.length
    at = put(data, at, value, 0, value.length)
  }
  let first = 0
  return Array.from(result(engine, 4, 'Invalid draft'), last => {
    const row = { ...rows[first], end: rows[last].end }
    first = last + 1
    return row
  })
}

function matches(text, words, mode) {
  if (mode === 'fold') {
    // Final sigma is contextual. FEFF becomes a boundary before casing.
    const lower = s => (s.includes('Σ') ? s.replace(/\s+/g, ' ').trim() : s).toLowerCase()
    words = lower(words)
    if (!/[\p{L}\p{N}]/u.test(words)) return 1
    text = lower(text)
  }
  const engine = idle ?? guest()
  idle = undefined
  put(buffer(engine, words.length), 0, words, 0, words.length)
  engine.start(mode === 'exact')
  let at = 0, count
  do {
    const size = Math.min(text.length - at, 8192)
    put(buffer(engine, size), 0, text, at, size)
    at += size
    count = engine.feed(at === text.length)
  } while (at < text.length)
  if (engine.memory.buffer.byteLength <= 4 * 1024 * 1024) idle = engine
  return count
}

function supersededByOverlap(decisions) {
  const ids = new Map(), locales = new Map()
  for (const row of decisions) if (row.span && !ids.has(row)) ids.set(row, ids.size)
  const superseded = new Set()
  if (ids.size < 2) return superseded
  const engine = guest(), input = buffer(engine, ids.size * 11)
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength)
  for (const [{ span: { from, to, locale }, decidedAt }, i] of ids) {
    if (!locales.has(locale)) locales.set(locale, locales.size)
    input[i * 11] = locales.get(locale)
    let at = i * 44 + 4
    for (const value of [from.sentence, from.offset, to.sentence, to.offset, decidedAt]) {
      view.setFloat64(at, value, true)
      at += 8
    }
  }
  const out = result(engine, 6, 'Invalid decision spans')
  for (const [row, i] of ids) if (out[i+1]) superseded.add(row)
  return superseded
}

function instructionGroups(rows) {
  if (!rows.length) return []
  const n = rows.reduce((sum, row) => sum + row.sentences.length + 1, 0)
  if (n > 0x1fffffff) throw new RangeError('Instruction list exceeds Wasm address space')
  const engine = guest(), data = buffer(engine, n)
  let at = 0
  for (const {sentences} of rows) {
    data[at++] = sentences.length
    data.set(sentences, at)
    at += sentences.length
  }
  const out = result(engine, 3, 'Invalid instruction groups'), groups = []
  let i = 0
  while (i < out.length) {
    const count = out[i++], asked = [], sentences = new Set()
    for (let j = 0; j < count; j++) {
      const row = rows[out[i++]]
      asked.push(row.decision)
      for (const id of row.sentences) sentences.add(id)
    }
    groups.push({ asked, sentences })
  }
  return groups
}

const actions = ['dismiss', 'request', 'accept', 'finalize', 'publish']
function proposal(phase, running, pending) {
  return actions[(idle ??= guest()).proposal(phase, running, pending)]
}
const limits = () => ({ runsPerDay: (idle ??= guest()).daily_limit() })
// Borrow both strings during one synchronous, non-reentrant check.
// Drop slots on errors as well as success. A large sort arena is disposable.
let inspector, guide
const input = ['', '']
function shape(mode, left, right = '', range, blank) {
  const api = inspector ??= guest({
    unit: (row, i) => input[row].charCodeAt(i),
    read(row, offset, data, at, size) { put(data, at, input[row], offset, size); return size }
  })
  input[0] = left
  input[1] = right
  try {
    return range ? api.removal_end(left.length, range.lineEnd, range.kind === 'header', blank)
      : api.shape(mode, left.length, right.length)
  }
  finally {
    input[0] = input[1] = ''
    if (api.memory.buffer.byteLength > 1024 * 1024) inspector = undefined
  }
}
const removalEnd = (text, range, blank) => shape(0, text, '', range, blank)
const marked = text => !!shape(0, text)
const columns = text => shape(1, text)
const sameLinks = (a, b) => a === b || (!a.includes('](') && !b.includes('](')) || !!shape(2, a, b)
function planGuide() {
  const api = idle ??= guest()
  return guide ??= Buffer.from(api.memory.buffer, api.guide_ptr(), api.guide_len()).toString()
}
function findingLinks(sentences, issues) {
  if (!issues.length) return new Uint32Array(0)
  const engine = idle ?? guest(), n = sentences.length
  idle = undefined
  const data = buffer(engine, n + 2 * issues.length)
  for (let i = 0; i < n; i++) data[i] = sentences[i].start
  for (let i = 0; i < issues.length; i++) {
    const { sentenceStart: at, kind } = issues[i]
    data[n + 2*i] = Number.isInteger(at) && at >= 0 && at < 0xffffffff ? at : 0xffffffff
    data[n + 2*i + 1] = kind === 'clarity' ? 1 : kind === 'contradiction' ? 2 : kind === 'duplication' ? 3 : kind === 'layering' ? 4 : 0
  }
  engine.link_findings(n)
  const links = data.slice(0, n + issues.length)
  if (engine.memory.buffer.byteLength <= 4 * 1024 * 1024) idle = engine
  return links
}
const automaticRewrite = (table, count) => (idle ??= guest()).automatic_rewrite(table, count)
// Reuse only the guest. No prompt or sentence array may survive a call.
let windowGuest
function createWindowGuest() {
  const state = {}
  state.api = guest({
    unit(row, i) {
      if (row === 0) return state.before[i].start
      const range = state.after[i]
      return row === 1 ? range.start : row === 2 ? range.end : state.next.charCodeAt(range.end - 1)
    },
    equal(i, j) {
      const a = state.before[i], b = state.after[j]
      if (a.end - a.start !== b.end - b.start) return false
      for (let k = 0; k < a.end - a.start; k++) {
        if (state.base.charCodeAt(a.start + k) !== state.next.charCodeAt(b.start + k)) return false
      }
      return true
    }
  })
  return state
}
function inspectWindow(next, base, start, end, most, parsed) {
  const after = promptSentences(next)
  const before = base === null ? null : parsed ?? promptSentences(base)
  const state = windowGuest ??= createWindowGuest()
  const api = state.api
  state.before = before
  state.after = after
  state.base = base
  state.next = next
  try {
    return before === null ? api.sentence_count(after.length)
      : !!api.fits_window(before.length, after.length, start, end, Math.min(most, after.length))
  } finally {
    state.before = state.after = state.base = state.next = null
  }
}
const sentenceCount = text => inspectWindow(text, null)
const editKinds = ['instruction', 'rewrite', 'carry', 'carry_new']
// The existing table rows already cover the whole document. Borrow them
// for this check only. Local prose still needs its own parsed window.
function fitsEdit(work, rows, i, text, kind, edited = '', part) {
  const current = rows[i], prev = rows[i - 1] ?? current, next = rows[i + 1] ?? current
  const { start, end } = current, original = kind === 'instruction' ? '' : work.slice(start, end)
  if (part) text = original.slice(0, part.from) + text + original.slice(part.to)
  const row = current.form === 'row'
  const table = row || prev.form === 'row' || next.form === 'row'
  const limit = (idle ??= guest()).edit_limit(editKinds.indexOf(kind), row, !!part,
    text.includes('\n'), original.includes('\n'), kind !== 'instruction' && marked(text),
    row && !part && (kind === 'carry' || kind === 'carry_new') && columns(text) === columns(edited),
    kind === 'carry' && (!row || part) ? sentenceCount(edited) : 0)
  if (limit <= 0) return false
  const from = table ? 0 : prev.lineStart, to = table ? work.length : next.end
  return inspectWindow(work.slice(from, start) + text + work.slice(end, to), work.slice(from, to),
    start - from, start - from + text.length, limit, table ? rows : undefined)
}
// Keep the source strings in Node. The guest orders edits and adjusts
// deletion boundaries from the adjacent UTF-16 units alone.
function composeParts(source, parts, off) {
  if (!parts.length) return source
  const engine = idle ?? guest()
  idle = undefined
  const words = buffer(engine, parts.length * 6)
  let n = 0
  for (let i = 0; i < parts.length; i++) {
    const { from, to, text, op } = parts[i]
    if (off.has(op)) continue
    words[n++] = from
    words[n++] = to
    words[n++] = i
    words[n++] = source.charCodeAt(from - 1)
    words[n++] = source.charCodeAt(to)
    words[n++] = text.length ? text.charCodeAt(text.length - 1) + 1 : 0
  }
  if (engine.memory.buffer.byteLength <= 4 * 1024 * 1024) idle = engine
  if (!n) return source
  if (n < words.length) engine.reserve(n)
  const rows = result(engine, 7, 'Invalid prompt edit layout')
  let next = '', at = 0
  for (let i = 0; i < n; i += 6) {
    next += source.slice(at, rows[i]) + parts[rows[i + 2]].text
    at = rows[i + 1]
  }
  next = (next + source.slice(at)).trim()
  return /[\p{L}\p{N}]/u.test(next) ? next : null
}
// Never put this instance in the idle slot. Its callbacks close over
// the current prompt and may run another plan synchronously.
function fitMoves(moves, off, refuses, back) {
  if (!moves.length) return
  const ids = new Map()
  let reason
  const engine = guest({ balance: {
    ...noPlan,
    destination(i) {
      const { op, target } = moves[i]
      if (off.has(op)) return 0
      const key = JSON.stringify(target)
      if (!ids.has(key)) ids.set(key, ids.size + 1)
      return ids.get(key) * 2 + Number(op.startsWith('auto:'))
    },
    accepts(ptr, size) {
      const rows = new Uint32Array(engine.memory.buffer, ptr, size)
      const problem = refuses(moves[rows[0]].target, Array.from(rows, i => moves[i].quote))
      if (problem) reason = problem
      return !problem
    },
    reject(i) { back(moves[i].op, reason) }
  } })
  engine.place_moves(moves.length)
}
function fitEdits(ops, off, blank, missing, back, validate) {
  guest({ balance: {
    ...noPlan, blank: on => blank(!!on), missing, validate,
    hide(first, hidden) {
      for (let i = first; i < ops.length; i++) {
        if (hidden) off.add(ops[i])
        else off.delete(ops[i])
      }
    },
    reject(i) { back(ops.splice(i, 1)[0]) }
  } }).fit_edits(ops.length)
}
module.exports = {
  fitMoves, fitEdits, composeParts,
  fitsEdit, removalEnd, answerVerdict: (edit, translated, increased, whole, size, done) =>
    (idle ??= guest()).answer_verdict(edit, translated, increased, whole, size, done),
  automaticRewrite, findingLinks,
  marked, columns, sameLinks, planGuide,
  ...reader.editor, proposal, limits, sentenceTexts, sentenceSpan, spansOverlap, layoutKernel, readPositions,
  exposesHiddenText, draftCells, pairSentences, draftSentences, matches, diffText, supersededByOverlap, instructionGroups
}
