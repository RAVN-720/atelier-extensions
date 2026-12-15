import { List, ListItem, PageHeader } from '../../../../../../../../view-ui/Layout'
import { Check, Minus } from 'lucide-react'
import type { BlockOf, Cell } from '../../../../shared/page-blocks'
import { HIDDEN } from './blocks-env'
import { MobileInlineMarkdown as Inline } from '../../MobileConversation'

const MARK = { yes: { symbol: '✓', word: '是' }, partial: { symbol: '△', word: '部分' }, no: { symbol: '✕', word: '否' } } as const
const STATUS = { pass: '通過', fail: '失敗', skip: '略過', info: '資訊' } as const

/** A table cell: text, a ✓ △ ✕ mark (its word for readers when the cell has none), a status pill. */
function CellView({ cell }: { cell: Cell | undefined }) {
  if (cell === undefined) return null
  if (typeof cell === 'string') return <Inline>{cell}</Inline>
  const mark = cell.mark && MARK[cell.mark], status = cell.status && STATUS[cell.status]
  return <span className="bk-cell">
    {mark && <span className="bk-mark" data-mark={cell.mark}><span aria-hidden="true">{mark.symbol}</span>{!cell.text && <span className={HIDDEN}>{mark.word}</span>}</span>}
    {status && <span className="bk-status" data-status={cell.status}>{status}</span>}
    {cell.text && <span><Inline>{cell.text}</Inline></span>}
  </span>
}

export function TableBlock({ block }: { block: BlockOf<'table'> }) {
  const columns = block.columns
  return <div className="bk-table"><table>
    <thead><tr>{columns.map(column => <th key={column.key} scope="col">{column.label}</th>)}</tr></thead>
    <tbody>{block.rows.slice(0, 200).map((row, index) => 'group' in row
      ? <tr key={index} className="bk-group"><th colSpan={columns.length} scope="colgroup">{row.group}</th></tr>
      : <tr key={index}>{columns.map((column, at) => at === 0
        ? <th key={column.key} scope="row"><CellView cell={row.cells?.[column.key]}/></th>
        : <td key={column.key}><CellView cell={row.cells?.[column.key]}/></td>)}</tr>)}</tbody>
  </table></div>
}

const STEP = { done: '已完成', current: '目前', todo: '未開始' } as const
export function StepperBlock({ block }: { block: BlockOf<'stepper'> }) {
  return <List ordered className="bk-stepper">{block.steps.map((step, index) => <ListItem key={index} data-state={step.state} aria-current={step.state === 'current' ? 'step' : undefined}>
    <span className="bk-step-bar" aria-hidden="true"/>
    <span className="bk-step-label">{step.label}<span className={HIDDEN}>（{STEP[step.state] ?? ''}）</span></span>
  </ListItem>)}</List>
}

export function TimelineBlock({ block }: { block: BlockOf<'timeline'> }) {
  return <List ordered className="bk-timeline">{block.items.map((item, index) => <ListItem key={index} data-state={item.state}>
    <span className="bk-when">{item.when}</span>
    <span className="bk-dot" aria-hidden="true"/>
    <div><b><Inline>{item.title}</Inline></b>{item.state && <span className={HIDDEN}>（{item.state === 'done' ? '完成' : '下一步'}）</span>}{item.text && <span><Inline>{item.text}</Inline></span>}</div>
  </ListItem>)}</List>
}

export function KanbanBlock({ block }: { block: BlockOf<'kanban'> }) {
  return <div className="bk-kanban" style={{ ['--bk-cols' as string]: Math.max(1, block.columns.length) }}>{block.columns.map((column, index) => <section key={index} aria-label={column.title}>
    <h3>{column.title} · {column.cards.length}</h3>
    <List>{column.cards.map((card, at) => <ListItem key={at}><Inline>{card}</Inline></ListItem>)}</List>
  </section>)}</div>
}

export function OptionsBlock({ block }: { block: BlockOf<'options'> }) {
  return <List className="bk-options">{block.items.map((item, index) => <ListItem key={index} data-recommended={item.recommended || undefined}>
    <PageHeader><h3><Inline>{item.title}</Inline></h3>{item.recommended && <span className="bk-badge">建議</span>}</PageHeader>
    {!!item.pros.length && <div className="bk-option-side" data-side="pros"><span><Check size={13} strokeWidth={3} aria-hidden="true"/>好處</span><List>{item.pros.map((pro, at) => <ListItem key={at}><Inline>{pro}</Inline></ListItem>)}</List></div>}
    {!!item.cons.length && <div className="bk-option-side" data-side="cons"><span><Minus size={13} strokeWidth={3} aria-hidden="true"/>代價</span><List>{item.cons.map((con, at) => <ListItem key={at}><Inline>{con}</Inline></ListItem>)}</List></div>}
  </ListItem>)}</List>
}

