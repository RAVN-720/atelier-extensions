'use strict'
const { createTimelineIndex } = require('./rules.js')
const { matterTimeZone, matterUserName, zonedInstant } = require('./settings.js')
const kinds = [null, 'start', 'fallback', 'close-asked', 'closed', 'reopened', 'check', 'notified']
exports.matterLogMarker = kind => '<!-- matter:' + kind + ' -->'

// Scratch belongs to one read. Detach selected fields so retaining a short
// label never keeps a full source file or its Wasm buffer alive.
function parse(text, name, brief, field) {
  const guest = createTimelineIndex({ field })
  const length = text.length + name.length
  const offset = guest.reserve(length)
  const units = new Uint16Array(guest.memory.buffer, offset, length)
  for (let i = 0; i < text.length; i++) units[i] = text.charCodeAt(i)
  for (let i = 0; i < name.length; i++) units[text.length + i] = name.charCodeAt(i)
  guest.parse(text.length, brief)
}
const detach = value => Buffer.from(value, 'utf16le').toString('utf16le')

exports.parseMatterLog = (text, options = {}) => {
  const zone = options.timeZone ?? matterTimeZone()
  const name = options.userName === undefined ? matterUserName() : options.userName
  const rows = []
  parse(text, name ?? '', false, (kind, a, b, c, d, e, f) => {
    if (!kind) rows.push({ at: zonedInstant(a, b, c, d, e, zone), marker: kinds[f], lines: [] })
    else {
      const row = rows[rows.length - 1]
      if (c) row.marker = kinds[c]
      row.lines.push(detach(text.slice(a, b)))
    }
  })
  return rows
}
exports.parseMatterAgents = text => {
  const result = { summary: '', doneCondition: '', identifiers: {} }
  parse(text, '', true, (kind, a, b, c, d) => {
    if (kind === 4) result.identifiers[detach(text.slice(a, b).trim())] = detach(text.slice(c, d).trim())
    else result[kind === 2 ? 'summary' : 'doneCondition'] = detach(text.slice(a, b).replaceAll('\r\n', '\n').trim())
  })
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
