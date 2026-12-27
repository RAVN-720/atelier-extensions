// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { DAY_MS, buildTimeline, chartRange, finishedTask, groupBySubProject, groupKeys, groupLanes, matchingSubProjects, packRows, taskSpan, taskStatus, timeTicks, viewTasks, weekStart, type TimelineItemInput as OverlayTaskItem, type TimelineProjectInput as Project, type TimelineSubProjectInput, type TimelineTask, type TimelineTaskInput as Task, type TimelineView } from './project-timeline'

const NOW = new Date(2026, 10, 24, 12).getTime()
const project = (id: string, extra: Partial<Project> = {}): Project => ({ id, name: id, faviconUrl: null, ...extra })
const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id, projectId: 'p', title: id, status: 'in_progress', dueDate: null, sortOrder: 0,
  createdAt: NOW - 5 * DAY_MS, updatedAt: NOW, completedAt: null, ...extra
})
const item = (id: string, extra: Partial<OverlayTaskItem> = {}): OverlayTaskItem => ({
  id, turn: 'agent', needsAttention: false, progress: { done: 0, total: 0 }, currentStage: {}, ...extra
})
const stage = (state: string) => ({ currentStages: [{ state }] })
const view = (extra: Partial<TimelineView> = {}): TimelineView => ({ statuses: new Set(), attention: false, hideDone: false, sort: 'start', ...extra })

describe('taskStatus', () => {
  it.each([
    ['a finished task, whatever its item says', task('t', { status: 'done' }), item('t', { turn: 'human', hasError: true }), 'done'],
    ['an escalated task', task('t', { escalation: { reason: 'blocker_loop', message: 'stuck', at: NOW } }), undefined, 'blocked'],
    ['an open blocker holds it as waiting, not blocked', task('t'), item('t', { blockedBy: [{ status: 'in_progress' }] }), 'waiting'],
    ['a failed stage, even on the user’s turn', task('t'), item('t', { turn: 'human', ...stage('failed') }), 'blocked'],
    ['the user’s turn', task('t'), item('t', { turn: 'human' }), 'user'],
    ['a human stage handed to the primary admin', task('t'), item('t', { turn: 'human', humanAssignee: { memberId: 'member_admin' } }), 'user'],
    ['a human stage handed to another member waits on them', task('t'), item('t', { turn: 'human', humanAssignee: { memberId: 'member_ann' } }), 'waiting'],
    ['a backlog task nobody started', task('t', { status: 'backlog' }), undefined, 'idle']
  ])('%s', (_, t, i, status) => expect(taskStatus(t, i)).toBe(status))
})

describe('taskSpan', () => {
  it.each([
    ['a finished task runs from creation to when it was done, whatever stage it arrived at last', task('t', { status: 'done', completedAt: NOW - DAY_MS * 2 }), 1, NOW - 5 * DAY_MS, NOW - 2 * DAY_MS],
    ['a due date ends the pill at the end of that day', task('t', { dueDate: '2026-11-30' }), 0.5, NOW - 5 * DAY_MS, new Date(2026, 10, 30, 23, 59, 59, 999).getTime()],
    ['a slow pace stops thirty days out', task('t'), 0.01, NOW - 5 * DAY_MS, NOW + 30 * DAY_MS],
    ['a start still ahead runs a week from it', task('t', { startAt: NOW + 3 * DAY_MS }), 0.5, NOW + 3 * DAY_MS, NOW + 10 * DAY_MS]
  ])('%s', (_, t, progress, start, end) => expect(taskSpan(t, progress, NOW)).toEqual({ start, end }))
})

