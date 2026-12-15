import { ActionButton, type ActionButtonProps } from './ActionButton'
import './switch.css'

type Props = Omit<ActionButtonProps, 'role' | 'aria-checked' | 'type'> & {
  checked: boolean
  compact?: boolean
}

/** Rows and segments can supply their own face without nesting another button. */
export function Switch({ checked, children, className, compact, ...props }: Props) {
  return <ActionButton data-part="switch" {...props} type="button" role="switch" aria-checked={checked}
    className={[children == null && 'atelier-switch', className].filter(Boolean).join(' ')}
    data-compact={compact || undefined}>
    {children ?? <span data-part="switch-thumb" aria-hidden="true"/>}
  </ActionButton>
}
