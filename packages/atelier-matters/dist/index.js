"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.useMatterContext = exports.createMatterStore = exports.createMatterService = void 0;
exports.migrateMatters = migrateMatters;
exports.activate = activate;
const matters_1 = require("./matters");
Object.defineProperty(exports, "createMatterService", { enumerable: true, get: function () { return matters_1.createMatterService; } });
const matter_store_1 = require("./matter-store");
Object.defineProperty(exports, "createMatterStore", { enumerable: true, get: function () { return matter_store_1.createMatterStore; } });
const settings_1 = require("./settings");
Object.defineProperty(exports, "useMatterContext", { enumerable: true, get: function () { return settings_1.useMatterContext; } });
/** Add the existing matter notice table and leave project and conversation ownership in the host. */
function migrateMatters(database) {
    database.exec(`CREATE TABLE IF NOT EXISTS matter_notices (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, conversation_id TEXT NOT NULL, turn_id TEXT NOT NULL,
    title TEXT NOT NULL, message TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_matter_notices_turn ON matter_notices(turn_id, created_at)`);
}
const feature = { createMatterService: matters_1.createMatterService, createMatterStore: matter_store_1.createMatterStore, migrateMatters };
function activate(context) {
    // Time zone and profile are read through the context each time they are used (SDK 1.17).
    (0, settings_1.useMatterContext)(context);
    context.features.register('matters', feature);
}
