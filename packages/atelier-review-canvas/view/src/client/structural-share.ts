/**
 * Structural sharing for JSON-shaped reads (the workspace snapshot, the task
 * outbox). Each read arrives as a fresh object tree; reusing the previous
 * tree's unchanged subtrees keeps their identity, so `useMemo` deps and React
 * bail-outs skip work for everything that did not change.
 */
type Json = Record<string, unknown>
const plain = (value: unknown): value is Json => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}
const idOf = (value: unknown) => plain(value) && (typeof value.id === 'string' || typeof value.id === 'number') ? value.id : undefined

/** `next`, with every subtree deep-equal to `previous` replaced by the previous one; `previous` itself when equal. */
export function shareStructure<T>(previous: unknown, next: T): T {
  if (Object.is(previous, next)) return previous as T
  if (Array.isArray(next)) {
    if (!Array.isArray(previous)) return next
    let byId: Map<unknown, unknown> | undefined
    let same = previous.length === next.length
    const shared = next.map((item, index) => {
      let candidate: unknown = previous[index]
      const id = idOf(item)
      // Rows that moved (a task inserted above) still match their old self.
      if (id !== undefined && idOf(candidate) !== id) {
        byId ??= new Map(previous.flatMap(entry => { const key = idOf(entry); return key === undefined ? [] : [[key, entry]] }))
        candidate = byId.get(id)
      }
      const value = shareStructure(candidate, item)
      if (value !== previous[index]) same = false
      return value
    })
    return (same ? previous : shared) as T
  }
  if (!plain(next) || !plain(previous)) return next
  const keys = Object.keys(next)
  let same = keys.length === Object.keys(previous).length
  const shared: Json = {}
  for (const key of keys) {
    const value = shareStructure(previous[key], next[key])
    shared[key] = value
    if (value !== previous[key] || !Object.prototype.hasOwnProperty.call(previous, key)) same = false
  }
  return (same ? previous : shared) as T
}

/** Deep equality for JSON-shaped values; `ignore` names top-level keys left out of the comparison. */
export function sameJson(a: unknown, b: unknown, ignore: readonly string[] = []): boolean {
  if (Object.is(a, b)) return true
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, index) => sameJson(item, b[index]))
  if (!plain(a) || !plain(b)) return false
  const keys = Object.keys(a).filter(key => !ignore.includes(key))
  return keys.length === Object.keys(b).filter(key => !ignore.includes(key)).length
    && keys.every(key => Object.prototype.hasOwnProperty.call(b, key) && sameJson(a[key], b[key]))
}
