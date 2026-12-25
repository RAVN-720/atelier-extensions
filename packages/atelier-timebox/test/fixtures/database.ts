import Database from 'better-sqlite3'
import { and, asc, desc, eq, isNull, ne } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import * as tables from '../../src/main/db/schema'
import { migrateTimebox } from '../../src/shared/timebox-rules'

export const events = sqliteTable('events', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  date: text('date').notNull(),
  startMinute: integer('start_minute'),
  durationMinutes: integer('duration_minutes'),
  notes: text('notes'),
  color: text('color').notNull().default('sky'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull()
})

const client = new Database(':memory:')
client.exec(`
  CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, sort_order INTEGER DEFAULT 0, created_at INTEGER);
  CREATE TABLE tasks (id TEXT PRIMARY KEY, project_id TEXT, title TEXT, status TEXT, priority TEXT, due_date TEXT, workflow_id TEXT, created_at INTEGER, updated_at INTEGER,
    notes TEXT, complexity TEXT, closure TEXT, incident_handling INTEGER DEFAULT 0);
  CREATE TABLE workflows (id TEXT PRIMARY KEY, name TEXT, status TEXT, created_at INTEGER, updated_at INTEGER);
  CREATE TABLE workflow_nodes (id TEXT PRIMARY KEY, workflow_id TEXT, name TEXT, kind TEXT, assignee_type TEXT, created_at INTEGER, updated_at INTEGER);
  CREATE TABLE task_stage_records (id TEXT PRIMARY KEY, task_id TEXT, node_id TEXT, status TEXT, created_at INTEGER);
  CREATE TABLE task_node_visits (id TEXT PRIMARY KEY, task_id TEXT, node_id TEXT, status TEXT, arrived_at INTEGER, created_at INTEGER);
  CREATE TABLE messages (id TEXT PRIMARY KEY, conversation_id TEXT, role TEXT, content TEXT, author_owner_id TEXT, created_at INTEGER);
  CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT, task_id TEXT, project_id TEXT, runtime TEXT, rail_state TEXT, rail_turn_id TEXT, created_at INTEGER, updated_at INTEGER);
  CREATE TABLE agent_interactions (id TEXT PRIMARY KEY, request_key TEXT, scope_kind TEXT, scope_id TEXT, scope_version TEXT, task_id TEXT, conversation_id TEXT,
    node_id TEXT, title TEXT, html TEXT, status TEXT, created_at INTEGER, updated_at INTEGER);
  CREATE TABLE events (id TEXT PRIMARY KEY, title TEXT, date TEXT, start_minute INTEGER, duration_minutes INTEGER, notes TEXT, color TEXT DEFAULT 'sky', created_at INTEGER, updated_at INTEGER);
`)
client.transaction(() => migrateTimebox(client)).immediate()
const database = drizzle(client, { schema: tables })
export const getDb = () => database
export const timeboxStorage = { database: getDb, tables, operators: { and, asc, desc, eq, isNull, ne } }