describe('buildTimeline', () => {
  const projects = [project('p'), project('m', { kind: 'matter' }), project('q')]
  const tasks = [
    task('parent', { sortOrder: 1 }), task('kid-a', { parentTaskId: 'parent', createdAt: NOW - 9 * DAY_MS }), task('kid-b', { parentTaskId: 'parent', status: 'done', completedAt: NOW }),
    task('gone', { status: 'canceled' }), task('loose', { projectId: null }), task('matter-task', { projectId: 'm' }), task('other', { projectId: 'q', status: 'backlog' })
  ]
  const items = [item('kid-a', { progress: { done: 1, total: 2 }, needsAttention: true }), item('parent', { needsAttention: true, attentionSuppressed: true })]
  const built = buildTimeline({ projects, tasks, items, now: NOW })

  it('hangs sub-tasks under their parent, which spans them and shows their mean progress', () => {
    const parent = built[0].tasks[0]
    expect(parent.children.map(t => t.id)).toEqual(['kid-a', 'kid-b'])
    expect(parent.progress).toBe(0.75)
    expect(parent.start).toBe(NOW - 9 * DAY_MS)
    expect(built[0].progress).toBe(0.75)
  })
  it('spans and averages every level below a parent, whatever order the tasks load in', () => {
    const built = buildTimeline({
      projects: [project('p')], now: NOW, items: [item('deep', { progress: { done: 1, total: 2 } })],
      tasks: [task('root'), task('mid', { parentTaskId: 'root' }), task('deep', { parentTaskId: 'mid', createdAt: NOW - 20 * DAY_MS })]
    })
    const root = built[0].tasks[0]
    expect([root.start, root.children[0].start]).toEqual([NOW - 20 * DAY_MS, NOW - 20 * DAY_MS])
    expect(root.progress).toBe(0.5)
  })
  it('keeps dependency-held work on the chart and filters it as 等待依賴, apart from 受阻', () => {
    const built = buildTimeline({
      projects: [project('p')], now: NOW, tasks: [task('held'), task('stuck')],
      items: [item('held', { blockedBy: [{ status: 'in_progress' }] }), item('stuck', { hasError: true })]
    })
    expect(built[0].tasks.map(t => [t.id, t.status, Boolean(t.minor)])).toEqual([['held', 'waiting', false], ['stuck', 'blocked', false]])
    expect(viewTasks(built[0].tasks, view({ statuses: new Set(['waiting']) })).map(t => t.id)).toEqual(['held'])
    expect(viewTasks(built[0].tasks, view({ statuses: new Set(['blocked']) })).map(t => t.id)).toEqual(['stuck'])
  })
  it('marks new activity unread unless a live run keeps it quiet', () => {
    expect(built[0].tasks[0].unread).toBe(false)
    expect(built[0].tasks[0].children[0].unread).toBe(true)
  })
  it('shows work whose start time, or an ancestor’s, is ahead as 排定 from that time, and a live run as moving', () => {
    const later = NOW + 2 * DAY_MS
    const built = buildTimeline({
      projects: [project('p')], now: NOW,
      tasks: [
        task('later', { startAt: later }), task('started', { startAt: NOW - DAY_MS }), task('running', { startAt: later }),
        task('parent', { startAt: later }), task('kid', { parentTaskId: 'parent' }), task('asks', { startAt: later })
      ],
      items: [item('running', { running: true }), item('asks', { turn: 'human' })]
    })
    const byId = new Map(built[0].tasks.flatMap(t => [t, ...t.children]).map(t => [t.id, t]))
    expect(byId.get('later')).toMatchObject({ status: 'scheduled', heldUntil: later, start: later, end: later + 7 * DAY_MS })
    expect(byId.get('started')).toMatchObject({ status: 'active', start: NOW - DAY_MS })
    expect(byId.get('started')!.heldUntil).toBeUndefined()
    expect(byId.get('running')!.status).toBe('active')
    expect(byId.get('kid')).toMatchObject({ status: 'scheduled', heldUntil: later })
    expect(byId.get('asks')!.status).toBe('user')
    // 排定 is not 進行中: its own filter keeps it, 進行中 does not.
    expect(viewTasks(built[0].tasks, view({ statuses: new Set(['scheduled']), showMinor: true })).map(t => t.id)).toEqual(['parent', 'later'])
    expect(viewTasks(built[0].tasks, view({ statuses: new Set(['active']), showMinor: true })).map(t => t.id)).toEqual(['started', 'running'])
  })
})

