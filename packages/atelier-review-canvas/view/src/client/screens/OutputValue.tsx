import { Button } from '../../../../../../view-ui/Controls'
import { MobileMarkdown } from './MobileConversation'

/** A stage output (or any JSON) as the generic view: file paths open, links link, text renders as Markdown, objects list their keys. */
export function OutputValue({ value, onFile }: { value: unknown; onFile: (path: string) => void }) {
  if (typeof value === 'string') {
    if (/^(\/|\.\.?\/)[^\n]+\.(md|txt|json|png|jpe?g|webp|svg)$/i.test(value)) return <Button className="mobile-wrap" onClick={() => onFile(value)}>{value.split('/').pop()}</Button>
    if (/^https?:\/\/\S+$/.test(value)) return <a href={value} target="_blank" rel="noreferrer">{value}</a>
    return <MobileMarkdown>{value}</MobileMarkdown>
  }
  if (Array.isArray(value)) return <div className="mobile-stack">{value.map((v, i) => <OutputValue value={v} onFile={onFile} key={i}/>)}</div>
  if (value && typeof value === 'object') return <div className="mobile-stack">{Object.entries(value).map(([key, v]) => <div key={key}><small>{key}</small><OutputValue value={v} onFile={onFile}/></div>)}</div>
  return <span>{String(value ?? '')}</span>
}
