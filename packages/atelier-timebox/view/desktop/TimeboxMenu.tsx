import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { AlarmClock, Check, Flag } from 'lucide-react'
import type { DayBlock, ItemComplexity, ItemPriority } from '../../src/shared/contracts/timebox'
import { COMPLEXITY_LABEL, PRIORITY_LABEL, deadlineLabel } from '../client/timebox-edit'

/** 高: filled flag, 中: half fill, 低: outline. */
export function PriorityFlag({ priority, size = 16 }: { priority: ItemPriority; size?: number }) {
  return <Flag size={size} aria-hidden="true" fill={priority === 'low' ? 'none' : 'currentColor'} fillOpacity={priority === 'normal' ? 0.4 : 1}/>
}

/** Complexity as 1–3 bars, no text. */
export function ComplexityBars({ level, size = 16, label }: { level: ItemComplexity; size?: number; label?: string }) {
  const filled = level === 'high' ? 3 : level === 'medium' ? 2 : 1
  const bars = [[4, 14, 6], [10, 9, 11], [16, 4, 16]] as const
  return <svg width={size} height={size} viewBox="0 0 24 24" className="tbh-bars" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
    {bars.map(([x, y, height], index) => <rect key={x} x={x} y={y} width="4" height={height} rx="1" fill="currentColor" opacity={index < filled ? 1 : 0.25}/>)}
  </svg>
}

/** Flag and alarm with short values, on a block the add planner ranked. Defaults (中, 今天內) stay quiet. */
export function ItemMeta({ block }: { block: Pick<DayBlock, 'priority' | 'deadline'> }) {
  const deadline = block.deadline && (block.deadline.kind === 'time' || block.deadline.kind === 'tomorrow') ? block.deadline : null
  if (!block.priority && !deadline) return null
  return <span className="tbh-item-meta">
    {block.priority && <span title={`優先 ${PRIORITY_LABEL[block.priority]}`}><PriorityFlag priority={block.priority} size={12}/>{PRIORITY_LABEL[block.priority]}</span>}
    {deadline && <span title={`截止 ${deadlineLabel(deadline)}`}><AlarmClock size={12} aria-hidden="true"/>{deadlineLabel(deadline)}</span>}
  </span>
}

export const complexityName = (level: ItemComplexity) => `複雜度 ${COMPLEXITY_LABEL[level]}`

export interface ChoiceItem {
  key: string
  label: ReactNode
  /** Accessible name when `label` is not plain text. */
  name?: string
  icon?: ReactNode
  hint?: string | null
  checked: boolean
  onSelect: () => void
  /** A control inside the row (a time field); its keys stay its own. */
  field?: ReactNode
  /** Keep the menu open after choosing (自訂… opens its own form). */
  keepOpen?: boolean
  /** Shown but not choosable; `hint` says why. */
  disabled?: boolean
}

const ITEMS = '[role^="menuitem"]'

/** A small menu of radio choices: arrow keys, Home/End, Enter, Esc (focus back to the trigger), closes on an outside click or Tab.
 * It renders inside the day panel, so the panel's hit rect covers it. */
export function ChoiceMenu({ label, items, trigger, onClose, align = 'start' }: {
  label: string; items: ChoiceItem[]; trigger: RefObject<HTMLElement | null>; onClose: (refocus: boolean) => void; align?: 'start' | 'end'
}) {
  const menu = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose); closeRef.current = onClose
  useLayoutEffect(() => {
    const rows = [...menu.current?.querySelectorAll<HTMLElement>(ITEMS) ?? []]
    ;(rows.find(row => row.getAttribute('aria-checked') === 'true') ?? rows.find(row => row.getAttribute('aria-disabled') !== 'true') ?? rows[0])?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target || menu.current?.contains(target) || trigger.current?.contains(target)) return
      // A field's own popover (a date picker) lives outside the menu.
      if (target instanceof Element && target.closest('.react-aria-Popover, [data-rac][role="dialog"]')) return
      closeRef.current(false)
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [trigger])
  const choose = (item: ChoiceItem) => { if (item.disabled) return; item.onSelect(); if (!item.keepOpen) onClose(true) }
  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return
    const inField = (event.target as Element).closest('.atelier-field')
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(true); return }
    if (event.key === 'Tab') { onClose(false); return }
    if (inField) return
    const rows = [...menu.current?.querySelectorAll<HTMLElement>(ITEMS) ?? []]
    const index = rows.indexOf(document.activeElement as HTMLElement)
    const move = (next: number) => { event.preventDefault(); rows[(next + rows.length) % rows.length]?.focus() }
    if (event.key === 'ArrowDown') move(index + 1)
    else if (event.key === 'ArrowUp') move(index < 0 ? rows.length - 1 : index - 1)
    else if (event.key === 'Home') move(0)
    else if (event.key === 'End') move(rows.length - 1)
  }
  return <div ref={menu} role="menu" aria-label={label} className="tbh-menu" data-align={align} onKeyDown={keyDown}>
    {items.map(item => {
      const content = <>
        {item.icon && <span className="tbh-menu-icon">{item.icon}</span>}
        <span className="tbh-menu-label">{item.label}{item.hint && <span className="tbh-menu-hint"> · {item.hint}</span>}</span>
        {item.field}
        <span className="tbh-menu-check">{item.checked && <Check size={16} strokeWidth={2.4} aria-hidden="true"/>}</span>
      </>
      if (!item.field) {
        return <button key={item.key} type="button" role="menuitemradio" aria-checked={item.checked} aria-label={item.name} aria-disabled={item.disabled || undefined} tabIndex={-1} className="tbh-menu-item" onClick={() => choose(item)}>{content}</button>
      }
      // A row with its own control: the row chooses; the control keeps its clicks and keys, and Enter in it closes the menu.
      return <div key={item.key} role="menuitemradio" aria-checked={item.checked} aria-label={item.name} tabIndex={-1} className="tbh-menu-item" data-field
        onClick={event => { if (!(event.target as Element).closest('.atelier-field')) choose(item) }}
        onKeyDown={event => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          if ((event.target as Element).closest('.atelier-field')) { if (event.key === 'Enter') { event.preventDefault(); item.onSelect(); onClose(true) } return }
          event.preventDefault(); choose(item)
        }}>{content}</div>
    })}
  </div>
}
