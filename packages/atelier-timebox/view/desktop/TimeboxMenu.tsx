import viewCatalog from '../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../view-ui/catalog'
const { msg } = compiledMessages(viewCatalog)
import { Pressable } from '../../../../view-ui/Controls'
import { Popover } from '../../../../view-ui/Overlay'
import type { ReactNode, RefObject } from 'react'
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
  useUiLocale()
  const deadline = block.deadline && (block.deadline.kind === 'time' || block.deadline.kind === 'tomorrow') ? block.deadline : null
  if (!block.priority && !deadline) return null
  return <span className="tbh-item-meta">
    {block.priority && <span title={msg`優先 ${PRIORITY_LABEL[block.priority]}`}><PriorityFlag priority={block.priority} size={12}/>{PRIORITY_LABEL[block.priority]}</span>}
    {deadline && <span title={msg`截止 ${deadlineLabel(deadline)}`}><AlarmClock size={12} aria-hidden="true"/>{deadlineLabel(deadline)}</span>}
  </span>
}

export const complexityName = (level: ItemComplexity) => msg`複雜度 ${COMPLEXITY_LABEL[level]}`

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

/** A small menu of radio choices: arrow keys, Home/End, Enter, Esc (focus back to the trigger), closes on an outside click or Tab.
 * It renders inside the day panel, so the panel's hit rect covers it. */
export function ChoiceMenu({ label, items, trigger, onClose, align = 'start' }: {
  label: string; items: ChoiceItem[]; trigger: RefObject<HTMLElement | null>; onClose: (refocus: boolean) => void; align?: 'start' | 'end'
}) {
  const choose = (item: ChoiceItem) => { if (item.disabled) return; item.onSelect(); if (!item.keepOpen) onClose(true) }
  return <Popover role="menu" label={label} trigger={trigger} onClose={onClose} className="tbh-menu" align={align}>
    {items.map(item => {
      const content = <>
        {item.icon && <span className="tbh-menu-icon">{item.icon}</span>}
        <span className="tbh-menu-label">{item.label}{item.hint && <span className="tbh-menu-hint"> · {item.hint}</span>}</span>
        {item.field}
        <span className="tbh-menu-check">{item.checked && <Check size={16} strokeWidth={2.4} aria-hidden="true"/>}</span>
      </>
      if (!item.field) {
        return <Pressable key={item.key} type="button" role="menuitemradio" aria-checked={item.checked} aria-label={item.name} aria-disabled={item.disabled || undefined} tabIndex={-1} className="tbh-menu-item" onClick={() => choose(item)}>{content}</Pressable>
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
  </Popover>
}
