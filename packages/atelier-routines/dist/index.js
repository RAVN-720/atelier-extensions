"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createRoutineProjections = exports.migrateRoutines = exports.createRoutineStore = exports.createRoutineService = void 0;
exports.activate = activate;
const migration_1 = require("./migration");
Object.defineProperty(exports, "migrateRoutines", { enumerable: true, get: function () { return migration_1.migrateRoutines; } });
const projections_1 = require("./projections");
Object.defineProperty(exports, "createRoutineProjections", { enumerable: true, get: function () { return projections_1.createRoutineProjections; } });
const routine_store_1 = require("./routine-store");
Object.defineProperty(exports, "createRoutineStore", { enumerable: true, get: function () { return routine_store_1.createRoutineStore; } });
const routines_1 = require("./routines");
Object.defineProperty(exports, "createRoutineService", { enumerable: true, get: function () { return routines_1.createRoutineService; } });
const time_1 = require("./time");
const feature = { createRoutineService: routines_1.createRoutineService, createRoutineStore: routine_store_1.createRoutineStore, migrateRoutines: migration_1.migrateRoutines, createRoutineProjections: projections_1.createRoutineProjections };
function activate(context) {
    (0, time_1.setTimeZone)(typeof context.timeZone === 'function' ? context.timeZone() : undefined);
    context.features.register('routines', feature);
}
