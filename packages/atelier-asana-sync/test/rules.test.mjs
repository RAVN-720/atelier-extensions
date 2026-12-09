import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_RULES, matchesRule, normalizeRules, ownerOf } from '../rules.mjs'
import { OTHER_PROJECT, SECTIONS, USERS, asanaTask, ruleA, ruleB } from './fake.mjs'

const accounts = [{ id: 'acct' }]
const [a, b] = normalizeRules([ruleA('acct'), ruleB('acct')], accounts)

test('normalizeRules refuses an invalid rule with a message naming its position', () => {
  const cases = [
    [{ name: ' ' }, /第 2 條規則需要 1 到 80 字的名稱/],
    [{ name: 'x'.repeat(81) }, /名稱/],
    [{ accountId: 'gone' }, /帳號已不存在/],
    [{ projectGid: null }, /請選 Asana 專案/],
    [{ statusMode: 'sections', sectionGids: [] }, /的狀態請選 1 到 50 個/],
    [{ assigneeGids: [USERS.ray, USERS.ray] }, /負責人有重複/],
    [{ assigneeGids: ['ray'] }, /負責人請選/],
    [{ workflowIds: Array.from({ length: 11 }, (_, i) => `wf-${i}`) }, /流程請選 1 到 10 個/],
    [{ statusMode: 'some' }, /全部狀態/],
    [{ limit: 0 }, /上限/],
    [{ id: 'same' }, /識別碼/]
  ]
  for (const [change, message] of cases) {
    const rules = [{ ...ruleA('acct'), id: 'same' }, { ...ruleB('acct'), ...change }]
    assert.throws(() => normalizeRules(rules, accounts), message, JSON.stringify(change))
  }
  assert.throws(() => normalizeRules(Array.from({ length: MAX_RULES + 1 }, () => ruleA('acct')), accounts), /最多 20 條/)
})

test('normalizeRules keeps only what a rule needs, and all statuses drops chosen sections', () => {
  const [rule] = normalizeRules([{ ...ruleA('acct'), sectionGids: [SECTIONS.doing], extra: 'x', labels: { project: ' Course Ops ', assignees: { [USERS.ray]: 'Ray', 1: 'stale' } } }], accounts)
  assert.match(rule.id, /^[0-9a-f-]{36}$/)
  assert.deepEqual([rule.sectionGids, rule.limit, rule.labels.project, rule.labels.assignees, 'extra' in rule], [[], 20, 'Course Ops', { [USERS.ray]: 'Ray' }, false])
})

test('only a rule that was already workspace-wide may stay without a project', () => {
  const legacy = { ...ruleA('acct'), id: 'legacy', projectGid: null }
  assert.throws(() => normalizeRules([legacy], accounts), /請選 Asana 專案/)
  const previous = [{ id: 'legacy', projectGid: null }]
  assert.equal(normalizeRules([legacy], accounts, previous)[0].projectGid, null)
  assert.throws(() => normalizeRules([{ ...legacy, statusMode: 'sections', sectionGids: [SECTIONS.doing] }], accounts, previous), /全部狀態/)
})

test('a task matches when any chosen assignee AND any chosen status match', () => {
  const cases = [
    [asanaTask('1', USERS.ray, SECTIONS.doing), true],
    [asanaTask('2', USERS.mina, SECTIONS.review), true],
    [asanaTask('3', USERS.mina, SECTIONS.todo), false],
    [asanaTask('4', USERS.other, SECTIONS.doing), false],
    [asanaTask('5', null, SECTIONS.doing), false],
    [asanaTask('6', USERS.ray, SECTIONS.doing, { completed: true }), false],
    [asanaTask('7', USERS.ray, SECTIONS.doing, { workspace: { gid: '11' } }), false],
    [asanaTask('8', USERS.ray, SECTIONS.doing, { memberships: [{ project: { gid: OTHER_PROJECT }, section: { gid: SECTIONS.doing } }] }), false]
  ]
  for (const [task, expected] of cases) assert.equal(matchesRule(task, b), expected, task.gid)
  assert.equal(matchesRule(asanaTask('9', USERS.ray, '299'), a), true)
})

test('the first enabled rule matching its own account\'s copy owns a task; an unread higher rule defers it', () => {
  const task = asanaTask('1', USERS.ray, SECTIONS.doing)
  const same = (rule, latest) => latest
  assert.equal(ownerOf(task, [b, a], same).rule, b)
  assert.equal(ownerOf(task, [{ ...b, enabled: false }, a], same).rule, a)
  assert.equal(ownerOf(task, [b, a], (rule, latest) => rule === a ? latest : undefined).rule, a)
  assert.deepEqual(ownerOf(task, [b, a], (rule, latest) => rule === b ? null : latest), { deferred: true, rule: b })
  assert.equal(ownerOf(asanaTask('2', USERS.other, SECTIONS.doing), [b, a], same), null)
  // Rule A's account cannot see the other project, so its copy lacks that membership; rule B's own copy decides.
  const higher = { ...b, projectGid: OTHER_PROJECT }
  const theirs = asanaTask('3', USERS.ray, SECTIONS.doing, { memberships: [...task.memberships, { project: { gid: OTHER_PROJECT }, section: { gid: SECTIONS.doing } }] })
  const ours = asanaTask('3', USERS.ray, SECTIONS.doing)
  assert.equal(ownerOf(ours, [higher, a], (rule, latest) => rule === higher ? theirs : latest).rule, higher)
  assert.equal(ownerOf(ours, [higher, a], (rule, latest) => rule === higher ? undefined : latest).rule, a)
})
