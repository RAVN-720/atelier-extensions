import type { ButtonHTMLAttributes, Ref } from 'react'
import { Pressable } from './Controls'
import './action-button.css'

export type ActionButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  ref?: Ref<HTMLButtonElement>
  /** The initiating request is unresolved, not merely accepted or executing remotely. */
  pending?: boolean
  'data-part'?: string
}

/** Shared pending presentation. Callers own request lifetimes, errors and receipts. */
export function ActionButton({ pending = false, disabled, children, className, onClick, 'data-part': part = 'action-button', ...props }: ActionButtonProps) {
  return <Pressable type="submit" {...props} data-part={part}
    className={['action-button', className].filter(Boolean).join(' ')}
    disabled={disabled || pending} aria-busy={pending || props['aria-busy']}
    data-pending={pending || undefined}
    onClick={onClick}>
    {children}
    {pending && <span className="action-button-progress" data-part="button-progress" aria-hidden="true"><span/></span>}
  </Pressable>
}
