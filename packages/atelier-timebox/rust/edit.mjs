import { activeBlock, fragmentBlockTitle, newPlanBlock } from '../src/shared/timebox-placement'
import { MORNING_END, schedule } from '../src/shared/timebox-rules'
import { formatClock, formatClockRange, formatMinute } from '../src/shared/timebox-time'
import { displayTitle, kind, mergeDeferred } from './replan.mjs'

export class EditError extends Error {}
export const RESIZE_STEP = 5
export const RESIZE_MIN_MINUTES = 10
const errors = [null, '找不到這個時段，或它不是這一天的。', '會議屬於日曆，不能在這裡拖。', '這個時段不能調整長度。',
  '已經結束的時段不能調整。', '已經過去的時段不能調整。', '時間要對齊 5 分。', '最短 10 分。',
  '進行中的時段只能拉下緣。', '進行中的時段要到現在之後至少 5 分。', '不能拉到已經過去的時間。', '超過這一天了。']

function instructions({ blocks, meetings, action, now, live, fragments, settings: s }) {
  const active = live === false ? null : activeBlock(blocks, now)
  const grouped = new Map(), due = new Map(), planned = new Set()
  for (const f of fragments) due.set(f.id, f.due)
  const token = id => {
    if (!grouped.has(id)) grouped.set(id, grouped.size + 1)
    return grouped.get(id)
  }
  const add = action.kind === 'add'
  const target = add ? 0 : blocks.findIndex(b => b.id === action.blockId) + 1 || -1
  const size = 14 + (blocks.length + Number(add)) * 16 + 3 * (meetings?.length ?? 0) + fragments.length * 4
  // Copy the output before invoking the caller's id generator, which may reuse the guest.
  return schedule(9, size, data => {
    data.set([now, s.workStart, s.workEnd, s.bufferMinutes, s.restAfterMinutes, s.restMinutes, MORNING_END,
      blocks.indexOf(active) + 1, target, action.start, action.end, blocks.length, meetings?.length ?? -1, fragments.length])
    let pos = 14
    function block(b) {
      let morning = false
      for (const id of b.fragmentIds) { planned.add(id); morning ||= due.get(id) === 'morning' }
      data.set([kind[b.kind], b.start, b.end, +!!b.fixed, +(b.finishedAt !== null), +(b.closedAt !== null), +(b.own === true),
        +!!b.rest, b.focusItemId ? token(b.focusItemId) : 0, b.part?.index ?? 0, { high:0, normal:1, low:2 }[b.priority ?? 'normal'],
        b.deadline?.kind === 'time' ? b.deadline.minute : b.kind === 'fragment' && morning ? MORNING_END : Infinity,
        { today:0, time:0, none:1, tomorrow:2 }[b.deadline?.kind ?? 'today'],
        +(b.complexity == null ? b.kind === 'focus' : b.complexity === 'high'), b.oldestWaitingSince ?? NaN,
        b.calendarEventId === null ? -1 : b.calendarEventId ? token(b.calendarEventId) : 0], pos)
      pos += 16
    }
    for (const b of blocks) block(b)
    if (add) block(ownBlock(action, action.item.fixedStart ?? 0))
    for (const e of meetings ?? []) { data.set([e.id ? token(e.id) : 0, e.start, e.end], pos); pos += 3 }
    for (const f of fragments) { data.set([+planned.has(f.id), f.waitingSince, f.estimateMinutes, +(due.get(f.id) === 'morning')], pos); pos += 4 }
  }).slice()
}

function ownBlock({ blockId, focusItemId, item, seriesId }, start) {
  return newPlanBlock({ id: blockId, kind: 'focus', title: item.title, start, end: start + item.estimateMinutes, focusItemId,
    fixed: item.fixedStart !== null, priority: item.priority, deadline: item.deadline, complexity: item.complexity, own: true,
    ...(seriesId ? { seriesId, repeat: item.repeat } : {}) })
}

function newNote(block, prev, missed) {
  const minutes = block.end - block.start
  if (missed !== Infinity) return `${formatMinute(missed)} 前放不下 ${minutes} 分，最早只能排在這裡`
  if (!prev) return `最早放得下 ${minutes} 分的位置`
  const after = prev.kind === 'meeting' ? '會議' : prev.kind === 'break' ? prev.title : prev.kind === 'fragment' ? '零碎工作' : `「${displayTitle(prev)}」`
  return `${after}後第一個放得下 ${minutes} 分的位置`
}
const hoursText = m => m % 30 === 0 ? `${m / 60} 小時` : `${Math.floor(m / 60)} 小時 ${m % 60} 分`
const span = b => ({ start:b.start, end:b.end })
const label = b => ({ blockId:b.id, title:displayTitle(b), kind:b.kind })

