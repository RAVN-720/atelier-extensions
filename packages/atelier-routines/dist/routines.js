"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createRoutineService = createRoutineService;
const node_crypto_1 = require("node:crypto");
const routine_store_1 = require("./routine-store");
const routine_rules_1 = require("./routine-rules");
const time_1 = require("./time");
/** Absent or `agent` is an agent; `user`, and any other name (older clients sent the user's former name), is the user. */
const inputAuthor = (author) => author === undefined || author === null || author === '' || author === 'agent' ? 'agent' : 'user';
const STATUSES = ['proposed', 'active', 'archived'];
const NOT_FOUND = '找不到這個例行。';
/** Runs read for the done screen: streaks and the energy line look back this far. */
const RUN_LOOKBACK = 800;
function createRoutineService({ database, now = Date.now, broadcast, ValidationError }) {
    // The service stays lazy: the author migration runs on its first database use, after the host's schema migration.
    let authorsMigrated = false;
    const db = () => {
        const handle = database();
        if (!authorsMigrated) {
            (0, routine_store_1.migrateRoutineAuthors)(handle);
            authorsMigrated = true;
        }
        return handle;
    };
    const { listRoutines, listRuns, readRoutine, readRun, setRoutineStatus, writeRoutine, writeRun } = (0, routine_store_1.createRoutineStore)(db);
    function announce(routineId, date) {
        broadcast('routine:changed', { routineId, date });
        broadcast('timebox:changed', { date });
    }
    function requireId(value, what = '例行') {
        if (typeof value !== 'string' || !value || value.length > 200)
            throw new ValidationError(`要指定哪個${what}？`);
        return value;
    }
    function requireRoutine(value) {
        const routine = readRoutine(requireId(value));
        if (!routine)
            throw new ValidationError(NOT_FOUND);
        return routine;
    }
    function requireDate(value, today) {
        if (value === undefined)
            return today;
        if (!(0, time_1.isTimeboxDate)(value))
            throw new ValidationError('日期格式要是 YYYY-MM-DD。');
        return value;
    }
    /** One routine on one date with its streak, week strip, energy line and next week's note. */
    function routineDay(routine, date, today) {
        const sunday = (0, time_1.addDays)(date, 6 - (((0, time_1.weekdayOf)(date) + 6) % 7));
        const runs = listRuns(routine.id, sunday > today ? sunday : today, RUN_LOOKBACK);
        const finished = new Set([...runs].filter(([, run]) => run.finishedAt !== null).map(([day]) => day));
        const run = (0, routine_rules_1.buildRun)(routine, date, runs.get(date) ?? readRun(routine.id, date));
        return {
            routine, run,
            streak: (0, routine_rules_1.routineStreak)(routine, date, finished),
            week: (0, routine_rules_1.routineWeekStrip)(routine, date, today, finished),
            energy: (0, routine_rules_1.routineEnergy)(routine, date, new Map([...runs].map(([day, stored]) => [day, stored.energy]))),
            nextWeekNote: (0, routine_rules_1.nextWeekNote)(routine, run.week)
        };
    }
    function routineList(input) {
        if (input?.status !== undefined && !STATUSES.includes(input.status))
            throw new ValidationError('狀態只能是 proposed、active 或 archived。');
        if (input?.chatId !== undefined)
            requireId(input.chatId, '聊天');
        return listRoutines({ status: input?.status, chatId: input?.chatId });
    }
    /** Agents create (no `id`) or replace a routine. Author defaults to agent: phone and overlay never save routines. */
    function routineSave(input) {
        let draft;
        try {
            draft = (0, routine_rules_1.checkRoutineDraft)(input?.routine);
        }
        catch (error) {
            if (error instanceof routine_rules_1.RoutineRuleError)
                throw new ValidationError(error.message);
            throw error;
        }
        const at = now();
        const existing = input.id === undefined ? null : requireRoutine(input.id);
        const saved = writeRoutine({
            ...draft, id: existing?.id ?? `routine-${(0, node_crypto_1.randomUUID)()}`, author: inputAuthor(input.author),
            createdAt: existing?.createdAt ?? at, updatedAt: at
        });
        announce(saved.id, (0, time_1.localDate)(at));
        return saved;
    }
    /** 加入例行: proposed → active; an active routine stays as it is. */
    function routineAccept(input) {
        const routine = requireRoutine(input?.id);
        if (routine.status === 'archived')
            throw new ValidationError('這個例行已經封存，請 agent 重新提議。');
        if (routine.status === 'active')
            return routine;
        const at = now();
        const accepted = setRoutineStatus(routine.id, 'active', at);
        announce(routine.id, (0, time_1.localDate)(at));
        return accepted;
    }
    /** Agents only: the routine leaves the day and its reminders stop; its runs stay. */
    function routineArchive(input) {
        const routine = requireRoutine(input?.id);
        if (routine.status === 'archived')
            return routine;
        const at = now();
        const archived = setRoutineStatus(routine.id, 'archived', at);
        announce(routine.id, (0, time_1.localDate)(at));
        return archived;
    }
    function routineDayRead(input) {
        const today = (0, time_1.localDate)(now());
        return routineDay(requireRoutine(input?.routineId), requireDate(input?.date, today), today);
    }
    /** Active routines occurring today, in start order. */
    function routineToday() {
        const today = (0, time_1.localDate)(now());
        return listRoutines({ status: 'active' }).filter(routine => (0, routine_rules_1.routineOccursOn)(routine, today))
            .sort((a, b) => a.startMinute - b.startMinute || a.createdAt - b.createdAt).map(routine => routineDay(routine, today, today));
    }
    /** One run write on an occurrence day up to today: checked, persisted, announced. */
    function writeOn(input, edit) {
        const at = now();
        const today = (0, time_1.localDate)(at);
        const routine = requireRoutine(input?.routineId);
        if (!(0, time_1.isTimeboxDate)(input?.date))
            throw new ValidationError('日期格式要是 YYYY-MM-DD。');
        const date = input.date;
        if (routine.status === 'proposed')
            throw new ValidationError('這個例行還沒加入，先按「加入例行」。');
        if (routine.status === 'archived')
            throw new ValidationError('這個例行已經封存。');
        if (date > today)
            throw new ValidationError('還沒到這一天。');
        if (!(0, routine_rules_1.routineOccursOn)(routine, date))
            throw new ValidationError('這一天沒有這個例行。');
        const steps = (0, routine_rules_1.stepsForWeek)(routine, (0, routine_rules_1.routineWeek)(routine.startDate, date));
        let next;
        try {
            next = (0, routine_rules_1.applyRunEdit)(steps, readRun(routine.id, date), edit, at);
        }
        catch (error) {
            if (error instanceof routine_rules_1.RoutineRuleError)
                throw new ValidationError(error.message);
            throw error;
        }
        writeRun(routine.id, date, next, at);
        announce(routine.id, date);
        return routineDay(routine, date, today);
    }
    function routineCheck(input) {
        if (typeof input?.done !== 'boolean')
            throw new ValidationError('要勾還是取消勾？');
        return writeOn(input, { kind: 'check', itemId: requireId(input.itemId, '項目'), done: input.done });
    }
    const routineFinishStep = (input) => writeOn(input, { kind: 'finishStep', stepId: requireId(input?.stepId, '步驟') });
    const routineSkipStep = (input) => writeOn(input, { kind: 'skipStep', stepId: requireId(input?.stepId, '步驟') });
    const routineComplete = (input) => writeOn(input, { kind: 'complete' });
    const routineRateEnergy = (input) => writeOn(input, { kind: 'energy', energy: input?.energy });
    return {
        'routine.list': routineList,
        'routine.save': routineSave,
        'routine.accept': routineAccept,
        'routine.archive': routineArchive,
        'routine.day': routineDayRead,
        'routine.today': routineToday,
        'routine.check': routineCheck,
        'routine.finishStep': routineFinishStep,
        'routine.skipStep': routineSkipStep,
        'routine.complete': routineComplete,
        'routine.rateEnergy': routineRateEnergy,
    };
}
