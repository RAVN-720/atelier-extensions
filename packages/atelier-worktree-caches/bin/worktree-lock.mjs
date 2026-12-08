import { DatabaseSync } from 'node:sqlite'
import { closeSync, lstatSync, mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'

/** A separate SQLite file provides an OS-released lock, including on SIGKILL.
 * Never unlink it: waiters and new callers must lock the same inode. */
export function acquireCleanupLock(data) {
  const directory = join(data, 'artifact-retention')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  if (!lstatSync(directory).isDirectory() || lstatSync(directory).isSymbolicLink()) throw new Error('Unsafe retention directory')
  const file = join(directory, 'worktree-caches.lock.sqlite')
  try { closeSync(openSync(file, 'wx', 0o600)) } catch (error) { if (error.code !== 'EEXIST') throw error }
  if (!lstatSync(file).isFile() || lstatSync(file).isSymbolicLink()) throw new Error('Unsafe cleanup lock')
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE')
    return () => db.close()
  } catch (error) {
    db.close()
    if (error.errcode === 5) return null // SQLITE_BUSY: keep everything; a later run takes a fresh snapshot.
    throw error
  }
}
