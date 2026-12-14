'use strict'

const valid = id => typeof id === 'string' && /^\d+$/.test(id)
const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' })
const fields = ['workspace.gid', 'completed_at', 'parent.memberships.project.gid',
  'parent.parent.memberships.project.gid', 'memberships.project.gid', 'memberships.section.name',
  'custom_fields.name', 'custom_fields.display_value', 'custom_fields.number_value'].join(',')

// Build in both directions. A timeline anchor can be much newer than the first report.
function history(projects, anchor) {
  const rows = projects.flatMap(({gid, name}) => {
    const m = /^[^\p{L}\d]*Sprint\s*(\d+)\s+(\d{4})\s*[-–]\s*(\d{4})\s*(?:\(new\))?$/iu.exec(name.normalize('NFKC'))
    return m && valid(gid) ? [{gid, n:+m[1], start:m[2], end:m[3]}] : []
  }).sort((a,b) => a.n - b.n)
  const index = rows.findIndex(r => r.n === anchor.number && r.start === anchor.monthDay)
  if (index < 0) throw Error('Missing sprint anchor')
  rows[index].year = anchor.year
  for (let i = index + 1; i < rows.length; i++) rows[i].year = rows[i-1].year + Number(rows[i].start < rows[i-1].start)
  for (let i = index - 1; i >= 0; i--) rows[i].year = rows[i+1].year - Number(rows[i].start > rows[i+1].start)
  const iso = (year, md) => year + '-' + md.slice(0,2) + '-' + md.slice(2)
  return rows.map(({gid, year, start, end}) => ({gid, start:iso(year,start), end:iso(year + Number(end < start),end)}))
}

async function loadPoints(config, token, today, network = fetch) {
  const {workspace, teamId, anchor} = config
  const pm = config.pointsProjectId
  if (!token || ![workspace,teamId,pm].every(valid)) throw Error('Missing points source')
  async function list(path, opt) {
    const url = new URL('https://app.asana.com/api/1.0/' + path)
    url.searchParams.set('limit','100')
    url.searchParams.set('opt_fields',opt)
    const rows = [], cursors = new Set()
    for (;;) {
      const r = await network(url.href,{method:'GET', redirect:'error', signal:AbortSignal.timeout(20000), headers:{authorization:'Bearer '+token}})
      if (!r.ok) throw Error('Points source unavailable')
      const page = await r.json()
      if (!Array.isArray(page.data)) throw Error('Invalid points page')
      rows.push(...page.data)
      if (!page.next_page) return rows
      const offset = page.next_page.offset
      if (typeof offset !== 'string' || !offset || cursors.has(offset)) throw Error('Invalid points cursor')
      cursors.add(offset)
      url.searchParams.set('offset',offset)
    }
  }

  const periods = history(await list('teams/'+teamId+'/projects','name'),anchor)
  const start = new Date(today.slice(0,7)+'-01')
  start.setUTCMonth(start.getUTCMonth()-11)
  const first = start.toISOString().slice(0,10)
  const queue = periods.filter(p => p.start <= today && p.end >= first)
  const months = new Map()
  // A missing sprint must not turn into a zero or a partial month's total.
  for (let d = start; d.toISOString().slice(0,10) <= today; d.setUTCDate(d.getUTCDate()+1)) {
    const day = d.toISOString().slice(0,10), month = day.slice(0,7)
    if (!months.has(month)) months.set(month,{month,value:0,count:0,missing:0})
    if (!queue.some(p => p.start <= day && day <= p.end)) months.set(month,null)
  }
  // Include the last previous sprint for tasks completed just after its end.
  const previous = periods.filter(p => p.end < first).at(-1)
  if (previous) queue.unshift(previous)
  const tasks = new Map(), parents = new Set()
  async function worker() {
    while (queue.length) {
      const p = queue.shift()
      for (const task of await list('projects/'+p.gid+'/tasks',fields)) {
        if (task.workspace?.gid !== workspace || !valid(task.gid)) throw Error('Invalid points task scope')
        if (task.parent) parents.add(task.parent.gid)
        if (!tasks.has(task.gid) || tasks.get(task.gid).p.start < p.start) tasks.set(task.gid,{task,p})
      }
    }
  }
  await Promise.all(Array.from({length:4},worker))
  for (const {task,p} of tasks.values()) {
    if (!task.completed_at || parents.has(task.gid)) continue
    const day = date.format(new Date(task.completed_at))
    const row = months.get(day.slice(0,7))
    if (!row || day > today) continue
    const section = task.memberships.find(m => m.project.gid === p.gid)?.section?.name
    if (section?.trim().toLowerCase() !== 'done') continue
    if (![task, task.parent, task.parent?.parent].some(t => t?.memberships?.some(m => m.project.gid === pm))) continue
    const cost = task.custom_fields.find(f => f.name.trim().toLowerCase() === 'cost')
    const match = cost?.display_value?.normalize('NFKC').trim().match(/^(\d+(?:\.\d+)?)$|\(\s*(\d+(?:\.\d+)?)\s*\)$/)
    const value = cost?.number_value ?? (match ? Number(match[1] ?? match[2]) : null)
    if (Number.isFinite(value) && value >= 0) row.value += value
    else row.missing++
    row.count++
  }
  return [...months.values()].filter(Boolean)
}

module.exports = {loadPoints}
