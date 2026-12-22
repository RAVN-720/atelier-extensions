import { t as uiText } from './messages'
import './loading-skeleton.css'

/** Static first-read placeholder. Refreshes keep the last confirmed content. */
export function LoadingSkeleton({ label = uiText('內容'), compact = false, lines = 3, className }: {
  label?: string
  compact?: boolean
  lines?: 2 | 3
  className?: string
}) {
  return <span className={className ? 'loading-skeleton ' + className : 'loading-skeleton'} data-part="loading-skeleton"
    data-compact={compact || undefined} role="status" aria-label={label} aria-busy="true">
    <span aria-hidden="true"/>{!compact && <span aria-hidden="true"/>}{!compact && lines === 3 && <span aria-hidden="true"/>}
  </span>
}
