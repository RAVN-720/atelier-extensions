/** Every icon on these pages is drawn with square ends and mitred corners. */
export const SHARP = { strokeLinecap: 'square', strokeLinejoin: 'miter', 'aria-hidden': true } as const

const RING = 2 * Math.PI * 44
export function Ring({ score, label }: { score: number | null; label?: string }) {
  return <svg className="ui-ring" viewBox="0 0 100 100" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}><circle cx="50" cy="50" r="44"/><circle className="ui-arc" cx="50" cy="50" r="44" style={{ strokeDashoffset: (RING * (1 - (score ?? 0) / 100)).toFixed(1) }}/></svg>
}
