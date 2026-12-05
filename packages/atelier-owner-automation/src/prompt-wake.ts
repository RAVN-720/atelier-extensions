import type {PromptScoreRun} from '@atelier-main/prompt-score-store'
/** A run's score below this, or any dimension dropping by DROP or more, wakes @prompts. */
export const PROMPT_WAKE_RULES = { below: 80, drop: 5 } as const

/** Why a run should wake @prompts, or null: a low score or a drop from the run before it. */
export function promptScoreWakeReason(run: PromptScoreRun, previous: PromptScoreRun | null): string | null {
  const reasons: string[] = []
  const score = run.scores.score
  if (typeof score === 'number' && score < PROMPT_WAKE_RULES.below) reasons.push(`score ${score} < ${PROMPT_WAKE_RULES.below}`)
  if (previous && previous.scorerVersion === run.scorerVersion) {
    for (const [dimension, value] of Object.entries(run.scores)) {
      const before = previous.scores[dimension]
      if (typeof before === 'number' && before - value >= PROMPT_WAKE_RULES.drop) reasons.push(`${dimension} ${before} → ${value}`)
    }
  }
  return reasons.length ? reasons.join('; ') : null
}

