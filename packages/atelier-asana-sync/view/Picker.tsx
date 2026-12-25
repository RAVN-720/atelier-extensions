import viewCatalog from '../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../view-ui/catalog'
const { msg, t: uiText } = compiledMessages(viewCatalog)
import { LoadingSkeleton } from '../../../view-ui/LoadingSkeleton'
import { EmptyState } from '../../../view-ui/Layout'
import { Button, Input, Checkbox } from '../../../view-ui/Controls'
import { PopoverSegment } from '../../../view-ui/Properties'
import type { LucideIcon } from 'lucide-react'
import { useState } from 'react'
import type { Choice } from './contracts'

type PickerProps = {
  title: string; note: string; choices: Choice[]; selected: string[]; max: number; exclusive?: string; loading?: boolean
  onApply: (values: string[]) => void
}

/** Treat the selected set as one property; don't expose intermediate invalid sets. */
export function Picker({ Icon, disabled, portal, ...props }: PickerProps & {
  Icon: LucideIcon; disabled?: boolean; portal: HTMLElement | null
}) {
  useUiLocale()
  const names = props.selected.map(id => props.choices.find(choice => choice.id === id)?.name ?? uiText('未知'))
  const value = names.length > 1 ? names[0] + ' +' + (names.length - 1) : names[0] ?? props.title
  return <PopoverSegment name={props.title} value={value} Icon={Icon} portal={portal} disabled={disabled}>
    {close => <Choices {...props} onCancel={close} onApply={ids => { props.onApply(ids); close() }}/>}
  </PopoverSegment>
}

function Choices({ title, note, choices, selected, max, exclusive, loading, onApply, onCancel }: PickerProps & { onCancel: () => void }) {
  useUiLocale()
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
  const count = !values.length ? uiText('請至少選一項') : exclusive && values.includes(exclusive) ? choices.find(row => row.id === exclusive)?.name
    : values.length > max ? msg`最多 ${max} 項，已選 ${values.length} 項` : msg`已選 ${values.length} 項`
  return <div className="picker">
    <h3>{title}</h3>
    <p className="hint">{note}</p>
    <Input type="search" className="choice-search" aria-label={uiText("搜尋選項")} placeholder={msg`搜尋${title}`} value={query} autoFocus onChange={event => setQuery(event.currentTarget.value)}/>
    <div className="check-options">
      {visible.map(choice => <label className="check-row" key={choice.id}>
        <Checkbox checked={values.includes(choice.id)} onChange={event => toggle(choice.id, event.currentTarget.checked)}/>
        <span>{choice.name}{choice.detail && <small>{choice.detail}</small>}</span>
      </label>)}
      {!visible.length && (loading ? <LoadingSkeleton label={title}/> : <EmptyState className="hint">{uiText("沒有符合的選項")}</EmptyState>)}
    </div>
    <div className="actions">
      <span className="count" role="status">{count}</span>
      <Button onClick={onCancel}>{uiText("取消")}</Button>
      <Button variant="primary" disabled={!values.length || values.length > max} onClick={() => onApply(values)}>{uiText("套用")}</Button>
    </div>
  </div>
}
