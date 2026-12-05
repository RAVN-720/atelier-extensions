/** Scheduling policy is optional; the host retains jobs, caches and model admission. */
export interface TranslationSchedulerHost {
  active(): boolean
  next(): boolean
  translate(): Promise<boolean>
  changed(): void
  wake: { translate(): void }
}
export function startTranslationScheduler(host: TranslationSchedulerHost): () => void {
  let stopped = false, running = false
  let timer: ReturnType<typeof setTimeout> | undefined, due: ReturnType<typeof setTimeout> | undefined
  const pass = async () => {
    if (stopped || running || !host.active()) return
    running = true
    try {
      while (!stopped && host.active() && host.next()) {
        const more = await host.translate()
        host.changed()
        if (!more) break
      }
    } catch (error) { console.error('[workflow-prompts] translating failed:', error) }
    finally { running = false }
  }
  const wake = () => {
    if (stopped || due) return
    due = setTimeout(() => { due = undefined; void pass() }, 1_500)
    due.unref()
  }
  host.wake.translate = wake
  const tick = () => { timer = setTimeout(() => { if (stopped) return; void pass(); tick() }, 60_000); timer.unref() }
  tick()
  return () => { stopped = true; clearTimeout(timer); clearTimeout(due); if (host.wake.translate === wake) host.wake.translate = () => undefined }
}
