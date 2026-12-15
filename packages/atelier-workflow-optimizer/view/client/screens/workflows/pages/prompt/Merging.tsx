import { Pressable } from '../../../../../../../../view-ui/Controls'
import { List, ListItem } from '../../../../../../../../view-ui/Layout'
import { Button } from '../../../../../renderer/components/scene/controls'
import { useState } from 'react'
import type { WorkflowPageMessages } from '../messages'
import { settle, type Merge, type MergeSide } from './merge'

const flag = (on: boolean) => on ? '' : undefined
/** Where both edits changed the same words: both, and the person says which, place by place. */
export function Merging({ merge, text, onDone, onCancel }: { merge: Merge; text: WorkflowPageMessages; onDone: (merged: string) => void; onCancel: () => void }) {
  const [sides, setSides] = useState<Array<MergeSide | null>>(() => merge.conflicts.map(() => null)), ready = sides.every(Boolean)
  const parts = merge.parts.filter(part => part.conflict)
  const choice = (index: number, side: MergeSide) => {
    const conflict = merge.conflicts[index], part = parts[index]
    if (!conflict[side]) return text.removedHere
    const showLead = part && (['mine', 'theirs', 'current'] as const).some(other => conflict[other] !== undefined && part.leads[other].text !== part.leads[side].text)
    return (showLead ? part.leads[side].text : '') + conflict[side]
  }
  return <section className="wfp-merging" aria-label={text.bothChanged}>
    <h2>{text.bothChanged}</h2>
    <List ordered>{merge.conflicts.map((conflict, index) => <ListItem key={index}>{(['theirs', 'mine', ...(conflict.current !== undefined ? ['current'] : [])] as MergeSide[]).map(side => <Pressable key={side} type="button" data-side={side} data-on={flag(sides[index] === side)} aria-pressed={sides[index] === side} onClick={() => setSides(sides.map((now, at) => at === index ? side : now))}>
      <small>{side === 'mine' ? text.mineHere : side === 'current' ? text.currentHere : text.theirsHere}</small><span>{choice(index, side)}</span></Pressable>)}</ListItem>)}</List>
    <footer><Button type="button" aria-disabled={!ready || undefined} onClick={() => { if (ready) onDone(settle(merge, index => sides[index]!)) }}>{text.done}</Button><Button type="button" data-quiet="" onClick={onCancel}>{text.cancel}</Button></footer>
  </section>
}
