import viewCatalog from '../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { List, ListItem } from '../../../../../../view-ui/Layout'
import { useEffect, useRef, useState } from 'react'
import type { OwnerSummary } from '../../shared/contracts/owners'

const BUST = 'M24.6 8.2c2.2-.9 4.6-.6 6.5.5 2.8.8 5.1 2.9 6.2 5.7.9 1.3 1.3 2.9 1.2 4.4.5 1.3.6 2.8.2 4.3l1.5 2.1-2 .3c-.2 1.5-.8 2.9-1.7 4.1l.3 2-2.1-.4c-1.1 1.4-2.4 2.5-3.9 3.3l.1 2.9c.1 1.2.8 2.1 1.9 2.6 1 .4 1.9.8 2.8 1.3A20.8 20.8 0 0 1 12.5 41.3c.9-.5 1.8-.9 2.8-1.3 1.1-.5 1.8-1.4 1.9-2.6l.1-2.9c-1.5-.8-2.8-1.9-3.9-3.3l-2.1.6.4-2.2c-.9-1.2-1.5-2.6-1.7-4.1l-2.1-.2 1.5-2.2c-.5-1.5-.4-3.1.1-4.6-.1-2.7 1-5.2 3-7 1-2.1 3-3.5 5.3-3.7 2.2-1.3 4.7-1.3 6.8.4z'

/** Round avatar; until the image is ready (or if it fails) a silhouette. */
function OwnerAvatar({ owner, size = 24 }: { owner: Pick<OwnerSummary, 'avatar'>; size?: 16 | 20 | 24 | 32 | 40 | 48 | 80 }) {
  const [broken, setBroken] = useState<string | null>(null)
  const url = owner.avatar?.status === 'ready' ? owner.avatar.dataUrl : undefined
  if (url && broken !== url) return <img className="owner-avatar" data-size={size} src={url} alt="" onError={() => setBroken(url)}/>
  return <span className="owner-avatar" data-size={size} aria-hidden="true"><svg viewBox="0 0 48 48"><path d={BUST} fill="currentColor"/></svg></span>
}

export const mentionOptionId = (listId: string, index: number) => `${listId}-${index}`

/** The @owner list above the composer. State lives in `useMentionAutocomplete`; this only draws it. */
export function MentionPicker({ id, matches, active, onHighlight, onChoose }: {
  id: string; matches: OwnerSummary[]; active: number
  onHighlight: (index: number) => void; onChoose: (index: number) => void
}) {
  useUiLocale()
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' }) }, [active])
  return <List ref={list} id={id} className="owner-mention-picker" role="listbox" aria-label={uiText("提及 owner")}>
    {matches.map((owner, index) => <ListItem
      key={owner.id}
      id={mentionOptionId(id, index)}
      role="option"
      aria-selected={index === active}
      className="owner-mention-option"
      onMouseEnter={() => onHighlight(index)}
      // Keep focus (and the caret) in the textarea.
      onMouseDown={e => e.preventDefault()}
      onClick={() => onChoose(index)}
    >
      <OwnerAvatar owner={owner} size={24}/>
      <span className="owner-mention-name">{owner.name}</span>
      <span className="owner-mention-handle">@{owner.handle}</span>
    </ListItem>)}
  </List>
}
