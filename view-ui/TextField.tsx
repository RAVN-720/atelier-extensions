import { forwardRef, type FocusEventHandler, type KeyboardEventHandler, type ReactNode } from 'react'
import { Input, TextField as AriaTextField } from 'react-aria-components'
import {
  controlClassName,
  fieldClassName,
  FieldLabel,
  FieldMessages,
  type FieldChromeProps
} from './Field'

export interface TextFieldProps extends FieldChromeProps {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  name?: string
  type?: 'text' | 'search' | 'email' | 'url' | 'password'
  inputMode?: React.HTMLAttributes<HTMLInputElement>['inputMode']
  autoFocus?: boolean
  autoComplete?: string
  isDisabled?: boolean
  isInvalid?: boolean
  isRequired?: boolean
  onBlur?: FocusEventHandler<HTMLInputElement>
  onFocus?: FocusEventHandler<HTMLInputElement>
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>
  prefix?: ReactNode
  suffix?: ReactNode
  'aria-label'?: string
  role?: 'combobox'
  'aria-autocomplete'?: 'list'
  'aria-controls'?: string
  'aria-expanded'?: boolean
  'aria-activedescendant'?: string
}

export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField({
  value,
  onChange,
  label,
  description,
  errorMessage,
  icon,
  prefix,
  suffix,
  size = 'standard',
  variant = 'filled',
  className,
  controlClassName: controlClass,
  placeholder,
  name,
  type = 'text',
  inputMode,
  autoFocus,
  autoComplete,
  isDisabled,
  isInvalid = Boolean(errorMessage),
  isRequired,
  onBlur,
  onFocus,
  onKeyDown,
  'aria-label': ariaLabel,
  role,
  'aria-autocomplete': ariaAutocomplete,
  'aria-controls': ariaControls,
  'aria-expanded': ariaExpanded,
  'aria-activedescendant': ariaActiveDescendant
}, ref) {
  return (
    <AriaTextField
      className={fieldClassName(className)}
      data-size={size}
      data-variant={variant}
      value={value}
      onChange={onChange}
      isDisabled={isDisabled}
      isInvalid={isInvalid}
      isRequired={isRequired}
      aria-label={ariaLabel}
      name={name}
    >
      <FieldLabel>{label}</FieldLabel>
      <div className="atelier-control-shell">
        {icon ? <span className="atelier-control-icon" aria-hidden="true">{icon}</span> : null}
        {prefix ? <span className="atelier-control-prefix">{prefix}</span> : null}
        <Input
          role={role}
          aria-autocomplete={ariaAutocomplete}
          aria-controls={ariaControls}
          aria-expanded={ariaExpanded}
          aria-activedescendant={ariaActiveDescendant}
          ref={ref}
          className={controlClassName(controlClass)}
          placeholder={placeholder}
          type={type}
          inputMode={inputMode}
          autoFocus={autoFocus}
          autoComplete={autoComplete}
          onBlur={onBlur}
          onFocus={onFocus}
          onKeyDown={onKeyDown}
        />
        {suffix ? <span className="atelier-control-suffix">{suffix}</span> : null}
      </div>
      <FieldMessages description={description} errorMessage={errorMessage} />
    </AriaTextField>
  )
})
