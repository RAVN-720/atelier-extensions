/** Integration fixture only; packaged runtime never imports the checkout. */
import { workflowPromptHost } from '@atelier-main/workflow-prompt-service'
import { createWorkflowPromptService } from '../src/workflow-prompt-service'
import { scorePrompt as score } from '../src/workflow-prompt-score'
export { exitOwner, exitValues, parsePlaceReply, placePrompt } from '../src/workflow-prompt-score'
export type { PlaceJudge, PromptScoreDeps } from '../src/workflow-prompt-score'
const host = { ...workflowPromptHost, active: () => true }
export const { calibratePlaces, contradictionJudge, layeringCounts, placeJudge, PROMPT_SERVICE, runScoreJob, scorePass, scoreQueue, sharedBudget } = createWorkflowPromptService(host)
export const scorePrompt = (prompt: Parameters<typeof score>[0], nodeId: Parameters<typeof score>[1], deps: Parameters<typeof score>[2]) => score(prompt, nodeId, deps, prompt.text, Date.now(), host)