describe('viewTasks', () => {
  const t = (id: string, status: TimelineTask['status'], extra: Partial<TimelineTask> = {}): TimelineTask =>
    ({ id, projectId: 'p', title: id, status, progress: 0, start: 0, end: DAY_MS, unread: false, sortOrder: 0, updatedAt: 0, children: [], ...extra })
  const list = [t('done', 'done', { start: 3 }), t('paused', 'paused', { start: 2 }), t('idle', 'idle', { start: 1 }), t('parent', 'active', { start: 4, children: [t('ask', 'review'), t('run', 'active')] })]
  it.each([
    ['進行中 covers paused work', view({ statuses: new Set(['active']) }), ['paused', 'parent', 'run']],
    ['a parent stays for a matching child', view({ statuses: new Set(['review']) }), ['parent', 'ask']],
    ['only what waits on the user', view({ attention: true }), ['parent', 'ask']]
  ])('%s', (_, v, ids) => expect(viewTasks(list, v).flatMap(task => [task.id, ...task.children.map(child => child.id)])).toEqual(ids))

})

describe('packRows', () => {
  const t = (id: string, start: number, end: number, children: TimelineTask[] = []): TimelineTask =>
    ({ id, projectId: 'p', title: id, status: 'active', progress: 0, start, end, unread: false, sortOrder: 0, updatedAt: 0, children })
  const x = (time: number) => time
  const options = { minWidth: 10, gap: 2, indent: 5, dot: 4 }
  it('puts pills that do not overlap on one row, and the next free row otherwise', () => {
    const { pills, rows } = packRows([t('a', 0, 20), t('b', 30, 40), t('c', 10, 35)], new Set(), x, options)
    expect(pills.map(p => [p.task.id, p.row])).toEqual([['a', 0], ['b', 0], ['c', 1]])
    expect(rows).toBe(2)
  })
  it('keeps a row clear as far as an overflowing label reaches', () => {
    const label = (task: TimelineTask, width: number) => task.id === 'long' ? { label: 'overflow' as const, reach: 50, need: 50 } : { label: 'inside' as const, reach: width, need: width }
    // 'long' is a 10px bar whose words run 50px: 'next' at 30 would sit under them, so it moves down a row; 'far' clears them.
    const { pills } = packRows([t('long', 0, 10), t('next', 30, 40), t('far', 55, 60)], new Set(), x, { ...options, label })
    expect(pills.map(p => [p.task.id, p.row, p.width, p.reach, p.label])).toEqual([['long', 0, 10, 50, 'overflow'], ['next', 1, 10, 10, 'inside'], ['far', 0, 10, 10, 'inside']])
  })
  it('lets a label slide to stay in sight: within its bar when inside, toward the bar’s end when running on, never into the next pill', () => {
    const label = (task: TimelineTask, width: number) => task.id === 'wide' ? { label: 'inside' as const, reach: width, need: 30 }
      : task.id === 'runs' ? { label: 'overflow' as const, reach: 60, need: 60 } : { label: 'inside' as const, reach: width, need: width }
    // 'wide' (100px bar, 30px label) may slide 70; 'runs' (40px bar) rides until its icon reaches the bar end (40 − 10),
    // but 'next' at x=180 in its row leaves only 180 − 2 − (110 + 60) = 8; 'free', alone in its row, slides its full 30.
    const { pills } = packRows([t('wide', 0, 100), t('runs', 110, 150), t('next', 180, 200), t('free', 0, 40)], new Set(), x,
      { ...options, label: (task, width) => task.id === 'free' ? { label: 'overflow', reach: 60, need: 60 } : label(task, width) })
    expect(pills.map(p => [p.task.id, p.row, p.shift])).toEqual([['wide', 0, 70], ['runs', 0, 8], ['next', 0, 0], ['free', 1, 30]])
  })
  it('keeps sub-tasks folded, and puts an expanded parent’s last level on one row of dots at their dates, same-day dots side by side', () => {
    const parent = t('parent', 50, 90, [t('kid', 50, 60), t('kid-2', 70, 90), t('same', 70, 80)])
    const { pills, dots, rows } = packRows([t('a', 0, 60), parent], new Set(['parent']), x, options)
    expect(pills.map(p => [p.task.id, p.row, p.left, p.parent])).toEqual([['a', 0, 0, undefined], ['parent', 1, 50, undefined]])
    // 'kid' starts with its parent, so it sits one indent in; 'same' shares 'kid-2'’s day and moves a dot over.
    expect(dots.map(d => [d.parent, d.row, d.left, d.reach, d.dots.map(dot => [dot.task.id, dot.at])]))
      .toEqual([[{ id: 'parent', left: 50, row: 1 }, 2, 53, 25, [['kid', 55], ['kid-2', 70], ['same', 76]]]])
    expect(rows).toBe(3)
    expect(packRows([parent], new Set(), x, options)).toMatchObject({ pills: [{ task: { id: 'parent' } }], dots: [], rows: 1 })
  })
  it('opens level by level: a sub-task with its own sub-tasks is a summary row under its parent’s dots, and expands the same way', () => {
    const root = t('root', 0, 100, [t('leaf', 10, 20), t('mid', 2, 80, [t('deep', 30, 40)])])
    const open = packRows([root], new Set(['root', 'mid']), x, options)
    expect(open.pills.map(p => [p.task.id, p.row, p.left, p.parent])).toEqual([['root', 0, 0, undefined], ['mid', 2, 5, { id: 'root', left: 0, row: 0 }]])
    expect(open.dots.map(d => [d.parent, d.row, d.dots.map(dot => [dot.task.id, dot.at])]))
      .toEqual([[{ id: 'root', left: 0, row: 0 }, 1, [['leaf', 10]]], [{ id: 'mid', left: 5, row: 2 }, 3, [['deep', 30]]]])
    expect(open.rows).toBe(4)
    const folded = packRows([root], new Set(['root']), x, options)
    expect([folded.pills.map(p => p.task.id), folded.dots.flatMap(d => d.dots.map(dot => dot.task.id)), folded.rows]).toEqual([['root', 'mid'], ['leaf'], 3])
  })
})

