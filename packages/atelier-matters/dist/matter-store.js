'use strict'
const fs = require('node:fs')
const { join } = require('node:path')
const { store, lastLine } = require('./rules.js')
const { matterLogMarker } = require('./matter-log.js')
const { matterTimeZone, zonedParts } = require('./settings.js')
const text = i => Buffer.from(store.memory.buffer, store.text_ptr(i), store.text_len(i)).toString()
const [MATTER_COLUMNS, ATTENTION_COLUMNS, lookup, attention, next, notice, monitor, prompt, nextReason, MATTER_CLOSE_KEY, MATTERS_OFF_FILE] =
  Array.from({ length: 11 }, (_, i) => text(i))
function migrateMatters(database) { database.exec(text(11)) }
function summarySql(mode) { return text(12 + mode) }
function matterSlug(title) {
  const normalized = title.normalize('NFKD').toLowerCase()
  const pointer = store.reserve(normalized.length)
  const view = Buffer.from(store.memory.buffer, pointer, normalized.length * 2)
  view.write(normalized, 'utf16le')
  const count = store.matter_slug()
  return count ? view.toString('utf16le', 0, count * 2) : 'matter'
}
function matterMonitorPrompt(project) {
  const args = [project.name, project.id, join(__dirname, '../README.md'), matterTimeZone()]
  return prompt.replace(/\{\}/g, () => args.shift())
}
const pad = n => String(n).padStart(2, '0')
function matterTimestamp(at, timeZone = matterTimeZone()) {
  const t = zonedParts(at, timeZone)
  return t.year + '-' + pad(t.month) + '-' + pad(t.day) + ' ' + pad(t.hour) + ':' + pad(t.minute)
}
function appendMatterLog(directory, at, lines, marker) {
  if (!directory) return
  try {
    if (!fs.statSync(directory).isDirectory()) return
    const heading = matterTimestamp(at) + (marker ? ' ' + matterLogMarker(marker) : '')
    fs.appendFileSync(join(directory, 'log.md'), '\n## ' + heading + '\n' + lines.map(line => '- ' + line).join('\n') + '\n')
  } catch (e) { console.warn('[matters] Could not append to log.md:', e instanceof Error ? e.message : e) }
}
function lastMatterLogLine(directory) {
  if (!directory) return null
  try {
    const fd = fs.openSync(join(directory, 'log.md'), 'r')
    try {
      const size = fs.fstatSync(fd).size
      // Up to three UTF-8 bytes per UTF-16 unit plus a split character.
      const buffer = Buffer.allocUnsafe(Math.min(size, 8192 * 3 + 4))
      let used = 0
      while (used < buffer.length) {
        const count = fs.readSync(fd, buffer, used, buffer.length - used, size - buffer.length + used)
        if (!count) break
        used += count
      }
      return lastLine(buffer.toString('utf8', 0, used))
    } finally { fs.closeSync(fd) }
  } catch { return null }
}

function createMatterStore({ database, dataDir }) {
  const prepare = sql => database().prepare(sql)
  const rows = (statement, ...args) => typeof statement.iterate === 'function' ? statement.iterate(...args) : statement.all(...args)
  const matterForSchedule = id => id ? prepare(lookup).get(id) ?? null : null
  function mattersOff() {
    try { return fs.existsSync(join(dataDir(), MATTERS_OFF_FILE)) } catch { return false }
  }
  function matterAttention(id) {
    const result = new Map()
    const items = id ? rows(prepare(attention + 'AND p.id = ?'), id) : rows(prepare(attention))
    for (const row of items) {
      const flags = store.attention(row.closeOpen === 1, row.noticeUnread === 1, row.questionUnread === 1)
      result.set(row.id, {closeOpen: !!(flags & 1), unread: !!(flags & 2)})
    }
    return result
  }
  function matterNextChecks() {
    const result = new Map()
    for (const row of rows(prepare(next))) result.set(row.id, row.nextRunAt)
    return result
  }
  function matterRearm(current, armed, now) {
    const enabled = current.enabled === 1
    const matter = enabled && matterForSchedule(current.projectId)
    const active = matter?.status === 'active'
    const value = active ? current.nextRunAt : null
    const action = store.schedule(enabled, active, value != null)
    if (action < 2) return {nextRunAt: armed}
    const nextRunAt = store.next_check(action === 2, value, now)
    if (action === 2) return {nextRunAt}
    appendMatterLog(matter.directory, now, ['Atelier：這次監看沒有排下次檢查，已自動排在 24 小時後（' + matterTimestamp(nextRunAt) + '）。'], 'fallback')
    return {nextRunAt, nextReason}
  }
  function matterTurnNotice(id) {
    const row = id && prepare(notice).get(id, id)
    return row ? row.title + '：' + row.message : null
  }
  function quietMatterMonitorTurn(conversation, id) {
    return !!id && !!prepare(monitor).get(id, conversation) && matterTurnNotice(id) === null
  }
  return { matterForSchedule, matterMonitorPrompt, matterRearm, mattersOff, matterNextChecks, matterAttention, matterTurnNotice, quietMatterMonitorTurn }
}
module.exports = { agentsTemplate: text(15), migrateMatters, summarySql, matterSlug, MATTERS_OFF_FILE, MATTER_COLUMNS, ATTENTION_COLUMNS, MATTER_CLOSE_KEY, matterTimestamp,
  appendMatterLog, lastMatterLogLine, matterMonitorPrompt, createMatterStore }
