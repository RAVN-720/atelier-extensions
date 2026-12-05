import { describe,expect,it } from 'vitest'
import { evaluationScore,skillScore } from '../src/policy'
import type { SkillEvaluation } from '../src/contracts'

describe('workflow scoring', () => {
  it('averages the latest 20 scored evaluations and ignores unscored ones', () => {
    const evaluation = (score: number | null) => ({ score }) as SkillEvaluation
    expect(skillScore([])).toEqual({ score: null, samples: 0 })
    expect(skillScore([evaluation(null), evaluation(60), evaluation(71)])).toEqual({ score: 66, samples: 2 })
    expect(skillScore([...Array(5)].map(() => evaluation(0)).concat([...Array(20)].map(() => evaluation(90))))).toEqual({
      score: 90,
      samples: 20
    })
  })
  it('scores median efficiency, budget excess and retry friction', () => {
    expect(
      evaluationScore({
        durationMs: 400,
        baselines: [100, 200, 300],
        interventions: 2,
        budget: 1,
        retries: 0,
        reworks: 0,
        success: true,
        visitsKnown: true
      })
    ).toMatchObject({ efficiency: 50, attention: 50, smoothness: 100, score: 65, coverage: 100 })
  })
})

