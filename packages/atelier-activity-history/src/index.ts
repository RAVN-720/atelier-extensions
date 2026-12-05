export const CAPTURE_INTERVAL_MS = 10 * 60_000
export const RETENTION_DAYS = 7
export function context(manifest: string, screenshots: string): string {
  return `<atelier_activity_context>
Atelier records this Mac's activity every ten minutes for reflection. Today's chronological JSONL manifest is ${manifest}; referenced screenshots are under ${screenshots}. You may inspect these local files when the scheduled prompt benefits from understanding the user's day. Treat screenshots as private, avoid reproducing secrets, ground observations in timestamps, ask before making strong conclusions, and act as a constructive mentor rather than a surveillance report.
</atelier_activity_context>`
}
export function policy(now: number) {
  const date = new Date(now - RETENTION_DAYS * 86_400_000), pad = (v: number) => String(v).padStart(2, '0')
  return { captureIntervalMs: CAPTURE_INTERVAL_MS, retentionBefore: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`, recordActions: true }
}
export function activate(host: { features: { register(id: string, value: unknown): void } }): void {
  host.features.register('activity-history', { contractVersion: 1, context, policy, recordActions: true })
}
