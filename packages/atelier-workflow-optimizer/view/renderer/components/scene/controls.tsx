import { Pressable } from '../../../../../../view-ui/Controls'
import type { ButtonHTMLAttributes, Ref } from 'react'
import '../../../../../../view-ui/layout.css'
import './scene.css'

const classes = (own: string, extra?: string) => extra ? `${own} ${extra}` : own
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { ref?: Ref<HTMLButtonElement> }

export function Button({ className, type = 'button', ...props }: ButtonProps) {
  return <Pressable type={type} className={classes('ui-button', className)} {...props}/>
}
