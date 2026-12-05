import { compareBenchmarks } from './comparisons'
import { deriveModelCell } from './classifier'
import { createBenchmarks } from './benchmarks'
import { createTrialPolicy } from './trials'
type Context = { features: { register(id: string, feature: object): void } }
export function activate(context: Context): void {
  context.features.register('model-evaluation', { benchmarks: createBenchmarks, trials: createTrialPolicy, compareBenchmarks, deriveModelCell })
}
