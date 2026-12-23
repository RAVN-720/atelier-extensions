import { type ComponentPropsWithoutRef, type ReactNode, useId } from 'react'
import { PageHeader } from './Layout'
import './settings.css'

// The phone navigation bar and the extension details pane already name the page.
// Older hosts and standalone pages keep their heading.
type Host = { onState?(read: (state: { params?: Record<string, unknown> }) => void): unknown }
;(globalThis as { atelierView?: Host }).atelierView?.onState?.(state => {
  document.documentElement.toggleAttribute('data-settings-titled', state.params?.settingsTitleVisible === '1')
})

export function SettingsPage({ title, children, ...props }: ComponentPropsWithoutRef<'main'> & { title: string }) {
  return <main data-part="settings-page" data-settings-root="" {...props}>
    <PageHeader data-settings-title=""><h1>{title}</h1></PageHeader>
    {children}
  </main>
}

/** A heading over one plate. Each direct child is a row of the plate: a label with its control, a list, a note or a footer. */
export function SettingsSection({ title, action, children, ...props }: ComponentPropsWithoutRef<'section'> & { title: string; action?: ReactNode }) {
  const id = useId()
  return <section data-part="settings-section" aria-labelledby={id} {...props}>
    <header data-part="section-heading">
      <h2 id={id}>{title}</h2>
      {action != null && <div data-part="section-actions">{action}</div>}
    </header>
    <div data-part="settings-plate">{children}</div>
  </section>
}
