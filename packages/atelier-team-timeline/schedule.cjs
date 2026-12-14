'use strict'

// Project names omit years. Walk forward from a known sprint, including winter breaks.
function schedule(projects, anchor, today) {
  const rows = projects.flatMap(({ gid, name }) => {
    const match = /^[^\p{L}\d]*Sprint\s*(\d+)\s+(\d{4})\s*[-–]\s*(\d{4})\s*$/iu.exec(name)
    if (!match || +match[1] < anchor.number) return []
    return [{ gid, number: +match[1], from: match[2], to: match[3] }]
  }).sort((a,b) => a.number - b.number)
  let year = anchor.year
  let previous = anchor.monthDay
  const iso = md => {
    const date = year + '-' + md.slice(0,2) + '-' + md.slice(2)
    if (new Date(date).toISOString().slice(0,10) !== date) throw Error('Invalid sprint date')
    return date
  }
  const periods = rows.map(({gid, number, from, to}) => {
    if (from < previous) year++
    const start = iso(from)
    if (to < from) year++
    previous = to
    const end = iso(to)
    return { gid, name: 'Sprint ' + number, start, end }
  })
  const current = periods.findIndex(s => s.start <= today && today <= s.end)
  if (current < 0) throw Error('No current sprint')
  return periods.slice(Math.max(0,current - 1), current + 3)
}

async function discover(config, token, today, network = fetch) {
  if (!/^\d+$/.test(config.teamId)) throw Error('Invalid team')
  const url = new URL('https://app.asana.com/api/1.0/teams/' + config.teamId + '/projects?limit=100&archived=false&opt_fields=name')
  const projects = []
  const cursors = new Set()
  for (;;) {
    const response = await network(url.href, { redirect:'error', signal:AbortSignal.timeout(15000), headers:{authorization:'Bearer ' + token} })
    if (!response.ok) throw Error('Project list unavailable')
    const page = await response.json()
    projects.push(...page.data)
    if (page.next_page == null) break
    const cursor = page.next_page.offset
    if (!cursor || cursors.has(cursor)) throw Error('Invalid project cursor')
    cursors.add(cursor)
    url.searchParams.set('offset',cursor)
  }
  return schedule(projects,config.anchor,today)
}
module.exports = { schedule, discover }
