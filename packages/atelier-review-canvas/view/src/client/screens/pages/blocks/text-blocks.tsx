import { List, ListItem, PageHeader } from '../../../../../../../../view-ui/Layout'
import { Check, ExternalLink, FileText, Info, TriangleAlert } from 'lucide-react'
import { MobileInlineMarkdown as Inline, MobileMarkdown } from '../../MobileConversation'
import type { BlockOf } from '../../../../shared/page-blocks'

/** Markdown in a block: the package's renderer in the rich tone (the task description's colours), paragraphs without outer margins. */
export function Md({ text }: { text: string }) {
  return <div className="bk-md"><MobileMarkdown tone="rich">{text}</MobileMarkdown></div>
}

export function HeadingBlock({ block }: { block: BlockOf<'heading'> }) {
  return <PageHeader className="bk-heading"><h2>{block.text}</h2>{block.lead && <p><Inline>{block.lead}</Inline></p>}</PageHeader>
}

export function TextBlock({ block }: { block: BlockOf<'text'> }) {
  return <Md text={block.markdown}/>
}

const CALLOUT = { conclusion: { title: '結論', Icon: Check }, warning: { title: '注意', Icon: TriangleAlert }, info: { title: '資訊', Icon: Info } } as const
export function CalloutBlock({ block }: { block: BlockOf<'callout'> }) {
  const tone = CALLOUT[block.tone] ? block.tone : 'info', { title, Icon } = CALLOUT[tone]
  return <aside className="bk-callout" data-tone={tone} aria-label={block.title ?? title}>
    <Icon size={20} strokeWidth={2.2} aria-hidden="true"/>
    <div><b>{block.title ?? title}</b><Md text={block.text}/></div>
  </aside>
}

export function FactsBlock({ block }: { block: BlockOf<'facts'> }) {
  return <dl className="bk-facts">{block.items.map((item, index) => <div key={index}><dt>{item.label}</dt><dd><Md text={item.value}/></dd></div>)}</dl>
}

export function QuoteBlock({ block }: { block: BlockOf<'quote'> }) {
  return <figure className="bk-quote"><blockquote><Md text={block.text}/></blockquote>{block.source && <figcaption>{block.source}</figcaption>}</figure>
}

export function ListBlock({ block }: { block: BlockOf<'list'> }) {
  const items = block.items.map((item, index) => <ListItem key={index}><Md text={item}/></ListItem>)
  return block.ordered ? <List ordered className="bk-list">{items}</List> : <List className="bk-list">{items}</List>
}

/** Fenced so the renderer's copy button comes with it; the fence outgrows any backticks inside. */
export function CodeBlock({ block }: { block: BlockOf<'code'> }) {
  const fence = '`'.repeat(Math.max(3, ...(block.text.match(/`+/g) ?? []).map(run => run.length + 1)))
  return <div className="bk-code"><MobileMarkdown>{`${fence}${(block.language ?? '').replace(/[^\w+-]/g, '')}\n${block.text}\n${fence}`}</MobileMarkdown></div>
}

export function QuestionsBlock({ block }: { block: BlockOf<'questions'> }) {
  return <List ordered className="bk-questions">{block.items.map((item, index) => <ListItem key={index}><span aria-hidden="true">Q{index + 1}</span><Md text={item}/></ListItem>)}</List>
}

const safeUrl = (url: string | undefined) => url && /^https?:\/\//i.test(url) ? url : null
export function LinksBlock({ block }: { block: BlockOf<'links'> }) {
  return <List className="bk-links">{block.items.map((item, index) => {
    const url = safeUrl(item.url), body = <>{url ? <ExternalLink size={16} aria-hidden="true"/> : <FileText size={16} aria-hidden="true"/>}<span className="bk-link-label">{item.label}</span>{item.meta && <span className="bk-link-meta">{item.meta}</span>}</>
    return <ListItem key={index}>{url ? <a href={url} target="_blank" rel="noreferrer">{body}</a> : <div>{body}</div>}</ListItem>
  })}</List>
}
