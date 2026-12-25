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

// The Rust compiler emits ordinary strings and pairs of UTF-16 substitution
// programs for parameterized labels. Each package imports only its own data.
type CompiledLabel = [string, number[], number[]]
let catalogs: WeakMap<object, ReturnType<typeof messages>> | undefined
export function compiledMessages(data: Record<string, unknown>): ReturnType<typeof messages> {
  const cache = catalogs ??= new WeakMap()
  const existing = cache.get(data)
  if (existing) return existing
  const lookup = (key: string) => Object.hasOwn(data, key) ? data[key] as string | CompiledLabel : undefined
  const fallback = messages({})
  function t(source: string): string {
    if (locale !== 'en') return source
    const key = source.trim()
    const entry = lookup(key)
    if (entry === undefined) return source
    return source.replace(key, () => typeof entry === 'string' ? entry : entry[0])
  }
  function msg(parts: TemplateStringsArray, ...values: unknown[]): string {
    const source = parts.reduce((text, part, i) => text + '{' + (i - 1) + '}' + part)
    const key = source.trim()
    const entry = lookup(key)
    if (entry === undefined) return fallback.msg(parts, ...values)
    if (typeof entry === 'string') return t(source)
    const text = locale === 'en' ? entry[0] : key
    const code = locale === 'en' ? entry[2] : entry[1]
    let result = '', cursor = 0
    for (let i = 0; i < code.length; i += 3) {
      result += text.slice(cursor, code[i]) + String(values[code[i + 2]])
      cursor = code[i + 1]
    }
    return source.replace(key, () => result + text.slice(cursor))
  }
  const bound = { t, msg }
  cache.set(data, bound)
  return bound
}
