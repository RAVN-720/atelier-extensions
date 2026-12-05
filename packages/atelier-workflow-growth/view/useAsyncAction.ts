import { useLayoutEffect, useRef, useState } from 'react'

/** A discrete user action is accepted once per owner. Its durable write survives
 * dismissal; feedback and success callbacks belong only to the live surface.
 */
export function useAsyncAction() {
  const mounted = useRef(false)
  const locked = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Commit owns admission: visible controls can run before passive effects,
  // and callbacks from a removed surface must retire during that same commit.
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const run = async <T,>(action: () => Promise<T>, onSuccess?: (value: T) => void) => {
    if (locked.current || !mounted.current) return
    locked.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await action()
      if (mounted.current) onSuccess?.(result)
    } catch (error) {
      if (mounted.current) setError(error instanceof Error ? error.message : String(error))
    } finally {
      locked.current = false
      if (mounted.current) setBusy(false)
    }
  }
  return { run, busy, error, clearError: () => setError(null) }
}
