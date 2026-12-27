import { createDesignMockService, DESIGN_APPROVE, DESIGN_FEEDBACK_FIELD, DESIGN_REVISE } from './design-mocks'

export { createDesignMockService, DESIGN_APPROVE, DESIGN_FEEDBACK_FIELD, DESIGN_REVISE }
export type { DesignMockService } from './design-mocks'
export type * from './host'
export type * from '@atelier-shared/contracts/design-mocks'
export type { AskUserResponseValues as ResponseValues } from '@atelier-shared/contracts/interactions'
export type { StageAttemptCapability } from '@atelier-shared/contracts/stage-capability'
export type { ProposeDesignInput, ProposeDesignResult } from '@atelier-main/design-mock-feature'

const feature = Object.freeze({ createDesignMockService })

export type DesignMocksFeature = typeof feature

export function activate(context: { features: { register<T extends object>(id: string, implementation: T): void } }): void {
  context.features.register('design-mocks', feature)
}
