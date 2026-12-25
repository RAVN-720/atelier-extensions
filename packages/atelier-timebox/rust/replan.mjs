import { activeBlock, describeGap, isWorkBlock, newPlanBlock } from '../src/shared/timebox-placement'
import { schedule } from '../src/shared/timebox-rules'
import { formatMinute, formatRange } from '../src/shared/timebox-time'

export class ReplanError extends Error {}
export const displayTitle = block => block.part ? `${block.title} ${block.part.index}/${block.part.count}` : block.title
const partOfDay = minute => minute < 720 ? '上午' : minute < 810 ? '中午' : minute < 1020 ? '下午' : '傍晚'

// The guest receives numeric slots only. The host supplies local strings,
// dates, titles, and the opaque identities that survive proposal acceptance.
const eventCode = { extend: 1, delay: 2, cantFinish: 3, insert: 4 }
export const kind = { meeting: 0, focus: 1, fragment: 2, break: 3, free: 4 }
const actions = ['keep', 'extend', 'delay', 'later', 'defer', 'close', 'part', 'add',
  'deferFocus', 'dropBreak', 'shift', 'shiftFragment', 'deferFragment', 'deferAdd']

function plan({ blocks, now, settings, event }, current) {
  const groups = new Map()
  const active = blocks.indexOf(current) + 1
  const target = event.blockId ? blocks.findIndex(b => b.id === event.blockId) + 1 : active
  return schedule(7, 7 * (blocks.length + 1), data => {
    data.set([eventCode[event.kind], now, settings.bufferMinutes, settings.workEnd, event.minutes, active, target])
    let pos = 7
    for (const b of blocks) {
      if (b.focusItemId && !groups.has(b.focusItemId)) groups.set(b.focusItemId, groups.size + 1)
      data[pos++] = kind[b.kind]
      data[pos++] = b.start
      data[pos++] = b.end
      data[pos++] = Number(b.finishedAt !== null || b.closedAt !== null)
      data[pos++] = groups.get(b.focusItemId) ?? 0
      data[pos++] = b.part?.index ?? NaN
      data[pos++] = Number(!!b.rest)
    }
  })
}

const noRoom = minutes => `今天沒有連續 ${minutes} 分的空檔`
const tomorrow = '今天排不下，移到明天'
function note(action, before, start, end, from, to, event) {
  const delta = start - before.start
  switch (action) {
    case 'extend': return `延長 ${end - before.end} 分`
    case 'delay': return `晚 ${event.minutes} 分`
    case 'later': return `晚 ${event.minutes} 分開始`
    case 'defer': return '今天做不完，移到明天'
    case 'close': return '今天做不完，剩下的移到明天'
    case 'part': return '移到明天'
    case 'add': return `插入 ${event.minutes} 分`
    case 'deferFocus': case 'deferAdd': return tomorrow
    case 'dropBreak': return '今天排不下'
    case 'shift': return `往後移 ${delta} 分`
    case 'shiftFragment': case 'deferFragment': {
      const gap = describeGap(from, to, end - start)
      if (gap) {
        return action === 'deferFragment' ? gap + '，今天也沒有別的空檔，移到明天' : gap
      }
      if (action === 'deferFragment') return tomorrow
      return delta > 0 ? `往後移 ${delta} 分` : `提前 ${-delta} 分`
    }
    default: return null
  }
}

export function mergeDeferred(deferred) {
  const later = new Map()
  for (const item of deferred) {
    if (later.has(item.id)) later.get(item.id).estimateMinutes += item.estimateMinutes
    else later.set(item.id, item)
  }
  return [...later.values()]
}

