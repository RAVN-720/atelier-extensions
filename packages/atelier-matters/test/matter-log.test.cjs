'use strict'

const assert = require('node:assert/strict')
const { describe, it } = require('node:test')
const { buildMatterTimeline, matterLogMarker, parseMatterAgents, parseMatterLog } = require('../dist/matter-log.js')
const { useMatterContext } = require('../dist/settings.js')
const { matterTimestamp } = require('../dist/matter-store.js')

// The host's zone (SDK 1.17 context.timeZone()); one without daylight saving keeps the fixtures fixed.
useMatterContext({ timeZone: () => 'Asia/Tokyo' })

/** Host wall time → epoch ms. */
const tpe = (text) => Date.parse(`${text.replace(' ', 'T')}:00+09:00`)

const log = `# Example Host 帳單案件 1234567：紀錄

## 2026-11-20 10:25
- 開始追蹤。第一次檢查：2026-11-20 16:25。

## 2026-11-20 16:27
- Gmail：1234567 討論串沒有新回覆。
- 案件頁仍顯示 Closed。
  - 子項目也保留。

## 2026-11-21 16:30 ${matterLogMarker('fallback')}
- Atelier：這次監看沒有排下次檢查，已自動排在 24 小時後（2026-11-22 16:30）。

## 2026-11-22 09:05
- Example Host 回信核准剩餘 NT$42。

## 2026-11-22 09:06 ${matterLogMarker('close-asked')}
- 詢問 User 是否結案：Example Host 已核准，11 月發票總額已知。
`

describe('parseMatterLog', () => {
  it('reads dated entries in the host time zone in file order with bullets stripped', () => {
    const entries = parseMatterLog(log)
    assert.deepEqual(entries.map(entry => entry.at), ['2026-11-20 10:25', '2026-11-20 16:27', '2026-11-21 16:30', '2026-11-22 09:05', '2026-11-22 09:06'].map(tpe))
    assert.equal(entries[0].at, Date.UTC(2026, 10, 20, 1, 25))
    assert.deepEqual(entries[1], { at: tpe('2026-11-20 16:27'), marker: null, lines: ['Gmail：1234567 討論串沒有新回覆。', '案件頁仍顯示 Closed。', '子項目也保留。'] })
    assert.deepEqual(entries.map(entry => entry.marker), [null, null, 'fallback', null, 'close-asked'])
  })

  it('reads headings in another host zone, daylight saving included, and writes the same wall time back', () => {
    const zone = 'America/New_York'
    const [winter, summer] = parseMatterLog('## 2026-01-10 09:30\n- a\n\n## 2026-07-10 09:30\n- b\n', { timeZone: zone })
    assert.equal(winter.at, Date.parse('2026-01-10T09:30:00-05:00'))
    assert.equal(summer.at, Date.parse('2026-07-10T09:30:00-04:00'))
    assert.equal(matterTimestamp(summer.at, zone), '2026-07-10 09:30')
    assert.equal(matterTimestamp(tpe('2026-11-20 10:25')), '2026-11-20 10:25')
  })
})

describe('buildMatterTimeline', () => {
  const entries = parseMatterLog(log)
  const notice = { at: tpe('2026-11-22 09:05') + 40_000, title: 'Example Host 已核准退款', message: '剩餘 NT$42 核准。' }
  const question = { at: tpe('2026-11-22 09:06') + 10_000, reason: 'Example Host 已核准，11 月發票總額已知。' }

  it('derives kinds newest first: markers, first entry start, a check matched to a notice is notified', () => {
    const timeline = buildMatterTimeline(entries, { notices: [notice], closeQuestions: [question], seenAt: null, active: true })
    assert.deepEqual(timeline.map(entry => entry.kind), ['close-asked', 'notified', 'fallback', 'check', 'start'])
    assert.deepEqual({ notice: timeline[1].notice, lines: timeline[1].lines }, { notice: { title: 'Example Host 已核准退款', message: '剩餘 NT$42 核准。' }, lines: ['Example Host 回信核准剩餘 NT$42。'] })
    assert.deepEqual(timeline.filter(entry => entry.unread).map(entry => entry.kind), ['close-asked', 'notified'])
  })

  it('reads entries written before markers by their fixed Atelier text', () => {
    const legacy = parseMatterLog(`## 2026-11-20 10:25\n- 開始追蹤。\n\n## 2026-11-21 10:25\n- Atelier：這次監看沒有排下次檢查，已自動排在 24 小時後。\n\n## 2026-11-22 10:25\n- 使用者確認結案，停止自動監看。\n\n## 2026-11-23 10:25\n- 重新追蹤：Example Host 回信。下次檢查：2026-11-23 12:25。\n`)
    assert.deepEqual(buildMatterTimeline(legacy, { notices: [], closeQuestions: [], seenAt: null, active: true }).map(entry => entry.kind),
      ['reopened', 'closed', 'fallback', 'start'])
  })

  it('reads an older close confirmation that names the user only when the profile supplies that name', () => {
    const text = '## 2026-11-20 10:25\n- 開始追蹤。\n\n## 2026-11-22 10:25\n- Sam 確認結案，停止自動監看。\n'
    const kinds = () => buildMatterTimeline(parseMatterLog(text), { notices: [], closeQuestions: [], seenAt: null, active: true }).map(entry => entry.kind)
    assert.deepEqual(kinds(), ['check', 'start'])
    useMatterContext({ timeZone: () => 'Asia/Tokyo', profile: () => ({ userName: 'Sam' }) })
    try { assert.deepEqual(kinds(), ['closed', 'start']) }
    finally { useMatterContext({ timeZone: () => 'Asia/Tokyo' }) }
  })

  it('marks only what arrived after the user last opened the matter, and nothing once closed', () => {
    const between = notice.at + 10_000
    const seen = buildMatterTimeline(entries, { notices: [notice], closeQuestions: [question], seenAt: between, active: true })
    assert.deepEqual(seen.filter(entry => entry.unread).map(entry => entry.kind), ['close-asked'])
    assert.equal(buildMatterTimeline(entries, { notices: [notice], closeQuestions: [question], seenAt: question.at + 1, active: true }).some(entry => entry.unread), false)
    assert.equal(buildMatterTimeline(entries, { notices: [notice], closeQuestions: [question], seenAt: null, active: false }).some(entry => entry.unread), false)
  })

  it('never turns the start, a marked entry or an entry more than an hour away into a notice', () => {
    const atStart = { at: tpe('2026-11-20 10:25'), title: 't', message: 'm' }
    const timeline = buildMatterTimeline(entries.slice(0, 1), { notices: [atStart], closeQuestions: [], seenAt: null, active: true })
    assert.deepEqual(timeline.map(entry => entry.kind), ['notified', 'start'])
    const far = { at: tpe('2026-11-20 18:00'), title: 't', message: 'm' }
    assert.deepEqual(buildMatterTimeline(entries.slice(0, 2), { notices: [far], closeQuestions: [], seenAt: null, active: true }).map(entry => entry.kind), ['notified', 'check', 'start'])
  })
})

