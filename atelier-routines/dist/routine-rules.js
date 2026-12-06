"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RoutineRuleError = exports.runMinutes = exports.allSettled = exports.stepDone = exports.stepItemIds = exports.routineWeek = exports.routineOccursOn = exports.EMPTY_RUN = exports.ENERGY_MAX = exports.ENERGY_MIN = exports.ENERGY_DAYS = exports.ROUTINE_LIMITS = void 0;
exports.intervalMinutes = intervalMinutes;
exports.stepsForWeek = stepsForWeek;
exports.nextWeekNote = nextWeekNote;
exports.stepStates = stepStates;
exports.buildRun = buildRun;
exports.routineProgress = routineProgress;
exports.applyRunEdit = applyRunEdit;
exports.occurrencesBefore = occurrencesBefore;
exports.routineStreak = routineStreak;
exports.routineWeekStrip = routineWeekStrip;
exports.routineEnergy = routineEnergy;
exports.checkRoutineDraft = checkRoutineDraft;
const repeat_1 = require("./repeat");
const time_1 = require("./time");
exports.ROUTINE_LIMITS = {
    titleChars: 60, steps: 20, itemsPerStep: 30, itemChars: 80, noteChars: 200, rules: 10, ruleChars: 80, idChars: 40,
    moves: 10, workSeconds: [5, 600], restSeconds: [0, 600], rounds: [1, 20], stepMinutes: [1, 180], itemSeconds: [1, 3600],
    progression: 20, progressionNoteChars: 120, swaps: 10, maxWeek: 520, chatIdChars: 200
};
/** Energy answers shown on the done screen. */
exports.ENERGY_DAYS = 14;
exports.ENERGY_MIN = 1;
exports.ENERGY_MAX = 5;
exports.EMPTY_RUN = { checked: [], stepDoneAt: {}, skipped: [], startedAt: null, finishedAt: null, energy: null };
// ─── Occurrence and weeks ────────────────────────────────────────────────────
const routineOccursOn = (routine, date) => (0, repeat_1.occursOn)(routine.repeat, routine.startDate, date);
exports.routineOccursOn = routineOccursOn;
/** Week N = whole weeks since `startDate` + 1 (week 1 before it). */
const routineWeek = (startDate, date) => Math.max(0, Math.floor((0, time_1.daysBetween)(startDate, date) / 7)) + 1;
exports.routineWeek = routineWeek;
/**
 * Planned minutes of an interval: every move of every round works `workSeconds` then rests `restSeconds`; the last rest is dropped.
 * minutes = ceil((moves × rounds × (work + rest) − rest) / 60), at least 1. The 5 s ready countdown is not counted.
 */
function intervalMinutes(interval) {
    const seconds = interval.moves.length * interval.rounds * (interval.workSeconds + interval.restSeconds) - interval.restSeconds;
    return Math.max(1, Math.ceil(seconds / 60));
}
/** The rules in force in `week`, oldest first (later ones override earlier ones field by field). */
const rulesFor = (progression, week) => progression.map((rule, index) => ({ rule, index })).filter(({ rule }) => rule.fromWeek <= week)
    .sort((a, b) => a.rule.fromWeek - b.rule.fromWeek || a.index - b.index).map(({ rule }) => rule);