export function planEdit(input) {
  const { blocks: original, action, meetings, fragments, settings, now, newId } = input
  const result = instructions(input)
  const slots = original.map(b => ({ ...b, fragmentIds: [...b.fragmentIds] }))
  const touchedId = action.blockId, notes = [], changes = [], unchanged = [], deferred = [], blocks = [], warnings = [], arrived = []
  let touched = null, arrivalBlockId = null, arrivedFragmentIds = []
  for (let pos = 0; pos < result.length; pos += 5) {
    const op = result[pos], i = result[pos+1], a = result[pos+2], b = result[pos+3], c = result[pos+4]
    const row = slots[i]
    switch (op) {
      case 0: throw new EditError(errors[i])
      case 1: {
        const e = meetings[a]
        slots[i] = newPlanBlock({ id:newId(), kind:'meeting', title:e.title, start:e.start, end:e.end, fixed:true, calendarEventId:e.id })
        notes[i] = '日曆上新增'
        break
      }
      case 2: {
        const e = meetings[a]
        row.title = e.title
        if (b) { row.start=e.start; row.end=e.end; row.plannedMinutes=e.end-e.start; notes[i]='日曆上改了時間' }
        break
      }
      case 3: notes[i]='日曆上取消了'; break
      case 4: {
        const delta = b - row.end
        if (!c) row.plannedMinutes = b-a
        if (c && delta>0) row.extendedMinutes = (row.extendedMinutes ?? 0) + delta
        if (b>now) row.closedAt = null
        row.start=a; row.end=b
        notes[i] = c && delta>0 ? `延長 ${delta} 分` : `改成 ${b-a} 分`
        break
      }
      case 5: slots[i]=ownBlock(action,a); if(slots[i].fixed) notes[i]='你指定的時間'; break
      case 6: arrived.push(fragments[i].id); break
      case 7:
        arrivalBlockId = row.id
        row.fragmentIds = row.fragmentIds.concat(arrived)
        row.end += a; row.plannedMinutes += a; row.oldestWaitingSince = b
        row.title = fragmentBlockTitle(row.fragmentIds.length)
        notes[i] = `+${arrived.length} 件剛進來的零碎工作`
        break
      case 8:
        arrivalBlockId = newId()
        slots[i] = newPlanBlock({ id:arrivalBlockId, kind:'fragment', title:fragmentBlockTitle(arrived.length), start:a, end:b,
          fragmentIds:[...arrived], oldestWaitingSince:c })
        notes[i] = `${arrived.length} 件剛進來的零碎工作`
        break
      case 9:
        slots[i] = newPlanBlock({ id:newId(), kind:'break', title:'休息', start:a, end:b, rest:true })
        notes[i] = `連續 ${hoursText(c)}後`
        break
      case 10: warnings.push(`趕不上 ${formatMinute(a)}`); break
      case 11: warnings.push(`和「${displayTitle(row)}」時間重疊`); break
      case 12:
        notes[i] = row.kind === 'break' ? '今天排不下' : '今天剩下的時間放不下'
        if (row.kind !== 'break') deferred.push({ id:row.kind === 'focus' ? row.focusItemId ?? row.id : row.id,
          title:row.title, estimateMinutes:row.end-row.start, reason:notes[i] })
        break
      case 13:
        row.start=a; row.end=b; blocks.push(row)
        if (row.id===touchedId) touched=row
        if (row.id===arrivalBlockId) arrivedFragmentIds=arrived
        break
      case 14: unchanged.push({ ...label(original[i]), ...span(original[i]) }); break
      case 15: {
        const prior = original[i], delta = row.start-prior.start
        const note = notes[i] ?? (!a || !delta ? null : delta>0 ? `往後移 ${delta} 分` : `提前 ${-delta} 分`)
        changes.push({ ...label(prior), before:span(prior), after:a?span(row):null, note })
        break
      }
      case 16: {
        const note = row.id===touchedId && !row.fixed && a ? newNote(row,slots[b-1],c) : notes[i] ?? null
        changes.push({ ...label(row), before:{start:row.start,end:row.start}, after:a?span(row):null, note, added:true })
        break
      }
    }
  }
  const movedToTomorrow = mergeDeferred(deferred)
  const onlyTouched = !!touched && changes.every(change => change.blockId === touchedId) && !movedToTomorrow.length && !warnings.length && !arrived.length
  return { blocks, movedToTomorrow, changes, unchanged, warnings, arrivedFragmentIds, onlyTouched, touched,
    summary: summarize(changes, touched, arrivedFragmentIds.length, warnings) }

  function summarize(changes, touched, arrivedCount, warnings) {
    const sentences = []
    const lead = changes.find(change => change.blockId === touchedId)
    if (action.kind === 'add') {
      sentences.push(touched ? `「${action.item.title}」排在 ${formatClockRange(touched.start, touched.end)}。` : `「${action.item.title}」今天放不下，移到明天。`)
    } else if (lead && touched) sentences.push(`「${lead.title}」改成 ${touched.end - touched.start} 分。`)
    if (warnings.length) sentences.push(`${warnings.join('；')}，你決定要不要這樣排。`)
    const rest = changes.filter(change => change.added && change.kind === 'break' && change.after)
    if (rest.length) sentences.push(`${rest.map(change => change.note).join('、')}插 ${settings.restMinutes} 分休息。`)
    const later = changes.filter(change => !change.added && change.blockId !== touchedId && change.after && change.kind !== 'meeting' && change.after.start !== change.before.start)
    const quoted = (list) => list.map(change => `「${change.title}」`).join('、')
    if (later.length) sentences.push(`${quoted(later)}${later.every(change => change.after.start > change.before.start) ? '往後移' : '調整時間'}。`)
    const gone = changes.filter(change => !change.added && change.after === null && change.kind !== 'meeting')
    if (gone.length) sentences.push(`${quoted(gone)}移到明天。`)
    if (arrivedCount) {
      const block = changes.find(change => change.blockId === arrivalBlockId)
      sentences.push(`剛進來的 ${arrivedCount} 件零碎工作排進${block?.after ? formatClock(block.after.start) : '今天'}。`)
    }
    if (changes.some(change => change.kind === 'meeting')) sentences.push('日曆有變動。')
    if (sentences.length === 1 && action.kind === 'add' && touched) sentences.push('其他不動。')
    return sentences.join('')
  }
}
