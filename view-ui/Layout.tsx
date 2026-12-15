import type { ComponentPropsWithRef, ReactNode } from 'react'
import './layout.css'

/** Keep the page's own heading level and action order, including compact toolbars. */
export function PageHeader(props: ComponentPropsWithRef<'header'>) {
  return <header data-part="page-header" {...props}/>
}

export function SettingRow({ label, children, ...props }: ComponentPropsWithRef<'div'> & { label?: ReactNode }) {
  return <div data-part="settings-row" {...props}>
    {label != null && <span className="set-name" data-part="setting-label">{label}</span>}
    {children}
  </div>
}

/** Keep list semantics when a view removes markers in WebKit. */
export function List(props: ({ ordered?: false } & ComponentPropsWithRef<'ul'>) | ({ ordered: true } & ComponentPropsWithRef<'ol'>)) {
  if (props.ordered) {
    const { ordered, ...rest } = props
    return <ol role="list" data-part="item-list" {...rest}/>
  }
  const { ordered, ...rest } = props
  return <ul role="list" data-part="item-list" {...rest}/>
}

export function ListItem(props: ComponentPropsWithRef<'li'>) {
  return <li data-part="list-item" {...props}/>
}

/** A confirmed empty read. Alerts and pending reads have their own semantics. */
export function EmptyState({ as: Tag = 'p', className = 'empty', ...props }: ComponentPropsWithRef<'p'> & { as?: 'p' | 'div' }) {
  return <Tag data-part="empty-state" className={className} {...props}/>
}