describe('timeTicks', () => {
  const range = { from: weekStart(NOW - 14 * DAY_MS), to: weekStart(NOW + 70 * DAY_MS) }
  it.each([[40, 'day'], [16, 'week'], [3, 'month']] as const)('%spx a day ticks by %s', (dayPx, unit) => expect(timeTicks(range, dayPx).unit).toBe(unit))
})

it('widens to the view when zoomed out, today two-fifths in, and leaves minor tasks out on request', () => {
  const range = chartRange([], NOW, { minDays: 200 })
  expect(range.from).toBe(weekStart(NOW - 80 * DAY_MS))
  expect(range.to).toBe(weekStart(NOW + 120 * DAY_MS) + 7 * DAY_MS)
  const minor = { id: 'm', projectId: 'p', title: 'm', status: 'done' as const, progress: 1, start: NOW - 90 * DAY_MS, end: NOW - 89 * DAY_MS, unread: false, sortOrder: 0, updatedAt: 0, children: [], minor: true }
  const projects = [{ project: project('p'), progress: 1, tasks: [minor] }]
  expect(chartRange(projects, NOW).from).toBe(weekStart(NOW - 90 * DAY_MS))
  expect(chartRange(projects, NOW, { withMinor: false }).from).toBe(weekStart(NOW - 14 * DAY_MS))
})

it('keeps distant holds and deadlines without extending a parent or rendering millennia', () => {
  const far = new Date(9999, 0, 1).getTime()
  const projects = buildTimeline({projects:[project('p')], items:[], now:NOW, tasks:[
    task('parent'), task('child',{startAt:far, parentTaskId:'parent'}), task('later',{dueDate:'9999-12-31'})
  ]})
  const parent = projects[0].tasks[0]
  expect(parent.children[0]).toMatchObject({start:far, heldUntil:far, status:'scheduled'})
  expect(parent.end).toBe(NOW + 7 * DAY_MS)
  const range = chartRange(projects,NOW)
  expect(range.to).toBe(weekStart(NOW + 42 * DAY_MS) + 7 * DAY_MS)
  for (const px of [2,16,96]) {
    expect(timeTicks(range,px).ticks.length).toBeLessThan(80)
    expect(timeTicks({...range,to:far},px).ticks.length).toBeLessThan(3000)
  }
})

