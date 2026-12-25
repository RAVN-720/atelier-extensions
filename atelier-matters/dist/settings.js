'use strict'
const { createTimelineIndex } = require('./rules.js')
let context, formatter, lastZone
exports.useMatterContext = value => { context = value }
// Read the profile every time, including after late profile activation.
exports.matterTimeZone = () => {
  try {
    const zone = context?.timeZone?.()
    if (zone && typeof zone === 'string') return zone
  } catch {}
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}
exports.matterUserName = () => {
  try {
    const name = context?.profile?.().userName
    return typeof name === 'string' ? name.trim() || null : null
  } catch { return null }
}

// Only ICU knows the host's time zone database. Keep a single formatter.
function zonedParts(at, timeZone) {
  if (!formatter || lastZone !== timeZone) {
    formatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    lastZone = timeZone
  }
  const fields = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0 }
  for (const {type, value} of formatter.formatToParts(at)) if (type !== 'literal') fields[type] = +value
  return fields
}
exports.zonedParts = zonedParts
let zone
const clock = createTimelineIndex({ local_time(at) {
  const p = zonedParts(at, zone)
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
} })
exports.zonedInstant = (year, month, day, hour, minute, timeZone) => {
  const previous = zone
  try {
    zone = timeZone
    return clock.instant(Date.UTC(year, month - 1, day, hour, minute))
  } finally { zone = previous }
}
