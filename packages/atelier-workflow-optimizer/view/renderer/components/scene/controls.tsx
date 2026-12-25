import { Pressable } from '../../../../../../view-ui/Controls'
import { PageHeader } from '../../../../../../view-ui/Layout'
import { type ButtonHTMLAttributes, type CSSProperties, type HTMLAttributes, type ReactNode, type Ref } from 'react'
import { Search } from 'lucide-react'
import { TextField, type TextFieldProps } from '../../../../../../view-ui/TextField'
import { Ring, SHARP } from './icons'
import './scene.css'

const flag = (on: boolean) => on ? '' : undefined
const classes = (own: string, extra?: string) => extra ? `${own} ${extra}` : own
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { ref?: Ref<HTMLButtonElement> }

export function Surface({ className, ...props }: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement> }) {
  return <div className={classes('ui-surface', className)} {...props}/>
}

export function Button({ className, type = 'button', ...props }: ButtonProps) {
  return <Pressable type={type} className={classes('ui-button', className)} {...props}/>
}

export function IconButton({ className, type = 'button', ...props }: ButtonProps) {
  return <Pressable type={type} className={classes('ui-icon-button', className)} {...props}/>
}

export function SearchField({ className, ...props }: TextFieldProps) {
  return <TextField className={classes('ui-search', className)} suffix={<Search size="var(--ui-search-icon-size)" strokeWidth="var(--ui-search-icon-stroke)" {...SHARP}/>} {...props}/>
}

/** The caller supplies content and selection; the control owns the selection mark. */
export function SegmentedControl({ children, layout = 'compact', selectedIndex = 0, label }: {
  children: ReactNode; layout?: 'compact' | 'tiles'; selectedIndex?: number; label?: string
}) {
  const Tag = layout === 'tiles' ? 'div' : 'span'
  return <Tag className="ui-segments" data-layout={layout} role={label ? 'group' : undefined} aria-label={label}>
    {children}
    {layout === 'tiles' && <span className="ui-segments-mark" style={{ transform: `translate3d(${selectedIndex * 100}%, 0, 0)` }}/>}
  </Tag>
}

export function Rail({ label, on = true, items, value, onChange }: {
  label: string; on?: boolean; items: Array<{ icon: ReactNode; label: string; key?: string }>; value: number; onChange: (index: number) => void
}) {
  return <nav className="ui-rail" onKeyDown={event => {
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')]
    const index = buttons.indexOf(event.target as HTMLButtonElement)
    if (index < 0) return
    const next = event.key === 'ArrowDown' ? (index + 1) % buttons.length
      : event.key === 'ArrowUp' ? (index + buttons.length - 1) % buttons.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : -1
    if (next < 0) return
    event.preventDefault(); buttons[next].focus(); onChange(next)
  }} aria-label={label} data-in={flag(on)} inert={!on || undefined}>
    <span className="ui-rail-line" style={{ transform: `translate3d(0, calc(${value} * var(--ui-rail-pitch)), 0)` }}/>
    {items.map((item, index) => <Pressable key={item.key ?? item.label} type="button" title={item.label} tabIndex={index === value ? 0 : -1} data-on={flag(index === value)} aria-current={index === value ? 'page' : undefined} onClick={() => onChange(index)}>
      {item.icon}<small>{item.label}</small>
    </Pressable>)}
  </nav>
}

export function ScoreRing({ score, children, size = 'row', tone }: {
  score: number | null; children: ReactNode; size?: 'compact' | 'row'; tone?: string
}) {
  return <span className="ui-score-ring" data-size={size} data-tone={tone}><Ring score={score}/><i>{children}</i></span>
}

export function ListRow({ className, type = 'button', ...props }: ButtonProps) {
  return <Pressable type={type} className={classes('ui-list-row', className)} {...props}/>
}

export function Scene({ style, variant }: { style?: CSSProperties; variant?: 'graph' }) {
  return <><div className="ui-scene" style={style}/><div className="ui-veil" data-variant={variant}/></>
}

export function PhoneHeader({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return <PageHeader className={classes('ui-phone-header', className)} {...props}/>
}

export function EmblemStrip({ className, ...props }: HTMLAttributes<HTMLElement> & { ref?: Ref<HTMLElement> }) {
  return <nav className={classes('ui-emblem-strip', className)} {...props}/>
}
