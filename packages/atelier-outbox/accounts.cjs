'use strict'

const { createHash, randomUUID } = require('node:crypto')
const fingerprint = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex')

/**
 * The accounts messages go out with, one per name. The store keeps the person's vault item as a grant id and never
 * its value. A token saved before 2.10 stays in use under the same name until the person picks an item for it.
 */
function createAccounts({ db, secrets, credentials }) {
  db.exec('CREATE TABLE IF NOT EXISTS outbox_accounts (name TEXT PRIMARY KEY, data TEXT NOT NULL)')
  const find = name => JSON.parse(db.prepare('SELECT data FROM outbox_accounts WHERE name=?').get(name)?.data ?? 'null')
  const all = () => db.prepare('SELECT data FROM outbox_accounts ORDER BY rowid').all().map(row => JSON.parse(row.data))
  /** Picking an item twice gives the same grant, so it goes back only when no account uses it. */
  function release(credential) {
    if (credential && !all().some(account => account.credential === credential)) credentials.release(credential)
  }
  /** Who the account is, without reading the vault. A saved token carries its value. */
  const known = async name => find(name) ?? await secrets.read(name)
  return {
    all, known, release,
    describe: account => account.credential ? credentials.describe(account.credential) : null,
    /** Readable items the package `from` shared with this one through the host (API 1.30). */
    shared: from => (credentials.list?.() ?? []).filter(item => item.available && item.sharedBy?.id === from),
    value: credential => credentials.read(credential),
    /** The account with its token. `id` changes with the connection, the item and the item's value, so an approval names all three. */
    async read(name) {
      const account = find(name)
      if (!account) return secrets.read(name)
      const token = await credentials.read(account.credential)
      return { ...account, token, id: fingerprint([account.id, account.credential, token]) }
    },
    write(name, account) {
      const previous = find(name)
      db.prepare('INSERT INTO outbox_accounts VALUES(?,?) ON CONFLICT(name) DO UPDATE SET data=excluded.data')
        .run(name, JSON.stringify({ ...account, id: randomUUID() }))
      secrets.remove(name)
      release(previous?.credential)
    },
    remove(name) {
      const previous = find(name)
      secrets.remove(name)
      db.prepare('DELETE FROM outbox_accounts WHERE name=?').run(name)
      release(previous?.credential)
    }
  }
}
module.exports = { createAccounts }
