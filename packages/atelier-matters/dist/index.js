'use strict'
const { createMatterService } = require('./matters')
const { createMatterStore, migrateMatters } = require('./matter-store')
const { useMatterContext } = require('./settings')
const feature = { createMatterService, createMatterStore, migrateMatters }
function activate(context) {
  useMatterContext(context)
  context.features.register('matters', feature)
}
Object.defineProperty(exports, '__esModule', { value: true })
exports.useMatterContext = useMatterContext
exports.createMatterStore = createMatterStore
exports.createMatterService = createMatterService
exports.migrateMatters = migrateMatters
exports.activate = activate
