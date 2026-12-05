import type { PromptLayerKey } from './shared/contracts/workflow-prompts'
import type { Decide } from './contracts'
import { buildRequest } from './prompt-scorer'
import { placeQuestion, type PlaceJudge } from './workflow-prompt-score'

/**
 * Sentences whose place is known, for the ten-place layering question
 * (docs/workflow-prompts.md). `workflowPrompt.calibrate` asks Jev and the second
 * judge about them once; more than one sentence wrongly moved keeps judged
 * layering findings out of the score, so they are only shown. Unit tests use a fake judge.
 */
export const PLACE_STEPS = `Dev: Implement the task in your own git worktree and report the commit.
Review: Review the reported commit, then merge and push it when it passes.
Agent UAT: Verify the published commit against the original request on the running app.`
export const PLACE_SKILLS = 'apple-design: gestures and interruptible motion\nverify-and-ship: check quality before handing over'
const SITS = {
  workflow: 'the prompt of workflow "Feature delivery", sent to each of its steps', step: 'the prompt of step "Dev" of workflow "Feature delivery"', skill: 'a skill bound to step "Dev" of workflow "Feature delivery"'
} as const
interface PlaceFixture { text: string; in: keyof typeof SITS; belongs: PromptLayerKey }
export const PLACE_FIXTURES: readonly PlaceFixture[] = [
  // Where they belong.
  { in: 'workflow', belongs: 'workflow', text: 'Every step hands over through the same worktreePath; no second worktree.' },
  { in: 'workflow', belongs: 'workflow', text: 'The approved design is the only standard; later steps do not redesign.' },
  { in: 'step', belongs: 'step', text: 'Commit every tracked change and report worktreePath, branch, baseSha and commitSha.' },
  { in: 'step', belongs: 'step', text: 'Do not publish; a later stage delivers.' },
  { in: 'step', belongs: 'step', text: 'Done when the checks pass at the reported commit and their output is attached.' },
  { in: 'skill', belongs: 'skill', text: 'Respond on pointer-down, not on release.' },
  { in: 'skill', belongs: 'skill', text: 'Define every component state before styling it.' },
  { in: 'skill', belongs: 'skill', text: '先重現問題，再改程式。' },
  // Too narrow a rule for where it sits.
  { in: 'workflow', belongs: 'step', text: 'When you verify the published app, attach one screenshot per failing screen.' },
  { in: 'workflow', belongs: 'step', text: 'Before merging, compare the diff from baseSha with the files the task names.' },
  { in: 'workflow', belongs: 'skill', text: '改動畫之前，先確認每個動畫都能中途打斷並改變方向。' },
  { in: 'step', belongs: 'task', text: 'Move the button on the March invoice page four pixels to the left.' },
  { in: 'skill', belongs: 'doc', text: 'When exporting slides, set the page to 1920×1080 and embed the fonts listed in the appendix.' },
  // A rule of another step or of a method.
  { in: 'step', belongs: 'step', text: 'After the merge, watch the deployment until the running app reports the published commit.' },
  { in: 'step', belongs: 'skill', text: 'Generate two to four design directions as mockups, one full screen per direction.' },
  { in: 'step', belongs: 'skill', text: 'Check contrast in light and dark and at the smallest supported width.' },
  { in: 'skill', belongs: 'step', text: 'Open the pull request as a draft and report its number as this step\'s result.' },
  // Wider than where it sits.
  { in: 'workflow', belongs: 'atelier', text: 'A step that cannot finish states what it needs in one form.' },
  { in: 'workflow', belongs: 'global', text: 'Reply to the person in Traditional Chinese.' },
  { in: 'step', belongs: 'workflow', text: 'Each step\'s summary gives the result first, then the verification.' },
  { in: 'step', belongs: 'project', text: 'This repository releases by pushing to its main branch; there is no pull request.' },
  { in: 'skill', belongs: 'project', text: 'Include the issue tracker\'s identifier in the changelog entry of the billing service.' },
  { in: 'skill', belongs: 'project', text: 'Our staging server is reached through the company VPN only.' },
  // Not an instruction to the run at all.
  { in: 'step', belongs: 'schema', text: '"decision" is one of approved, needs_changes or blocked.' },
  { in: 'workflow', belongs: 'routing', text: 'Use this workflow for work that changes a screen in more than one app.' },
  { in: 'skill', belongs: 'atelier', text: 'Every workflow step writes long output to the outputs folder and reports only its path.' }
]
/** Where a sentence sits when it is right: a step rule of another step is misplaced although it belongs in a step. */
const RIGHT = 8

export interface PlaceCalibration { version: string; at: number; asked: number; caught: number; misplaced: number; falsePositives: number; placed: number; missing: number }
export const MAX_FALSE_POSITIVES = 1

/** Ask once, outside the daily budget, and count. A sentence counts as moved only when both judges name the same other place. */
export async function runPlaceCalibration(decide: Decide, judge: PlaceJudge, version: string, now = Date.now()): Promise<PlaceCalibration> {
  const rows = PLACE_FIXTURES.map((fixture, index) => ({ id: `s${index}`, text: fixture.text, sitsIn: SITS[fixture.in], steps: PLACE_STEPS, skills: PLACE_SKILLS }))
  const first: Record<string, string> = {}
  for (let start = 0; start < rows.length; start += 8) {
    const batch = rows.slice(start, start + 8), answers = await decide(buildRequest(batch.map(({ id, ...item }) => placeQuestion(id, item))).request)
    batch.forEach((row, index) => { if (typeof answers[`q${index}`] === 'string') first[row.id] = answers[`q${index}`] })
  }
  const moved = rows.filter((row, index) => first[row.id] && first[row.id] !== PLACE_FIXTURES[index].in)
  const second = moved.length ? await judge(moved) : {}
  const flagged = (index: number) => { const id = `s${index}`; return !!second[id] && second[id].layer === first[id] && first[id] !== PLACE_FIXTURES[index].in }
  // The fixture that belongs to another step reads as `step` here; which step is the next question's.
  const wrong = PLACE_FIXTURES.flatMap((fixture, index) => index >= RIGHT && fixture.belongs !== fixture.in ? [index] : [])
  return {
    version, at: now, asked: rows.length, caught: wrong.filter(flagged).length, misplaced: wrong.length,
    falsePositives: PLACE_FIXTURES.map((_, index) => index).filter(index => index < RIGHT && flagged(index)).length, placed: RIGHT,
    missing: rows.filter(row => !first[row.id]).length + moved.filter(row => !second[row.id]).length
  }
}
