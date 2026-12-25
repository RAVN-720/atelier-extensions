import { lazy, Suspense } from 'react'
import { BookOpenCheck, Brush, Hand, LayoutDashboard, Lightbulb, Palette, Search, Sparkles, Workflow, type LucideIcon } from 'lucide-react'
import { LazyBoundary } from '../../../../../../view-ui/LazyBoundary'

const COMMON: Record<string, LucideIcon> = { BookOpenCheck, Brush, Hand, LayoutDashboard, Lightbulb, Palette, Search, Sparkles, Workflow }
/** Every icon on these pages is drawn with square ends and mitred corners. */
export const SHARP = { strokeLinecap: 'square', strokeLinejoin: 'miter', 'aria-hidden': true } as const
const Catalog = lazy(() => import('./icon-catalog').then(module => ({ default: module.CatalogIcon })))
const pascal = (name: string) => name.replace(/(?:^|-)([a-z\d])/g, (_, letter: string) => letter.toUpperCase())

/** A Lucide icon named by data, kebab or Pascal case. */
export function NamedIcon({ name, size, stroke, fallback: Fallback = Sparkles }: { name: string; size: number; stroke: number; fallback?: LucideIcon }) {
  const key = pascal(name), Icon = COMMON[key], rest = { size, strokeWidth: stroke, ...SHARP }
  if (Icon) return <Icon {...rest}/>
  const missing = <Fallback {...rest}/>
  return <LazyBoundary key={key} fallback={missing}><Suspense fallback={missing}><Catalog name={key} fallback={Fallback} {...rest}/></Suspense></LazyBoundary>
}

export function CloseMark() {
  return <svg width="var(--ui-close-mark-size)" height="var(--ui-close-mark-size)" viewBox="0 0 26 26" fill="currentColor" aria-hidden="true"><path d="M2 2l10.4 6.4L13 13l-4.6-.6z"/><path d="M24 2l-6.4 10.4L13 13l.6-4.6z"/><path d="M24 24l-10.4-6.4L13 13l4.6.6z"/><path d="M2 24l6.4-10.4L13 13l-.6 4.6z"/><circle className="ui-close-eye" cx="13" cy="13" r="1.6"/></svg>
}

const RING = 2 * Math.PI * 44
export function Ring({ score, label }: { score: number | null; label?: string }) {
  return <svg className="ui-ring" viewBox="0 0 100 100" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}><circle cx="50" cy="50" r="44"/><circle className="ui-arc" cx="50" cy="50" r="44" style={{ strokeDashoffset: (RING * (1 - (score ?? 0) / 100)).toFixed(1) }}/></svg>
}
