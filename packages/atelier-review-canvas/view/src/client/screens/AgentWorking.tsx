import { useEffect, useState } from 'react'
import './agent-working.css'

/** Shared indication of a live agent turn; callers own whether the turn is live. */
export function AgentWorking({ label, statusLabel = label, since, tone = 'default' }: { label: string; statusLabel?: string; since?: number; tone?: 'default' | 'quiet' }) {
  const [mountedAt] = useState(Date.now), [now, setNow] = useState(Date.now)
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer) }, [])
  return <span className="agent-working" data-tone={tone} role="status" aria-live="polite" aria-label={statusLabel}>
    <span className="agent-working-glyph" aria-hidden="true"/><span className="agent-working-label">{label}</span>
    <small aria-hidden="true">{Math.max(0, Math.floor((now - (since ?? mountedAt)) / 1000))}s</small>
  </span>
}
