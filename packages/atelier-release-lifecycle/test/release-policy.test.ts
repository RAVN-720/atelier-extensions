// @vitest-environment node
import './extension'
import { expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import Database from 'better-sqlite3'
import { ReleaseLifecycleStore } from '../src/release-lifecycle-store'
import { timestamp, releaseEvidenceEmbed, releaseReportProse, releaseTrackerKey } from '../src/host'

it('keeps UTC normalization errors distinct from malformed observations', () => {
  expect(timestamp('2000-02-29T23:00:01.01Z')).toBe(Date.parse('2000-02-29T23:00:01.010Z'))
  expect(() => timestamp('1900-02-29T00:00:00Z')).toThrow('觀察日期不存在。')
  expect(() => timestamp('2001-05-01T24:00:00Z')).toThrow('觀察日期不存在。')
  expect(() => timestamp('2001-05-01T24:00:00.001Z')).toThrow('觀察時間須為有效的絕對 UTC 時間。')
})

it('recognizes only the first exact evidence prefix across scratch boundaries', () => {
  for (let size = 8178; size < 8195; size++) {
    const original = 'a'.repeat(size) + '🧪'
    const image = releaseEvidenceEmbed('asset-url')
    expect(image).toBe('\n\n![驗證截圖](asset-url)')
    expect(releaseReportProse(original + image + image)).toBe(original)
    expect(releaseReportProse(original + image.slice(1))).toBe(original + image.slice(1))
  }
  expect(releaseTrackerKey('demo-a', { DEMO_A_API_KEY: 'project' }, { DEMO_A_API_KEY: 'host' })).toBe('project')
  expect(releaseTrackerKey('demo-a', { DEMO_A_API_KEY: '' }, { DEMO_A_API_KEY: 'host' })).toBe('')
})

it('streams the same bytes as the original JSON digest, including empty sets and Unicode', () => {
  const db = new Database(':memory:')
  try {
    db.exec('CREATE TABLE release_rounds(lifecycle_id,slot_id,plan_revision,result,status)')
    const store = new ReleaseLifecycleStore(db)
    const digest = () => store['roundDigest']({ id: 'x', plan_revision: 1 } as never)
    const expected = () => createHash('sha256').update(JSON.stringify(db.prepare(
      "SELECT slot_id,result,status FROM release_rounds WHERE lifecycle_id='x' AND (slot_id='initial' OR plan_revision=1) ORDER BY slot_id",
    ).all())).digest('hex')
    expect(digest()).toBe(expected())
    const add = db.prepare("INSERT INTO release_rounds VALUES ('x',?,?,?,'pass')")
    add.run('z', 1, JSON.stringify({ test: '一🧪\n"' }))
    add.run('initial', 0, null)
    add.run('ignored', 0, 'different revision')
    add.run('a', 1, 'a'.repeat(8193))
    expect(digest()).toBe(expected())
  } finally {
    db.close()
  }
})
