import { createHash } from 'node:crypto'
import { mkdirSync, openSync, closeSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

/** Fail closed after an uncertain request; never blindly start the issue twice. */
export function beginImportAttempt(directory, daemon, email, externalId) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const key = createHash('sha256').update(JSON.stringify([daemon, email.toLowerCase(), externalId])).digest('hex')
  const path = join(directory, key + '.json')
  let fd
  try { fd = openSync(path, 'wx', 0o600) } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`Issue ${externalId} has an unresolved import attempt. Reconcile its existing task/chat and external link before retrying; refusing duplicate work.`)
    throw error
  }
  try { writeFileSync(fd, JSON.stringify({ externalId, startedAt: new Date().toISOString(), pid: process.pid })) } finally { closeSync(fd) }
  return path
}

export function finishImportAttempt(path) {
  unlinkSync(path)
}
