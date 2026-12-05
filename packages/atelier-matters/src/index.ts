import { createMatterService } from './matters'
import { createMatterStore } from './matter-store'
import { migrateMatters } from './migration'
import { useMatterContext, type MatterContext } from './settings'

export { createMatterService, createMatterStore, migrateMatters, useMatterContext }
export type { MatterDatabase, MatterHost, MatterReadHost, CreationReply } from './host'
export type * from './contracts'
export type { MatterAttentionState, MatterRow } from './matter-store'

const feature = { createMatterService, createMatterStore, migrateMatters }

export type MatterFeature = typeof feature

export function activate(context: MatterContext & { features: { register<T extends object>(id: string, implementation: T): void } }): void {
  // Time zone and profile are read through the context each time they are used (SDK 1.17).
  useMatterContext(context)
  context.features.register('matters', feature)
}
