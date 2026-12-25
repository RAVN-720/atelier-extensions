import { getLocale, messages } from './i18n'
export { getLocale, useLocale } from './i18n'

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
    if (getLocale() !== 'en') return source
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
    const locale = getLocale()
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
