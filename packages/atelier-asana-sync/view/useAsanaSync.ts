import { useCallback, useEffect } from 'react'
import type { ExternalViewBridge as ViewBridge } from '../../../view-ui/bridge'
import type { SyncView } from './contracts'
import { useSettings } from '../../../tools/view-reads/settings'
export { message } from '../../../tools/view-reads/channel'

export const ns = 'atelier-asana-sync'
export const nextId = () => typeof crypto.randomUUID === 'function' ? crypto.randomUUID()
  : Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')

export function useAsanaSync(view: ViewBridge) {
  const settings = useSettings<SyncView>(view, 'asana', ns + '.state', nextId)
  const { active, data, refresh, send } = settings
  useEffect(() => {
    if (!data?.running || !active) return
    const timer = setInterval(refresh, 3000)
    return () => clearInterval(timer)
  }, [data, active, refresh])

  const write = <T = SyncView>(name: string, input: unknown = {}) => send<T>(ns + '.' + name, input)
  const read = useCallback(<T>(name: string, input: unknown) => view.call(`${ns}.${name}`, input) as Promise<T>, [view])
  const openExternal = useCallback((url: string) => view.openExternal(url), [view])

  return { ...settings, view, write, read, openExternal }
}

export type AsanaSync = ReturnType<typeof useAsanaSync>
