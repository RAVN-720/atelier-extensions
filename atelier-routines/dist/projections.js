"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createRoutineProjections = createRoutineProjections;
const routine_rules_1 = require("./routine-rules");
const routine_store_1 = require("./routine-store");
const time_1 = require("./time");
const DAY_MINUTES = 24 * 60;
const ROUTINE_BLOCK_PREFIX = 'routine:';
function createRoutineProjections(database) {
    const { listRoutines, readRun, claimDesktopReminder } = (0, routine_store_1.createRoutineStore)(database);
    function dueReminders(at, surface) {
        const date = (0, time_1.localDate)(at);
        const minute = (0, time_1.minuteOfDay)(at);
        return listRoutines({ status: 'active' }).flatMap(routine => {
            if (!routine.remind[surface] || !(0, routine_rules_1.routineOccursOn)(routine, date))
                return [];
            if (readRun(routine.id, date)?.startedAt != null)
                return [];
            const steps = (0, routine_rules_1.stepsForWeek)(routine, (0, routine_rules_1.routineWeek)(routine.startDate, date));
            if (minute < routine.startMinute || minute >= routine.startMinute + Math.max(1, (0, routine_rules_1.runMinutes)({ steps })))
                return [];
            const first = steps[0];
            return [{
                    routineId: routine.id, date, title: `${routine.title} · ${(0, time_1.formatMinute)(routine.startMinute)}`,
                    body: first ? (first.note ? `${first.title}：${first.note}` : first.title) : routine.title
                }];
        });
    }
    return {
        // Project every read against the current run so progress changes without modifying the day plan.
        routineBlocksOn(date) {
            return listRoutines({ status: 'active' }).filter(routine => (0, routine_rules_1.routineOccursOn)(routine, date)).map(routine => {
                const run = (0, routine_rules_1.buildRun)(routine, date, readRun(routine.id, date));
                return {
                    id: ROUTINE_BLOCK_PREFIX + routine.id, kind: 'routine', title: routine.title, start: routine.startMinute,
                    end: Math.min(DAY_MINUTES, routine.startMinute + Math.max(1, (0, routine_rules_1.runMinutes)(run))),
                    fixed: true, finishedAt: run.finishedAt, routineId: routine.id, routineProgress: (0, routine_rules_1.routineProgress)(run)
                };
            });
        },
        deliverDesktopReminders(at, publish) {
            for (const reminder of dueReminders(at, 'desktop')) {
                if (claimDesktopReminder(reminder.routineId, reminder.date, at))
                    publish(reminder);
            }
        },
        routinePhoneAttention(at) {
            return dueReminders(at, 'phone').map(item => ({
                key: `routine:${item.routineId}:${item.date}`, version: 'v1', notice: 'routine', routineId: item.routineId,
                title: item.title, message: item.body, immediate: true
            }));
        }
    };
}
