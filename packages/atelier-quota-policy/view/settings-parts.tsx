import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { Button } from '../../../view-ui/Controls'
import { useId, type ReactNode } from 'react'
import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
export const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)
export function SettingsSection({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  const id = useId()
  return <section className="set-sec" aria-labelledby={id}>
    <div className="set-head"><h2 className="section-label" id={id}>{title}</h2>{action}</div>
    {children}
  </section>
}

export function FirstRead({ label }: { label: string }) {
  return <div style={{ padding: '4px 8px' }}><LoadingSkeleton label={label}/></div>
}

export function Notice({ tone, icon, children, onRetry, busy }: { tone?: 'bad'; icon?: ReactNode; children: ReactNode; onRetry?: () => void; busy?: boolean }) {
  useUiLocale()
  return <div className="set-notice" data-tone={tone} role={tone === 'bad' ? 'alert' : 'status'}>{icon}<span>{children}</span>
    {onRetry && <Button type="button" aria-disabled={busy || undefined} onClick={() => { if (!busy) onRetry() }}>{uiText("重試")}</Button>}</div>
}

