import type { ComponentPropsWithRef } from 'react'
import './controls.css'

type ButtonProps = ComponentPropsWithRef<'button'> & { 'data-part'?: string }
type InputProps = ComponentPropsWithRef<'input'>

/** Semantic rows, tabs, toolbar items and custom triggers supply their own layout. */
export function Pressable({ type = 'button', onClick, ...props }: ButtonProps) {
  const blocked = props.disabled || props['aria-disabled'] === true || props['aria-disabled'] === 'true'
  return <button data-part="pressable" {...props} type={type} data-control="pressable"
    onClick={blocked ? event => event.preventDefault() : onClick}/>
}

/** A button with the standard field height and theme treatment. */
export function Button({ variant = 'secondary', className, ...props }: ButtonProps & {
  variant?: 'primary' | 'secondary' | 'icon' | 'danger'
}) {
  const style = variant === 'icon' ? 'icon-btn' : variant === 'secondary' ? '' : variant
  return <Pressable data-part="button" {...props} data-variant={variant}
    className={['btn', style, className].filter(Boolean).join(' ')}/>
}

/** Low-level form controls for inline editors, file pickers and composite fields. */
export function Input(props: InputProps) {
  return <input data-part="input" {...props} data-control="input"/>
}

export function MultilineInput(props: ComponentPropsWithRef<'textarea'>) {
  return <textarea data-part="textarea" {...props} data-control="textarea"/>
}

type ChoiceProps = Omit<InputProps, 'type'>

export function Checkbox(props: ChoiceProps) {
  return <input data-part="checkbox" {...props} data-control="choice" type="checkbox"/>
}

export function Radio(props: ChoiceProps) {
  return <input data-part="radio" {...props} data-control="choice" type="radio"/>
}
