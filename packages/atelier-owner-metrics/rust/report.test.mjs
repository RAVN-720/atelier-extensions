import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const image = JSON.parse(readFileSync(new URL('../src/metrics-wasm.json', import.meta.url), 'utf8'))
const kernel = new WebAssembly.Module(Buffer.from(image.wasm, 'base64'))
const report = () => new WebAssembly.Instance(kernel).exports

test('the embedded report counts eligible retries separately from scored messages', () => {
  const day = report()
  const other = report()
  for (const [tag, attempts, eligible] of [[5, 2, true], [5, 3, true], [5, 0, false], [4, 0, true]]) {
    day.day_mood(day.mood_entry(tag, attempts), eligible)
  }
  assert.equal(day.day_pending(), 1)
  assert.equal(day.mood_mean(), -1)
  for (const tag of [0, 1, 3]) {
    assert.equal(day.mood_entry(tag, 0) < 0, tag === 3)
    day.day_mood(tag, true)
  }
  assert.equal(day.mood_mean(), 56.67)
  assert.equal(other.mood_mean(), -1)
  assert.equal(other.day_pending(), 0)
})

test('counter windows retain only their own totals and preserve display scale', () => {
  const week = report(), next = report()
  for (let i = 1; i <= 7; i++) week.counter_day(i, 0, 2, 1, 0, 1, 2)
  assert.deepEqual(Array.from({ length: 7 }, (_, i) => week.counter_sum(i)), [28, 0, 14, 7, 0, 7, 14])
  assert.equal(week.counter_rate(week.counter_sum(3), week.counter_sum(0), 10), 2.5)
  assert.equal(next.counter_sum(0), 0)
  assert.ok(Number.isNaN(next.counter_rate(2, 0, 1)))
})

test('scalar samples charge only missing goals, capped waits and classified losses', () => {
  const day = report()
  day.day_action(0)
  day.day_action(1_800_000)
  day.day_start(1_800_000, 86_400_000, false)
  day.day_finish()
  assert.equal(day.sample_score(2), 74)
  for (let i = 0; i < 7; i++) day.sample_wait(true, 15 * 3_600_000)
  day.sample_wait(false, 4 * 3_600_000)
  assert.equal(day.sample_score(2), 49)
  day.sample_wait(false, 4 * 3_600_000 + 1)
  for (const tag of [2, 3, 4, 5, 6]) day.sample_loss(tag)
  assert.equal(day.sample_score(2), 31)
  assert.ok(Number.isNaN(day.response_median()))
  assert.equal(day.mood_mean(), -1)
})

test('the compiled work plan bounds identity reads and resumes after rows stop qualifying', () => {
  const { sql, pageSize } = JSON.parse(readFileSync(new URL('../src/work-plan.json', import.meta.url), 'utf8'))
  assert.equal(pageSize, 2048)
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(`CREATE TABLE tasks(id TEXT PRIMARY KEY, child_kind, status, completed_at, updated_at);
      CREATE TABLE work_points_v2(task_id TEXT PRIMARY KEY, updated_at);
      CREATE TABLE task_follow_up_links(created_task_id TEXT PRIMARY KEY);
      INSERT INTO task_follow_up_links VALUES ('2049'), ('2050');
      WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<2050)
      INSERT INTO tasks(rowid,id,status,completed_at,updated_at)
        SELECT 9007199254740993+i,i,'done',1,1 FROM seq`)
    const query = text => db.prepare(text.replace('{owners}', "SELECT '2050' AS task_id"))
    const first = query(sql.eligible).all(1)
    assert.equal(first.length, pageSize)
    const cursor = first.at(-1).cursor
    assert.equal(cursor, '9007199254743041')
    db.prepare('INSERT INTO work_points_v2 SELECT id,2 FROM tasks WHERE rowid <= ?').run(cursor)
    const tail = query(sql.later).all(1, cursor)
    assert.deepEqual(tail.map(row => [row.id, row.origin]), [['2049', 'atelier'], ['2050', 'owner']])
  } finally { db.close() }
})
