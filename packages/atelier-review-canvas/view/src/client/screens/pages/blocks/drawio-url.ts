/**
 * The bundled draw.io editor page the host serves this view (`state.drawio.url`, SDK 1.19), or null where
 * it serves none (the phone): diagrams then show read-only.
 */
let url: string | null = null
const listeners = new Set<() => void>()
export const drawioUrl = {
  get: () => url,
  subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
}
export function setDrawioUrl(next: string | null) {
  if (next === url) return
  url = next
  for (const listener of listeners) listener()
}

/** draw.io's embed mode: JSON messages, no network or install prompt, Traditional Chinese, saving left to the page. */
export function drawioFrameSrc(base: string, dark: boolean): string {
  const params = 'embed=1&proto=json&spin=1&offline=1&pwa=0&lang=zh-tw&noSaveBtn=1&noExitBtn=1&saveAndExit=0'
  return `${base}${base.includes('?') ? '&' : '?'}${params}${dark ? '&dark=1' : ''}`
}
