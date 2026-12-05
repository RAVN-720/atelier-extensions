import './loading-skeleton.css'

/** Read placeholders only. Keep failures, offline state and actual execution explicit. */
export function LoadingSkeleton({ label = '內容', compact = false }: { label?: string; compact?: boolean }) {
  return <span className="loading-skeleton" data-compact={compact || undefined} role="status" aria-label={label} aria-busy="true">
    <span aria-hidden="true"/>{!compact && <><span aria-hidden="true"/><span aria-hidden="true"/></>}
  </span>
}
