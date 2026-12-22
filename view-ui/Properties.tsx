import { t as uiText, useLocale as useUiLocale } from './messages'
import { useRef, useState, type ReactNode } from 'react'
import { Button, Dialog, DialogTrigger, Popover } from 'react-aria-components'
import type { LucideIcon } from 'lucide-react'
import { Input } from './Controls'
import { SelectField, type SelectFieldProps } from './SelectField'
import './properties.css'

/** The task header's property bar, wrapped to fit narrow extension frames. */
export function PropertyBar({ name, children }: { name: string; children: ReactNode }) {
  return <div className="prop-bar" data-part="property-bar" role="group" aria-label={name}>{children}</div>
}

function Disc({ Icon }: { Icon: LucideIcon }) {
  return <span className="prop-disc" aria-hidden="true"><Icon size={12} strokeWidth={2.25} focusable="false"/></span>
}

type Segment = { name: string; Icon: LucideIcon; value: string }

export function ReadSegment({ name, Icon, value }: Segment) {
  return <span className="prop-seg" data-readonly role="img" aria-label={name + '：' + value}>
    <Disc Icon={Icon}/><span className="prop-seg-value">{value}</span>
  </span>
}

/** The badge itself is the listbox trigger. No intervening dialog or second click. */
export function PropertySelect({ name, Icon, prefix, ...props }: Omit<SelectFieldProps, 'label' | 'icon' | 'name'> & {
  name: string; Icon: LucideIcon; prefix?: string
}) {
  return <SelectField {...props} aria-label={name} icon={<Disc Icon={Icon}/>} triggerPrefix={prefix}
    className="prop-select" controlClassName="prop-seg" size="compact" variant="quiet"/>
}

export function PopoverSegment({ name, Icon, value, disabled, children, portal, onOpenChange }: Segment & {
  disabled?: boolean
  portal?: Element | null
  onOpenChange?: (open: boolean) => void
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const change = (next: boolean) => { setOpen(next); onOpenChange?.(next) }
  return <DialogTrigger isOpen={open} onOpenChange={change}>
    <Button className="prop-seg" aria-label={name + '：' + value} isDisabled={disabled}>
      <Disc Icon={Icon}/><span className="prop-seg-value">{value}</span>
    </Button>
    <Popover className="atelier-popover prop-popover" UNSTABLE_portalContainer={portal ?? undefined} placement="bottom start" offset={6}>
      <Dialog className="prop-dialog" aria-label={name}>{children(() => change(false))}</Dialog>
    </Popover>
  </DialogTrigger>
}

/** Keep an active edit across refreshes. Enter blurs, so a change commits only once. */
export function InlineName({ name, value, onCommit, disabled, maxLength }: {
  name: string; value: string; onCommit: (next: string) => void; disabled?: boolean; maxLength?: number
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const cancel = useRef(false)
  return <Input className="prop-name" aria-label={name} value={draft ?? value} maxLength={maxLength}
    readOnly={disabled} spellCheck={false} onChange={event => setDraft(event.target.value)}
    onBlur={() => {
      const next = draft?.trim()
      setDraft(null)
      if (!cancel.current && next && next !== value) onCommit(next)
      cancel.current = false
    }}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return
      event.preventDefault()
      event.stopPropagation()
      cancel.current = event.key === 'Escape'
      event.currentTarget.blur()
    }}/>
}

/** A draft lives only for the open editor. Escape cancels and outside dismissal commits once. */
export function PropertyNumber({ name, Icon, value, display, max, integer, disabled, onCommit }: {
  name: string; Icon: LucideIcon; value: number; display: string; max: number; integer?: boolean
  disabled?: boolean; onCommit: (next: number) => void
}) {
  useUiLocale()
  const [error, setError] = useState('')
  const draft = useRef<string | null>(null)
  const commit = () => {
    if (draft.current === null) return
    const text = draft.current.trim()
    draft.current = null
    const next = Number(text)
    if (!text || !Number.isFinite(next) || (integer && !Number.isInteger(next)) || next < 0 || next > max) {
      setError(name + uiText(' 請輸入 0 到 ') + max + (integer ? uiText(' 之間的整數。') : uiText(' 之間的數字。')))
    } else if (next !== value) onCommit(next)
  }
  return <>
    <PopoverSegment name={name} value={display} Icon={Icon}
      disabled={disabled} onOpenChange={open => { if (open) setError(''); else commit() }}>
      {close => <label className="prop-number">{name}
        <Input inputMode={integer ? 'numeric' : 'decimal'} defaultValue={value} autoFocus onFocus={event => event.currentTarget.select()}
          onChange={event => { draft.current = event.target.value }}
          onBlur={close} onKeyDown={event => {
            if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return
            event.preventDefault()
            event.stopPropagation()
            if (event.key === 'Escape') draft.current = null
            close()
          }}/>
      </label>}
    </PopoverSegment>
    {error && <span className="prop-range-error" role="alert">{error}</span>}
  </>
}
