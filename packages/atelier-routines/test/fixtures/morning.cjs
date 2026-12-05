'use strict'

/** 晨間例行 as an agent would propose it. Every day from Monday 2026-11-02, 07:30. */
const MORNING = {
  title: '晨間例行', status: 'active', repeat: { freq: 'daily', interval: 1, ends: { kind: 'never' } }, startMinute: 450, startDate: '2026-11-02',
  rules: ['動作放慢，不舒服就停'],
  steps: [
    { id: 'light', kind: 'check', title: '開燈喝水', note: '拉開窗簾或站到陽台，順便喝一杯水。', minutes: 3, items: [] },
    { id: 'warm', kind: 'check', title: '暖身', note: null, minutes: 3, items: [
      { id: 'warm-1', title: '手臂繞圈', seconds: 40, moveId: 'armcircle' }, { id: 'warm-2', title: '貓牛式', seconds: 40, moveId: 'catcow' }
    ] },
    { id: 'main', kind: 'interval', title: '主課表', note: null, minutes: 0, items: [], interval: { moves: ['squat', 'pushup', 'jack'], workSeconds: 40, restSeconds: 20, rounds: 2 } },
    { id: 'cool', kind: 'timer', title: '收操', note: null, minutes: 2, items: [] }
  ],
  progression: [
    { fromWeek: 2, stepId: 'main', rounds: 3, note: '3 輪' },
    { fromWeek: 3, stepId: 'main', workSeconds: 45, restSeconds: 15, swap: [{ from: 'squat', to: 'plank' }], note: '做 45 秒、休息 15 秒' }
  ],
  remind: { phone: true, desktop: true }, sourceChatId: 'chat-1'
}

module.exports = { MORNING }
