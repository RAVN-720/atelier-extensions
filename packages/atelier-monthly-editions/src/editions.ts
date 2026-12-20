/**
 * The twelve monthly editions. Each is a name, a hue the palette is built from,
 * and a mark. The phone and the
 * desktop overlay share this table; which month is showing is each device's own.
 */
export type EditionStyle = 'frost' | 'riso' | 'sprout' | 'ink' | 'zen' | 'nautical' | 'retro' | 'glass' | 'papercut' | 'clay' | 'stellar' | 'glisse'

/** Every month has its own style; a month without one falls back to the approved B style. */
export const DEFAULT_EDITION_STYLE: EditionStyle = 'glass'
export const EDITION_STYLE_LABELS: Record<EditionStyle, string> = {
  frost: '雪紙', riso: '孔版', sprout: '新芽', ink: '水墨', zen: '苔庭', nautical: '海圖', retro: '盛夏',
  glass: '玻璃', papercut: '剪紙', clay: '陶土', stellar: '星潮', glisse: '液態玻璃'
}


export interface Edition {
  name: string
  hue: number
  glyph: string
  style?: EditionStyle
}

export const EDITIONS: readonly Edition[] = [
  { name: '雪光', hue: 240, glyph: '✧', style: 'frost' },
  { name: '花信', hue: 350, glyph: '❀', style: 'riso' },
  { name: '新芽', hue: 145, glyph: '♧', style: 'sprout' },
  { name: '春雨', hue: 210, glyph: '☂', style: 'ink' },
  { name: '苔庭', hue: 165, glyph: '✳', style: 'zen' },
  { name: '潮汐', hue: 225, glyph: '≈', style: 'nautical' },
  { name: '日光', hue: 65, glyph: '☀', style: 'retro' },
  { name: '暮色', hue: 305, glyph: '✦', style: 'glass' },
  { name: '紙月', hue: 285, glyph: '☾', style: 'papercut' },
  { name: '陶火', hue: 40, glyph: '◈', style: 'clay' },
  { name: '墨林', hue: 185, glyph: '♤', style: 'stellar' },
  { name: '星夜', hue: 260, glyph: '⋆', style: 'glisse' }
]

/** The edition a date falls in: its local calendar month, 0–11. */
export function editionMonth(date = new Date()): number { return date.getMonth() }

/** A stored pin is a month index; anything else means "follow the calendar". */
export function parsePinnedEdition(value: string | null | undefined): number | null {
  const month = Number(value)
  return value != null && /^\d+$/.test(value) && month >= 0 && month < EDITIONS.length ? month : null
}

export const editionLabel = (month: number): string => `${month + 1} 月 · ${EDITIONS[month].name}版`

/** A new month need not fork the UI. */
export function editionStyle(month: number): EditionStyle {
  return EDITIONS[month]?.style ?? DEFAULT_EDITION_STYLE
}

/**
 * What a style writes on the document root. Glisse and 星潮 refine glass:
 * they keep every `data-ui-style='glass'` rule (plates, fields, reduced
 * transparency) and add their own material through `data-ui-variant`
 * (themes/glisse.css, themes/stellar.css).
 */
export interface EditionStyleAttributes { uiStyle: Exclude<EditionStyle, 'glisse' | 'stellar'>; uiVariant: 'glisse' | 'stellar' | null }
export function editionStyleAttributes(month: number): EditionStyleAttributes {
  const style = editionStyle(month)
  return style === 'glisse' || style === 'stellar' ? { uiStyle: 'glass', uiVariant: style } : { uiStyle: style, uiVariant: null }
}
