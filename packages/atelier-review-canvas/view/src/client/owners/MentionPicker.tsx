import viewCatalog from '../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { List, ListItem } from '../../../../../../view-ui/Layout'
import { useEffect, useRef } from 'react'
import type { OwnerSummary } from '../../shared/contracts/owners'
import { OwnerAvatar } from './OwnerAuthor'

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
