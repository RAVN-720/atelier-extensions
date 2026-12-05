import { createDesignMockService, DESIGN_APPROVE, DESIGN_FEEDBACK_FIELD, DESIGN_REVISE } from './design-mocks'

export { createDesignMockService, DESIGN_APPROVE, DESIGN_FEEDBACK_FIELD, DESIGN_REVISE }
export type { DesignMockService } from './design-mocks'
export type * from './host'
export type * from './contracts'

const feature = Object.freeze({ createDesignMockService })

export type DesignMocksFeature = typeof feature

export function activate(context: { features: { register<T extends object>(id: string, implementation: T): void } }): void {
  context.features.register('design-mocks', feature)
}
