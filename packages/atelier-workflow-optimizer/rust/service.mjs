import { proposal, limits, promptLocale, sentenceTexts } from './prompt.cjs'
import { PlanError, PromptPlan, planPrompt } from '../src/workflow-prompt-plan'

const kinds = { workflow: 'the prompt every step of a workflow receives', step: "one workflow step's prompt", skill: 'a skill: how to do one kind of work' }

async function generate(input, context, controls) {
  try {
    const plan = new PromptPlan(input)
    const request = planPrompt({
      text: plan.work, numbered: plan.numbered(), locale: promptLocale(input.text), kind: kinds[context.kind],
      items: plan.items, kept: sentenceTexts(plan.work).filter(input.kept), neighbours: context.neighbours
    })
    await controls.breathe()
    const action = proposal(0, controls.stillRunning(), plan.items.length !== 0)
    if (action === 'dismiss') return { state: 'dismissed' }
    if (action === 'request') {
      const reply = await controls.runModel(request)
      if (proposal(1, controls.stillRunning(), true) !== 'accept') return { state: 'dismissed' }
      plan.accept(reply)
      await controls.breathe()
    }
    const result = plan.result()
    await controls.breathe()
    return proposal(2, controls.stillRunning(), false) === 'publish' ? { state: 'ready', result } : { state: 'dismissed' }
  } catch (error) {
    if (error instanceof PlanError) return { state: 'failed', error: error.message }
    throw error
  }
}

export function activate(context) {
  context.features.register('workflow-optimizer', {
    generate, inspect: input => new PromptPlan(input).result().skipped.flatMap(row => row.issueId ?? []), limits: limits()
  })
}
