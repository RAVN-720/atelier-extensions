import type { MatterContext, MatterDatabase, StoreBinding } from './host'
import type { createMatterService } from './matters'
export { createMatterService } from './matters'
export type { MatterDatabase, MatterHost, MatterReadHost, CreationReply, MatterAttentionState, MatterRow } from './host'
export type * from './contracts'
export declare const createMatterStore: StoreBinding['createMatterStore']
export declare function useMatterContext(value: MatterContext | null): void
export declare function migrateMatters(database: Pick<MatterDatabase, 'exec'>): void
export type MatterFeature = {
  createMatterService: typeof createMatterService
  createMatterStore: typeof createMatterStore
  migrateMatters: typeof migrateMatters
}
export declare function activate(context: MatterContext & { features: { register<T extends object>(id: string, implementation: T): void } }): void