/** The routine's steps with `week`'s progression applied; interval minutes recomputed. */
function stepsForWeek(routine, week) {
    const rules = rulesFor(routine.progression, week);
    return routine.steps.map(step => {
        if (step.kind !== 'interval' || !step.interval)
            return { ...step, items: step.items.map(item => ({ ...item })) };
        const interval = { ...step.interval, moves: [...step.interval.moves] };
        for (const rule of rules) {
            if (rule.stepId !== step.id)
                continue;
            if (rule.rounds !== undefined)
                interval.rounds = rule.rounds;
            if (rule.workSeconds !== undefined)
                interval.workSeconds = rule.workSeconds;
            if (rule.restSeconds !== undefined)
                interval.restSeconds = rule.restSeconds;
            for (const swap of rule.swap ?? [])
                interval.moves = interval.moves.map(move => move === swap.from ? swap.to : move);
        }
        return { ...step, items: step.items.map(item => ({ ...item })), interval, minutes: intervalMinutes(interval) };
    });
}
const sentence = (text) => /[。！？.!?]$/.test(text) ? text : `${text}。`;
/** 「下週主課表：3 輪，或做 45 秒、休息 15 秒。」 from the rules that start next week; null when none do. */
function nextWeekNote(routine, week) {
    const titles = new Map(routine.steps.map(step => [step.id, step.title]));
    const notes = routine.progression.filter(rule => rule.fromWeek === week + 1).map(rule => sentence(`下週${titles.get(rule.stepId) ?? ''}：${rule.note}`));
    return notes.length ? notes.join(' ') : null;
}
// ─── Steps and the run ───────────────────────────────────────────────────────
/** Items a step is ticked by: its items, or the step itself when it has none. */
const stepItemIds = (step) => step.items.length ? step.items.map(item => item.id) : [step.id];
exports.stepItemIds = stepItemIds;
const stepDone = (step, checked) => (0, exports.stepItemIds)(step).every(id => checked.has(id));
exports.stepDone = stepDone;
/** done, skipped, else todo; exactly one `current` while unfinished: the first step neither done nor skipped. */
function stepStates(steps, run) {
    const checked = new Set(run.checked);
    const skipped = new Set(run.skipped);
    const states = {};
    let current = run.finishedAt !== null;
    for (const step of steps) {
        if ((0, exports.stepDone)(step, checked))
            states[step.id] = 'done';
        else if (skipped.has(step.id))
            states[step.id] = 'skipped';
        else if (!current) {
            states[step.id] = 'current';
            current = true;
        }
        else
            states[step.id] = 'todo';
    }
    return states;
}
/** Every step done or skipped. */
const allSettled = (steps, run) => Object.values(stepStates(steps, { ...run, finishedAt: null })).every(state => state === 'done' || state === 'skipped');
exports.allSettled = allSettled;
function buildRun(routine, date, stored) {
    const week = (0, exports.routineWeek)(routine.startDate, date);
    const steps = stepsForWeek(routine, week);
    const run = stored ?? exports.EMPTY_RUN;
    const known = new Set(steps.flatMap(exports.stepItemIds));
    const stepIds = new Set(steps.map(step => step.id));
    const checked = run.checked.filter(id => known.has(id));
    return {
        routineId: routine.id, date, week, steps, checked,
        stepStates: stepStates(steps, { checked, skipped: run.skipped.filter(id => stepIds.has(id)), finishedAt: run.finishedAt }),
        stepDoneAt: Object.fromEntries(Object.entries(run.stepDoneAt).filter(([id]) => stepIds.has(id))),
        startedAt: run.startedAt, finishedAt: run.finishedAt, energy: run.energy
    };
}
/** The timebox block's progress: steps done (skipped ones are not counted), the current step, finished. */
function routineProgress(run) {
    const current = run.steps.find(step => run.stepStates[step.id] === 'current');
    return {
        done: run.steps.filter(step => run.stepStates[step.id] === 'done').length, total: run.steps.length,
        currentStepTitle: current?.title ?? null, finished: run.finishedAt !== null
    };
}
/** Minutes the run's block lasts: the sum of its steps (this week's progression applied). */
const runMinutes = (run) => run.steps.reduce((sum, step) => sum + step.minutes, 0);
exports.runMinutes = runMinutes;
class RoutineRuleError extends Error {
}
exports.RoutineRuleError = RoutineRuleError;
/**
 * Applies one write to a run at `at`: the first write starts it; a step whose items are all ticked is done (its `stepDoneAt` set once,
 * cleared when unticked); ticking a skipped step's item un-skips it; the last step done or skipped finishes it. Unticking never clears
 * `finishedAt`.
 */
