import viewCatalog from '../../../../../../messages.compiled.json'
import { compiledMessages } from '../../../../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { List, ListItem, PageHeader } from '../../../../../../../../view-ui/Layout'
import { Check, ExternalLink, FileText, Info, TriangleAlert } from 'lucide-react'
import { MobileMarkdown } from '../../MobileConversation'
import type { BlockOf } from '../../../../shared/page-blocks'
import { Field } from './fields'

/** Markdown in a block is the package's renderer in the rich tone (the task description's colours), paragraphs without outer margins (fields.tsx). */

export function HeadingBlock({ block }: { block: BlockOf<'heading'> }) {
  return <PageHeader className="bk-heading"><h2><Field at="text" mode="line" value={block.text}/></h2>{block.lead && <p><Field at="lead" mode="inline" value={block.lead}/></p>}</PageHeader>
}

export function TextBlock({ block }: { block: BlockOf<'text'> }) {
  return <Field at="markdown" mode="markdown" value={block.markdown}/>
}

const CALLOUT = { conclusion: { get title() { return uiText('結論') }, Icon: Check }, warning: { get title() { return uiText('注意') }, Icon: TriangleAlert }, info: { get title() { return uiText('資訊') }, Icon: Info } } as const
export function CalloutBlock({ block }: { block: BlockOf<'callout'> }) {
  const tone = CALLOUT[block.tone] ? block.tone : 'info', { title, Icon } = CALLOUT[tone]
  return <aside className="bk-callout" data-tone={tone} aria-label={block.title ?? title}>
    <Icon size={20} strokeWidth={2.2} aria-hidden="true"/>
    <div><b>{block.title ? <Field at="title" mode="line" value={block.title}/> : title}</b><Field at="text" mode="markdown" value={block.text}/></div>
  </aside>
}

export function FactsBlock({ block }: { block: BlockOf<'facts'> }) {
  return <dl className="bk-facts">{block.items.map((item, index) => <div key={index}><dt><Field at={`items.${index}.label`} mode="line" value={item.label}/></dt><dd><Field at={`items.${index}.value`} mode="markdown" value={item.value}/></dd></div>)}</dl>
}

export function QuoteBlock({ block }: { block: BlockOf<'quote'> }) {
  return <figure className="bk-quote"><blockquote><Field at="text" mode="markdown" value={block.text}/></blockquote>{block.source && <figcaption><Field at="source" mode="line" value={block.source}/></figcaption>}</figure>
}

export function ListBlock({ block }: { block: BlockOf<'list'> }) {
  const items = block.items.map((item, index) => <ListItem key={index}><Field at={`items.${index}`} mode="markdown" value={item}/></ListItem>)
  return block.ordered ? <List ordered className="bk-list">{items}</List> : <List className="bk-list">{items}</List>
}

/** Fenced so the renderer's copy button comes with it; the fence outgrows any backticks inside. */
export function CodeBlock({ block }: { block: BlockOf<'code'> }) {
  const draw = (text: string) => {
    const fence = '`'.repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map(run => run.length + 1)))
    return <MobileMarkdown>{`${fence}${(block.language ?? '').replace(/[^\w+-]/g, '')}\n${text}\n${fence}`}</MobileMarkdown>
  }
  return <Field at="text" mode="plain" className="bk-code" value={block.text} read={draw}/>
}

export function QuestionsBlock({ block }: { block: BlockOf<'questions'> }) {
  return <List ordered className="bk-questions">{block.items.map((item, index) => <ListItem key={index}><span aria-hidden="true">Q{index + 1}</span><Field at={`items.${index}`} mode="markdown" value={item}/></ListItem>)}</List>
}

const safeUrl = (url: string | undefined) => url && /^https?:\/\//i.test(url) ? url : null
export function LinksBlock({ block }: { block: BlockOf<'links'> }) {
  return <List className="bk-links">{block.items.map((item, index) => {
    const url = safeUrl(item.url), body = <>{url ? <ExternalLink size={16} aria-hidden="true"/> : <FileText size={16} aria-hidden="true"/>}<Field at={`items.${index}.label`} mode="line" className="bk-link-label" value={item.label}/>{item.meta && <Field at={`items.${index}.meta`} mode="line" className="bk-link-meta" value={item.meta}/>}</>
    return <ListItem key={index}>{url ? <a href={url} target="_blank" rel="noreferrer">{body}</a> : <div>{body}</div>}</ListItem>
  })}</List>
}
