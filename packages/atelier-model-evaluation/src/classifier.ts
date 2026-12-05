import type { ModelTaskCell } from '@atelier-shared/contracts/model-routing'
export function deriveModelCell(assessment: unknown, category: ModelTaskCell['category']): ModelTaskCell | null {
  if (!assessment || typeof assessment !== 'object') return null
  const a = assessment as Record<string, unknown>
  // The legacy assessment parser fills malformed replies with zero dimensions.
  // Its empty reason distinguishes those defaults from an evidenced assessment.
  if (typeof a.reason !== 'string' || !a.reason.trim()) return null
  const uncertainty = (a.dimensions as Record<string, unknown> | undefined)?.uncertainty
  if (typeof uncertainty !== 'number' || !Number.isInteger(uncertainty) || ![0, 1, 2].includes(uncertainty) || !Number.isInteger(a.estimatedSteps) || Number(a.estimatedSteps) < 1) return null
  return { category, complexity: (Number(uncertainty) + 1) as 1 | 2 | 3,
    workload: Number(a.estimatedSteps) <= 3 ? 1 : Number(a.estimatedSteps) <= 7 ? 2 : 3 }
}
