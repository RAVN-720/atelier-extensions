import { createElement, useEffect, useLayoutEffect, useRef, type ComponentPropsWithRef, type KeyboardEvent, type RefObject } from 'react'

type Named = { 'aria-label': string } | { 'aria-labelledby': string }
type Panel = ({ as?: 'div' } & ComponentPropsWithRef<'div'> | { as: 'section' } & ComponentPropsWithRef<'section'>) & Named

/** For inline or already-managed surfaces. The owner controls modality and lifecycle. */
export function Dialog(props: Panel & { onEscape?: () => void }) {
  const { as: Tag = 'div', onEscape, onKeyDown, role = 'dialog', ...rest } = props
  return createElement(Tag, { role, 'data-part': 'dialog', ...rest, onKeyDown: onEscape ? (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event)
    if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) {
      event.preventDefault()
      event.stopPropagation()
      onEscape()
    }
  } : onKeyDown })
}

export function Drawer(props: (Panel & { 'aria-modal': 'true' | true }) | ({ as: 'aside' } & ComponentPropsWithRef<'aside'> & Named)) {
  if (props.as === 'aside') {
    const { as: Tag, ...rest } = props
    return <Tag data-part="drawer" {...rest}/>
  }
  return <Dialog data-part="drawer" {...props}/>
}

export function Menu(props: ComponentPropsWithRef<'div'> & Named) {
  return <div data-part="menu" role="menu" {...props}/>
}

export function Tooltip(props: ComponentPropsWithRef<'div'> & { id: string }) {
  return <div data-part="tooltip" role="tooltip" {...props}/>
}

const items = '[role^="menuitem"]:not(:disabled)'
const nested = '.react-aria-Popover, [data-rac][role="dialog"], .atelier-select-popup'

/** Keep the popover in the view's hit region. The caller places it and restores the trigger on Escape. */
export function Popover({ label, trigger, onClose, align = 'start', role = 'dialog', ...props }: Omit<ComponentPropsWithRef<'div'>, 'onClose' | 'role' | 'ref' | 'onKeyDown'> & {
  label: string
  trigger: RefObject<HTMLElement | null>
  onClose: (refocus: boolean) => void
  align?: 'start' | 'end'
  role?: 'dialog' | 'menu'
}) {
  const box = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  useLayoutEffect(() => {
    const root = box.current
    const current = root?.querySelector<HTMLElement>('[aria-checked="true"]:not(:disabled):not([aria-disabled="true"])')
    const first = root?.querySelector<HTMLElement>(role === 'menu' ? items + ':not([aria-disabled="true"])' : 'button:not(:disabled), input:not(:disabled)')
    ;(current ?? first ?? root?.querySelector<HTMLElement>(items) ?? root)?.focus({ preventScroll: true })
  }, [role])
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node) || box.current?.contains(target) || trigger.current?.contains(target)) return
      // Portalled fields can still belong to a menu row.
      if (target instanceof Element && target.closest(nested)) return
      close.current(false)
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [trigger])
  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || !event.currentTarget.contains(event.target as Node)) return
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(true); return }
    if (role !== 'menu') return
    if (event.key === 'Tab') { onClose(false); return }
    if ((event.target as Element).closest('.atelier-field, input, textarea, [contenteditable="true"]')) return
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(items)]
    if (!rows.length) return
    const index = rows.indexOf(document.activeElement as HTMLElement)
    const next = event.key === 'ArrowDown' ? (index + 1) % rows.length
      : event.key === 'ArrowUp' ? (index <= 0 ? rows.length - 1 : index - 1)
      : event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : -1
    if (next >= 0) { event.preventDefault(); event.stopPropagation(); rows[next].focus() }
  }
  const Surface = role === 'menu' ? Menu : Dialog
  return <Surface {...props} ref={box} data-part="popover" data-align={align} tabIndex={-1} aria-label={label} onKeyDown={keyDown}/>
}