function applyRunEdit(steps, stored, edit, at) {
    const run = { ...(stored ?? exports.EMPTY_RUN) };
    const checked = new Set(run.checked);
    const skipped = new Set(run.skipped);
    const doneAt = { ...run.stepDoneAt };
    const stepOf = (id) => {
        const step = steps.find(candidate => candidate.id === id);
        if (!step)
            throw new RoutineRuleError('找不到這一步。');
        return step;
    };
    switch (edit.kind) {
        case 'check': {
            const step = steps.find(candidate => (0, exports.stepItemIds)(candidate).includes(edit.itemId));
            if (!step)
                throw new RoutineRuleError('找不到這一項。');
            if (edit.done) {
                checked.add(edit.itemId);
                skipped.delete(step.id);
            }
            else
                checked.delete(edit.itemId);
            break;
        }
        case 'finishStep': {
            const step = stepOf(edit.stepId);
            for (const id of (0, exports.stepItemIds)(step))
                checked.add(id);
            skipped.delete(step.id);
            break;
        }
        case 'skipStep': {
            const step = stepOf(edit.stepId);
            if (!(0, exports.stepDone)(step, checked))
                skipped.add(step.id);
            break;
        }
        case 'complete': break;
        case 'energy': {
            if (!Number.isInteger(edit.energy) || edit.energy < exports.ENERGY_MIN || edit.energy > exports.ENERGY_MAX)
                throw new RoutineRuleError(`精神要是 ${exports.ENERGY_MIN}–${exports.ENERGY_MAX} 分。`);
            run.energy = edit.energy;
            break;
        }
    }
    for (const step of steps) {
        if ((0, exports.stepDone)(step, checked))
            doneAt[step.id] ??= at;
        else
            delete doneAt[step.id];
    }
    run.checked = steps.flatMap(exports.stepItemIds).filter(id => checked.has(id));
    run.skipped = steps.map(step => step.id).filter(id => skipped.has(id));
    run.stepDoneAt = doneAt;
    run.startedAt ??= at;
    if (run.finishedAt === null && (edit.kind === 'complete' || (0, exports.allSettled)(steps, run)))
        run.finishedAt = at;
    return run;
}
// ─── The done screen ─────────────────────────────────────────────────────────
const LOOKBACK_DAYS = 2 * 366;
/** Occurrence days on or before `date`, newest first, at most `limit` (never before `startDate`). */
function occurrencesBefore(routine, date, limit) {
    const days = [];
    for (let offset = 0; offset <= LOOKBACK_DAYS && days.length < limit; offset++) {
        const day = (0, time_1.addDays)(date, -offset);
        if (day < routine.startDate)
            break;
        if ((0, exports.routineOccursOn)(routine, day))
            days.push(day);
    }
    return days;
}
/** Consecutive finished occurrence days ending on `date`, or on the occurrence before it when `date` is unfinished. */
function routineStreak(routine, date, finished) {
    const days = occurrencesBefore(routine, date, LOOKBACK_DAYS);
    let index = days[0] === date && !finished.has(date) ? 1 : 0;
    let streak = 0;
    while (index < days.length && finished.has(days[index])) {
        streak++;
        index++;
    }
    return streak;
}
/** The Monday–Sunday week of `date`: `done` for occurrences on or before `today`, null for the rest. */
function routineWeekStrip(routine, date, today, finished) {
    const monday = (0, time_1.addDays)(date, -(((0, time_1.weekdayOf)(date) + 6) % 7));
    return Array.from({ length: 7 }, (_, index) => {
        const day = (0, time_1.addDays)(monday, index);
        const occurs = (0, exports.routineOccursOn)(routine, day);
        return { date: day, occurs, done: occurs && day <= today ? finished.has(day) : null };
    });
}
/** Energy answers of the last 14 occurrence days through `date`, oldest first. */
function routineEnergy(routine, date, energy) {
    return occurrencesBefore(routine, date, exports.ENERGY_DAYS).reverse().map(day => ({ date: day, energy: energy.get(day) ?? null }));
}
// ─── Validation of an agent's draft ──────────────────────────────────────────
const ID = /^[a-z0-9][a-z0-9_-]*$/i;
function text(value, what, max) {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (!trimmed || trimmed.length > max)
        throw new RoutineRuleError(`${what}要是 1–${max} 字。`);
    return trimmed;
}
function integer(value, what, [min, max]) {
    if (!Number.isInteger(value) || value < min || value > max)
        throw new RoutineRuleError(`${what}要是 ${min}–${max} 的整數。`);
    return value;
}
function id(value, what) {
    if (typeof value !== 'string' || !ID.test(value) || value.length > exports.ROUTINE_LIMITS.idChars)
        throw new RoutineRuleError(`${what}要是 1–${exports.ROUTINE_LIMITS.idChars} 個英數字、- 或 _。`);
    return value;
}
function list(value, what, max, read, min = 0) {
    if (!Array.isArray(value) || value.length < min || value.length > max)
        throw new RoutineRuleError(`${what}要是 ${min}–${max} 項的清單。`);
    return value.map(read);
}
const move = (value) => id(value, '動作');
const record = (value, what) => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new RoutineRuleError(`${what}格式不正確。`);
    return value;
};
const nullableText = (value, what, max) => value === null || value === undefined || value === '' ? null : text(value, what, max);
function checkInterval(value) {
    const interval = record(value, '間歇設定');
    return {
        moves: list(interval.moves, '動作', exports.ROUTINE_LIMITS.moves, move, 1),
        workSeconds: integer(interval.workSeconds, '運動秒數', exports.ROUTINE_LIMITS.workSeconds),
        restSeconds: integer(interval.restSeconds, '休息秒數', exports.ROUTINE_LIMITS.restSeconds),
        rounds: integer(interval.rounds, '輪數', exports.ROUTINE_LIMITS.rounds)
    };
}
function checkStep(value) {
    const step = record(value, '步驟');
    const kind = step.kind;
    if (kind !== 'check' && kind !== 'timer' && kind !== 'interval')
        throw new RoutineRuleError('步驟種類只能是 check、timer 或 interval。');
    const items = list(step.items ?? [], '項目', exports.ROUTINE_LIMITS.itemsPerStep, (raw) => {
        const item = record(raw, '項目');
        return {
            id: id(item.id, '項目 id'), title: text(item.title, '項目名稱', exports.ROUTINE_LIMITS.itemChars),
            seconds: item.seconds === null || item.seconds === undefined ? null : integer(item.seconds, '項目秒數', exports.ROUTINE_LIMITS.itemSeconds),
            ...(item.moveId === undefined || item.moveId === null ? {} : { moveId: move(item.moveId) })
        };
    });
    const interval = kind === 'interval' ? checkInterval(step.interval) : undefined;
    return {
        id: id(step.id, '步驟 id'), kind, title: text(step.title, '步驟名稱', exports.ROUTINE_LIMITS.itemChars),
        note: nullableText(step.note, '步驟說明', exports.ROUTINE_LIMITS.noteChars),
        minutes: interval ? intervalMinutes(interval) : integer(step.minutes, '步驟分鐘', exports.ROUTINE_LIMITS.stepMinutes),
        items, ...(interval ? { interval } : {})
    };
}
function checkWeekRule(value, steps) {
    const rule = record(value, '每週進度');
    const stepId = id(rule.stepId, '每週進度的步驟');
    if (steps.find(step => step.id === stepId)?.kind !== 'interval')
        throw new RoutineRuleError('每週進度只能改間歇步驟。');
    const optional = (key, what, range) => rule[key] === undefined || rule[key] === null ? {} : { [key]: integer(rule[key], what, range) };
    const swap = rule.swap === undefined || rule.swap === null ? undefined
        : list(rule.swap, '換動作', exports.ROUTINE_LIMITS.swaps, raw => { const pair = record(raw, '換動作'); return { from: move(pair.from), to: move(pair.to) }; });
    return {
        fromWeek: integer(rule.fromWeek, '開始週', [1, exports.ROUTINE_LIMITS.maxWeek]), stepId,
        ...optional('rounds', '輪數', exports.ROUTINE_LIMITS.rounds), ...optional('workSeconds', '運動秒數', exports.ROUTINE_LIMITS.workSeconds),
        ...optional('restSeconds', '休息秒數', exports.ROUTINE_LIMITS.restSeconds), ...(swap ? { swap } : {}),
        note: text(rule.note, '每週進度說明', exports.ROUTINE_LIMITS.progressionNoteChars)
    };
}
/** A clean copy of an agent's `routine.save` draft, or a plain Chinese message naming what is wrong. Saves are proposed or active only. */
function checkRoutineDraft(value) {
    const draft = record(value, '例行');
    if (draft.status !== 'proposed' && draft.status !== 'active')
        throw new RoutineRuleError('新例行的狀態只能是 proposed 或 active；封存請用 routine.archive。');
    if (!(0, time_1.isTimeboxDate)(draft.startDate))
        throw new RoutineRuleError('開始日期格式要是 YYYY-MM-DD。');
    let repeat;
    try {
        repeat = (0, repeat_1.checkRepeatRule)(draft.repeat, draft.startDate);
    }
    catch (error) {
        throw new RoutineRuleError(error instanceof Error ? error.message : '重複規則格式不正確。');
    }
    const steps = list(draft.steps, '步驟', exports.ROUTINE_LIMITS.steps, checkStep, 1);
    const ids = steps.flatMap(step => [step.id, ...step.items.map(item => item.id)]);
    if (new Set(ids).size !== ids.length)
        throw new RoutineRuleError('步驟和項目的 id 不能重複。');
    const remind = record(draft.remind, '提醒');
    if (typeof remind.phone !== 'boolean' || typeof remind.desktop !== 'boolean')
        throw new RoutineRuleError('提醒要寫明 phone 和 desktop 是否開啟。');
    return {
        title: text(draft.title, '例行名稱', exports.ROUTINE_LIMITS.titleChars), status: draft.status, repeat,
        startMinute: integer(draft.startMinute, '開始時間（分鐘）', [0, 24 * 60 - 1]), startDate: draft.startDate,
        rules: list(draft.rules ?? [], '提醒句', exports.ROUTINE_LIMITS.rules, raw => text(raw, '提醒句', exports.ROUTINE_LIMITS.ruleChars)),
        steps, progression: list(draft.progression ?? [], '每週進度', exports.ROUTINE_LIMITS.progression, raw => checkWeekRule(raw, steps)),
        remind: { phone: remind.phone, desktop: remind.desktop },
        sourceChatId: draft.sourceChatId === null || draft.sourceChatId === undefined ? null : text(draft.sourceChatId, '來源聊天 id', exports.ROUTINE_LIMITS.chatIdChars)
    };
}
