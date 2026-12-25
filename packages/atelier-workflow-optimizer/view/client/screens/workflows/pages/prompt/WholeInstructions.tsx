import { Pressable } from '../../../../../../../../view-ui/Controls'
import { X } from 'lucide-react'
import type { PromptDecision, PromptView } from '../../../../../../../atelier-prompt-scoring/src/shared/contracts/workflow-prompts'
import { SHARP } from '../../../../../renderer/components/scene/icons'
import type { WorkflowPageMessages } from '../messages'
import { skippedReason, wholeInstructions } from './document'

/** What was asked about the whole prompt: every one until 優化 carries it out, the newest last. */
export function WholeInstructions({ view, text, onTakeOff }: { view: PromptView; text: WorkflowPageMessages; onTakeOff: (decision: PromptDecision) => void }) {
  const held = wholeInstructions(view)
  if (!held.length) return null
  const chips = held.map(decision => {
    const skipped = skippedReason(view, null, decision), words = decision.choice.kind === 'instruct' ? decision.choice.instruction : decision.choice.kind === 'edit' ? text.rescue(decision.quote ?? '', decision.choice.text, 'edit') : ''
    return <p key={decision.id} className="wfp-held" data-in=""><span>{words}</span>{skipped ? <small>{skipped}</small> : decision.answered && <small>{text.answered}</small>}<Pressable type="button" aria-label={held.length > 1 ? `${text.takeOff} ${words}` : text.takeOff} onClick={() => onTakeOff(decision)}><X size={14} strokeWidth={2} {...SHARP}/></Pressable></p>
  })
  return held.length > 1 ? <div className="wfp-held-list">{chips}</div> : chips[0]
}