describe('sub-project grouping', () => {
  const node = (id: string, extra: Partial<TimelineSubProjectInput> = {}): TimelineSubProjectInput => ({ id, projectId: 'p', parentId: null, name: id, prefix: null, sortOrder: 0, createdAt: 0, ...extra })
  // 設計 (文案 under it) and 開發 at the top, ordered by sortOrder; 空 has no tasks; another project's node is ignored.
  const nodes = [node('開發', { sortOrder: 1 }), node('設計'), node('文案', { parentId: '設計' }), node('空', { sortOrder: 2 }), node('別處', { projectId: 'q' })]
  const built = buildTimeline({
    projects: [project('p')], now: NOW, items: [],
    tasks: [
      task('草圖', { subProjectId: '設計' }), task('標語', { subProjectId: '文案' }), task('實作', { subProjectId: '開發' }),
      task('舊稿', { subProjectId: '開發', status: 'done', completedAt: NOW - DAY_MS, createdAt: NOW - 9 * DAY_MS }), task('雜項'), task('迷路', { subProjectId: '已刪除' }),
      task('母', { subProjectId: '開發' }), task('子', { parentTaskId: '母' })
    ]
  })[0].tasks
  const ids = (list: TimelineTask[]) => list.map(task => task.id)

  it('carries a task’s node, which a sub-task without one takes from its parent; no node, no key', () => {
    const byId = new Map(built.map(task => [task.id, task]))
    expect(byId.get('草圖')!.subProjectId).toBe('設計')
    expect(byId.get('母')!.children[0].subProjectId).toBe('開發')
    expect('subProjectId' in byId.get('雜項')!).toBe(false)
  })

  it('places missing-parent and self-linked nodes before unreachable cycles, visiting each group once', () => {
    const input = [node('a', { parentId: 'b' }), node('b', { parentId: 'a' }),
      node('c', { parentId: 'absent' }), node('d', { parentId: 'd' })]
    const groups = groupBySubProject(input.map(({ id }) => ({ subProjectId: id })), input, 'p')
    expect(groups.map(group => [group.node?.id, group.total])).toEqual([['c', 1], ['d', 1], ['a', 2]])
    expect(groups[2].children[0].node?.id).toBe('b')
  })

  it('orders groups as the tree, 未分組 last with tasks on unknown nodes, and leaves out empty nodes', () => {
    const groups = groupBySubProject(built, nodes, 'p')
    expect(groups.map(group => [group.node?.id ?? null, ids(group.tasks), group.children.map(child => child.node!.id), group.total]))
      .toEqual([['設計', ['草圖'], ['文案'], 2], ['開發', ['實作', '舊稿', '母'], [], 3], [null, ['雜項', '迷路'], [], 2]])
    expect(groupKeys(built, nodes, 'p')).toEqual(['設計', '文案', '開發', 'ungrouped:p'])
    expect(groupKeys(built, [], 'p')).toEqual([])
  })

  const pack = (tasks: TimelineTask[]) => ({ ids: ids(tasks), rows: tasks.length })
  const lanes = (folded: string[] = [], doneOpen: string[] = [], foldDone = true) =>
    groupLanes(built, nodes, 'p', { folded: key => folded.includes(key), doneOpen: key => doneOpen.includes(key), foldDone, pack })
  const shape = (laid: ReturnType<typeof lanes>) => laid.lanes.map(lane =>
    lane.kind === 'group' ? `${lane.key}${lane.folded ? '▸' : '▾'}@${lane.at.groups}/${lane.at.rows}`
    : lane.kind === 'done' ? `✓${lane.count}${lane.open ? '▾' : '▸'}@${lane.at.groups}/${lane.at.rows}` : `${lane.packed.ids.join('+')}@${lane.at.groups}/${lane.at.rows}`)

  it('lays out each group’s header, its open tasks, its finished ones behind one chip, then its child groups', () => {
    const laid = lanes()
    expect(shape(laid)).toEqual(['設計▾@0/0', '草圖@1/0', '文案▾@1/1', '標語@2/1', '開發▾@2/2', '實作+母@3/2', '✓1▸@3/4', 'ungrouped:p▾@3/5', '雜項+迷路@4/5'])
    expect([laid.groups, laid.rows]).toEqual([4, 7])
    const head = laid.lanes.find(lane => lane.kind === 'group' && lane.key === '開發')!
    // Counts are last-level tasks, finished included: 實作, 舊稿 and 母's 子.
    expect(head.kind === 'group' && [head.name, head.count, head.done, head.mix]).toEqual(['開發', 3, 1, [{ status: 'done', count: 1 }, { status: 'active', count: 2 }]])
  })

  it('opens the chip into packed rows, or packs finished work with the rest when it is not folded away', () => {
    expect(shape(lanes([], ['開發'])).slice(5, 8)).toEqual(['實作+母@3/2', '✓1▾@3/4', '舊稿@3/5'])
    expect(shape(lanes([], [], false)).slice(5, 7)).toEqual(['實作+舊稿+母@3/2', 'ungrouped:p▾@3/5'])
  })

  it('keeps a done parent with open sub-tasks out of the chip, and counts the chip in last-level tasks like the header', () => {
    const tree = buildTimeline({
      projects: [project('p')], now: NOW, items: [],
      tasks: [
        task('收尾', { subProjectId: '開發', status: 'done', completedAt: NOW }), task('確認', { parentTaskId: '收尾' }),
        task('封存', { subProjectId: '開發', status: 'done', completedAt: NOW }), task('甲', { parentTaskId: '封存', status: 'done', completedAt: NOW }), task('乙', { parentTaskId: '封存', status: 'done', completedAt: NOW })
      ]
    })[0].tasks
    expect(tree.map(task => [task.id, finishedTask(task)])).toEqual([['收尾', false], ['封存', true]])
    const laid = groupLanes(tree, nodes, 'p', { folded: () => false, doneOpen: () => false, foldDone: true, pack })
    expect(laid.lanes.map(lane => lane.kind === 'rows' ? lane.packed.ids : lane.kind === 'done' ? `✓${lane.count}` : lane.key)).toEqual(['開發', ['收尾'], '✓2'])
  })

  it('draws a project whose shown tasks sit on no node without groups, and finds nodes by name or prefix with their subtrees', () => {
    const loose = buildTimeline({ projects: [project('p')], now: NOW, items: [], tasks: [task('雜項'), task('迷路', { subProjectId: '已刪除' })] })[0].tasks
    expect(groupLanes(loose, nodes, 'p', { folded: () => false, doneOpen: () => false, foldDone: true, pack })).toEqual({ lanes: [], groups: 0, rows: 0 })
    expect(groupKeys(loose, nodes, 'p')).toEqual([])
    expect([...matchingSubProjects(nodes, 'p', '設')].sort()).toEqual(['文案', '設計'])
    expect([...matchingSubProjects([...nodes, node('評', { prefix: 'Eval', sortOrder: 3 })], 'p', 'eval')]).toEqual(['評'])
    expect(matchingSubProjects(nodes, 'p', '別處').size).toBe(0)
  })

  it('folds a group to its header, its child groups with it', () => {
    const laid = lanes(['設計'])
    expect(shape(laid)).toEqual(['設計▸@0/0', '開發▾@1/0', '實作+母@2/0', '✓1▸@2/2', 'ungrouped:p▾@2/3', '雜項+迷路@3/3'])
    const head = laid.lanes[0]
    expect(head.kind === 'group' && [head.count, head.start, head.end]).toEqual([2, NOW - 5 * DAY_MS, NOW + 7 * DAY_MS])
  })
})

