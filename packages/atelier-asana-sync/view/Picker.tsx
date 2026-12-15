import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
import { EmptyState } from '../../../view-ui/Layout'
import { Pressable, Input, Checkbox } from '../../../view-ui/Controls'
import { Dialog } from '../../../view-ui/Overlay'
import { ChevronDown } from 'lucide-react'
import { useId, useState } from 'react'
import type { Choice } from './contracts'

/** The closed field: the first two choices as chips, then a count of the rest. */
export function MultiField({ label, values, open, disabled, onOpen }: { label: string; values: string[]; open: boolean; disabled?: boolean; onOpen: () => void }) {
  const id = useId()
  return <div className="multi-field">
    <span id={`${id}-label`}>{label}</span>
    <Pressable type="button" className="multi-btn" aria-haspopup="dialog" aria-expanded={open} aria-labelledby={`${id}-label ${id}-values`} disabled={disabled} onClick={onOpen}>
      <span className="tokens" id={`${id}-values`}>
        {values.slice(0, 2).map((value, index) => <span className="token" key={index}>{value}</span>)}
        {values.length > 2 && <span className="more">+{values.length - 2}</span>}
        {!values.length && <span className="placeholder">請選擇</span>}
      </span>
      <ChevronDown aria-hidden="true"/>
    </Pressable>
  </div>
}

/**
 * Picks several choices in place, under the fields: the view's frame grows
 * with its content, so a floating dialog would be clipped. `exclusive` is a
 * choice that clears the others and is cleared by them.
 */
export function Picker({ title, note, choices, selected, max, exclusive, loading, onApply, onCancel }: {
  title: string; note: string; choices: Choice[]; selected: string[]; max: number; exclusive?: string; loading?: boolean
  onApply: (values: string[]) => void; onCancel: () => void
}) {
  const id = useId()
  const [values, setValues] = useState(selected)
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const visible = choices.filter(choice => !needle || `${choice.name} ${choice.detail ?? ''}`.toLowerCase().includes(needle))
  const toggle = (value: string, checked: boolean) => {
    let next = values.filter(row => row !== value)
    if (checked) next = [...(value === exclusive ? [] : next.filter(row => row !== exclusive)), value]
    // Keep the source order, so the chips read the same way every time.
    const order = choices.map(choice => choice.id)
    setValues([...order.filter(row => next.includes(row)), ...next.filter(row => !order.includes(row))])
  }
  const count = !values.length ? '請至少選一項' : exclusive && values.includes(exclusive) ? choices.find(row => row.id === exclusive)?.name
    : values.length > max ? `最多 ${max} 項，已選 ${values.length} 項` : `已選 ${values.length} 項`
  return <Dialog className="picker" aria-labelledby={`${id}-title`} onEscape={onCancel}>
    <h3 id={`${id}-title`}>{title}</h3>
    <p className="hint">{note}</p>
    <Input type="search" className="choice-search" aria-label="搜尋選項" placeholder={`搜尋${title}`} value={query} autoFocus onChange={event => setQuery(event.currentTarget.value)}/>
    <div className="check-options">
      {visible.map(choice => <label className="check-row" key={choice.id}>
        <Checkbox checked={values.includes(choice.id)} onChange={event => toggle(choice.id, event.currentTarget.checked)}/>
        <span>{choice.name}{choice.detail && <small>{choice.detail}</small>}</span>
      </label>)}
      {!visible.length && (loading ? <LoadingSkeleton label={title}/> : <EmptyState className="hint">沒有符合的選項</EmptyState>)}
    </div>
    <div className="actions">
      <span className="count" role="status">{count}</span>
      <Pressable type="button" className="as-btn" onClick={onCancel}>取消</Pressable>
      <Pressable type="button" className="as-btn primary" disabled={!values.length || values.length > max} onClick={() => onApply(values)}>套用</Pressable>
    </div>
  </Dialog>
}