export function buildReplan(input) {
  const { now, event, blocks: original } = input
  const active = activeBlock(original, now)
  const current = active && isWorkBlock(active.kind) ? active : null
  const result = plan(input, current), anchorIndex = result[1]
  if (result[0] === 1) throw new ReplanError(event.blockId ? '這個時間盒已經結束或不存在。' : '現在沒有進行中的時間盒。')
  if (result[0] === 2) throw new ReplanError('後面沒有可以延後的時間盒。')
  const changes = [], unchanged = [], blocks = [], deferred = []
  let lead = null, anchor = null
  for (let i = 0, p = 2; p < result.length; i++, p += 7) {
    const start = result[p], end = result[p+1], action = actions[result[p+2]]
    const rank = result[p+5], minutes = result[p+6]
    const added = i === original.length
    const gone = (rank > 0 && action !== 'close') || action === 'dropBreak' || action === 'part' || action === 'defer'
    const before = original[i]
    const message = note(action, before ?? { start }, start, end, result[p+3], result[p+4], event)
    let block
    if (added) {
      // This is the last record. The ID callback may reuse the Wasm guest.
      const id = input.newId()
      block = newPlanBlock({ id, kind: 'focus', title: event.title, start, end, focusItemId: `free:${id}` })
      lead = gone ? `「${event.title}」今天排不下，移到明天。` : `插入「${event.title}」${formatRange(start, end)}。`
    } else {
      block = { ...before, start, end }
      if (action === 'extend' || action === 'delay') block.extendedMinutes = (before.extendedMinutes ?? 0) + (end - before.end)
      if (action === 'close') block.closedAt = input.nowAt
      if (action === 'close' || action === 'defer') lead = displayTitle(before) + (action === 'close' ? `今天先停在 ${formatMinute(now)}` : '今天不做') + '，剩下的移到明天。'
    }
    if (i === anchorIndex) anchor = block.id
    if (!gone) blocks.push(block)
    if (rank) deferred[rank - 1] = { id: action === 'deferFragment' ? block.id : block.focusItemId ?? block.id,
      title: block.title, estimateMinutes: minutes, reason: action === 'deferFragment' ? '今天排不下' :
        action === 'close' || action === 'defer' ? '今天做不完' : noRoom(minutes) }
    if (!added && before !== current && (before.finishedAt !== null || before.closedAt !== null || before.end <= now)) continue
    const common = { blockId: block.id, title: displayTitle(block), kind: block.kind }
    if (!added && !gone && start === before.start && end === before.end) unchanged.push({ ...common, start, end })
    else changes.push({ ...common, before: added ? { start, end: start } : { start: before.start, end: before.end },
      after: gone ? null : { start, end }, note: message, ...(added ? { added: true } : {}) })
  }
  const movedToTomorrow = mergeDeferred(deferred)
  blocks.sort((a,b) => a.start - b.start || a.end - b.end)
  unchanged.sort((a,b) => a.start - b.start)
  changes.sort((a,b) => (a.after?.start ?? a.before.start) - (b.after?.start ?? b.before.start) ||
    Number(!!a.added) - Number(!!b.added) || a.before.start - b.before.start)
  return { blocks, movedToTomorrow, changes, unchanged, summary: summarize(changes, anchor, lead, movedToTomorrow) }
}

function summarize(changes, anchorId, lead, tomorrow) {
  const sentences = lead ? [lead] : []
  const moved = (kind) => changes.filter(change => change.kind === kind && change.blockId !== anchorId && !change.added)
  const focus = moved('focus')
  sentences.push(focus.length ? `會議不動；${focus.length} 段專注工作${focus.every(change => change.after) ? '往後移' : '調整'}。` : '專注工作和會議不動。')
  const fragment = moved('fragment').find(change => change.after)
  if (fragment?.after) sentences.push(`零碎工作挪到${partOfDay(fragment.after.start)}的空檔，仍在今天內。`)
  const lunch = moved('break').find(change => change.after)
  if (lunch?.after) sentences.push(`${lunch.title}改到 ${formatRange(lunch.after.start, lunch.after.end)}。`)
  const later = tomorrow.filter(item => !lead?.includes(item.title))
  if (later.length) sentences.push(`${later.map(item => item.title).join('、')} 移到明天。`)
  return sentences.join('')
}
