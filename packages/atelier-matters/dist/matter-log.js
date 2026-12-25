'use strict'
const { openSync, fstatSync, readSync, closeSync } = require('node:fs')
const { StringDecoder } = require('node:string_decoder')
const { createTimelineIndex } = require('./rules.js')
const { matterTimeZone, matterUserName, zonedInstant } = require('./settings.js')
const kinds = [null, 'start', 'fallback', 'close-asked', 'closed', 'reopened', 'check', 'notified']
exports.matterLogMarker = kind => '<!-- matter:' + kind + ' -->'

// Scratch belongs to one read. Detach selected fields so retaining a short
// label never keeps a full source file or its Wasm buffer alive.
function feed(guest, text, name) {
  const length = text.length + name.length
  const offset = guest.reserve(length)
  const units = new Uint16Array(guest.memory.buffer, offset, length)
  for (let i = 0; i < text.length; i++) units[i] = text.charCodeAt(i)
  for (let i = 0; i < name.length; i++) units[text.length + i] = name.charCodeAt(i)
  guest.parse(text.length)
}
const detach = value => Buffer.from(value, 'utf16le').toString('utf16le')

function logParser(options) {
  const zone = options.timeZone ?? matterTimeZone()
  const name = options.userName === undefined ? matterUserName() : options.userName
  const rows = []
  let current = ''
  const guest = createTimelineIndex({ field(kind, a, b, c, d, e, f) {
    if (!kind) rows.push({ at: zonedInstant(a, b, c, d, e, zone), marker: kinds[f], lines: [] })
    else {
      const row = rows[rows.length - 1]
      if (c) row.marker = kinds[c]
      row.lines.push(detach(current.slice(a, b)))
    }
  } })
  // Only whole lines cross the guest boundary. Rust retains heading state,
  // while offsets refer to this chunk and never to the full source file.
  return { rows, push(text) {
    current = text
    feed(guest, text, name ?? '')
    current = ''
  } }
}

const CHUNK = 65536
exports.parseMatterLog = (text, options = {}) => {
  const parser = logParser(options)
  for (let start = 0; start < text.length;) {
    const lf = text.indexOf('\n', start + CHUNK - 1)
    const end = lf < 0 ? text.length : lf + 1
    parser.push(text.slice(start, end))
    start = end
  }
  return parser.rows
}

exports.readMatterLog = (path, options = {}) => {
  const parser = logParser(options)
  const decoder = new StringDecoder('utf8')
  const bytes = Buffer.allocUnsafe(CHUNK)
  let fd, remaining, pending = ''
  try {
    try {
      fd = openSync(path, 'r')
      remaining = fstatSync(fd).size
    } catch { return [] }
    // As with the previous full-file read, an I/O error discards the entire
    // partial result. Decoder and time-zone failures still propagate.
    while (remaining) {
      let n
      try { n = readSync(fd, bytes, 0, Math.min(remaining, CHUNK), null) } catch { return [] }
      if (!n) break
      remaining -= n
      const text = decoder.write(bytes.subarray(0, n))
      const end = text.lastIndexOf('\n') + 1
      if (end) {
        parser.push(pending + text.slice(0, end))
        pending = text.slice(end)
      } else pending += text
    }
    parser.push(pending + decoder.end())
    return parser.rows
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
exports.parseMatterAgents = text => {
  const result = { summary: '', doneCondition: '', identifiers: {} }
  const guest = createTimelineIndex({
    unit: index => text.charCodeAt(index),
    newline(start) {
      const lf = text.indexOf('\n', start)
      return lf < 0 ? text.length : lf
    },
    field(kind, a, b, c, d) {
      if (kind === 4) result.identifiers[detach(text.slice(a, b).trim())] = detach(text.slice(c, d).trim())
      else result[kind === 2 ? 'summary' : 'doneCondition'] = detach(text.slice(a, b).replaceAll('\r\n', '\n').trim())
    }
  })
  guest.brief(text.length)
  return result
}
exports.buildMatterTimeline = (log, { notices, closeQuestions, active, seenAt }) => {
  const inputs = [log, notices, closeQuestions], rows = []
  const guest = createTimelineIndex({ entry(kind, source, index, notice, unread) {
    const item = inputs[source][index]
    const lines = source === 0 ? item.lines : source === 1 ? [item.message] : item.reason ? [item.reason] : []
    const row = { at: item.at, kind: kinds[kind], lines }
    if (notice >= 0) {
      const { title, message } = notices[notice]
      row.notice = { title, message }
    }
    if (unread) row.unread = true
    rows.push(row)
  } })
  inputs.forEach((items, source) => items.forEach((item, index) =>
    guest.row(source, index, item.at, source ? 0 : Math.max(0, kinds.indexOf(item.marker)))))
  guest.finish(active, seenAt === null, seenAt)
  return rows
}
