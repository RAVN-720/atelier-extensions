/** Optional during a rolling host update. Only pass display-safe, confirmed JSON. */
type View = {
  readConfirmed?(key: unknown): Promise<unknown>
  saveConfirmed?(key: unknown, value: unknown): Promise<void>
  trackRead?<T>(promise: Promise<T>, key?: unknown): Promise<T>
}
const bridge = () => (globalThis as unknown as { atelierView?: View }).atelierView

export async function readConfirmed<T = any>(key: unknown): Promise<T | undefined> {
  try { return await bridge()?.readConfirmed?.(key) as T | undefined }
  catch { return undefined }
}

export function saveConfirmed(key: unknown, value: unknown): void {
  void bridge()?.saveConfirmed?.(key, value)?.catch(() => {})
}

export function trackRead<T>(promise: Promise<T>, key?: unknown): Promise<T> {
  return bridge()?.trackRead?.(promise, key) ?? promise
}
