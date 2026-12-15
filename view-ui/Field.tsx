import type { ReactNode } from 'react'
import { FieldError, Label, Text } from 'react-aria-components'

export type ControlSize = 'standard' | 'compact'
export type ControlVariant = 'filled' | 'quiet'

export interface FieldChromeProps {
  label?: ReactNode
  description?: ReactNode
  errorMessage?: ReactNode
  icon?: ReactNode
  size?: ControlSize
  variant?: ControlVariant
  className?: string
  controlClassName?: string
}

export function fieldClassName(className?: string) {
  return ['atelier-field', className].filter(Boolean).join(' ')
}

export function controlClassName(className?: string) {
  return ['atelier-control', className].filter(Boolean).join(' ')
}

export function FieldLabel({ children }: { children?: ReactNode }) {
  return children ? <Label className="atelier-field-label">{children}</Label> : null
}

export function FieldMessages({ description, errorMessage }: Pick<FieldChromeProps, 'description' | 'errorMessage'>) {
  return (
    <>
      {description ? <Text slot="description" className="atelier-field-description">{description}</Text> : null}
      {errorMessage ? <FieldError className="atelier-field-error">{errorMessage}</FieldError> : null}
    </>
  )
}
