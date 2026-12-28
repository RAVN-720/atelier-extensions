'use strict'

const { createHash, randomUUID } = require('node:crypto')
const fingerprint = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex')

/**
 * The accounts messages go out with, one per name. The store keeps the person's vault item as a grant id and never
 * its value. A token saved before 2.10 stays in use under the same name until the person picks an item for it.
 * An account connected through Atelier (`oauth`, API 1.34) keeps its grant too; its short-lived token comes from the host.
 */
function createAccounts({ db, secrets, credentials, oauth, notices }) {
  db.exec('CREATE TABLE IF NOT EXISTS outbox_accounts (name TEXT PRIMARY KEY, data TEXT NOT NULL)')
  const find = name => JSON.parse(db.prepare('SELECT data FROM outbox_accounts WHERE name=?').get(name)?.data ?? 'null')
  const all = () => db.prepare('SELECT data FROM outbox_accounts ORDER BY rowid').all().map(row => JSON.parse(row.data))
  const lent = credential => !!credentials.describe(credential)?.sharedBy
  /**
   * Picking an item twice gives the same grant, so it goes back only when no account uses it. An item another package
   * shared stays for the next message, except in Slack: there the person's disconnect also ends the share, or the
   * next approval would connect it again.
   */
  function release(account) {
    const { credential, service } = account ?? {}
    if (credential && !all().some(other => other.credential === credential) && (service === 'Slack' || !lent(credential))) credentials.release(credential)
  }
  /** Who the account is, without reading the vault. A saved token carries its value. */
  const known = async name => find(name) ?? await secrets.read(name)
  const link = credential => oauth?.connection?.(credential) ?? null
  /** The value of a vault item. A connection's item reads as a description of the account, never as a token. */
  async function value(credential) {
    if (link(credential)) throw new Error('請選擇保管庫裡的權杖。')
    return credentials.read(credential)
  }
  /** The newest token of a connection. `rejected` is one GitHub just refused: a refresh ends the old token for everyone. */
  const accessToken = async (credential, rejected) => (await oauth.accessToken(credential, rejected ? { fresh: true, rejected } : undefined)).token
  // One broker grant can send for several projects. Route to its settings
  // without putting the grant or a token into a device notification.
  const connectionId = account => account.oauth ? fingerprint([account.oauth,account.credential]) : undefined
  return {
    all, known, link, connectionId,
    /** Gives back an item that no account took, except one another package shared: the person did not pick it here. */
    discard(credential) {
      release({ credential })
    },
    describe: account => account.credential ? credentials.describe(account.credential) : null,
    /** Readable items the package `from` shared with this one through the host (API 1.30). */
    shared: from => (credentials.list?.() ?? []).filter(item => item.available && item.sharedBy?.id === from),
    value,
    accessToken,
    /**
     * The account with its token. `id` changes with the connection, the item and the item's value, so an approval names
     * all three. A connection's token rotates by itself, so there `id` names the service's user instead of the value.
     */
    async read(name, rejected) {
      const account = find(name)
      if (!account) return secrets.read(name)
      if (account.oauth) {
        let token
        try {
          token = await accessToken(account.credential, rejected)
        } catch (error) {
          if (error?.code === 'oauth_reauth') {
            await notices?.failed(connectionId(account), 'account', {
              title:'GitHub 需要重新登入', body:'請重新連接 GitHub 帳號，才能繼續直接送出訊息。'
            })
          }
          throw error
        }
        await notices?.healthy(connectionId(account))
        return { ...account, token, id: fingerprint([account.id, account.credential, account.oauth, account.userId]) }
      }
      const token = await value(account.credential)
      return { ...account, token, id: fingerprint([account.id, account.credential, token]) }
    },
    write(name, account) {
      const previous = find(name)
      db.prepare('INSERT INTO outbox_accounts VALUES(?,?) ON CONFLICT(name) DO UPDATE SET data=excluded.data')
        .run(name, JSON.stringify({ ...account, id: randomUUID() }))
      secrets.remove(name)
      release(previous)
      if (account.oauth) void notices?.healthy(connectionId(account))
    },
    remove(name) {
      const previous = find(name)
      secrets.remove(name)
      db.prepare('DELETE FROM outbox_accounts WHERE name=?').run(name)
      release(previous)
    }
  }
}
module.exports = { createAccounts }
