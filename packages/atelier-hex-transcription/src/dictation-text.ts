import { Converter } from 'opencc-js/cn2t'

// Build the dictionary once at daemon startup, not when the user stops recording.
// `tw` selects Taiwan's Traditional characters without `twp` vocabulary rewrites.
const toTraditional = Converter({ from: 'cn', to: 'tw' })

/** Normalize whole transcript snapshots, never individual streaming deltas:
 * phrase context distinguishes e.g. 發展 from 頭髮. No model or network call. */
export function normalizeDictationText(text: string): string {
  return toTraditional(text)
}
