import { useEffect, useState } from 'react'
import { useConnectionNav } from './Connections'
import type { ViewBridge } from './bridge'

type Bridge = Pick<ViewBridge, 'onState'>

/** A cached list can predate the target account. Wait for an exact match and
 * consume the link once, so later refreshes cannot undo Back or a selection. */
export function useInboxConnectionNav(ids: string[], bridge = (globalThis as { atelierView?: Bridge }).atelierView) {
  const nav = useConnectionNav(ids)
  const [target, setTarget] = useState<string | null>(null)
  useEffect(() => {
    let previous: string | null = null
    return bridge?.onState?.(({ params }) => {
      const id = typeof params?.connectionId === 'string' ? params.connectionId : null
      if (id !== previous) setTarget(id)
      previous = id
    })
  }, [bridge])
  useEffect(() => {
    if (target && ids.includes(target)) {
      setTarget(null)
      nav.open(target)
    }
  }, [target, ids])
  return {
    ...nav,
    open(id: string) { setTarget(null); nav.open(id) },
    back() { setTarget(null); nav.back() },
    expectNew() { setTarget(null); nav.expectNew() }
  }
}
