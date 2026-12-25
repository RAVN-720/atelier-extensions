import { expect, it, vi } from 'vitest'
import type { ProposalControls, ProposalGeneration } from '../rust/prompt.cjs'
import { activate } from '../rust/service.mjs'
import type { PlanInput } from '../src/workflow-prompt-plan'
import { sentenceSpan } from '../rust/prompt.cjs'

interface Optimizer {
  inspect(input: PlanInput): string[]
  generate(input: PlanInput, context: { kind: 'step'; neighbours: string }, controls: ProposalControls): Promise<ProposalGeneration>
}
function optimizer(): Optimizer {
  let contribution: Optimizer | undefined
  activate({ features: { register(id, feature) { expect(id).toBe('workflow-optimizer'); contribution = feature as unknown as Optimizer } } })
  return contribution!
}

const text = 'Read the diff. Run the tests.'
const initial = { text, issues: [], decisions: [], draft: null, destinations: [], kept: () => false, resolve: () => null,
  refuses: () => null, translations: () => [], reaches: () => true, needsText: true } satisfies PlanInput
const notice = { kind: 'step', neighbours: 'Other local rules.' } as const
const controls = (): ProposalControls => ({ breathe: async () => {}, stillRunning: () => true, runModel: vi.fn(async () => '[]') })

it('applies deterministic decisions without opening the model', async () => {
  const host = controls()
  const result = await optimizer().generate({ ...initial, decisions: [{
    id: 'rewrite', issueId: null, span: sentenceSpan(text, 0), choice: { kind: 'edit', text: 'Review the diff.', locale: null }, decidedAt: 1
  }] }, notice, host)
  expect(host.runModel).not.toHaveBeenCalled()
  expect(result).toMatchObject({ state: 'ready', result: { text: 'Review the diff. Run the tests.' } })
})

it('does not ask the model for a proposal dismissed while queued, even when an instruction needs a model', async () => {
  const host = controls(), feature = optimizer()
  host.stillRunning = () => false
  const result = await feature.generate({ ...initial, decisions: [{
    id: 'instruction', issueId: null, span: sentenceSpan(text, 0), choice: { kind: 'instruct', instruction: 'Make it more precise.' }, decidedAt: 1
  }] }, notice, host)
  expect(host.runModel).not.toHaveBeenCalled()
  expect(result).toEqual({ state: 'dismissed' })
})

it('discards the model reply after dismissal', async () => {
  const host = controls(), feature = optimizer()
  host.stillRunning = vi.fn().mockReturnValueOnce(true).mockReturnValue(false)
  const result = await feature.generate({ ...initial, decisions: [{
    id: 'instruction', issueId: null, span: sentenceSpan(text, 0), choice: { kind: 'instruct', instruction: 'Make it more precise.' }, decidedAt: 1
  }] }, notice, host)
  expect(host.runModel).toHaveBeenCalledOnce()
  expect(result).toEqual({ state: 'dismissed' })
})
