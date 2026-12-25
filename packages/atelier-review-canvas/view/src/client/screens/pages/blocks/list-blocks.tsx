import viewCatalog from '../../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { List, ListItem, PageHeader } from '../../../../../../../../view-ui/Layout'
import { Check, Minus } from 'lucide-react'
import type { BlockOf, Cell } from '../../../../shared/page-blocks'
import { HIDDEN } from './blocks-env'
import { Field } from './fields'

const MARK = { yes: { symbol: '✓', get word() { return uiText('是') } }, partial: { symbol: '△', get word() { return uiText('部分') } }, no: { symbol: '✕', get word() { return uiText('否') } } } as const
const STATUS = { get pass() { return uiText('通過') }, get fail() { return uiText('失敗') }, get skip() { return uiText('略過') }, get info() { return uiText('資訊') } } as const

/** A table cell: text, a ✓ △ ✕ mark (its word for readers when the cell has none), a status pill. */
function CellView({ cell, at }: { cell: Cell | undefined; at: string }) {
  if (cell === undefined) return null
  if (typeof cell === 'string') return <Field at={at} mode="inline" value={cell}/>
  const mark = cell.mark && MARK[cell.mark], status = cell.status && STATUS[cell.status]
  return <span className="bk-cell">
    {mark && <span className="bk-mark" data-mark={cell.mark}><span aria-hidden="true">{mark.symbol}</span>{!cell.text && <span className={HIDDEN}>{mark.word}</span>}</span>}
    {status && <span className="bk-status" data-status={cell.status}>{status}</span>}
    {cell.text && <span><Field at={`${at}.text`} mode="inline" value={cell.text}/></span>}
  </span>
}

export function TableBlock({ block }: { block: BlockOf<'table'> }) {
  const columns = block.columns
  return <div className="bk-table"><table>
    <thead><tr>{columns.map((column, index) => <th key={column.key} scope="col"><Field at={`columns.${index}.label`} mode="line" value={column.label}/></th>)}</tr></thead>
    <tbody>{block.rows.slice(0, 200).map((row, index) => 'group' in row
      ? <tr key={index} className="bk-group"><th colSpan={columns.length} scope="colgroup"><Field at={`rows.${index}.group`} mode="line" value={row.group}/></th></tr>
      : <tr key={index}>{columns.map((column, at) => at === 0
        ? <th key={column.key} scope="row"><CellView cell={row.cells?.[column.key]} at={`rows.${index}.cells.${column.key}`}/></th>
        : <td key={column.key}><CellView cell={row.cells?.[column.key]} at={`rows.${index}.cells.${column.key}`}/></td>)}</tr>)}</tbody>
  </table></div>
}

const STEP = { get done() { return uiText('已完成') }, get current() { return uiText('目前') }, get todo() { return uiText('未開始') } } as const
export function StepperBlock({ block }: { block: BlockOf<'stepper'> }) {
  return <List ordered className="bk-stepper">{block.steps.map((step, index) => <ListItem key={index} data-state={step.state} aria-current={step.state === 'current' ? 'step' : undefined}>
    <span className="bk-step-bar" aria-hidden="true"/>
    <span className="bk-step-label"><Field at={`steps.${index}.label`} mode="line" value={step.label}/><span className={HIDDEN}>（{STEP[step.state] ?? ''}）</span></span>
  </ListItem>)}</List>
}

export function TimelineBlock({ block }: { block: BlockOf<'timeline'> }) {
  useUiLocale()
  return <List ordered className="bk-timeline">{block.items.map((item, index) => <ListItem key={index} data-state={item.state}>
    <Field at={`items.${index}.when`} mode="line" className="bk-when" value={item.when}/>
    <span className="bk-dot" aria-hidden="true"/>
    <div><b><Field at={`items.${index}.title`} mode="inline" value={item.title}/></b>{item.state && <span className={HIDDEN}>（{item.state === 'done' ? uiText('完成') : uiText('下一步')}）</span>}{item.text && <span><Field at={`items.${index}.text`} mode="inline" value={item.text}/></span>}</div>
  </ListItem>)}</List>
}

export function KanbanBlock({ block }: { block: BlockOf<'kanban'> }) {
  return <div className="bk-kanban" style={{ ['--bk-cols' as string]: Math.max(1, block.columns.length) }}>{block.columns.map((column, index) => <section key={index} aria-label={column.title}>
    <h3><Field at={`columns.${index}.title`} mode="line" value={column.title}/> · {column.cards.length}</h3>
    <List>{column.cards.map((card, at) => <ListItem key={at}><Field at={`columns.${index}.cards.${at}`} mode="inline" value={card}/></ListItem>)}</List>
  </section>)}</div>
}

export function OptionsBlock({ block }: { block: BlockOf<'options'> }) {
  useUiLocale()
  return <List className="bk-options">{block.items.map((item, index) => <ListItem key={index} data-recommended={item.recommended || undefined}>
    <PageHeader><h3><Field at={`items.${index}.title`} mode="inline" value={item.title}/></h3>{item.recommended && <span className="bk-badge">{uiText("建議")}</span>}</PageHeader>
    {!!item.pros.length && <div className="bk-option-side" data-side="pros"><span><Check size={13} strokeWidth={3} aria-hidden="true"/>{uiText("好處")}</span><List>{item.pros.map((pro, at) => <ListItem key={at}><Field at={`items.${index}.pros.${at}`} mode="inline" value={pro}/></ListItem>)}</List></div>}
    {!!item.cons.length && <div className="bk-option-side" data-side="cons"><span><Minus size={13} strokeWidth={3} aria-hidden="true"/>{uiText("代價")}</span><List>{item.cons.map((con, at) => <ListItem key={at}><Field at={`items.${index}.cons.${at}`} mode="inline" value={con}/></ListItem>)}</List></div>}
  </ListItem>)}</List>
}

