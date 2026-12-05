import type { ClayColor } from './contracts/visual'

/** A small, renderable vocabulary for Jev; no downloaded artwork. */
export const TASK_ICONS = ['Check', 'Code', 'Bug', 'Hammer', 'Palette', 'BookOpen', 'CalendarDays', 'Music2', 'Rocket', 'Search', 'FileText', 'MessageSquare', 'BriefcaseBusiness', 'House', 'Heart', 'Star', 'Database', 'Settings', 'ShoppingCart', 'GraduationCap', 'Camera', 'Globe', 'Shield', 'Lightbulb'] as const
export const TASK_COLORS = ['terracotta', 'sage', 'butter', 'sky', 'lilac', 'rose'] as const satisfies readonly ClayColor[]
export interface TaskAppearance { icon?: string | null; color?: ClayColor | null }
export function taskAppearance(value: TaskAppearance): { icon: string; color: ClayColor } {
  return {
    icon: TASK_ICONS.includes(value.icon as typeof TASK_ICONS[number]) ? value.icon! : 'Check',
    color: TASK_COLORS.includes(value.color as ClayColor) ? value.color! : 'sky'
  }
}
