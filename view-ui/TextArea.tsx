import { forwardRef, type ClipboardEventHandler, type CompositionEventHandler, type FocusEventHandler, type FormEventHandler, type KeyboardEventHandler } from 'react'
import { TextArea as AriaTextArea, TextField as AriaTextField } from 'react-aria-components'
import {
  controlClassName,
  fieldClassName,
  FieldLabel,
  FieldMessages,
  type FieldChromeProps
} from './Field'

export interface TextAreaProps extends FieldChromeProps {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  name?: string
  rows?: number
  autoFocus?: boolean
  isDisabled?: boolean
  isInvalid?: boolean
  isRequired?: boolean
  onBlur?: FocusEventHandler<HTMLTextAreaElement>
  onFocus?: FocusEventHandler<HTMLTextAreaElement>
  onInput?: FormEventHandler<HTMLTextAreaElement>
  onKeyDown?: KeyboardEventHandler<HTMLTextAreaElement>
  onPaste?: ClipboardEventHandler<HTMLTextAreaElement>
  onCompositionStart?: CompositionEventHandler<HTMLTextAreaElement>
  onCompositionEnd?: CompositionEventHandler<HTMLTextAreaElement>
  'aria-label'?: string
  'aria-autocomplete'?: 'list' | 'none' | 'inline' | 'both'
  'aria-haspopup'?: 'listbox'
  'aria-expanded'?: boolean
  'aria-controls'?: string
  'aria-activedescendant'?: string
}

export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea({
  value,
  onChange,
  label,
  description,
  errorMessage,
  size = 'standard',
  variant = 'filled',
  className,
  controlClassName: controlClass,
  placeholder,
  name,
  rows,
  autoFocus,
  isDisabled,
  isInvalid = Boolean(errorMessage),
  isRequired,
  onBlur,
  onFocus,
  onInput,
  onKeyDown,
  onPaste,
  onCompositionStart,
  onCompositionEnd,
  'aria-label': ariaLabel,
  ...popup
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
      <AriaTextArea
        ref={ref}
        className={controlClassName(controlClass)}
        placeholder={placeholder}
        rows={rows}
        autoFocus={autoFocus}
        onBlur={onBlur}
        onFocus={onFocus}
        onInput={onInput}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onCompositionStart={onCompositionStart}
        onCompositionEnd={onCompositionEnd}
        {...popup}
      />
      <FieldMessages description={description} errorMessage={errorMessage} />
    </AriaTextField>
  )
})
