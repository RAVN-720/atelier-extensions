import viewCatalog from '../../../../../../messages.compiled.json'
import { compiledMessages, useLocale as useUiLocale } from '../../../../../../../../view-ui/catalog'
const { t: uiText } = compiledMessages(viewCatalog)
import { Button, Checkbox, Pressable } from '../../../../../../../../view-ui/Controls'
import { List, ListItem } from '../../../../../../../../view-ui/Layout'
import { useSyncExternalStore } from 'react'
import { Check, RotateCw } from 'lucide-react'
import type { BlockOf } from '../../../../shared/page-blocks'
import { useBlocksEnv } from './blocks-env'
import { Field } from './fields'
import type { WriteFailure } from './page-edits'

export function FailureLine({ failure }: { failure: WriteFailure | null }) {
  useUiLocale()
  if (!failure) return null
  return <p className="bk-failure" role="alert"><span>{failure.message}</span>
    {failure.retry && <Button type="button" className="bk-small-btn" onClick={failure.retry}><RotateCw size={14} aria-hidden="true"/>{uiText("再試一次")}</Button>}</p>
}

/** The person ticks; each tick is saved as its own edit and shows at once. The words are a text field, so the box alone ticks. */
export function ChecklistBlock({ block }: { block: BlockOf<'checklist'> }) {
  useUiLocale()
  const { edits } = useBlocksEnv()
  useSyncExternalStore(edits.subscribe, edits.getVersion)
  return <div className="bk-checklist">
    <List aria-label={uiText("清單")}>{block.items.map((item, index) => {
      const checked = edits.checked(block.id, item.id, item.checked)
      return <ListItem key={item.id}><div className="bk-check" data-checked={checked || undefined}>
        <Checkbox checked={checked} aria-label={item.text} onChange={event => edits.check(block.id, item.id, event.currentTarget.checked)}/>
        <Field at={`items.${index}.text`} mode="line" value={item.text}/>
      </div></ListItem>
    })}</List>
    <FailureLine failure={edits.failure(block.id)}/>
  </div>
}

/** One question; a choice is the answer (and a message in the task's conversation). Another choice replaces it;
 * the chosen one again sends a message the host still owes. */
export function AskBlock({ block }: { block: BlockOf<'ask'> }) {
  const { edits } = useBlocksEnv()
  useSyncExternalStore(edits.subscribe, edits.getVersion)
  const answer = edits.answer(block.id, block.answer)
  return <section className="bk-ask" aria-label={block.question}>
    <b>{block.question}</b>
    <List>{block.choices.map((choice, index) => {
      const chosen = choice.id === answer
      return <ListItem key={choice.id}><Pressable type="button" aria-pressed={chosen} data-chosen={chosen || undefined}
        onClick={() => { if (!chosen || edits.answerOwed(block.id)) edits.choose(block.id, choice.id, { question: block.question, label: choice.label }) }}>
        <span className="bk-ask-number" aria-hidden="true">{chosen ? <Check size={14} strokeWidth={3}/> : index + 1}</span>
        <span>{choice.label}</span>
      </Pressable></ListItem>
    })}</List>
    <FailureLine failure={edits.failure(block.id)}/>
  </section>
}
