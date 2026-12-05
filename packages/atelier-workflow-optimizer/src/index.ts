import type { PromptTargetKind } from './shared/contracts/workflow-prompts'
import { sentenceTexts } from './shared/prompt-spans'
import { promptLocale } from './shared/prompt-text'
import { PlanError, planPrompt, PromptPlan, type PlanInput, type PlanResult } from './workflow-prompt-plan'

export interface ProposalControls {
  breathe(): Promise<void>
  stillRunning(): boolean
  runModel(prompt: string): Promise<string>
}

export type ProposalGeneration = { state: 'ready'; result: PlanResult } | { state: 'failed'; error: string } | { state: 'dismissed' }
const KINDS = { workflow: 'the prompt every step of a workflow receives', step: "one workflow step's prompt", skill: 'a skill: how to do one kind of work' }

function inspect(plan: PlanInput): string[] {
  return new PromptPlan(plan).result().skipped.flatMap(row => row.issueId ?? [])
}

async function generate(input: PlanInput, context: { kind: PromptTargetKind; neighbours: string }, controls: ProposalControls): Promise<ProposalGeneration> {
  try {
    const plan = new PromptPlan(input)
    const request = planPrompt({
      text: plan.work, numbered: plan.numbered(), locale: promptLocale(input.text), kind: KINDS[context.kind],
      items: plan.items, kept: sentenceTexts(plan.work).filter(input.kept), neighbours: context.neighbours
    })
    await controls.breathe()
    if (!controls.stillRunning()) return { state: 'dismissed' }
    if (plan.items.length) {
      const reply = await controls.runModel(request)
      if (!controls.stillRunning()) return { state: 'dismissed' }
      plan.accept(reply)
      await controls.breathe()
    }
    const result = plan.result()
    await controls.breathe()
    return controls.stillRunning() ? { state: 'ready', result } : { state: 'dismissed' }
  } catch (error) {
    if (error instanceof PlanError) return { state: 'failed', error: error.message }
    throw error
  }
}

export function activate(context: { features: { register<T extends object>(id: string, feature: T): void } }) {
  context.features.register('workflow-optimizer', { generate, inspect, limits: { runsPerDay: 30 } })
}