describe('parseMatterAgents', () => {
  const agents = `# Matter: Example Host 帳單案件 1234567

Atelier matter \`m1\`: a temporary project.

## What this is
備份用量重複計費。
User 已回信請 Example Host 再審。

## Identifiers
- caseId: 1234567
- project: samplebase (11001)
- url: https://example.com/a: b

## Sources to check
- Gmail

## Done condition
Example Host 對剩下的 NT$42 給出明確答覆。

## Rules
- Read-only.
`

  it('reads the summary, identifiers and done condition from the generated sections', () => {
    assert.deepEqual(parseMatterAgents(agents), {
      summary: '備份用量重複計費。\nUser 已回信請 Example Host 再審。',
      doneCondition: 'Example Host 對剩下的 NT$42 給出明確答覆。',
      identifiers: { caseId: '1234567', project: 'samplebase (11001)', url: 'https://example.com/a: b' }
    })
  })
})

it('claims tied timestamps in log order and indexes newly appended close questions', () => {
  const log = [0, 300, 100, 100].map((at, i) => ({ at, marker: null, lines: [String(i)] }))
  const timeline = buildMatterTimeline(log, {
    notices: [1, 2, 3].map(n => ({ at: 200, title: String(n), message: 'notice' })),
    closeQuestions: [{ at: 9, reason: 'first' }, { at: 10, reason: 'second' }],
    seenAt: 9, active: true
  })
  assert.deepEqual(timeline.filter(row => row.notice).map(row => [row.lines[0], row.notice.title]), [['1','1'], ['3','3'], ['2','2']])
  assert.deepEqual(timeline.filter(row => row.kind === 'close-asked'), [{ at: 9, kind: 'close-asked', lines: ['first'], unread: true }])
})

it('keeps marker precedence and literal legacy names across time zone changes', () => {
  const text = '## 2026-11-20 7:05 <!-- matter:closed --> <!-- matter:start -->\r\n- A+B 確認結案\r\n## 2026-11-20 7:07\r\n* A+B 確認結案'
  const tokyo = parseMatterLog(text, { userName: 'A+B', timeZone: 'Asia/Tokyo' })
  const utc = parseMatterLog(text, { userName: 'A+B', timeZone: 'UTC' })
  assert.deepEqual(tokyo.map(row => row.marker), ['start', 'closed'])
  assert.equal(utc[0].at - tokyo[0].at, 9 * 3600000)
  assert.equal(parseMatterLog(text, { userName: 'AAAB' })[1].marker, null)
})

it('takes the last section, preserves UTF-16 and normalizes CRLF only inside the brief', () => {
  const text = '## What this is\r\nOld\r\n## WHAT THIS IS\r\n🪁\r\nTwo\r\n## Identifiers\r\n* Name: Alpha: Beta'
  assert.deepEqual(parseMatterAgents(text), { summary: '🪁\nTwo', doneCondition: '', identifiers: { Name: 'Alpha: Beta' } })
})

it('streams UTF-8, legacy markers, long lines and a final line without newline across read boundaries', () => {
  const { readMatterLog } = require('../dist/matter-log.js')
  const { mkdtempSync, rmSync, writeFileSync } = require('node:fs')
  const { join } = require('node:path')
  const folder = mkdtempSync(join(require('node:os').tmpdir(), 'matter-log-'))
  try {
    const path = join(folder, 'log.md')
    assert.deepEqual(readMatterLog(path), [])
    const heading = '## 2026-01-01T8:05\r\n'
    const start = 'x'.repeat(65535 - heading.length - 1) + '\n' + heading
    const long = '🌊'.repeat(50000)
    const text = start + '\n- Ada 確認結案\r\n- ' + long + '\n# End\nignored\n## 2026-01-02 10:05\n- 結尾'
    const options = { userName: 'Ada', timeZone: 'Asia/Taipei' }
    writeFileSync(path, text)
    const result = readMatterLog(path, options)
    assert.deepEqual(result, parseMatterLog(text, options))
    assert.deepEqual(result.map(row => row.marker), ['closed', null])
    assert.deepEqual(result[0].lines, ['Ada 確認結案', long])
    assert.deepEqual(result[1].lines, ['結尾'])
  } finally { rmSync(folder, { recursive: true, force: true }) }
})