it('summarizes a wide group once while retaining original task order and all statuses', () => {
  const group = { id: 'g', name: 'Group', projectId: 'p', parentId: null, sortOrder: 0, createdAt: NOW }
  const source = Array.from({ length: 8192 }, (_, index) =>
    task(String(index), { subProjectId: 'g', status: index % 2 ? 'done' : 'in_progress' }))
  const rows = buildTimeline({ projects: [project('p')], tasks: source, items: [], now: NOW })[0].tasks
  const grouped = groupBySubProject(rows, [group], 'p')
  expect(grouped[0].tasks.map(row => row.id)).toEqual(source.map(row => row.id))
  const { lanes } = groupLanes(rows, [group], 'p', {
    folded: () => false, doneOpen: () => false, foldDone: true, pack: list => ({ rows: list.length })
  })
  expect(lanes[0]).toMatchObject({ count: 8192, done: 4096, blocked: 0,
    mix: [{ status: 'done', count: 4096 }, { status: 'active', count: 4096 }] })
  expect(lanes[2]).toMatchObject({ kind: 'done', count: 4096 })
})

it('measures a wide history without spreading every endpoint into a call', () => {
  const [entry] = buildTimeline({ projects: [project('p')], tasks: [task('one')], items: [], now: NOW })
  const expected = chartRange([entry], NOW)
  expect(chartRange([{ ...entry, tasks: Array(150_000).fill(entry.tasks[0]) }], NOW)).toEqual(expected)
})
