import { useSyncExternalStore } from 'react'

type ViewState = { locale?: string }
type Host = { onState: (read: (state: ViewState) => void) => () => void }
const host = (globalThis as { atelierView?: Host }).atelierView
const listeners = new Set<() => void>()
let locale = 'zh-TW'
host?.onState?.(state => {
  const next = state.locale === 'en' ? 'en' : 'zh-TW'
  if (locale === next) return
  locale = next
  for (const notify of listeners) notify()
})

const subscribe = (notify: () => void) => {
  listeners.add(notify)
  return () => { listeners.delete(notify) }
}
export const getLocale = () => locale
export const useLocale = () => useSyncExternalStore(subscribe, getLocale, getLocale)

/** Keep each view's catalog in its own bundle. Only author-written labels pass through here. */
export function messages(catalog: Record<string, string>) {
  function t(source: string) {
    if (locale !== 'en') return source
    const key = source.trim()
    return Object.hasOwn(catalog, key) ? source.replace(key, () => catalog[key]) : source
  }
  function msg(parts: TemplateStringsArray, ...values: unknown[]) {
    const key = parts.reduce((text, part, i) => text + '{' + (i - 1) + '}' + part)
    return t(key).replace(/\{(\d+)\}/g, (_, index) => String(values[Number(index)]))
  }
  return { t, msg }
}
